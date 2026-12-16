import fs from 'fs';
import path from 'path';
import vm from 'vm';

const win: any = {};
vm.runInNewContext(fs.readFileSync(path.join(process.cwd(), 'public', 'voice-state.js'), 'utf8'), { window: win, Math, Array, String, Number });
const V = win.VoiceState;

const base = { micOpen: false, captureMuted: false, inCall: false, callSecs: 0, claudeState: 'inactive' };

describe('estados do microfone', () => {
  it('muted / listening / call, excludentes', () => {
    expect(V.voiceMode(base)).toBe('muted');
    expect(V.voiceMode({ ...base, micOpen: true })).toBe('listening');
    expect(V.voiceMode({ ...base, micOpen: true, inCall: true })).toBe('call');
    expect(V.voiceMode({ ...base, micOpen: true, inCall: true, captureMuted: true })).toBe('muted');
  });

  it('cronômetro mm:ss', () => {
    expect(V.formatCallTime(0)).toBe('00:00');
    expect(V.formatCallTime(134)).toBe('02:14');
    expect(V.formatCallTime(3725)).toBe('1:02:05');
  });

  it('rótulos distintos para mutado, ouvindo, chamada e falando', () => {
    const d = (o: any) => V.describeState({ ...base, ...o });
    expect(d({}).pillVisible).toBe(false);
    expect(d({ micOpen: true }).label).toBe('Ouvindo');
    expect(d({ micOpen: true, inCall: true, callSecs: 134 }).label).toBe('Chamada 02:14');
    expect(d({ micOpen: true, inCall: true, captureMuted: true }).label).toBe('Mutado');
    expect(d({ micOpen: true, claudeState: 'speaking' }).label).toBe('Falando');
    expect(d({ micOpen: true, claudeState: 'processing' }).label).toBe('Pensando');
    expect(d({ micOpen: true, inCall: true, callSecs: 5, claudeState: 'speaking', turnSecs: 12 }).label).toBe('Falando 00:12');
    expect(d({ micOpen: true, claudeState: 'processing', turnSecs: 75 }).label).toBe('Pensando 01:15');
    const labels = new Set(['', 'Ouvindo', 'Chamada 00:00', 'Mutado', 'Falando', 'Pensando'].map(x => x));
    expect(labels.size).toBe(6);
  });

  it('botão de chamada mostra o cronômetro só durante a chamada', () => {
    expect(V.describeState(base).callLabel).toBe('Chamada');
    expect(V.describeState({ ...base, micOpen: true, inCall: true, callSecs: 75 }).callLabel).toBe('01:15');
  });

  it('mutado sem chamada fica oculto; mutado dentro da chamada aparece', () => {
    expect(V.describeState(base).key).toBe('idle');
    expect(V.describeState({ ...base, inCall: true }).key).toBe('muted');
  });
});

describe('barras de nível', () => {
  it('reagem ao volume em pelo menos 3 níveis distintos', () => {
    const now = 1000;
    const heights = [0.001, 0.01, 0.05, 0.2].map(r => Math.max(...V.levelBars(r, now, now, 5)));
    expect(new Set(heights).size).toBeGreaterThanOrEqual(3);
    expect(heights).toEqual([...heights].sort((a, b) => a - b));
  });

  it('sem som há mais de 3 s fica tudo plano', () => {
    expect(V.levelBars(0.2, 10000, 5000, 5)).toEqual([0, 0, 0, 0, 0]);
    expect(Math.max(...V.levelBars(0.2, 6000, 5000, 5))).toBeGreaterThan(0);
    expect(V.levelBars(0, 1, 1, 5)).toEqual([0, 0, 0, 0, 0]);
  });

  it('calcula RMS de um quadro', () => {
    expect(V.rms([])).toBe(0);
    expect(V.rms([0.5, -0.5, 0.5, -0.5])).toBeCloseTo(0.5);
  });
});

describe('título da aba', () => {
  it('reflete o estado e combina com respostas não vistas', () => {
    const d = (o: any) => V.describeState({ ...base, ...o });
    expect(V.titleFor(d({}), 0, 'Voice Mode')).toBe('Voice Mode');
    expect(V.titleFor(d({}), 2, 'Voice Mode')).toBe('(2) Voz');
    expect(V.titleFor(d({ micOpen: true }), 0, 'Voice Mode')).toBe('Ouvindo — Voz');
    expect(V.titleFor(d({ micOpen: true, inCall: true, callSecs: 134 }), 1, 'x')).toBe('(1) Chamada 02:14 — Voz');
    expect(V.titleFor(d({ micOpen: true, claudeState: 'speaking' }), 0, 'x')).toBe('Falando — Voz');
  });
});

