import { uniqueLabels, buildSessionList, SessionsNotifier } from '../session-view.js';
import { WaiterRegistry } from '../waiters.js';
import { TestServer } from '../test-utils/test-server.js';

const mk = (key: string, cwd: string | null, extra: any = {}) => ({
  key, sessionId: key, agentId: null, agentType: null, lastActivity: new Date(0), cwd,
  queue: { utterances: [], messages: [] }, ...extra,
});

describe('uniqueLabels', () => {
  it('dois cwds com o mesmo basename → sufixo "· 2"; mesmo cwd repete o rótulo', () => {
    const l = uniqueLabels([mk('a', '/x/app'), mk('b', '/y/app'), mk('c', '/x/app'), mk('d', '/z/outro')]);
    expect(l.get('a')).toBe('app');
    expect(l.get('b')).toBe('app · 2');
    expect(l.get('c')).toBe('app');
    expect(l.get('d')).toBe('outro');
  });
});

describe('buildSessionList', () => {
  const reg = new WaiterRegistry();
  it('serverRunning: hook recente ou waiter vivo; ordena ativa primeiro e depois a mais recente', () => {
    const now = 1_000_000;
    const list = buildSessionList([
      mk('velha', '/a', { lastHookAt: new Date(now - 120_000), lastActivity: new Date(now - 5) }),
      mk('recente', '/b', { lastHookAt: new Date(now - 10_000), lastActivity: new Date(now - 1) }),
      mk('ativa', '/c', { lastHookAt: new Date(now - 90_000), lastActivity: new Date(now - 100) }),
    ], { selectedKey: 'ativa', registry: reg, isInCall: () => false, now });
    expect(list.map(s => s.key)).toEqual(['ativa', 'recente', 'velha']);
    expect(Object.fromEntries(list.map(s => [s.key, s.serverRunning]))).toEqual({ ativa: false, recente: true, velha: false });
    expect(list[1].lastHookAt).toBe(new Date(now - 10_000).toISOString());
  });
  it('waiterSince e serverRunning pelo waiter, mesmo sem hook', () => {
    const r = new WaiterRegistry();
    r.begin('w', 5000);
    const [s] = buildSessionList([mk('w', null)], { selectedKey: null, registry: r, isInCall: () => false, now: 6000 });
    expect(s).toMatchObject({ serverRunning: true, waiterAlive: true, waiterSince: new Date(5000).toISOString() });
  });
});

describe('SessionsNotifier', () => {
  it('emite só quando a assinatura muda (não na primeira lista vazia)', () => {
    let sig = '[]'; const ev: number[] = [];
    const n = new SessionsNotifier(() => sig, () => ev.push(1));
    n.check(); expect(ev).toHaveLength(0);
    sig = '[1]'; n.check(); n.check(); expect(ev).toHaveLength(1);
    sig = '[2]'; n.check(); expect(ev).toHaveLength(2);
  });
});

describe('/api/sessions e sessions-changed (servidor)', () => {
  let server: TestServer;
  beforeEach(async () => { server = new TestServer(); await server.start(); });
  afterEach(async () => { await server.stop(); });
  const post = (p: string, body: any) => fetch(`${server.url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const sessions = async () => (await (await fetch(`${server.url}/api/sessions`)).json() as any).sessions;
  const changed = () => server.sseEvents.filter(e => e.type === 'sessions-changed').length;

  it('hook recente → serverRunning true; antigo → false; evento ao expirar (60 s)', async () => {
    await post('/api/hooks/post-tool', { session_id: 'A', cwd: '/p/proj' });
    await post('/api/hooks/post-tool', { session_id: 'B', cwd: '/q/proj' });
    let list = await sessions();
    expect(list.every((s: any) => s.serverRunning)).toBe(true);
    expect(list.map((s: any) => s.label).sort()).toEqual(['proj', 'proj · 2']);
    const before = changed();
    server.sessionHookAt.set(JSON.stringify(['B', 'main']), Date.now() - 61_000);
    server.sessionsNotifier.check();
    list = await sessions();
    expect(list.find((s: any) => s.sessionId === 'A').serverRunning).toBe(true);
    expect(list.find((s: any) => s.sessionId === 'B').serverRunning).toBe(false);
    expect(changed()).toBe(before + 1);
  });

  it('evento ao surgir sessão e ao iniciar/encerrar o waiter', async () => {
    await post('/api/hooks/post-tool', { session_id: 'A' });
    const n0 = changed();
    expect(n0).toBeGreaterThan(0);
    const w = fetch(`${server.url}/api/wait-utterance?session=A&timeout=5`);
    await new Promise(r => setTimeout(r, 80));
    expect(changed()).toBe(n0 + 1); // waiterAlive mudou
    await post('/api/potential-utterances', { text: 'oi' });
    await w; // entregou: waiter some
    expect(changed()).toBe(n0 + 2);
  });
});
