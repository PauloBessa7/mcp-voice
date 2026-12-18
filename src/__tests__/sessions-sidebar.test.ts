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

describe('R3-A3: prévia, hora relativa, filtro e servidor', () => {
  const now = Date.UTC(2026, 11, 16, 12, 0, 0);

  it('hora relativa curta e prévia com prefixo "Você:"', () => {
    expect(U.shortTime(now - 5_000, now)).toBe('agora');
    expect(U.shortTime(now - 5 * 60_000, now)).toBe('5 min');
    expect(U.shortTime(now - 2 * 3600_000, now)).toBe('2 h');
    expect(U.previewLine({ lastMessagePreview: 'oi  tudo\nbem', lastMessageRole: 'user' })).toBe('Você: oi tudo bem');
    expect(U.previewLine({ lastMessagePreview: 'feito', lastMessageRole: 'assistant' })).toBe('feito');
    expect(U.previewLine({ lastMessagePreview: null })).toBe('');
  });

  it('filtra por nome ou prévia, sem acento e sem maiúscula', () => {
    const list = Array.from({ length: 8 }, (_, i) => ({ key: 'k' + i, label: 'proj-' + i, lastMessagePreview: i === 5 ? 'Revisão do relatório' : 'x' }));
    expect(U.filterSessions(list, 'PROJ-3').map((x: any) => x.key)).toEqual(['k3']);
    expect(U.filterSessions(list, 'revisao').map((x: any) => x.key)).toEqual(['k5']);
    expect(U.filterSessions(list, '  ').length).toBe(8);
    expect(U.filterSessions(list, 'nada')).toEqual([]);
    expect(U.FILTER_MIN_SESSIONS).toBe(7);
  });

  it('rodapé do servidor: porta real da página + uptime, tooltip completo', () => {
    const h = { ok: true, version: '1.2.3', pid: 42, port: 5111, httpsPort: 5112, startedAt: new Date(now - 3 * 3600_000).toISOString(), uptimeSec: 10800 };
    const i = U.serverInfo(h, '5111', now);
    expect(i.text).toBe('Servidor :5111 · há 3 h');
    expect(i.title).toBe('Porta HTTP 5111 · HTTPS 5112 · versão 1.2.3 · PID 42');
    expect(U.serverInfo(h, '5122', now).text).toContain(':5122');   // usa location.port, não o health
    expect(U.serverInfo(null, '5122', now).text).toBe('Servidor :5122');
  });

  // renderiza a lista de verdade, com o app.js real e um DOM mínimo
  function renderWith(sessions: any[], filter = '') {
    const doc: any = { addEventListener: jest.fn(), createElement: () => ({}), getElementById: () => null, activeElement: null };
    const w: any = { SessionUtils: U, Icons: { icon: () => '' } };
    const context = vm.createContext({ document: doc, window: w, Date, console, setTimeout, clearTimeout, setInterval, clearInterval, fetch: jest.fn() });
    vm.runInContext(fs.readFileSync(path.join(process.cwd(), 'public/app.js'), 'utf8') + '\nglobalThis.Client = MessengerClient;', context);
    const c: any = Object.create((context as any).Client.prototype);
    const list: any = { innerHTML: '', contains: () => false, querySelectorAll: () => [] };
    Object.assign(c, { sessionList: list, sessions, selectedSessionKey: sessions[0].key, unreadCounts: {}, expandedGroups: new Set(), sessionFilterText: filter,
      sessionFilterWrap: { hidden: true }, renderHeaderSession: jest.fn(), sessionDisplayLabel: (x: any) => x.label, escapeHtml: (t: string) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
      syncSidebarToggle: jest.fn(), renderCallWarning: jest.fn() });
    c.renderSessionList();
    return c;
  }
  const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ key: 's' + i, sessionId: 's' + i, label: 'proj-' + i, waiterAlive: i === 0, serverRunning: true, lastActivity: new Date().toISOString(),
    lastMessagePreview: i === 1 ? 'Você consegue ' + 'muito '.repeat(40) + 'longo' : 'ok ' + i, lastMessageRole: i === 1 ? 'user' : 'assistant', lastMessageAt: new Date(Date.now() - 5 * 60_000).toISOString() }));

  it('sessões inativas ficam numa seção recolhida "Inativas"; o filtro e o clique a abrem', () => {
    const base = mk(3).map((x: any, i: number) => ({ ...x, serverRunning: i === 0 }));
    const closed = renderWith(base);
    expect((closed.sessionList.innerHTML.match(/role="listitem"/g) || []).length).toBe(1);
    expect(closed.sessionList.innerHTML).toContain('Inativas (2)');
    const open = renderWith(base, 'proj-2');
    expect(open.sessionList.innerHTML).toContain('proj-2'); // filtro abre a seção
    expect(open.sessionList.innerHTML).toContain('session-group idle');
  });

  it('mostra prévia, hora relativa e tooltip; prévia longa fica na mesma linha (truncada por CSS)', () => {
    const c = renderWith(mk(3));
    const html = c.sessionList.innerHTML;
    expect(html).toContain('<span class="session-time">5 min</span>');
    expect(html).toContain('Você: Você consegue');
    expect(html).toMatch(/title="proj-1 — [^"]*\nVocê: /);          // prévia no tooltip (trilho recolhido)
    expect(html.match(/class="session-sub"/g)!.length).toBe(3);        // 1 linha de prévia por sessão
    const css = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
    expect(css).toMatch(/\.session-item \{[^}]*height: 48px/);        // altura fixa
    expect(css).toMatch(/\.session-sub \{[^}]*white-space: nowrap[^}]*text-overflow: ellipsis/);
    expect(css).not.toMatch(/collapsed \.session-item \{[^}]*height/); // igual expandida/recolhida
  });

  it('filtro só aparece com 7+ sessões e filtra por nome/prévia', () => {
    expect(renderWith(mk(6)).sessionFilterWrap.hidden).toBe(true);
    const c = renderWith(mk(8));
    expect(c.sessionFilterWrap.hidden).toBe(false);
    expect((c.sessionList.innerHTML.match(/role="listitem"/g) || []).length).toBe(8);
    const f = renderWith(mk(8), 'proj-6');
    expect((f.sessionList.innerHTML.match(/role="listitem"/g) || []).length).toBe(1);
    const p = renderWith(mk(8), 'ok 4');
    expect(p.sessionList.innerHTML).toContain('proj-4');
  });

  it('⌘K foca o filtro com a barra aberta e fora do campo de mensagem; senão foca a mensagem', () => {
    const c = renderWith(mk(8));
    const mkSb = (collapsed: boolean) => ({ classList: { contains: (k: string) => k === 'collapsed' && collapsed } });
    Object.assign(c, { narrowMq: { matches: false }, sessionFilterWrap: { hidden: false }, sessionFilterInput: { focus: jest.fn() }, messageInput: { focus: jest.fn() } });
    const run = c.runShortcut;
    c.sessionSidebar = mkSb(false);
    run.call(c, 'focus-input');
    expect(c.sessionFilterInput.focus).toHaveBeenCalledTimes(1);
    c.sessionSidebar = mkSb(true);
    run.call(c, 'focus-input');
    expect(c.messageInput.focus).toHaveBeenCalledTimes(1);
  });
});
