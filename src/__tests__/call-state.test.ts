import { CallState, CALL_TTL_MS } from '../call-state.js';
import { TestServer } from '../test-utils/test-server.js';

describe('CallState', () => {
  it('heartbeat renova; sem batimento por 45 s expira e notifica; liga/desliga só notifica na mudança', () => {
    let t = 0; const ev: any[] = [];
    const c = new CallState((k, a, s) => ev.push([k, a, s]), CALL_TTL_MS, () => t);
    c.set('k', true); c.set('k', true);
    expect(ev).toEqual([['k', true, 0]]);
    t = 30_000; c.set('k', true); c.sweep();      // heartbeat aos 30 s
    t = 60_000; c.sweep();                         // 30 s desde o batimento: segue
    expect(c.isActive('k')).toBe(true);
    t = 75_000; c.sweep();                         // 45 s sem batimento
    expect(c.isActive('k')).toBe(false);
    expect(ev[1]).toEqual(['k', false, null]);
    c.set('k', false); expect(ev).toHaveLength(2);
  });
});

describe('/api/call', () => {
  let server: TestServer;
  beforeEach(async () => { server = new TestServer(); await server.start(); });
  afterEach(async () => { await server.stop(); });
  const post = (p: string, body: any) => fetch(`${server.url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const key = JSON.stringify(['s1', 'main']);

  it('ativar → SSE call-status e inCall:true; encerrar → active:false', async () => {
    await post('/api/hooks/post-tool', { session_id: 's1' });
    const r = await post('/api/call', { active: true, sessionKey: key });
    expect(r.status).toBe(200);
    expect(server.sseEvents).toContainEqual(expect.objectContaining({ type: 'call-status', sessionKey: key, active: true }));
    const list = (await (await fetch(`${server.url}/api/sessions`)).json() as any).sessions;
    expect(list[0].inCall).toBe(true);
    const g = await (await fetch(`${server.url}/api/call`)).json() as any;
    expect(g.calls).toHaveLength(1);
    expect(g.calls[0]).toMatchObject({ sessionKey: key, active: true });
    await post('/api/call', { active: false, sessionKey: key });
    expect(server.sseEvents).toContainEqual(expect.objectContaining({ type: 'call-status', sessionKey: key, active: false, since: null }));
    expect((await (await fetch(`${server.url}/api/call?sessionKey=${encodeURIComponent(key)}`)).json() as any).active).toBe(false);
  });

  it('aceita o session_id puro e rejeita sessão inválida com 404 em pt-BR', async () => {
    await post('/api/hooks/post-tool', { session_id: 's1' });
    expect((await post('/api/call', { active: true, sessionKey: 's1' })).status).toBe(200);
    const bad = await post('/api/call', { active: true, sessionKey: 'nao-existe' });
    expect(bad.status).toBe(404);
    expect(((await bad.json()) as any).error).toBe('Sessão não encontrada.');
    expect((await post('/api/call', { sessionKey: key })).status).toBe(400);
  });

  it('com chamada ativa, fala pendente acorda o waiter ocioso na hora', async () => {
    await post('/api/hooks/post-tool', { session_id: 's1' });
    await post('/api/call', { active: true, sessionKey: key });
    const t0 = Date.now();
    const w = fetch(`${server.url}/api/wait-utterance?session=s1&timeout=5`);
    await new Promise(r => setTimeout(r, 50));
    await post('/api/potential-utterances', { text: 'oi na chamada' });
    const res = await w;
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).formatted).toContain('oi na chamada');
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe('chamada sem waiter (needsWaiter + Stop)', () => {
  let server: TestServer;
  beforeEach(async () => { server = new TestServer(); await server.start(); });
  afterEach(async () => { await server.stop(); });
  const post = (p: string, body: any) => fetch(`${server.url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const stop = async () => (await (await post('/api/hooks/stop', { session_id: 's1' })).json()) as any;
  const needs = async () => ((await (await fetch(`${server.url}/api/sessions`)).json()) as any).sessions[0].needsWaiter;
  const key = JSON.stringify(['s1', 'main']);

  beforeEach(async () => { await post('/api/hooks/post-tool', { session_id: 's1' }); });

  it('sem chamada: needsWaiter false e Stop aprova (regressão)', async () => {
    expect(await needs()).toBe(false);
    expect((await stop()).decision).toBe('approve');
  });

  it('inCall sem waiter: needsWaiter true; Stop bloqueia uma vez e depois aprova', async () => {
    await post('/api/call', { active: true, sessionKey: key });
    expect(await needs()).toBe(true);
    const a = await stop();
    expect(a.decision).toBe('block');
    expect(a.reason).toContain('relance o wait-voice.sh');
    expect(a.reason).not.toMatch(/must speak|speak tool to respond/i);
    expect((await stop()).decision).toBe('approve');
  });

  it('inCall com waiter vivo: needsWaiter false e Stop aprova; o sessions-changed dispara na mudança', async () => {
    await post('/api/call', { active: true, sessionKey: key });
    const n0 = server.sseEvents.filter(e => e.type === 'sessions-changed').length;
    const w = fetch(`${server.url}/api/wait-utterance?session=s1&timeout=1`);
    await new Promise(r => setTimeout(r, 80));
    expect(await needs()).toBe(false);
    expect((await stop()).decision).toBe('approve');
    expect(server.sseEvents.filter(e => e.type === 'sessions-changed').length).toBeGreaterThan(n0);
    await w;
  });

  it('modo background: segundo Stop no turno também aprova (sem cair no bloqueio comum)', async () => {
    server.wakeMode = 'background';
    await post('/api/call', { active: true, sessionKey: key });
    expect((await stop()).decision).toBe('block');
    expect((await stop()).decision).toBe('approve');
  });

  it('um novo turno (fala entregue) libera novo bloqueio', async () => {
    await post('/api/call', { active: true, sessionKey: key });
    expect((await stop()).decision).toBe('block');
    expect((await stop()).decision).toBe('approve');
    server.waiterRegistry.noteDelivery(key);
    expect((await stop()).decision).toBe('block');
  });
});
