// Fork local: "waiter" em segundo plano que acorda o Claude quando o usuário fala com ele ocioso.
// Lógica compartilhada entre unified-server.ts e test-utils/test-server.ts.

import type { Express, Request, Response } from 'express';

export type WakeMode = 'background' | 'hold';

/** Janela em que um waiter que acabou de terminar um poll (e vai refazer) ainda conta como vivo. */
export const WAITER_GRACE_MS = 8000;
/** Quantos "BLOCK instruindo a iniciar o waiter" por sessão antes de desistir (evita loop infinito). */
export const MAX_WAKE_BLOCKS = 1;
/** Depois deste tempo sem sucesso, o contador de bloqueios é zerado e Claude é instruído de novo. */
export const WAKE_BLOCK_RESET_MS = 5 * 60 * 1000;

export const DEFAULT_WAIT_SECONDS = 50;
export const MAX_WAIT_SECONDS = 55;

export function getWakeMode(env: NodeJS.ProcessEnv = process.env): WakeMode {
  return env.MCP_VOICE_HOOKS_WAKE_MODE === 'hold' ? 'hold' : 'background';
}

interface WaiterInfo { inflight: number; lastSeen: number; since: number }

export class WaiterRegistry {
  private waiters = new Map<string, WaiterInfo>();
  private wakeBlocks = new Map<string, { count: number; at: number }>();
  private emitted = new Map<string, boolean>();
  private callBlocks = new Set<string>();
  private cancelGen = new Map<string, number>();
  private listener: ((key: string, alive: boolean) => void) | null = null;

  constructor(private graceMs: number = WAITER_GRACE_MS) {}

  /** Chamado quando o "vivo/morto" de uma sessão muda (inclui a expiração da janela de graça). */
  onChange(cb: (key: string, alive: boolean) => void): void { this.listener = cb; }

  private emit(key: string, now = Date.now()): void {
    if (!this.listener) return;
    const alive = this.isAlive(key, now);
    if (this.emitted.get(key) === alive) return;
    this.emitted.set(key, alive);
    try { this.listener(key, alive); } catch { /* ignora erro do ouvinte */ }
  }

  /** Geração de cancelamento da sessão: muda quando `cancel` é chamado (polls em andamento detectam e encerram). */
  generation(key: string): number { return this.cancelGen.get(key) ?? 0; }

  /** Sessão excluída: encerra os polls em andamento (410) e esquece o waiter e as tentativas de instrução. */
  cancel(key: string): void {
    this.cancelGen.set(key, this.generation(key) + 1);
    this.waiters.delete(key);
    this.wakeBlocks.delete(key);
    this.callBlocks.delete(key);
    this.emit(key);
  }

  /** Um poll começou para a sessão. */
  begin(key: string, now = Date.now()): void {
    let w = this.waiters.get(key);
    if (w && !this.isAlive(key, now)) w = { inflight: 0, lastSeen: now, since: now };
    w = w || { inflight: 0, lastSeen: now, since: now };
    w.inflight++;
    w.lastSeen = now;
    this.waiters.set(key, w);
    this.wakeBlocks.delete(key); // há waiter: zera tentativas de instrução
    this.callBlocks.delete(key);
    this.emit(key, now);
  }

  /**
   * O poll terminou. `delivered`: terminou entregando falas — o script sai e o Claude acorda,
   * então a sessão fica SEM waiter até um novo ser iniciado (não vale a janela de graça).
   */
  end(key: string, delivered: boolean, now = Date.now()): void {
    const w = this.waiters.get(key);
    if (!w) return;
    w.inflight = Math.max(0, w.inflight - 1);
    w.lastSeen = now;
    if (delivered && w.inflight === 0) this.waiters.delete(key);
    this.emit(key, now);
    if (this.listener && this.isAlive(key, now)) {
      // ainda na janela de graça: reavalia quando ela acabar
      const t = setTimeout(() => this.emit(key), this.graceMs + 50);
      t.unref?.();
    }
  }

  /** Vivo: há poll em andamento ou um terminou há menos de `graceMs` (o script refaz o poll). */
  isAlive(key: string, now = Date.now()): boolean {
    const w = this.waiters.get(key);
    if (!w) return false;
    return w.inflight > 0 || now - w.lastSeen < this.graceMs;
  }