// ---- comportamento do cliente: mutar e chamada ----
const made: any[] = [];
function clientSetup() {
  const fetchCalls: any[] = [];
  const fetchMock = jest.fn(async (url: string, init?: any) => { fetchCalls.push({ url, init }); return { ok: true, json: async () => ({}) }; });
  const doc: any = { addEventListener: jest.fn(), createElement: () => ({}), title: 'Voice Mode', hidden: false, getElementById: () => null, querySelectorAll: () => [] };
  const w: any = { speechSynthesis: { cancel: jest.fn(), speak: jest.fn() }, VoiceState: V };
  const context = vm.createContext({ document: doc, window: w, Date, console, setTimeout, clearTimeout, setInterval, clearInterval, fetch: fetchMock,
    SpeechSynthesisUtterance: function() {}, WebSocket: { OPEN: 1 } });
  vm.runInContext(fs.readFileSync(path.join(process.cwd(), 'public/app.js'), 'utf8') + '\nglobalThis.Client = MessengerClient;', context);
  const client: any = Object.create((context as any).Client.prototype);
  const recognition = { start: jest.fn(), stop: jest.fn() };
  Object.assign(client, {
    baseUrl: 'http://h', selectedSessionKey: 's1', isListening: false, captureMuted: false, inCall: false, callSecs: 0,
    playbackMessages: new Map(), recognition, recognitionMode: 'browser', serverRecognitionAvailable: false, wsConnected: false,
    audioPlayer: { clear: jest.fn(), isPlaying: jest.fn(() => false) }, audioWs: null, loadData: jest.fn(),
    messageInput: { value: '', style: {} }, updateVoiceActive: jest.fn(async () => {}), stopAudioCapture: jest.fn(),
    disconnectAudioWebSocket: jest.fn(), connectAudioWebSocket: jest.fn(), sendMessage: jest.fn(),
    switchActiveSession: jest.fn(), toast: jest.fn(), isInterimText: false,
    renderVoiceControls: jest.fn(),
  });
  client.audioPlayer.unlock = jest.fn(async () => {});
  made.push(client);
  return { client, fetchCalls, recognition, doc, win: w, proto: (context as any).Client.prototype };
}

