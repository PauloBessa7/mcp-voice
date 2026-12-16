import { WaiterRegistry, sessionLabel } from '../waiters.js';
import { TestServer } from '../test-utils/test-server.js';

describe('sessionLabel', () => {
  it('usa o nome do projeto (basename do cwd); sem cwd, 8 primeiros caracteres do id', () => {
    expect(sessionLabel('/Users/p/Documents/cifra-finance', 'abcdef12-3456')).toBe('cifra-finance');
    expect(sessionLabel('/Users/p/cifra-finance/', 'x')).toBe('cifra-finance');
    expect(sessionLabel('C:\\dev\\app', 'x')).toBe('app');
    expect(sessionLabel(undefined, 'abcdef12-3456-7890')).toBe('abcdef12');
    expect(sessionLabel(null, 'curto')).toBe('curto');
    expect(sessionLabel('/', 'abcdef12-3')).toBe('abcdef12');
  });
});

describe('WaiterRegistry.onChange', () => {
  it('emite vivo ao iniciar e morto ao entregar', () => {
    const r = new WaiterRegistry(50);
    const ev: Array<[string, boolean]> = [];
    r.onChange((k, a) => ev.push([k, a]));
    r.begin('k', 1000);
    r.begin('k', 1001); // sem mudança: não repete
    r.end('k', false, 1002);
    r.end('k', true, 1003);
    expect(ev).toEqual([['k', true], ['k', false]]);
  });

  it('sem entrega: continua vivo na graça e emite morto quando ela expira', async () => {
    const r = new WaiterRegistry(30);
    const ev: boolean[] = [];
    r.onChange((_k, a) => ev.push(a));
    r.begin('k');
    r.end('k', false);
    expect(ev).toEqual([true]);
    await new Promise(res => setTimeout(res, 150));
    expect(ev).toEqual([true, false]);
  });
});

describe('/api/sessions: label e waiterAlive; SSE waiter-status', () => {
  let server: TestServer;
  beforeEach(async () => { server = new TestServer(); await server.start(); });
  afterEach(async () => { await server.stop(); });
  const post = (p: string, body: any) => fetch(`${server.url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  it('label = basename(cwd); sem cwd = 8 primeiros do id; waiterAlive acompanha o waiter', async () => {
    await post('/api/hooks/post-tool', { session_id: 'abcdef12-aaaa', cwd: '/Users/p/cifra-finance' });
    await post('/api/hooks/post-tool', { session_id: '12345678-bbbb' });
    let list = (await (await fetch(`${server.url}/api/sessions`)).json() as any).sessions;
    expect(list.find((s: any) => s.sessionId === 'abcdef12-aaaa')).toMatchObject({ label: 'cifra-finance', waiterAlive: false });
    expect(list.find((s: any) => s.sessionId === '12345678-bbbb').label).toBe('12345678');

    const waiting = fetch(`${server.url}/api/wait-utterance?session=abcdef12-aaaa&timeout=1`);
    await new Promise(r => setTimeout(r, 100));
    list = (await (await fetch(`${server.url}/api/sessions`)).json() as any).sessions;
    expect(list.find((s: any) => s.sessionId === 'abcdef12-aaaa').waiterAlive).toBe(true);
    expect(server.sseEvents).toContainEqual({ type: 'waiter-status', sessionKey: JSON.stringify(['abcdef12-aaaa', 'main']), alive: true });
    await waiting;
  });

  it('entregar uma fala ao waiter emite alive:false', async () => {
    await post('/api/hooks/post-tool', { session_id: 's1' });
    const waiting = fetch(`${server.url}/api/wait-utterance?session=s1&timeout=5`);
    await new Promise(r => setTimeout(r, 100));
    await post('/api/potential-utterances', { text: 'oi' });
    expect((await waiting).status).toBe(200);
    const ev = server.sseEvents.filter(e => e.type === 'waiter-status').map(e => e.alive);
    expect(ev).toEqual([true, false]);
  });
});
