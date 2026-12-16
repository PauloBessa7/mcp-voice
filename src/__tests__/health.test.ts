import express from 'express';
import http from 'http';
import { mountHealth, readVersion } from '../health.js';
import { buildAllowedOrigins, originGuard } from '../origin-guard.js';
import { TestServer } from '../test-utils/test-server.js';

describe('GET /api/health', () => {
  let server: TestServer; let now: number;
  beforeEach(async () => { server = new TestServer(); now = 5_000_000; server.clock = () => now; await server.start(); });
  afterEach(async () => { await server.stop(); });

  it('traz todos os campos com tipos corretos; port é a porta efetiva; uptime cresce', async () => {
    await fetch(`${server.url}/api/hooks/post-tool`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: 's1' }) });
    const h = await (await fetch(`${server.url}/api/health`)).json() as any;
    expect(h).toMatchObject({ ok: true, mode: 'standalone', sessions: 1, port: server.port, uptimeSec: 0 });
    expect(typeof h.version).toBe('string');
    expect(Number.isInteger(h.pid)).toBe(true);
    expect(h.httpsPort).toBeNull();
    expect(new Date(h.startedAt).getTime()).toBe(5_000_000);
    now += 3_700_000;
    expect(((await (await fetch(`${server.url}/api/health`)).json()) as any).uptimeSec).toBe(3700);
    expect(JSON.stringify(h)).not.toMatch(/\/Users|token/i);
  });

  it('readVersion lê o package.json do projeto', () => {
    expect(readVersion(`${process.cwd()}/src`)).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('/api/health e o origin-guard', () => {
  it('origem não permitida é recusada como nas demais rotas; permitida passa', async () => {
    const app = express();
    app.use(originGuard(buildAllowedOrigins({ httpPort: 1, httpsPort: 2, bindIsLoopback: true })));
    mountHealth(app, { version: 'x', port: () => 1, httpsPort: () => 2, mode: 'mcp', startedAt: 0, sessionCount: () => 0 });
    const srv = http.createServer(app);
    await new Promise<void>(r => srv.listen(0, r));
    const url = `http://127.0.0.1:${(srv.address() as any).port}/api/health`;
    try {
      const bad = await fetch(url, { headers: { Origin: 'https://evil.example' } });
      expect(bad.status).toBe(403);
      const ok = await fetch(url, { headers: { Origin: 'http://localhost:1' } });
      expect(ok.status).toBe(200);
      expect(((await ok.json()) as any).mode).toBe('mcp');
    } finally { await new Promise(r => srv.close(r)); }
  });
});
