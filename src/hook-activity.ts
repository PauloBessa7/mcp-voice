// Fork local: evita o estado "pensando" fantasma. O post-tool liga hookActive e só o Stop desliga;
// se o Stop não chega (Esc, sessão fechada), expira após TTL sem nenhum hook da sessão.
export const HOOK_ACTIVE_TTL_MS = 90_000;

export class HookWatchdog {
  private armed = new Map<string, number>(); // sessão → último hook

  constructor(
    private onExpire: (key: string) => void,
    private ttlMs: number = HOOK_ACTIVE_TTL_MS,
    private now: () => number = Date.now,
  ) {}

  /** hookActive ligado para a sessão. */
  arm(key: string): void { this.armed.set(key, this.now()); }
  /** Qualquer hook (post-tool/pre-speak/stop) renova o prazo, se a sessão estiver armada. */
  touch(key: string): void { if (this.armed.has(key)) this.armed.set(key, this.now()); }
  /** Stop concluiu (ou o estado foi limpo de outra forma). */
  disarm(key: string): void { this.armed.delete(key); }
  isArmed(key: string): boolean { return this.armed.has(key); }

  /** A sessão sumiu de /api/sessions: zera já. */
  forget(key: string): void {
    if (this.armed.delete(key)) this.onExpire(key);
  }

  sweep(): void {
    const t = this.now();
    for (const [key, last] of [...this.armed]) {
      if (t - last >= this.ttlMs) { this.armed.delete(key); this.onExpire(key); }
    }
  }

  private timer: NodeJS.Timeout | null = null;
  start(intervalMs = 5000): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.sweep(), intervalMs);
    this.timer.unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
}
