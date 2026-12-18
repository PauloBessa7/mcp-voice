import { findClearPredecessor } from '../session-clear.js';
import { parseSayVoices, resolveSayVoice } from '../system-voices.js';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import express from 'express';
import type { AddressInfo } from 'net';
import { WaiterRegistry, mountWaitUtterance } from '../waiters.js';

const key = (sid: string, agent = 'main') => JSON.stringify([sid, agent]);
const s = (sid: string, cwd: string | null, agentId: string | null = null) => ({ key: key(sid, agentId || 'main'), sessionId: sid, agentId, cwd });

describe('#8 findClearPredecessor (/clear troca o session_id)', () => {
  it('devolve a sessão selecionada da mesma pasta', () => {
    const list = [s('velha', '/p/akson'), s('nova', '/p/akson')];
    expect(findClearPredecessor(list, key('velha'), key('nova'), '/p/akson')).toBe(key('velha'));
  });
  it('não toca quando a selecionada é de outra pasta, é a própria nova, "default" ou subagente', () => {
    expect(findClearPredecessor([s('velha', '/outra')], key('velha'), key('nova'), '/p/akson')).toBeNull();
    expect(findClearPredecessor([s('nova', '/p')], key('nova'), key('nova'), '/p')).toBeNull();
    expect(findClearPredecessor([s('default', '/p')], key('default'), key('nova'), '/p')).toBeNull();
    expect(findClearPredecessor([s('velha', '/p', 'ag')], key('velha', 'ag'), key('nova'), '/p')).toBeNull();
  });
  it('sem seleção ou sem cwd, nada a migrar', () => {
    expect(findClearPredecessor([s('velha', '/p')], null, key('nova'), '/p')).toBeNull();
    expect(findClearPredecessor([s('velha', '/p')], key('velha'), key('nova'), undefined)).toBeNull();
  });
});

describe('#3 vozes do sistema', () => {
  const out = [
    'Eddy (Português (Brasil)) pt_BR    # Olá, meu nome é Eddy.',
    'Luciana             pt_BR    # Olá, meu nome é Luciana.',
    'Alex                en_US    # Most people recognize me by my voice.',
    '',
  ].join('\n');
  it('parseSayVoices lê nomes com espaços e parênteses', () => {
    expect(parseSayVoices(out)).toEqual([
      { name: 'Eddy (Português (Brasil))', locale: 'pt_BR' },
      { name: 'Luciana', locale: 'pt_BR' },
      { name: 'Alex', locale: 'en_US' },
    ]);
  });
  it('resolveSayVoice só aceita nomes da lista; "system" e inválidos usam a voz padrão', () => {
    const v = parseSayVoices(out);
    expect(resolveSayVoice('system:Luciana', v)).toBe('Luciana');
    expect(resolveSayVoice('system', v)).toBeNull();
    expect(resolveSayVoice('browser', v)).toBeNull();
    expect(resolveSayVoice('system:-o /etc/passwd', v)).toBeNull();
    expect(resolveSayVoice('system:Inexistente', v)).toBeNull();
  });
});

describe('#6 sessões inativas na barra lateral', () => {
  const win: any = {};
  vm.runInNewContext(fs.readFileSync(path.join(process.cwd(), 'public', 'session-select.js'), 'utf8'), { window: win, Date, Number, String, Object, Math });
  const U = win.SessionUtils;
  it('inativa = sem servidor, não selecionada, fora de chamada', () => {
    expect(U.isInactive({ serverRunning: false })).toBe(true);
    expect(U.isInactive({ serverRunning: true })).toBe(false);
    expect(U.isInactive({ serverRunning: false, isActive: true })).toBe(false);
    expect(U.isInactive({ serverRunning: false, inCall: true })).toBe(false);
  });
  it('partitionGroups: grupo só é inativo se principal e subagentes forem', () => {
    const dead = { serverRunning: false }, live = { serverRunning: true };
    const g = [{ main: dead, subs: [] }, { main: dead, subs: [live] }, { main: live, subs: [] }];
    const p = U.partitionGroups(g);
    expect(p.idle).toHaveLength(1);
    expect(p.live).toHaveLength(2);
  });
  it('avatar com sufixo de session_id', () => {
    expect(U.avatarText('akson · 950f')).toBe('A95');
    expect(U.avatarText('akson · 457e')).not.toBe(U.avatarText('akson · 950f'));
    expect(U.avatarText('cifra-finance · 2')).toBe('C2');
  });
});
describe('#7 cancelar o waiter (410)', () => {
  it('long-poll pendente responde 410 depois de registry.cancel', async () => {
    const registry = new WaiterRegistry();
    const app = express();
    const queue = { utterances: [] as any[], markDelivered: () => {} };
    mountWaitUtterance(app, { registry, getSession: () => ({ queue }), format: () => '', pollMs: 10 });
    const server = await new Promise<import('http').Server>(r => { const sv = app.listen(0, '127.0.0.1', () => r(sv)); });
    try {
      const port = (server.address() as AddressInfo).port;
      const pending = fetch(`http://127.0.0.1:${port}/api/wait-utterance?session=sess1&timeout=5`);
      await new Promise(r => setTimeout(r, 100));
      expect(registry.isAlive(key('sess1'))).toBe(true);
      registry.cancel(key('sess1'));
      const res = await pending;
      expect(res.status).toBe(410);
      expect(registry.isAlive(key('sess1'))).toBe(false);
    } finally {
      server.close();
    }
  });
});

