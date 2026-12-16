import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { TestServer } from '../test-utils/test-server.js';

const win: any = {};
vm.runInNewContext(fs.readFileSync(path.join(process.cwd(), 'public', 'session-select.js'), 'utf8'), { window: win });
const resolve: (sel: string | null, sessions: any[], active: string | null) => string | null = win.resolveSelectedSession;

const K = (id: string, agent = 'main') => JSON.stringify([id, agent]);
const S = (id: string, extra: any = {}) => ({ key: K(id), sessionId: id, agentId: null, lastActivity: '2026-01-01T00:00:00Z', ...extra });

describe('resolveSelectedSession (página)', () => {
  it('sem seleção usa a ativa do servidor', () => {
    expect(resolve(null, [S('a')], K('a'))).toBe(K('a'));
  });
  it('sai do placeholder "default" quando há sessão real ativa', () => {
    expect(resolve(K('default'), [S('default'), S('real')], K('real'))).toBe(K('real'));
  });
  it('sai do placeholder para a principal real mais recente se a ativa ainda é default', () => {
    const sessions = [S('default'), S('old', { lastActivity: '2026-01-01T00:00:00Z' }), S('new', { lastActivity: '2026-02-01T00:00:00Z' })];
    expect(resolve(K('default'), sessions, K('default'))).toBe(K('new'));
  });
  it('continua no default se só existe default', () => {
    expect(resolve(K('default'), [S('default')], K('default'))).toBe(K('default'));
  });
  it('migra quando a sessão selecionada sumiu', () => {
    expect(resolve(K('gone'), [S('real')], K('real'))).toBe(K('real'));
  });
  it('não sobrescreve escolha deliberada de outra sessão real', () => {
    expect(resolve(K('b'), [S('a'), S('b')], K('a'))).toBe(K('b'));
  });
  it('ignora sub-agentes como destino de fallback', () => {
    const sub = { key: K('x', 'ag'), sessionId: 'x', agentId: 'ag', lastActivity: '2027-01-01T00:00:00Z' };
    expect(resolve(K('default'), [S('default'), sub], K('default'))).toBe(K('default'));
  });
});

describe('migração da fila "default" no registro da sessão real', () => {
  let server: TestServer;
  const post = (p: string, body: any) => fetch(`${server.url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  beforeEach(async () => { server = new TestServer(); await server.start(); });
  afterEach(async () => { await server.stop(); });

  it('move falas pendentes do default para a sessão real ao registrar', async () => {
    await post('/api/potential-utterances', { text: 'falei antes do Claude' });
    await post('/api/hooks/post-tool', { session_id: 'real' });
    const real = server.sessions.get(K('real'))!;
    expect(real.queue.utterances.map(u => u.text)).toEqual(['falei antes do Claude']);
    expect(server.sessions.get(K('default'))!.queue.utterances).toHaveLength(0);
  });

  it('move mesmo que a seleção já seja o default (página escolheu o placeholder)', async () => {
    await post('/api/potential-utterances', { text: 'oi' });
    server.selectedSessionKey = K('default');
    await post('/api/hooks/stop', { session_id: 'real' });
    expect(server.sessions.get(K('real'))!.queue.utterances).toHaveLength(1);
    expect(server.selectedSessionKey).toBe(K('real'));
  });

  it('não move para uma segunda sessão real', async () => {
    await post('/api/hooks/post-tool', { session_id: 'real' });
    await post('/api/potential-utterances', { text: 'para a primeira' });
    await post('/api/hooks/post-tool', { session_id: 'outra' });
    expect(server.sessions.get(K('outra'))!.queue.utterances).toHaveLength(0);
    expect(server.sessions.get(K('real'))!.queue.utterances).toHaveLength(1);
  });
});
