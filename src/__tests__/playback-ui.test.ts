import fs from 'fs';
import path from 'path';
import vm from 'vm';

// Exercita o cliente real sem dispositivo de áudio/microfone.
class Element {
  className = '';
  textContent = '';
  children: Element[] = [];
  parent?: Element;
  dataset: any = {};
  attributes: Record<string, string> = {};
  onclick?: () => void;
  appendChild(child: Element) { child.parent = this; this.children.push(child); return child; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(x => x !== this); }
  setAttribute(key: string, value: string) { this.attributes[key] = value; }
  querySelector(selector: string): Element | null {
    return this.children.find(c => c.className === selector.slice(1)) || this.children.map(c => c.querySelector(selector)).find(Boolean) || null;
  }
}

function setup() {
  const document = { addEventListener: jest.fn(), createElement: () => new Element() };
  const window = { speechSynthesis: { cancel: jest.fn(), speak: jest.fn() } };
  const context = vm.createContext({ document, window, Date, console, setTimeout, clearTimeout,
    SpeechSynthesisUtterance: function(this: any, text: string) { this.text = text; }, WebSocket: { OPEN: 1 } });
  vm.runInContext(fs.readFileSync(path.join(process.cwd(), 'public/app.js'), 'utf8') + '\nglobalThis.Client = MessengerClient;', context);
  const client = Object.create((context as any).Client.prototype);
  const bubbles: Element[] = [];
  Object.assign(client, {
    lastUserSpeechAt: -Infinity, playbackMessages: new Map(), currentPlayback: null, incomingAudio: null,
    selectedSessionKey: 'session', speechRate: 200, debug: false,
    audioPlayer: { clear: jest.fn(), prepareForPlayback: jest.fn(), finishPlayback: jest.fn(), isPlaying: jest.fn(() => false), scheduledSources: [] },
    audioWs: { readyState: 1, send: jest.fn() },
    conversationMessages: { querySelectorAll: () => bubbles },
    messageInput: { value: '', style: {} }, autoGrowTextarea: jest.fn(), loadData: jest.fn(),
    updateConversation: jest.fn(),
  });
  function bubble(id: string) {
    const b = new Element(); b.dataset.messageId = id;
    const text = new Element(); text.className = 'message-text'; text.textContent = 'Olá';
    const meta = new Element(); meta.className = 'message-meta';
    b.appendChild(text); b.appendChild(meta); bubbles.push(b);
    return b;
  }
  return { client, window, bubble };
}