  /** Desde quando o waiter está vivo (null se não estiver). */
  aliveSince(key: string, now = Date.now()): number | null { return this.isAlive(key, now) ? (this.waiters.get(key)?.since ?? null) : null; }

  count(key: string): number { return this.waiters.get(key)?.inflight ?? 0; }
  lastSeen(key: string): number | null { return this.waiters.get(key)?.lastSeen ?? null; }

  /** Falas foram entregues à sessão por qualquer caminho: nova rodada de instruções. */
  noteDelivery(key: string): void { this.wakeBlocks.delete(key); this.callBlocks.delete(key); }

  /**
   * Stop durante uma chamada: sem waiter, bloqueia UMA vez por turno pedindo para relançá-lo.
   * Não é "fala forçada" (o texto não pede speak). O turno recomeça quando o waiter volta ou chega uma fala.
   */
  decideCallStop(key: string, sessionId: string, scriptPath: string, now = Date.now()): { decision: 'approve' | 'block'; reason?: string } {
    if (this.isAlive(key, now) || this.callBlocks.has(key)) return { decision: 'approve' };
    this.callBlocks.add(key);
    return { decision: 'block', reason: buildCallWakeReason(scriptPath, sessionId) };
  }

  /** Decisão do Stop no modo "background". */
  decideStop(key: string, sessionId: string, scriptPath: string, now = Date.now()): { decision: 'approve' | 'block'; reason?: string } {
    if (this.isAlive(key, now)) {
      return { decision: 'approve', reason: 'Voice waiter is running; Claude will be woken when the user speaks.' };
    }
    let wb = this.wakeBlocks.get(key);
    if (wb && now - wb.at > WAKE_BLOCK_RESET_MS) wb = undefined;
    if (wb && wb.count >= MAX_WAKE_BLOCKS) {
      return { decision: 'approve', reason: 'Voice waiter was requested but is not running; proceeding without it.' };
    }
    this.wakeBlocks.set(key, { count: (wb?.count ?? 0) + 1, at: now });
    return { decision: 'block', reason: buildWakeReason(scriptPath, sessionId) };
  }
}

export function buildCallWakeReason(scriptPath: string, sessionId: string): string {
  return `Chamada ativa: relance o wait-voice.sh em segundo plano antes de encerrar. Use o Bash com run_in_background: true e rode exatamente: ${scriptPath} ${sessionId}\nDepois encerre o turno sem avisar o usuário e sem usar o speak para isso.`;
}

export function buildWakeReason(scriptPath: string, sessionId: string): string {
  return [
    'Before finishing your turn, start the voice waiter so the user can wake you up by speaking while you are idle.',
    `Use the Bash tool with run_in_background: true and run exactly this command: ${scriptPath} ${sessionId}`,
    'Then finish your turn right away. Do not poll, tail or wait for that command: when the user speaks, the command exits and Claude Code wakes you with a notification that only names an output file.',
    'When woken that way, read that output file ONCE (a single Read of the path in <output-file>) — it contains the user\'s utterance — then answer with one speak call; no extra confirmation speaks.',
    'Do not mention this step to the user and do not use the speak tool for it.',
  ].join('\n');
}

/**
 * Chamadas de ferramenta que fazem parte do mecanismo de voz (iniciar o waiter ou ler a saída dele)
 * não contam como "uso de ferramenta" para a regra "deve falar depois de usar ferramentas".
 */
export function isVoiceInfraToolCall(body: unknown): boolean {
  const b = (body ?? {}) as { tool_name?: unknown; tool_input?: Record<string, unknown> };
  const tool = typeof b.tool_name === 'string' ? b.tool_name : '';
  const input = b.tool_input ?? {};
  const outputFile = /\/tasks\/[^/\s]+\.output\b/;
  if (tool === 'Bash') {
    const cmd = typeof input.command === 'string' ? input.command : '';
    if (cmd.includes('wait-voice.sh')) return true;
    // leitura (cat/tail/head) do arquivo de saída de tarefa em segundo plano
    if (/^\s*(cat|tail|head)\b/.test(cmd) && outputFile.test(cmd)) return true;
    return false;
  }
  if (tool === 'Read' || tool === 'TaskOutput' || tool === 'BashOutput') {
    const fp = typeof input.file_path === 'string' ? input.file_path : '';
    return tool === 'Read' && outputFile.test(fp);
  }
  return false;
}

