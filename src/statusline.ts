import type { Express } from 'express';
import { sessionIdFromParam } from './usage.js';

export interface RateWindow { used_percentage?: number; resets_at?: number }
export interface StatusSnapshot {
  five_hour?: RateWindow;
  seven_day?: RateWindow;
  model?: string;
  timestamp: string;
}

function rateWindow(raw: unknown): RateWindow | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { used_percentage: pct, resets_at: reset } = raw as RateWindow;
  const result: RateWindow = {};
  if (typeof pct === 'number' && Number.isFinite(pct) && pct >= 0 && pct <= 100) result.used_percentage = pct;
  if (typeof reset === 'number' && Number.isFinite(reset) && reset > 0 && reset <= 8640000000000) result.resets_at = reset;
  return Object.keys(result).length ? result : undefined;
}

export class StatuslineStore {
  private snapshots = new Map<string, StatusSnapshot>();
  constructor(private onChange: (sessionId: string, snapshot: StatusSnapshot) => void = () => {}) {}

  get(session: string): StatusSnapshot | null { return this.snapshots.get(sessionIdFromParam(session)) || null; }

  update(raw: unknown): StatusSnapshot | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const body = raw as any;
    if (typeof body.session_id !== 'string' || !body.session_id.trim() || body.session_id.length > 256) return null;
    const snapshot: StatusSnapshot = {
      five_hour: rateWindow(body.rate_limits?.five_hour),
      seven_day: rateWindow(body.rate_limits?.seven_day),
      model: typeof body.model?.display_name === 'string' ? body.model.display_name.slice(0, 200) : undefined,
      timestamp: new Date().toISOString(),
    };
    const previous = this.get(body.session_id);
    this.snapshots.set(body.session_id, snapshot);
    // Não dispara a cada atualização apenas por causa do timestamp.
    if (JSON.stringify({ ...previous, timestamp: '' }) !== JSON.stringify({ ...snapshot, timestamp: '' })) {
      this.onChange(body.session_id, snapshot);
    }
    return snapshot;
  }
}

export function mountStatusline(app: Express, store: StatuslineStore, currentSession: () => string) {
  app.post('/api/statusline', (req, res) => {
    // Payloads sem session_id são válidos, mas não podem ser atribuídos a uma sessão.
    const snapshot = store.update(req.body);
    res.json({ success: true, stored: !!snapshot });
  });
  app.get('/api/statusline', (req, res) => {
    const session = typeof req.query.session === 'string' ? req.query.session : currentSession();
    res.json({ snapshot: store.get(session) });
  });
}