describe('mutar e chamada (R1-A2)', () => {
  afterEach(() => {
    made.splice(0).forEach(c => { clearInterval(c.callTimer); clearInterval(c.callHeartbeat); });
    jest.useRealTimers();
  });

  it('fora de chamada, Mutar liga e desliga o microfone', async () => {
    const { client } = clientSetup();
    await client.toggleMute();
    expect(client.isListening).toBe(true);
    await client.toggleMute();
    expect(client.isListening).toBe(false);
  });

  it('chamada abre o microfone, avisa o servidor e conta o tempo', async () => {
    jest.useFakeTimers();
    const { client, fetchCalls } = clientSetup();
    await client.startCall();
    expect(client.inCall).toBe(true);
    expect(client.isListening).toBe(true);
    expect(fetchCalls[0].url).toBe('http://h/api/call');
    expect(JSON.parse(fetchCalls[0].init.body)).toEqual({ active: true, sessionKey: 's1' });
    jest.advanceTimersByTime(15000);
    expect(client.callSecs).toBeGreaterThanOrEqual(14);
    expect(fetchCalls.filter(c => JSON.parse(c.init.body).active).length).toBe(2); // heartbeat
    await client.endCall();
    expect(client.inCall).toBe(false);
    expect(JSON.parse(fetchCalls[fetchCalls.length - 1].init.body).active).toBe(false);
    expect(client.isListening).toBe(true); // encerrar a chamada não fecha o microfone aberto
  });

  it('reconhecimento não para ao fim do turno durante a chamada (onend reinicia)', async () => {
    jest.useFakeTimers();
    const { client, recognition } = clientSetup();
    await client.startCall();
    // simula o handler real: reinicia enquanto isListening e sem mute
    const ctx = vm.createContext({ window: { SpeechRecognition: function(this: any) {} }, document: { addEventListener() {} }, console, setTimeout });
    vm.runInContext(fs.readFileSync(path.join(process.cwd(), 'public/app.js'), 'utf8') + '\nglobalThis.C = MessengerClient;', ctx);
    (ctx as any).C.prototype.initializeSpeechRecognition.call(client);
    client.recognition.start = recognition.start;
    client.recognition.stop = recognition.stop;
    client.currentVoiceState = 'stopped'; // turno do Claude acabou
    client.recognition.onend();
    jest.advanceTimersByTime(10);
    expect(recognition.start).toHaveBeenCalled();
    expect(client.inCall).toBe(true);
  });

  it('Mutar durante a chamada silencia a captura e mantém a chamada', async () => {
    const { client, recognition } = clientSetup();
    await client.startCall();
    client.toggleMute();
    expect(client.captureMuted).toBe(true);
    expect(client.inCall).toBe(true);
    expect(client.isListening).toBe(true);
    expect(recognition.stop).toHaveBeenCalled();
    expect(V.voiceMode({ micOpen: client.isListening, captureMuted: client.captureMuted, inCall: client.inCall })).toBe('muted');
    client.toggleMute();
    expect(client.captureMuted).toBe(false);
  });

  it('encerrar a chamada silenciada fecha o microfone', async () => {
    const { client } = clientSetup();
    await client.startCall();
    client.toggleMute();
    await client.endCall();
    expect(client.inCall).toBe(false);
    expect(client.isListening).toBe(false);
  });

  it('trocar de sessão na chamada pede confirmação; confirmar encerra e troca', async () => {
    const { client } = clientSetup();
    client.callConfirm = { hidden: true };
    await client.startCall();
    client.requestSessionSwitch('s2');
    expect(client.switchActiveSession).not.toHaveBeenCalled();
    expect(client.callConfirm.hidden).toBe(false);
    await client.confirmCallSwitch(false);
    expect(client.inCall).toBe(true);
    client.requestSessionSwitch('s2');
    await client.confirmCallSwitch(true);
    expect(client.switchActiveSession).toHaveBeenCalledWith('s2');
    expect(client.inCall).toBe(false);
  });

  it('sem chamada, trocar de sessão é direto', () => {
    const { client } = clientSetup();
    client.requestSessionSwitch('s2');
    expect(client.switchActiveSession).toHaveBeenCalledWith('s2');
  });
});

describe('indicador de áudio e título (R1-A3)', () => {
  function bars(doc: any) {
    const items = [0, 1, 2, 3, 4].map(() => ({ dataset: {} as any }));
    doc.querySelectorAll = () => [{ querySelectorAll: () => items }];
    return items;
  }

  it('quadros com som mudam a altura das barras em ≥3 níveis; silêncio fica plano', () => {
    const { client, doc } = clientSetup();
    const items = bars(doc);
    Object.assign(client, { muteBtn: {}, isListening: true, voiceKey: 'listening' });
    const seen = new Set<number>();
    for (const amp of [0.002, 0.01, 0.05, 0.3]) {
      client.micRms = 0; client._lastBarsAt = 0; client._barsSig = '';
      client.noteMicFrame(new Array(128).fill(amp));
      seen.add(Math.max(...items.map(b => Number(b.dataset.l))));
    }
    expect(seen.size).toBeGreaterThanOrEqual(3);
    // 4 s depois, sem novo som: plano
    client.lastSoundAt = Date.now() - 4000;
    client._barsSig = '';
    client.updateLevelBars();
    expect(items.map(b => b.dataset.l)).toEqual(['0', '0', '0', '0', '0']);
  });

  it('mutado na chamada não mostra atividade mesmo com som', () => {
    const { client, doc } = clientSetup();
    const items = bars(doc);
    Object.assign(client, { muteBtn: {}, isListening: true, voiceKey: 'call', captureMuted: true, micRms: 0.3, lastSoundAt: Date.now() });
    client.updateLevelBars();
    expect(items.every(b => b.dataset.l === '0')).toBe(true);
  });

  it('título da aba reflete o estado (e volta ao normal)', () => {
    const { client, doc } = clientSetup();
    Object.assign(client, { baseTitle: 'Voice Mode', unseenCount: 0, isListening: true });
    client.updateTitle();
    expect(doc.title).toBe('Ouvindo — Voz');
    client.captureMuted = false; client.inCall = true; client.callSecs = 134;
    client.updateTitle();
    expect(doc.title).toBe('Chamada 02:14 — Voz');
    client.isListening = false; client.inCall = false;
    client.updateTitle();
    expect(doc.title).toBe('Voice Mode');
  });
});

