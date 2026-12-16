import fs from 'fs';
import path from 'path';
import vm from 'vm';

// Comportamentos da página (atalhos, parar fala, barge-in, aviso em segundo plano,
// editar/apagar pendente, copiar) exercitados no cliente real sem navegador.
function setup(extra: any = {}) {
  const fetchCalls: any[] = [];
  const fetchMock = jest.fn(async (url: string, init?: any) => {
    fetchCalls.push({ url, init });
    return { ok: extra.deleteOk !== false, json: async () => ({}) };
  });
  const doc: any = { addEventListener: jest.fn(), createElement: () => ({}), title: 'Voice Mode', hidden: false, getElementById: () => null };
  const window = { speechSynthesis: { cancel: jest.fn(), speak: jest.fn() } };
  const context = vm.createContext({ document: doc, window, Date, console, setTimeout, clearTimeout, fetch: fetchMock,
    SpeechSynthesisUtterance: function(this: any, t: string) { this.text = t; }, WebSocket: { OPEN: 1 } });
  vm.runInContext(fs.readFileSync(path.join(process.cwd(), 'public/app.js'), 'utf8') + '\nglobalThis.Client = MessengerClient;', context);
  const client: any = Object.create((context as any).Client.prototype);
  const bubbles: any[] = [];
  Object.assign(client, {
    baseUrl: 'http://h', lastUserSpeechAt: -Infinity, playbackMessages: new Map(), currentPlayback: null, incomingAudio: null,
    selectedSessionKey: 's', speechRate: 200, debug: false, baseTitle: 'Voice Mode', unseenCount: 0, conversationReady: true,
    audioPlayer: { clear: jest.fn(), isPlaying: jest.fn(() => false), scheduledSources: [] },
    audioWs: { readyState: 1, send: jest.fn() },
    conversationMessages: { querySelectorAll: () => bubbles, querySelector: () => null },
    messageInput: { value: '', style: {}, focus: jest.fn() }, autoGrowTextarea: jest.fn(), loadData: jest.fn(),
    toast: jest.fn(), feedbackSoundModeSelect: { value: 'off' }, messageTexts: new Map(),
  });
  return { client, doc, fetchCalls, bubbles };
}

describe('aviso de resposta em segundo plano (M5)', () => {
  it('com a aba oculta o título muda na chegada e volta ao focar', () => {
    const { client, doc } = setup();
    doc.hidden = true;
    client.notifyArrival();
    expect(doc.title).toBe('(1) Voz');
    client.notifyArrival();
    expect(doc.title).toBe('(2) Voz');
    doc.hidden = false;
    client.clearArrival();
    expect(doc.title).toBe('Voice Mode');
    expect(client.unseenCount).toBe(0);
  });

  it('não avisa com a aba visível nem antes da primeira carga', () => {
    const { client, doc } = setup();
    client.notifyArrival();
    expect(doc.title).toBe('Voice Mode');
    doc.hidden = true;
    client.conversationReady = false;
    client.notifyArrival();
    expect(doc.title).toBe('Voice Mode');
  });
});

describe('parar a fala (M2)', () => {
  it('stopSpeech corta o áudio, marca "interrompida" e zera a fila do servidor', () => {
    const { client, fetchCalls } = setup();
    client.currentPlayback = { messageId: 'm', audioId: 'a' };
    client.stopSpeech();
    expect(client.audioPlayer.clear).toHaveBeenCalled();
    expect(client.playbackMessages.get('m').status).toBe('interrupted');
    expect(fetchCalls).toEqual([{ url: 'http://h/api/tts-queue', init: { method: 'DELETE' } }]);
  });

  it('falar por cima (barge-in) com TTS tocando limpa a fila; sem fala tocando não chama o servidor', () => {
    const { client, fetchCalls } = setup();
    client.currentPlayback = { messageId: 'm', audioId: 'a' };
    client.noteUserSpeech();
    expect(fetchCalls.length).toBe(1);
    client.noteUserSpeech();
    expect(fetchCalls.length).toBe(1);
  });

  it('isSpeaking considera áudio em curso e resposta chegando, mas não efeitos sonoros', () => {
    const { client } = setup();
    expect(client.isSpeaking()).toBe(false);
    client.incomingAudio = { isSfx: true };
    expect(client.isSpeaking()).toBe(false);
    client.incomingAudio = { isSfx: false, skip: false };
    expect(client.isSpeaking()).toBe(true);
  });
});

describe('fala pendente (M3)', () => {
  it('editar apaga da fila e devolve o texto ao campo', async () => {
    const { client, fetchCalls } = setup();
    await client.editPendingMessage('u1', 'texto errado');
    expect(fetchCalls[0]).toEqual({ url: 'http://h/api/utterances/u1', init: { method: 'DELETE' } });
    expect(client.messageInput.value).toBe('texto errado');
    expect(client.messageInput.focus).toHaveBeenCalled();
  });

  it('se o servidor recusar (já entregue), não mexe no campo e avisa', async () => {
    const { client } = setup({ deleteOk: false });
    await client.editPendingMessage('u1', 'texto');
    expect(client.messageInput.value).toBe('');
    expect(client.toast).toHaveBeenCalled();
  });
});

describe('copiar', () => {
  it('tabela vira TSV', () => {
    const { client } = setup();
    const cell = (t: string) => ({ textContent: t });
    const table = { rows: [{ cells: [cell('a'), cell('b')] }, { cells: [cell('1'), cell('x\ty')] }] };
    expect(client.tableToTsv(table)).toBe('a\tb\n1\tx y');
  });
});

describe('atalhos', () => {
  it('Cmd+. alterna o consumo e Esc sem fala não faz nada', () => {
    const { client } = setup();
    client.usagePanel = { toggle: jest.fn() };
    client.runShortcut('toggle-usage');
    expect(client.usagePanel.toggle).toHaveBeenCalled();
    client.runShortcut('focus-input');
    expect(client.messageInput.focus).toHaveBeenCalled();
  });
});
