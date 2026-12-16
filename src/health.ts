// Fork local: GET /api/health — identifica qual servidor atende a página (somente leitura, sem dados sensíveis).
import fs from 'fs';
import path from 'path';
import type { Express, Request, Response } from 'express';

export interface HealthDeps {
  version: string;
  port: () => number;
  httpsPort: () => number | null;
  mode: 'standalone' | 'mcp';
  startedAt: number | (() => number);
  sessionCount: () => number;
  now?: () => number;
  pid?: number;
}

export function readVersion(dir: string): string {
  try { return JSON.parse(fs.readFileSync(path.join(dir, '..', 'package.json'), 'utf8')).version || 'desconhecida'; } catch { return 'desconhecida'; }
}

export function mountHealth(app: Express, d: HealthDeps): void {
  app.get('/api/health', (_req: Request, res: Response) => {
    const now = (d.now ?? Date.now)();
    const startedAt = typeof d.startedAt === 'function' ? d.startedAt() : d.startedAt;
    res.json({
      ok: true,
      version: d.version,
      pid: d.pid ?? process.pid,
      port: d.port(),
      httpsPort: d.httpsPort(),
      startedAt: new Date(startedAt).toISOString(),
      uptimeSec: Math.max(0, Math.floor((now - startedAt) / 1000)),
      mode: d.mode,
      sessions: d.sessionCount(),
    });
  });
}
