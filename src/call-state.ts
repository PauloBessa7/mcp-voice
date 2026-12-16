// Fork local: estado de "chamada" (conversa contínua nos dois sentidos) por sessão.
// A página manda POST /api/call {active:true} a cada ~15 s (heartbeat); sem batimento por 45 s a chamada expira.
import type { Express, Request, Response } from 'express';
import { sessionKeyFromParam } from './waiters.js';

export const CALL_TTL_MS = 45_000;

export class CallState {
  private calls = new Map<string, { since: number; lastBeat: number }>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private onChange: (key: string, active: boolean, since: number | null) => void = () => {},
    private ttlMs: number = CALL_TTL_MS,
    private now: () => number = Date.now,
  ) {}

  /** Liga/renova (heartbeat) ou encerra a chamada. Só notifica quando o estado muda. */
  set(key: string, active: boolean): void {
    const t = this.now();
    const cur = this.calls.get(key);
    if (active) {
      if (cur) { cur.lastBeat = t; return; }
      this.calls.set(key, { since: t, lastBeat: t });
      this.onChange(key, true, t);
    } else if (cur) {
      this.calls.delete(key);
      this.onChange(key, false, null);
    }
  }

  isActive(key: string): boolean { return this.calls.has(key); }
  since(key: string): number | null { return this.calls.get(key)?.since ?? null; }
  list(): Array<{ sessionKey: string; active: true; since: string }> {
    return [...this.calls].map(([sessionKey, c]) => ({ sessionKey, active: true as const, since: new Date(c.since).toISOString() }));
  }

  /** Expira chamadas sem heartbeat. */
  sweep(): void {
    const t = this.now();
    for (const [key, c] of [...this.calls]) {
      if (t - c.lastBeat >= this.ttlMs) { this.calls.delete(key); this.onChange(key, false, null); }
    }
  }

  start(intervalMs = 5000): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.sweep(), intervalMs);
    this.timer.unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

/** POST /api/call {active, sessionKey} e GET /api/call[?sessionKey=]. */
export function mountCall(app: Express, calls: CallState, resolveSession: (key: string) => string | null): void {
  app.post('/api/call', (req: Request, res: Response) => {
    const { active, sessionKey } = req.body || {};
    if (typeof active !== 'boolean') { res.status(400).json({ error: 'O campo "active" deve ser verdadeiro ou falso.' }); return; }
    const key = typeof sessionKey === 'string' ? resolveSession(sessionKey) : null;
    if (!key) { res.status(404).json({ error: 'Sessão não encontrada.' }); return; }
    calls.set(key, active);
    const since = calls.since(key);
    res.json({ success: true, sessionKey: key, active: calls.isActive(key), since: since ? new Date(since).toISOString() : null });
  });

  app.get('/api/call', (req: Request, res: Response) => {
    const q = typeof req.query.sessionKey === 'string' ? req.query.sessionKey : null;
    if (q) {
      const key = resolveSession(q) ?? sessionKeyFromParam(q).key;
      const since = calls.since(key);
      res.json({ sessionKey: key, active: since !== null, since: since ? new Date(since).toISOString() : null });
      return;
    }
    res.json({ calls: calls.list() });
  });
}
