// Fork local: visão de sessões para /api/sessions (nome único, servidor rodando, chamada) e aviso de mudanças.
import { sessionLabel, type WaiterRegistry } from './waiters.js';
import { cleanInline, toSpokenText } from './speakable.js';

export const SERVER_RUNNING_WINDOW_MS = 60_000;

export interface SessionLike {
  key: string;
  sessionId: string;
  agentId: string | null;
  agentType: string | null;
  lastActivity: Date;
  cwd?: string | null;
  lastHookAt?: Date | null;
  queue: { utterances: Array<{ status: string }>; messages: PreviewMessage[] };
}

export interface PreviewMessage {
  role: 'user' | 'assistant';
  text: string;
  timestamp: Date;
  spokenText?: string;
  attachments?: unknown[];
}

export const PREVIEW_MAX = 100;

/** Prévia de 1 linha (texto plano, ≤100 caracteres) da última mensagem; null se não há mensagens. */
export function lastMessagePreview(messages: PreviewMessage[]): { preview: string; role: 'user' | 'assistant'; at: string } | null {
  let last: PreviewMessage | null = null;
  for (const m of messages) if (!last || m.timestamp.getTime() >= last.timestamp.getTime()) last = m;
  if (!last) return null;
  const hasAtt = !!last.attachments?.length;
  let plain = '';
  if (last.role === 'user') plain = cleanInline(last.text);
  else plain = last.spokenText || toSpokenText(last.text); // tira tabela, código, URL e símbolos de Markdown
  plain = plain.replace(/\s+/g, ' ').trim();
  if (!plain) plain = hasAtt ? '[anexo]' : (last.text.trim() ? '[conteúdo formatado]' : '');
  else if (hasAtt && last.role === 'user') plain = `[anexo] ${plain}`;
  if (plain.length > PREVIEW_MAX) plain = plain.slice(0, PREVIEW_MAX - 1).trimEnd() + '…';
  return { preview: plain, role: last.role, at: last.timestamp.toISOString() };
}

export interface SessionViewDeps {
  selectedKey: string | null;
  registry: WaiterRegistry;
  isInCall: (key: string) => boolean;
  now?: number;
  windowMs?: number;
}

/**
 * Rótulos sem duplicata:
 * - pastas distintas com o mesmo nome: a seguinte vira "nome · 2";
 * - várias sessões na mesma pasta: acrescenta os 4 primeiros caracteres do session_id ("nome · 950f").
 */
export function uniqueLabels(sessions: Array<Pick<SessionLike, 'key' | 'sessionId' | 'cwd'>>): Map<string, string> {
  const folders = new Map<string, string[]>(); // rótulo base → cwds distintos, em ordem de aparição
  const idsByFolder = new Map<string, Set<string>>(); // cwd (ou id:sessionId) → session_ids distintos
  const idOf = (s: Pick<SessionLike, 'sessionId' | 'cwd'>) => s.cwd || `id:${s.sessionId}`;
  for (const s of sessions) {
    const base = sessionLabel(s.cwd, s.sessionId);
    const id = idOf(s);
    const list = folders.get(base) || [];
    if (!list.includes(id)) list.push(id);
    folders.set(base, list);
    const ids = idsByFolder.get(id) || new Set<string>();
    ids.add(s.sessionId);
    idsByFolder.set(id, ids);
  }
  const out = new Map<string, string>();
  for (const s of sessions) {
    const base = sessionLabel(s.cwd, s.sessionId);
    const id = idOf(s);
    const idx = folders.get(base)!.indexOf(id);
    let label = idx === 0 ? base : `${base} · ${idx + 1}`;
    if (idsByFolder.get(id)!.size > 1) label += ` · ${s.sessionId.slice(0, 4)}`;
    out.set(s.key, label);
  }
  return out;
}

export function buildSessionList(sessions: SessionLike[], d: SessionViewDeps) {
  const now = d.now ?? Date.now();
  const windowMs = d.windowMs ?? SERVER_RUNNING_WINDOW_MS;
  const labels = uniqueLabels(sessions);
  const list = sessions.map(s => {
    const lm = lastMessagePreview(s.queue.messages);
    const waiterAlive = d.registry.isAlive(s.key, now);
    const lastHook = s.lastHookAt ? s.lastHookAt.getTime() : null;
    const since = d.registry.aliveSince(s.key, now);
    return {
      key: s.key,
      sessionId: s.sessionId,
      agentId: s.agentId,
      agentType: s.agentType,
      isActive: s.key === d.selectedKey,
      lastActivity: s.lastActivity,
      utteranceCount: s.queue.utterances.length,
      messageCount: s.queue.messages.length,
      pendingCount: s.queue.utterances.filter(u => u.status === 'pending').length,
      label: labels.get(s.key)!,
      waiterAlive,
      serverRunning: waiterAlive || (lastHook !== null && now - lastHook < windowMs),
      lastHookAt: lastHook !== null ? new Date(lastHook).toISOString() : null,
      waiterSince: since !== null ? new Date(since).toISOString() : null,
      inCall: d.isInCall(s.key),
      needsWaiter: d.isInCall(s.key) && !waiterAlive,
      lastMessagePreview: lm ? lm.preview : null,
      lastMessageRole: lm ? lm.role : null,
      lastMessageAt: lm ? lm.at : null,
    };
  });
  // ordem estável: ativa primeiro, depois a mais recente
  return list.sort((a, b) => Number(b.isActive) - Number(a.isActive) || new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime());
}

/**
 * Emite `sessions-changed` quando surge/some uma sessão ou muda serverRunning/waiterAlive/inCall (na hora)
 * e quando muda só a prévia da última mensagem (debounce: uma rajada vira 1 evento).
 */
export class SessionsNotifier {
  private last = '';
  private lastPreview = '';
  private previewTimer: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;
  constructor(
    private signature: () => string,
    private emit: () => void,
    private previewSig: () => string = () => '',
    private debounceMs: number = 500,
  ) {}
  check(): void {
    const sig = this.signature();
    const prev = this.previewSig();
    const first = this.last === '';
    if (sig !== this.last) {
      this.last = sig;
      this.lastPreview = prev;
      if (this.previewTimer) { clearTimeout(this.previewTimer); this.previewTimer = null; }
      if (!first || sig !== '[]') this.emit();
      return;
    }
    if (prev !== this.lastPreview && !this.previewTimer) {
      this.previewTimer = setTimeout(() => {
        this.previewTimer = null;
        this.lastPreview = this.previewSig();
        this.emit();
      }, this.debounceMs);
      this.previewTimer.unref?.();
    }
  }
  start(intervalMs = 2000): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.check(), intervalMs);
    this.timer.unref?.();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.timer = null; this.previewTimer = null;
  }
}

export function previewSignature(list: Array<{ key: string; lastMessagePreview: string | null; lastMessageAt: string | null }>): string {
  return JSON.stringify(list.map(s => [s.key, s.lastMessagePreview, s.lastMessageAt]).sort());
}

export function sessionsSignature(list: Array<{ key: string; serverRunning: boolean; waiterAlive: boolean; inCall: boolean; needsWaiter?: boolean; label: string }>): string {
  return JSON.stringify(list.map(s => [s.key, s.label, s.serverRunning, s.waiterAlive, s.inCall, !!s.needsWaiter]).sort());
}
