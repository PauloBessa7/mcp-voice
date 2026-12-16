// Fork local: visão de sessões para /api/sessions (nome único, servidor rodando, chamada) e aviso de mudanças.
import { sessionLabel, type WaiterRegistry } from './waiters.js';

export const SERVER_RUNNING_WINDOW_MS = 60_000;

export interface SessionLike {
  key: string;
  sessionId: string;
  agentId: string | null;
  agentType: string | null;
  lastActivity: Date;
  cwd?: string | null;
  lastHookAt?: Date | null;
  queue: { utterances: Array<{ status: string }>; messages: unknown[] };
}

export interface SessionViewDeps {
  selectedKey: string | null;
  registry: WaiterRegistry;
  isInCall: (key: string) => boolean;
  now?: number;
  windowMs?: number;
}

/** Rótulos sem duplicata: se dois cwds distintos têm o mesmo nome de pasta, o seguinte vira "nome · 2". */
export function uniqueLabels(sessions: Array<Pick<SessionLike, 'key' | 'sessionId' | 'cwd'>>): Map<string, string> {
  const out = new Map<string, string>();
  const seen = new Map<string, string[]>(); // rótulo base → cwds distintos, em ordem de aparição
  for (const s of sessions) {
    const base = sessionLabel(s.cwd, s.sessionId);
    const id = s.cwd || `id:${s.sessionId}`;
    const list = seen.get(base) || [];
    let idx = list.indexOf(id);
    if (idx < 0) { list.push(id); idx = list.length - 1; }
    seen.set(base, list);
    out.set(s.key, idx === 0 ? base : `${base} · ${idx + 1}`);
  }
  return out;
}

export function buildSessionList(sessions: SessionLike[], d: SessionViewDeps) {
  const now = d.now ?? Date.now();
  const windowMs = d.windowMs ?? SERVER_RUNNING_WINDOW_MS;
  const labels = uniqueLabels(sessions);
  const list = sessions.map(s => {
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
    };
  });
  // ordem estável: ativa primeiro, depois a mais recente
  return list.sort((a, b) => Number(b.isActive) - Number(a.isActive) || new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime());
}

/** Emite `sessions-changed` quando surge/some uma sessão ou muda serverRunning/waiterAlive/inCall. */
export class SessionsNotifier {
  private last = '';
  private timer: NodeJS.Timeout | null = null;
  constructor(private signature: () => string, private emit: () => void) {}
  check(): void {
    const sig = this.signature();
    if (sig === this.last) return;
    const first = this.last === '';
    this.last = sig;
    if (!first || sig !== '[]') this.emit();
  }
  start(intervalMs = 2000): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.check(), intervalMs);
    this.timer.unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

export function sessionsSignature(list: Array<{ key: string; serverRunning: boolean; waiterAlive: boolean; inCall: boolean; needsWaiter?: boolean; label: string }>): string {
  return JSON.stringify(list.map(s => [s.key, s.label, s.serverRunning, s.waiterAlive, s.inCall, !!s.needsWaiter]).sort());
}
