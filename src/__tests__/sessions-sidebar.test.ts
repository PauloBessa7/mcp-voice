import fs from 'fs';
import path from 'path';
import vm from 'vm';

const win: any = {};
vm.runInNewContext(fs.readFileSync(path.join(process.cwd(), 'public', 'session-select.js'), 'utf8'), { window: win, Date, Number, String, Object, Math });
const U = win.SessionUtils;
const sh: any = {};
vm.runInNewContext(fs.readFileSync(path.join(process.cwd(), 'public', 'shortcuts.js'), 'utf8'), { window: sh });

describe('barra lateral de sessões', () => {
  it('ponto verde = serverRunning; sem o campo, cai para waiterAlive', () => {
    expect(U.isServerRunning({ serverRunning: true })).toBe(true);
    expect(U.isServerRunning({ serverRunning: false, waiterAlive: true })).toBe(false);
    expect(U.isServerRunning({ waiterAlive: true })).toBe(true);
    expect(U.isServerRunning({})).toBe(false);
    expect(U.isServerRunning(undefined)).toBe(false);
  });

  it('última atividade relativa', () => {
    const now = Date.UTC(2026, 11, 16, 12, 0, 0);
    expect(U.relativeTime(now - 10_000, now)).toBe('agora');
    expect(U.relativeTime(new Date(now - 4 * 60_000).toISOString(), now)).toBe('há 4 min');
    expect(U.relativeTime(now - 2 * 3600_000, now)).toBe('há 2 h');
    expect(U.relativeTime(now - 3 * 86400_000, now)).toBe('há 3 d');
    expect(U.relativeTime(null, now)).toBe('');
    expect(U.relativeTime('lixo', now)).toBe('');
  });

  it('inicial do avatar pelo nome', () => {
    expect(U.sessionInitial('cifra-finance')).toBe('C');
    expect(U.sessionInitial('-voz')).toBe('V');
    expect(U.sessionInitial('')).toBe('?');
  });

  it('agrupa subagentes sob a sessão principal, na ordem recebida', () => {
    const list = [
      { key: 'a', sessionId: 'A' }, { key: 'b', sessionId: 'B' },
      { key: 'a:1', sessionId: 'A', agentId: '1' }, { key: 'a:2', sessionId: 'A', agentId: '2' },
      { key: 'z:1', sessionId: 'Z', agentId: '1' },
    ];
    const g = U.groupSessions(list);
    expect(g.map((x: any) => x.main && x.main.key)).toEqual(['a', 'b', null]);
    expect(g[0].subs.map((s: any) => s.key)).toEqual(['a:1', 'a:2']);
    expect(g[1].subs).toEqual([]);
    expect(g[2].subs.map((s: any) => s.key)).toEqual(['z:1']);
  });

  it('navegação por teclado ↑/↓/Home/End para nas pontas', () => {
    expect(U.nextFocusIndex(3, 0, 'ArrowDown')).toBe(1);
    expect(U.nextFocusIndex(3, 2, 'ArrowDown')).toBe(2);
    expect(U.nextFocusIndex(3, 0, 'ArrowUp')).toBe(0);
    expect(U.nextFocusIndex(3, -1, 'ArrowDown')).toBe(0);
    expect(U.nextFocusIndex(3, 1, 'End')).toBe(2);
    expect(U.nextFocusIndex(3, 1, 'Home')).toBe(0);
    expect(U.nextFocusIndex(0, -1, 'ArrowDown')).toBe(-1);
  });

  it('Cmd+B recolhe/expande a barra', () => {
    expect(sh.Shortcuts.resolveShortcut({ key: 'b', metaKey: true })).toBe('toggle-sidebar');
    expect(sh.Shortcuts.resolveShortcut({ key: 'B', ctrlKey: true })).toBe('toggle-sidebar');
    expect(sh.Shortcuts.resolveShortcut({ key: 'b' })).toBeNull();
  });

  describe('R2-A1: pontos com 3 níveis e avatares', () => {
    it('A (waiter) = alive, B (só servidor) = running, C = idle', () => {
      expect(U.dotState({ waiterAlive: true, serverRunning: true })).toBe('alive');
      expect(U.dotState({ waiterAlive: false, serverRunning: true })).toBe('running');
      expect(U.dotState({ waiterAlive: false, serverRunning: false })).toBe('idle');
      expect(U.dotState({})).toBe('idle');
      expect(U.dotState(undefined)).toBe('idle');
    });

    it('tooltips corretos em cada estado', () => {
      expect(U.DOT_TITLES.alive).toBe('Claude ouvindo nesta sessão');
      expect(U.DOT_TITLES.running).toBe('Ativa, sem waiter — fale para tentar acordar');
      expect(U.DOT_TITLES.idle).toBe('Sessão inativa');
    });

    it('avatar tem 2 letras; duplicatas "nome · 2" ganham o número', () => {
      expect(U.avatarText('cifra-finance')).toBe('CF');
      expect(U.avatarText('voice')).toBe('VO');
      expect(U.avatarText('x')).toBe('X');
      expect(U.avatarText('cifra-finance · 2')).toBe('C2');
    });

    it('2 sessões de mesmo basename têm avatares diferentes no trilho', () => {
      expect(U.avatarText('cifra-finance')).not.toBe(U.avatarText('cifra-finance · 2'));
    });
  });

  describe('R2-A4: chamada sem waiter', () => {
    it('needsWaiter do servidor tem prioridade; sem ele, inCall && !waiterAlive', () => {
      expect(U.needsWaiter({ needsWaiter: true, waiterAlive: true }, false)).toBe(true);
      expect(U.needsWaiter({ needsWaiter: false, inCall: true, waiterAlive: false }, true)).toBe(false);
      expect(U.needsWaiter({ inCall: true, waiterAlive: false }, false)).toBe(true);
      expect(U.needsWaiter({ inCall: true, waiterAlive: true }, false)).toBe(false);
      expect(U.needsWaiter({ waiterAlive: false }, true)).toBe(true); // chamada só local
      expect(U.needsWaiter({ waiterAlive: false }, false)).toBe(false);
      expect(U.needsWaiter(undefined, true)).toBe(false);
    });
  });
});
