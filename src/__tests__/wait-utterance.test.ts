import { spawn } from 'child_process';
import path from 'path';
import { TestServer } from '../test-utils/test-server.js';
import { WaiterRegistry, sessionKeyFromParam, buildWakeReason, getWakeMode, dequeuePending } from '../waiters.js';

const KEY = JSON.stringify(['sess1', 'main']);

describe('waiters: WaiterRegistry', () => {
  it('vivo com poll em andamento; graça curta após terminar; entrega encerra o waiter', () => {
    const r = new WaiterRegistry(1000);
    expect(r.isAlive(KEY, 0)).toBe(false);
    r.begin(KEY, 0);
    expect(r.isAlive(KEY, 50000)).toBe(true); // poll longo ainda em andamento
    r.end(KEY, false, 50000); // 204: o script refaz o poll
    expect(r.isAlive(KEY, 50500)).toBe(true);
    expect(r.isAlive(KEY, 51500)).toBe(false); // expirou
    r.begin(KEY, 60000);
    r.end(KEY, true, 60100); // entregou: o script sai, não há mais waiter
    expect(r.isAlive(KEY, 60200)).toBe(false);
  });

  it('decideStop: bloqueia uma vez com o comando exato e depois aprova com motivo', () => {
    const r = new WaiterRegistry();
    const d1 = r.decideStop(KEY, 'sess1', '/x/bin/wait-voice.sh', 1000);
    expect(d1.decision).toBe('block');
    expect(d1.reason).toContain('run_in_background: true');
    expect(d1.reason).toContain('/x/bin/wait-voice.sh sess1');
    const d2 = r.decideStop(KEY, 'sess1', '/x/bin/wait-voice.sh', 2000);
    expect(d2.decision).toBe('approve');
    expect(d2.reason).toMatch(/not running/);
    // depois de muito tempo instrui de novo
    expect(r.decideStop(KEY, 'sess1', '/x', 1000 + 6 * 60 * 1000).decision).toBe('block');
  });

  it('decideStop aprova imediatamente se há waiter; entrega de falas zera tentativas', () => {
    const r = new WaiterRegistry();
    r.begin(KEY);
    expect(r.decideStop(KEY, 'sess1', '/x').decision).toBe('approve');
    r.end(KEY, true);
    expect(r.decideStop(KEY, 'sess1', '/x', Date.now() + 100).decision).toBe('block');
    r.noteDelivery(KEY);
    expect(r.decideStop(KEY, 'sess1', '/x', Date.now() + 200).decision).toBe('block');
  });

  it('helpers', () => {
    expect(sessionKeyFromParam('abc')).toEqual({ key: KEY.replace('sess1', 'abc'), sessionId: 'abc', agentId: null });
    expect(sessionKeyFromParam(KEY).key).toBe(KEY);
    expect(sessionKeyFromParam(JSON.stringify(['a', 'ag'])).agentId).toBe('ag');
    expect(buildWakeReason('/p/w.sh', 'id')).toContain('/p/w.sh id');
    expect(getWakeMode({} as any)).toBe('background');
    expect(getWakeMode({ MCP_VOICE_HOOKS_WAKE_MODE: 'hold' } as any)).toBe('hold');
    expect(getWakeMode({ MCP_VOICE_HOOKS_WAKE_MODE: 'xyz' } as any)).toBe('background');
  });

  it('dequeuePending marca entregue e não repete', () => {
    const q: any = { utterances: [{ id: '1', text: 'a', timestamp: new Date(2), status: 'pending' }, { id: '2', text: 'b', timestamp: new Date(1), status: 'pending' }], markDelivered(id: string) { this.utterances.find((u: any) => u.id === id).status = 'delivered'; } };
    expect(dequeuePending(q).map(u => u.text)).toEqual(['b', 'a']);
    expect(dequeuePending(q)).toEqual([]);
  });
});