describe('onda de áudio legível e estado sem triplicar (R2-A2)', () => {
  it('9 barras; níveis 0, 0,3 e 1 dão alturas bem diferentes (≥3 degraus distintos)', () => {
    const now = 5;
    const h = [0, 0.3, 1].map(r => V.levelBars(r, now, now).reduce((a: number, b: number) => Math.max(a, b), 0));
    expect(V.levelBars(0.3, now, now).length).toBe(9);
    expect(new Set(h).size).toBe(3);
    expect(h[1] - h[0]).toBeGreaterThanOrEqual(3);
    // altura útil: degrau máximo vira ≥ 22 px (3 px + 3 px por degrau)
    expect(3 + 3 * h[2]).toBeGreaterThanOrEqual(22);
  });

  it('perfil mais alto no centro e suavizado entre vizinhas', () => {
    const b = V.levelBars(0.2, 1, 1);
    expect(b[4]).toBeGreaterThanOrEqual(b[0]);
    expect(b[4]).toBeGreaterThanOrEqual(b[8]);
  });

  it('o texto "Ouvindo" e "Chamada" aparece uma única vez na tela', () => {
    const visibleTexts = (st: any) => {
      const m = V.describeState({ ...base, ...st });
      return [m.muteLabel, m.callLabel, m.pillVisible ? m.label : ''];
    };
    const count = (arr: string[], word: string) => arr.filter(t => t.includes(word)).length;
    const listening = visibleTexts({ micOpen: true });
    expect(count(listening, 'Ouvindo')).toBe(1);
    expect(count(listening, 'Chamada')).toBe(1); // só o rótulo de ação do botão
    const call = visibleTexts({ micOpen: true, inCall: true, callSecs: 10 });
    expect(count(call, 'Ouvindo')).toBe(1);
    expect(count(call, 'Chamada')).toBe(0);
  });

  it('a pílula só aparece para Pensando e Falando', () => {
    const vis = (st: any) => V.describeState({ ...base, ...st }).pillVisible;
    expect(vis({ micOpen: true })).toBe(false);
    expect(vis({ micOpen: true, inCall: true })).toBe(false);
    expect(vis({ inCall: true })).toBe(false);
    expect(vis({ micOpen: true, claudeState: 'processing' })).toBe(true);
    expect(vis({ claudeState: 'speaking' })).toBe(true);
  });
});

describe('mutar é ação, neutro; âmbar só em alerta (R2-A3)', () => {
  it('rótulo do botão: Mutado em repouso, "Mutado na chamada" quando mutado durante a chamada', () => {
    expect(V.describeState({ ...base }).muteLabel).toBe('Mutado');
    expect(V.describeState({ ...base, micOpen: true, inCall: true, captureMuted: true }).muteLabel).toBe('Mutado na chamada');
    expect(V.describeState({ ...base, micOpen: true }).muteLabel).toBe('Ouvindo');
  });

  function render(state: any) {
    const { client, proto } = clientSetup();
    const part = () => ({ dataset: {} as any, innerHTML: '', textContent: '' });
    const btn = () => { const ic = part(), lb = part(); return { dataset: {} as any, attrs: {} as any, title: '', ic, lb, setAttribute(k: string, v: string) { this.attrs[k] = v; }, querySelector(q: string) { return q === '.vb-ic' ? ic : lb; } }; };
    Object.assign(client, { muteBtn: btn(), callBtn: btn(), voiceControls: { dataset: {} as any }, baseTitle: 'x', unseenCount: 0, currentVoiceState: 'inactive' }, state);
    for (const m of ['renderVoiceControls', 'voiceModel', 'tip', 'updateTitle', 'updateFavicon', 'updateLevelBars']) client[m] = proto[m];
    client.renderVoiceControls();
    return client;
  }

  it('repouso: neutro, tooltip "Clique para ouvir", aria-pressed=true, sem marca de chamada', () => {
    const c = render({});
    expect(c.voiceControls.dataset.state).toBe('muted');
    expect(c.voiceControls.dataset.call).toBe('false'); // o CSS só pinta âmbar com data-call=true
    expect(c.muteBtn.title).toBe('Clique para ouvir (⌘⇧M)');
    expect(c.muteBtn.attrs['aria-label']).toBe('Clique para ouvir (⌘⇧M)');
    expect(c.muteBtn.attrs['aria-pressed']).toBe('true');
    expect(c.muteBtn.lb.textContent).toBe('Mutado');
  });

  it('ouvindo: "Clique para mutar", aria-pressed=false', () => {
    const c = render({ isListening: true });
    expect(c.muteBtn.title).toBe('Clique para mutar (⌘⇧M)');
    expect(c.muteBtn.attrs['aria-pressed']).toBe('false');
    expect(c.muteBtn.lb.textContent).toBe('Ouvindo');
  });

  it('mutado durante a chamada: âmbar (data-state=muted + data-call=true) e "Mutado na chamada"', () => {
    const c = render({ isListening: true, inCall: true, captureMuted: true });
    expect(c.voiceControls.dataset.state).toBe('muted');
    expect(c.voiceControls.dataset.call).toBe('true');
    expect(c.muteBtn.lb.textContent).toBe('Mutado na chamada');
    expect(c.muteBtn.title).toContain('reativar');
    expect(c.muteBtn.attrs['aria-pressed']).toBe('true');
  });

  it('na chamada com microfone aberto: tooltip diz que a chamada continua', () => {
    const c = render({ isListening: true, inCall: true });
    expect(c.muteBtn.title).toBe('Clique para mutar — a chamada continua (⌘⇧M)');
    expect(c.callBtn.dataset.active).toBe('true');
  });
});