/** Nome do projeto (basename do cwd) ou, sem cwd, os 8 primeiros caracteres do id da sessão. */
export function sessionLabel(cwd: string | null | undefined, sessionId: string): string {
  if (cwd) {
    const base = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
    if (base) return base;
  }
  return sessionId.slice(0, 8);
}

/** Resolve a chave composta a partir do parâmetro `session` (session_id puro ou chave composta JSON). */
export function sessionKeyFromParam(param: string): { key: string; sessionId: string; agentId: string | null } {
  if (param.startsWith('[')) {
    try {
      const [sid, aid] = JSON.parse(param) as [string, string];
      if (typeof sid === 'string') return { key: JSON.stringify([sid, aid || 'main']), sessionId: sid, agentId: aid && aid !== 'main' ? aid : null };
    } catch { /* cai para session_id puro */ }
  }
  return { key: JSON.stringify([param, 'main']), sessionId: param, agentId: null };
}

interface QueueLike {
  utterances: Array<{ id: string; text: string; timestamp: Date; status: string; attachments?: Array<{ path: string }> }>;
  markDelivered(id: string): void;
}

/** Retira as falas pendentes (mais antigas primeiro) marcando-as entregues de forma síncrona (atômico). */
export function dequeuePending(queue: QueueLike): Array<{ text: string; timestamp: Date; attachments?: Array<{ path: string }> }> {
  const pending = queue.utterances
    .filter(u => u.status === 'pending')
    .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
  pending.forEach(u => queue.markDelivered(u.id));
  return pending.map(u => ({ text: u.text, timestamp: u.timestamp, ...(u.attachments?.length ? { attachments: u.attachments } : {}) }));
}

export interface WaitEndpointDeps {
  registry: WaiterRegistry;
  getSession(key: string, sessionId: string, agentId: string | null): { queue: QueueLike };
  format(utterances: Array<{ text: string; timestamp: Date; attachments?: Array<{ path: string }> }>): string;
  pollMs?: number;
  /** Sessão em chamada: o poll fica mais rápido para acordar o Claude na hora. */
  isInCall?(key: string): boolean;
}

/** GET /api/wait-utterance?session=<id>&timeout=<s> — long-poll; 200 com falas ou 204 no timeout. */
export function mountWaitUtterance(app: Express, deps: WaitEndpointDeps): void {
  app.get('/api/wait-utterance', async (req: Request, res: Response) => {
    const param = typeof req.query.session === 'string' ? req.query.session : '';
    if (!param) { res.status(400).json({ error: 'session is required' }); return; }
    const t = Number(req.query.timeout);
    const seconds = Math.min(MAX_WAIT_SECONDS, Math.max(0, isFinite(t) && req.query.timeout !== undefined && req.query.timeout !== '' ? t : DEFAULT_WAIT_SECONDS));
    const { key, sessionId, agentId } = sessionKeyFromParam(param);
    const session = deps.getSession(key, sessionId, agentId);
    const pollMs = deps.pollMs ?? 100;

    const gen = deps.registry.generation(key);
    let closed = false;
    res.on('close', () => { closed = true; });
    deps.registry.begin(key);
    let delivered = false;
    try {
      const deadline = Date.now() + seconds * 1000;
      while (!closed) {
        if (deps.registry.generation(key) !== gen) {
          res.status(410).json({ error: 'session-deleted', message: 'Sessão excluída pela página de voz.' });
          return;
        }
        const got = dequeuePending(session.queue);
        if (got.length > 0) {
          delivered = true;
          deps.registry.noteDelivery(key);
          res.json({ utterances: got, formatted: deps.format(got) });
          return;
        }
        if (Date.now() >= deadline) break;
        const step = deps.isInCall?.(key) ? Math.min(pollMs, 20) : pollMs;
        await new Promise(r => setTimeout(r, Math.min(step, Math.max(1, deadline - Date.now()))));
      }
      if (!closed) res.status(204).end();
    } finally {
      deps.registry.end(key, delivered);
    }
  });
}