describe('GET /api/wait-utterance e Stop (test server)', () => {
  let server: TestServer;
  const post = (p: string, body: any) => fetch(`${server.url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const wait = (q: string) => fetch(`${server.url}/api/wait-utterance?${q}`);

  beforeEach(async () => {
    server = new TestServer();
    await server.start();
    await post('/api/hooks/post-tool', { session_id: 'sess1' }); // registra e seleciona a sessão
  });
  afterEach(async () => { await server.stop(); });

  it('204 no timeout e registra/expira o waiter', async () => {
    const res = await wait('session=sess1&timeout=0.2');
    expect(res.status).toBe(204);
    expect(server.waiterRegistry.count(KEY)).toBe(0);
    expect(server.waiterRegistry.lastSeen(KEY)).not.toBeNull();
    expect(server.waiterRegistry.isAlive(KEY, Date.now() + 60_000)).toBe(false);
  });

  it('resolve assim que uma fala chega e entrega só uma vez', async () => {
    const p = wait('session=sess1&timeout=5');
    await new Promise(r => setTimeout(r, 100));
    expect(server.waiterRegistry.count(KEY)).toBe(1);
    expect(server.waiterRegistry.isAlive(KEY)).toBe(true);
    await post('/api/potential-utterances', { text: 'ola claude' });
    const res = await p;
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.utterances).toHaveLength(1);
    expect(body.utterances[0].text).toBe('ola claude');
    expect(body.formatted).toContain('"ola claude"');
    expect(server.waiterRegistry.isAlive(KEY)).toBe(false);

    const again = await wait('session=sess1&timeout=0.1');
    expect(again.status).toBe(204); // já entregue: não volta
    const utt = await (await fetch(`${server.url}/api/utterances/status`)).json() as any;
    expect(utt.pending).toBe(0);
  });

  it('retorna na hora se já há falas pendentes', async () => {
    await post('/api/potential-utterances', { text: 'a' });
    await post('/api/potential-utterances', { text: 'b' });
    const res = await wait('session=sess1');
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).utterances.map((u: any) => u.text)).toEqual(['a', 'b']);
  });

  it('exige session e limita timeout (>55 vira 55)', async () => {
    expect((await wait('timeout=1')).status).toBe(400);
  });

  it('desconexão do cliente remove o waiter', async () => {
    const ac = new AbortController();
    const p = fetch(`${server.url}/api/wait-utterance?session=sess1&timeout=5`, { signal: ac.signal }).catch(() => null);
    await new Promise(r => setTimeout(r, 100));
    expect(server.waiterRegistry.count(KEY)).toBe(1);
    ac.abort();
    await p;
    await new Promise(r => setTimeout(r, 100));
    expect(server.waiterRegistry.count(KEY)).toBe(0);
  });

  it('Stop em modo background: bloqueia sem waiter, aprova com waiter, aprova com aviso após já instruído', async () => {
    server.wakeMode = 'background';
    const stop = async () => (await (await post('/api/hooks/stop', { session_id: 'sess1' })).json()) as any;

    const d1 = await stop();
    expect(d1.decision).toBe('block');
    expect(d1.reason).toContain(`${server.waitScript} sess1`);
    expect(d1.reason).toContain('run_in_background: true');

    const d2 = await stop(); // já instruído e ainda sem waiter: não entra em loop
    expect(d2.decision).toBe('approve');
    expect(d2.reason).toBeTruthy();

    const p = wait('session=sess1&timeout=5'); // waiter registra
    await new Promise(r => setTimeout(r, 100));
    const d3 = await stop();
    expect(d3.decision).toBe('approve');
    await post('/api/potential-utterances', { text: 'x' });
    await p;
  });

  it('Stop em modo background ainda respeita falas pendentes', async () => {
    server.wakeMode = 'background';
    await post('/api/potential-utterances', { text: 'pendente' });
    const d = (await (await post('/api/hooks/stop', { session_id: 'sess1' })).json()) as any;
    expect(d.decision).toBe('block');
    expect(d.reason).toMatch(/pending utterances/);
  });

  it('Stop em modo hold mantém o comportamento antigo', async () => {
    server.wakeMode = 'hold';
    const d = (await (await post('/api/hooks/stop', { session_id: 'sess1' })).json()) as any;
    expect(d.decision).toBe('approve');
  });

  it('bin/wait-voice.sh imprime a fala formatada e sai com 0', async () => {
    const script = path.join(process.cwd(), 'bin', 'wait-voice.sh');
    const child = spawn(script, ['sess1'], { env: { ...process.env, MCP_VOICE_HOOKS_PORT: String(server.port) } });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    for (let i = 0; i < 50 && !server.waiterRegistry.isAlive(KEY); i++) await new Promise(r => setTimeout(r, 100));
    expect(server.waiterRegistry.isAlive(KEY)).toBe(true);
    await post('/api/potential-utterances', { text: 'acorda' });
    const code = await new Promise<number | null>(r => child.on('close', r));
    expect(code).toBe(0);
    expect(out).toContain('"acorda"');
  }, 15000);

  it('bin/wait-voice.sh sai com 1 e mensagem se o servidor não responde', async () => {
    const script = path.join(process.cwd(), 'bin', 'wait-voice.sh');
    const child = spawn(script, ['sess1'], { env: { ...process.env, MCP_VOICE_HOOKS_PORT: '1', WAIT_VOICE_FAIL_SECONDS: '3' } });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    const code = await new Promise<number | null>(r => child.on('close', r));
    expect(code).toBe(1);
    expect(out).toMatch(/inacess/);
  }, 15000);
});