describe('leitura e interrupção no navegador', () => {
  afterEach(() => jest.useRealTimers());

  it('adia SSE durante fala recente, mostra não lida/▶ e ignora PCM sem atrasar ACK', () => {
    const { client, bubble } = setup();
    const b = bubble('m');
    client.noteUserSpeech();
    client.receiveSpokenMessage({ messageId: 'm', text: 'Olá', sessionKey: 'session' });
    client.setPlaybackStatus('m', 'unread', true);
    expect(b.querySelector('.playback-status')!.textContent).toBe('não lida ');
    expect(b.querySelector('.replay-btn')!.textContent).toBe('▶');
    client.lastUserSpeechAt -= 2000; // o áudio chega depois da janela de fala; permanece adiado
    client.handleWsMessage({ type: 'tts-start', messageId: 'm', audioId: 'a' });
    expect(client.incomingAudio.skip).toBe(true);
    expect(client.audioPlayer.prepareForPlayback).not.toHaveBeenCalled();
    client.handleWsMessage({ type: 'tts-end', audioId: 'a' });
    expect(client.audioWs.send).toHaveBeenCalledWith(JSON.stringify({ type: 'tts-ack', audioId: 'a' }));
  });

  it('interrompe áudio em curso, remove indicador e permite replay sem chamar o servidor', () => {
    const { client, window, bubble } = setup();
    const b = bubble('m');
    client.playbackMessages.set('m', { text: 'Olá' });
    client.currentPlayback = { messageId: 'm', audioId: 'a' };
    client.setPlaybackStatus('m', 'playing');
    expect(b.querySelector('.playback-status')!.textContent).toBe('🔊');
    client.noteUserSpeech();
    expect(client.audioPlayer.clear).toHaveBeenCalled();
    expect(b.querySelector('.playback-status')!.textContent).toBe('interrompida ');
    expect(b.querySelector('.replay-btn')).not.toBeNull();
    client.lastUserSpeechAt -= 2000;
    b.querySelector('.replay-btn')!.onclick!();
    const u = window.speechSynthesis.speak.mock.calls[0][0] as any;
    expect(u.text).toBe('Olá');
    expect(u.lang).toBe('pt-BR');
    u.onstart();
    expect(b.querySelector('.playback-status')!.textContent).toBe('🔊');
    u.onend();
    expect(b.querySelector('.playback-status')).toBeNull();
    expect(client.audioWs.send).toHaveBeenCalledTimes(1); // só o ACK de interrupção; replay é local
  });

  it('finaliza indicador apenas depois do PCM acabar e ACKs antigos não removem replay novo', () => {
    jest.useFakeTimers();
    const { client, bubble } = setup();
    const b = bubble('m');
    client.currentPlayback = { messageId: 'm', audioId: 'a' };
    client.setPlaybackStatus('m', 'playing');
    client.audioPlayer.isPlaying.mockReturnValue(true);
    client._waitForPlaybackThenAck('a', 'm');
    jest.advanceTimersByTime(100);
    expect(b.querySelector('.playback-status')!.textContent).toBe('🔊');
    expect(client.audioWs.send).not.toHaveBeenCalled();
    client.audioPlayer.isPlaying.mockReturnValue(false);
    jest.advanceTimersByTime(100);
    expect(b.querySelector('.playback-status')).toBeNull();
    client.currentPlayback = { messageId: 'm', utterance: {} };
    client.setPlaybackStatus('m', 'playing');
    client._waitForPlaybackThenAck('a', 'm');
    jest.advanceTimersByTime(100);
    expect(b.querySelector('.playback-status')!.textContent).toBe('🔊');
  });

  it('marca o balão quando PCM realmente toca, preserva indicador até o áudio acabar e pula fala recente', () => {
    jest.useFakeTimers();
    const { client, bubble } = setup();
    const b = bubble('m');
    client.audioPlayer.prepareForPlayback.mockImplementation(() => { client.audioPlayer.ttsActive = true; });
    client.audioPlayer.finishPlayback.mockImplementation(() => { client.audioPlayer.ttsActive = false; });
    client.audioPlayer.playPCMChunk = jest.fn(() => client.audioPlayer.scheduledSources.push({}));
    client.audioPlayer.isPlaying.mockImplementation(() => client.audioPlayer.ttsActive || client.audioPlayer.scheduledSources.length > 0);
    client.handleWsMessage({ type: 'tts-start', messageId: 'm', audioId: 'a' });
    client.handleAudioChunk(new ArrayBuffer(4));
    expect(client.audioPlayer.playPCMChunk).toHaveBeenCalledTimes(1);
    expect(b.querySelector('.playback-status')!.textContent).toBe('🔊');
    client.handleWsMessage({ type: 'tts-end', audioId: 'a' });
    jest.advanceTimersByTime(100);
    expect(b.querySelector('.playback-status')!.textContent).toBe('🔊');
    client.audioPlayer.scheduledSources = [];
    jest.advanceTimersByTime(100);
    expect(b.querySelector('.playback-status')).toBeNull();
    client.noteUserSpeech();
    client.handleWsMessage({ type: 'tts-start', messageId: 'next', audioId: 'b' });
    client.handleAudioChunk(new ArrayBuffer(4));
    expect(client.audioPlayer.playPCMChunk).toHaveBeenCalledTimes(1);
  });

  it('reconhecimento do servidor (interim/final) interrompe e mantém microfone ativo', () => {
    const { client } = setup();
    Object.defineProperty(client, 'useServerRecognition', { value: true });
    for (const type of ['transcript-interim', 'transcript-final']) {
      client.currentPlayback = { messageId: 'm', audioId: 'a' };
      client.handleWsMessage({ type, text: 'nova fala' });
      expect(client.userIsSpeaking()).toBe(true);
      expect(client.currentPlayback).toBeNull();
      expect(client._micMuted).toBe(false);
    }
  });

  it('reconhecimento do navegador marca atividade e entrega o final mesmo sem interim', () => {
    const { client } = setup();
    const SpeechRecognition = function(this: any) {};
    // A implementação escolhe window.SpeechRecognition.
    const localWindow = { SpeechRecognition };
    const context = vm.createContext({ window: localWindow, document: { addEventListener() {} }, console, setTimeout });
    vm.runInContext(fs.readFileSync(path.join(process.cwd(), 'public/app.js'), 'utf8') + '\nglobalThis.Client = MessengerClient;', context);
    client.initializeSpeechRecognition = (context as any).Client.prototype.initializeSpeechRecognition;
    client.sendMessage = jest.fn();
    client.initializeSpeechRecognition();
    const final: any = [{ transcript: 'fala final' }]; final.isFinal = true;
    client.recognition.onresult({ resultIndex: 0, results: [final] });
    expect(client.userIsSpeaking()).toBe(true);
    expect(client.sendMessage).toHaveBeenCalledWith('fala final');
  });

  it('ignora SSE de outra sessão e não cancela a reprodução em resultado vazio', () => {
    const { client } = setup();
    client.receiveSpokenMessage({ messageId: 'm', text: 'Outra', sessionKey: 'other' });
    expect(client.updateConversation).not.toHaveBeenCalled();
    Object.defineProperty(client, 'useServerRecognition', { value: true });
    client.currentPlayback = { messageId: 'current' };
    client.handleWsMessage({ type: 'transcript-interim', text: '' });
    expect(client.currentPlayback).not.toBeNull();
  });
});