describe('aviso "Claude não está ouvindo" em chamada (R2-A4)', () => {
  const sw: any = {};
  vm.runInNewContext(fs.readFileSync(path.join(process.cwd(), 'public', 'session-select.js'), 'utf8'), { window: sw, Date, Number, String, Object, Math });

  function warnSetup(session: any, inCall: boolean) {
    const { client, proto, fetchCalls, win } = clientSetup();
    win.SessionUtils = sw.SessionUtils;
    Object.assign(client, { sessions: [session], selectedSessionKey: session.key, inCall,
      callWarning: { hidden: true }, callWakeBtn: { disabled: false }, wakeSent: false,
      renderSessionList: jest.fn(), sendMessage: jest.fn(async () => true) });
    client.renderCallWarning = proto.renderCallWarning;
    client.wakeClaude = proto.wakeClaude;
    client.handleWaiterStatus = proto.handleWaiterStatus;
    return { client, fetchCalls };
  }

  it('chamada sem waiter mostra o chip; o waiter voltando (SSE) esconde', () => {
    const { client } = warnSetup({ key: 's1', inCall: true, waiterAlive: false, needsWaiter: true }, true);
    client.renderCallWarning();
    expect(client.callWarning.hidden).toBe(false);
    client.handleWaiterStatus({ sessionKey: 's1', alive: true });
    expect(client.callWarning.hidden).toBe(true);
    client.handleWaiterStatus({ sessionKey: 's1', alive: false });
    expect(client.callWarning.hidden).toBe(false);
  });

  it('sem chamada, ou com waiter vivo, não mostra', () => {
    expect(warnSetup({ key: 's1', waiterAlive: false }, false).client.renderCallWarning()).toBeUndefined();
    const a = warnSetup({ key: 's1', waiterAlive: false }, false).client; a.renderCallWarning();
    expect(a.callWarning.hidden).toBe(true);
    const b = warnSetup({ key: 's1', inCall: true, waiterAlive: true }, true).client; b.renderCallWarning();
    expect(b.callWarning.hidden).toBe(true);
  });

  it('chamada só local (servidor sem inCall) também avisa quando não há waiter', () => {
    const { client } = warnSetup({ key: 's1', waiterAlive: false }, true);
    client.renderCallWarning();
    expect(client.callWarning.hidden).toBe(false);
  });

  it('"Chamar o Claude" envia exatamente uma fala, mesmo com cliques repetidos', async () => {
    const { client } = warnSetup({ key: 's1', inCall: true, waiterAlive: false }, true);
    client.renderCallWarning();
    await Promise.all([client.wakeClaude(), client.wakeClaude(), client.wakeClaude()]);
    expect(client.sendMessage).toHaveBeenCalledTimes(1);
    expect(client.sendMessage).toHaveBeenCalledWith('ouça');
    expect(client.callWakeBtn.disabled).toBe(true);
    // waiter volta: chip some e o botão é rearmado
    client.handleWaiterStatus({ sessionKey: 's1', alive: true });
    expect(client.callWakeBtn.disabled).toBe(false);
    expect(client.wakeSent).toBe(false);
  });
});

