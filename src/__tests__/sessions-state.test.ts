import { uniqueLabels, buildSessionList, SessionsNotifier } from '../session-view.js';
import { WaiterRegistry } from '../waiters.js';
import { TestServer } from '../test-utils/test-server.js';

const mk = (key: string, cwd: string | null, extra: any = {}) => ({
  key, sessionId: key, agentId: null, agentType: null, lastActivity: new Date(0), cwd,
  queue: { utterances: [], messages: [] }, ...extra,
});

describe('uniqueLabels', () => {
  it('dois cwds com o mesmo basename → sufixo "· 2"', () => {
    const l = uniqueLabels([mk('a', '/x/app'), mk('b', '/y/app'), mk('d', '/z/outro')]);
    expect(l.get('a')).toBe('app');
    expect(l.get('b')).toBe('app · 2');
    expect(l.get('d')).toBe('outro');
  });
  it('várias sessões na mesma pasta → 4 primeiros caracteres do session_id', () => {
    const l = uniqueLabels([
      mk('950f1234', '/x/akson', { sessionId: '950f1234' }),
      mk('457eabcd', '/x/akson', { sessionId: '457eabcd' }),
      mk('sub', '/x/akson', { sessionId: '950f1234', agentId: 'ag' }),
      mk('solo', '/x/outro', { sessionId: 'solo' }),
    ]);
    expect(l.get('950f1234')).toBe('akson · 950f');
    expect(l.get('457eabcd')).toBe('akson · 457e');
    expect(l.get('sub')).toBe('akson · 950f'); // subagente herda o rótulo da sessão principal
    expect(l.get('solo')).toBe('outro');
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

import { lastMessagePreview } from '../session-view.js';

describe('lastMessagePreview', () => {
  const msg = (role: 'user' | 'assistant', text: string, extra: any = {}, t = 1) => ({ role, text, timestamp: new Date(t), ...extra });

  it('texto plano ≤100: sem negrito, tabela nem código', () => {
    const md = 'Veja **isto** agora.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nx()\n```\n\n' + 'palavra '.repeat(30);
    const p = lastMessagePreview([msg('assistant', md)])!;
    expect(p.preview).not.toMatch(/\*|\||`/);
    expect(p.preview.startsWith('Veja isto agora.')).toBe(true);
    expect(p.preview.length).toBeLessThanOrEqual(100);
    expect(p.preview.endsWith('…')).toBe(true);
    expect(p.role).toBe('assistant');
  });
  it('usa spokenText quando existe; só anexo → [anexo]; só tabela → marcador', () => {
    expect(lastMessagePreview([msg('assistant', '# Longo\n\ntexto', { spokenText: 'falado' })])!.preview).toBe('falado');
    expect(lastMessagePreview([msg('user', '', { attachments: [{}] })])!.preview).toBe('[anexo]');
    expect(lastMessagePreview([msg('assistant', '| a | b |\n|---|---|\n| 1 | 2 |', { spokenText: '' })])!.preview).toBe('[conteúdo formatado]');
  });
  it('pega a mais recente; sem mensagens → null', () => {
    const p = lastMessagePreview([msg('user', 'nova', {}, 9), msg('assistant', 'velha', {}, 2)])!;
    expect(p).toMatchObject({ preview: 'nova', role: 'user', at: new Date(9).toISOString() });
    expect(lastMessagePreview([])).toBeNull();
  });
});

describe('prévia em /api/sessions e sessions-changed (debounce)', () => {
  let server: TestServer;
  beforeEach(async () => { server = new TestServer(); await server.start(); });
  afterEach(async () => { await server.stop(); });
  const post = (p: string, body: any) => fetch(`${server.url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const changed = () => server.sseEvents.filter(e => e.type === 'sessions-changed').length;

  it('sessão sem mensagens → campos null; mensagem nova aparece e a rajada gera 1 só evento', async () => {
    await post('/api/hooks/post-tool', { session_id: 's1' });
    let s = (await (await fetch(`${server.url}/api/sessions`)).json() as any).sessions[0];
    expect(s).toMatchObject({ lastMessagePreview: null, lastMessageRole: null, lastMessageAt: null });
    const n0 = changed();
    for (const t of ['um', 'dois', 'três']) await post('/api/potential-utterances', { text: t });
    await new Promise(r => setTimeout(r, 250));
    expect(changed()).toBe(n0 + 1);
    s = (await (await fetch(`${server.url}/api/sessions`)).json() as any).sessions[0];
    expect(s).toMatchObject({ lastMessagePreview: expect.stringMatching(/um|dois|três/), lastMessageRole: 'user' });
    expect(typeof s.lastMessageAt).toBe('string');
  });
});