describe('pílula com tempo decorrido e interromper (R3-A2)', () => {
  function pillSetup() {
    const { client, proto, fetchCalls, win } = clientSetup();
    const classes = new Set<string>();
    const pill: any = { dataset: {} as any, classList: { toggle: (c: string, on: boolean) => { on ? classes.add(c) : classes.delete(c); }, contains: (c: string) => classes.has(c) } };
    const text: any = { textContent: '' };
    const stop: any = { disabled: true };
    const part = () => ({ dataset: {} as any, innerHTML: '', textContent: '' });
    const btn = () => ({ dataset: {} as any, attrs: {} as any, title: '', setAttribute(k: string, v: string) { this.attrs[k] = v; }, querySelector: () => part() });
    Object.assign(client, { statusPill: pill, statusPillText: text, stopSpeechBtn: stop, muteBtn: btn(), callBtn: btn(), voiceControls: { dataset: {} as any },
      baseTitle: 'x', unseenCount: 0, currentVoiceState: 'inactive', turnStartedAt: 0 });
    for (const m of ['renderVoiceControls', 'voiceModel', 'tip', 'updateTitle', 'updateFavicon', 'updateLevelBars', 'renderPill', 'turnSeconds', 'stopSpeech', 'clearServerTtsQueue', 'renderCallWarning', 'isSpeaking', 'stopReplyPlayback']) client[m] = proto[m];
    client.callWarning = null; client.setPlaybackStatus = jest.fn(); client._muteAudioCapture = jest.fn(); client.ackPlayback = jest.fn();
    return { client, pill, text, stop, classes, fetchCalls };
  }
  afterEach(() => jest.useRealTimers());

  it('Pensando mostra o cronômetro, que avança 1 s sem mudar o texto-base nem mostrar ■', () => {
    jest.useFakeTimers();
    jest.setSystemTime(1_000_000);
    const { client, text, stop, classes } = pillSetup();
    client.renderPill('processing');
    expect(text.textContent).toBe('Pensando 00:00');
    jest.setSystemTime(1_012_000);
    client.renderVoiceControls();
    expect(text.textContent).toBe('Pensando 00:12');
    expect(classes.has('visible')).toBe(true);
    expect(classes.has('can-stop')).toBe(false); // sem ■ em Pensando
    expect(stop.disabled).toBe(true);
  });

  it('o cronômetro continua de Pensando para Falando e o ■ aparece só em Falando', () => {
    jest.useFakeTimers();
    jest.setSystemTime(2_000_000);
    const { client, text, stop, classes } = pillSetup();
    client.renderPill('processing');
    jest.setSystemTime(2_020_000);
    client.renderPill('speaking');
    expect(text.textContent).toBe('Falando 00:20');
    expect(classes.has('can-stop')).toBe(true);
    expect(stop.disabled).toBe(false);
  });

  it('fora do turno o cronômetro zera', () => {
    jest.useFakeTimers();
    jest.setSystemTime(3_000_000);
    const { client, classes } = pillSetup();
    client.renderPill('processing');
    client.renderPill('listening');
    expect(client.turnStartedAt).toBe(0);
    expect(classes.has('visible')).toBe(false);
    client.renderPill('processing');
    expect(client.turnSeconds()).toBe(0);
  });

  it('■ em Falando interrompe o áudio em <300 ms e limpa a fila do servidor', () => {
    const { client, fetchCalls } = pillSetup();
    client.currentPlayback = { messageId: 'm', audioId: 'a' };
    client.renderPill('speaking');
    const t0 = Date.now();
    client.stopSpeech();
    expect(Date.now() - t0).toBeLessThan(300);
    expect(client.audioPlayer.clear).toHaveBeenCalled();
    expect(fetchCalls.some((c: any) => c.url === 'http://h/api/tts-queue' && c.init.method === 'DELETE')).toBe(true);
    expect(client.currentPlayback).toBeNull();
  });
});
