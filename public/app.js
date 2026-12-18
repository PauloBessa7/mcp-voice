// AudioPlayer: plays PCM16 audio chunks via AudioContext for WebSocket TTS streaming
class AudioPlayer {
    constructor() {
        this.playbackContext = null; // Created lazily on unlock
        this.nextStartTime = 0;
        this.scheduledSources = [];
        this.gainNode = null;
        this.ttsActive = false;
        this.currentAudioId = null;
        this.isFirstChunk = true;
    }

    // Must be called on user gesture (e.g., Start Listening tap)
    async unlock() {
        if (!this.playbackContext) {
            this.playbackContext = new AudioContext({ sampleRate: 22050 });
            this.gainNode = this.playbackContext.createGain();
            this.gainNode.connect(this.playbackContext.destination);
        }
        await this.playbackContext.resume();
        // Play silent buffer to warm up iOS audio pipeline
        const silence = this.playbackContext.createBuffer(1, 1, 22050);
        const source = this.playbackContext.createBufferSource();
        source.buffer = silence;
        source.connect(this.playbackContext.destination);
        source.start();
    }

    prepareForPlayback(sampleRate, audioId) {
        this.ttsActive = true;
        this.currentAudioId = audioId;
        this.isFirstChunk = true;
        // Only reset scheduling if no audio is queued — otherwise new audio
        // should play after the currently scheduled audio finishes
        if (this.playbackContext && this.nextStartTime < this.playbackContext.currentTime) {
            this.nextStartTime = this.playbackContext.currentTime;
        }
    }

    // Convert Int16 PCM buffer to Float32
    static int16ToFloat32(int16Array) {
        const float32 = new Float32Array(int16Array.length);
        for (let i = 0; i < int16Array.length; i++) {
            float32[i] = int16Array[i] / 32768;
        }
        return float32;
    }

    // Schedule a PCM16 chunk for gapless playback
    playPCMChunk(pcm16Buffer, sampleRate = 22050) {
        if (!this.playbackContext || this.playbackContext.state !== 'running') return;

        const int16 = new Int16Array(pcm16Buffer);
        const float32 = AudioPlayer.int16ToFloat32(int16);
        const audioBuffer = this.playbackContext.createBuffer(1, float32.length, sampleRate);
        audioBuffer.copyToChannel(float32, 0);

        const source = this.playbackContext.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(this.gainNode || this.playbackContext.destination);

        const now = this.playbackContext.currentTime;
        const startTime = Math.max(now, this.nextStartTime);
        source.start(startTime);
        this.nextStartTime = startTime + audioBuffer.duration;
        this.scheduledSources.push(source);

        // Clean up finished sources
        source.onended = () => {
            const idx = this.scheduledSources.indexOf(source);
            if (idx !== -1) this.scheduledSources.splice(idx, 1);
        };
    }

    finishPlayback() {
        this.ttsActive = false;
        this.currentAudioId = null;
    }

    clear() {
        // Stop all scheduled sources
        for (const source of this.scheduledSources) {
            try { source.stop(); } catch (_e) { /* may already be stopped */ }
        }
        this.scheduledSources = [];
        this.nextStartTime = 0;
        this.ttsActive = false;
        this.currentAudioId = null;
    }

    isPlaying() {
        return this.ttsActive || this.scheduledSources.length > 0;
    }
}

class MessengerClient {
    constructor() {
        this.baseUrl = window.location.origin;

        // Conversation elements
        this.conversationMessages = document.getElementById('conversationMessages');
        this.conversationContainer = document.getElementById('conversationContainer');

        // Text input elements
        this.messageInput = document.getElementById('messageInput');
        this.muteBtn = document.getElementById('muteBtn');
        this.callBtn = document.getElementById('callBtn');
        this.voiceControls = document.getElementById('voiceControls');
        this.micBtn = this.muteBtn; // compat: dataset.voiceState
        this.callConfirm = document.getElementById('callConfirm');
        this.callWarning = document.getElementById('callWarning');
        this.callWakeBtn = document.getElementById('callWakeBtn');
        this.wakeSent = false;

        // Recognition mode
        this.recognitionModeSelect = document.getElementById('recognitionModeSelect');

        // Barra superior / estado
        this.statusPill = document.getElementById('statusPill');
        this.statusPillText = document.getElementById('statusPillText');
        this.stopSpeechBtn = document.getElementById('stopSpeechBtn');
        this.turnStartedAt = 0;
        this.headerWaiterDot = document.getElementById('headerWaiterDot');
        this.currentSessionLabel = document.getElementById('currentSessionLabel');
        this.themeBtn = document.getElementById('themeBtn');
        this.attachBtn = document.getElementById('attachBtn');
        this.attachInput = document.getElementById('attachInput');
        this.toastsEl = document.getElementById('toasts');
        this.baseTitle = document.title;
        this.unseenCount = 0;
        this.conversationReady = false; // só avisa em segundo plano depois da primeira carga
        this.messageTexts = new Map();  // messageId -> Markdown original (para copiar)

        // Settings
        this.settingsToggleHeader = document.getElementById('settingsToggleHeader');
        this.settingsContent = document.getElementById('settingsContent');
        this.speechRateSlider = document.getElementById('speechRate');
        this.speechRateInput = document.getElementById('speechRateInput');
        this.systemVoiceSelect = document.getElementById('systemVoiceSelect');
        this.systemVoice = localStorage.getItem('systemVoice') || ''; // nome de uma voz do macOS ('' = padrão)
        this.feedbackSoundModeSelect = document.getElementById('feedbackSoundMode');
        this.testTTSBtn = document.getElementById('testTTSBtn');

        // Session sidebar elements
        this.sessionSidebar = document.getElementById('sessionSidebar');
        this.sessionList = document.getElementById('sessionList');
        this.sidebarOpenBtn = document.getElementById('sidebarOpenBtn');
        this.sidebarToggleBtn = document.getElementById('sidebarToggleBtn');
        this.headerState = document.getElementById('headerState');
        this.showIdleSessions = localStorage.getItem('showIdleSessions') === 'true'; // seção "Inativas" aberta?
        this.expandedGroups = new Set(); // sessionIds com subagentes visíveis
        this.narrowMq = window.matchMedia ? window.matchMedia('(max-width: 899px)') : { matches: false, addEventListener() {} };
        this.backgroundEnforcementToggle = document.getElementById('backgroundEnforcementToggle');

        // State
        this.recognitionMode = 'server'; // 'server' or 'browser'
        this.serverRecognitionAvailable = false; // set from server check
        this.isListening = false;        // microfone aberto (sessão de voz ativa)
        this.captureMuted = false;       // mutado dentro da chamada (a chamada segue)
        this.inCall = false;
        this.callStartedAt = 0;
        this.callSecs = 0;
        this.pendingSwitchKey = null;
        this.isInterimText = false;
        this.debug = localStorage.getItem('voiceHooksDebug') === 'true';

        // TTS state
        this.speechRate = 1.0;
        this.lastUserSpeechAt = -Infinity;
        this.playbackMessages = new Map();
        this.currentPlayback = null;
        this.incomingAudio = null;

        // WebSocket audio capture state
        this.audioWs = null;
        this.audioContext = null;
        this.audioWorkletNode = null;
        this.mediaStream = null;
        this.wsReconnectTimer = null;
        this.wsReconnectDelay = 1000; // exponential backoff start

        // WebSocket TTS audio player
        this.audioPlayer = new AudioPlayer();
        this.wsConnected = false;

        // Voice state (driven by server SSE events)
        this.currentVoiceState = 'inactive';

        // Session state
        this.sessions = [];
        this.activeSessionKey = null;       // Server's selected key (for backward compat with API responses)
        this.selectedSessionKey = null;     // User's UI selection — authoritative for all routing
        this.unreadCounts = {}; // key → count of messages since last viewed

        // Modal "Texto do terminal"
        this.terminalTexts = new Map(); // messageId -> texto
        this.initializeTerminalModal();

        // Painel de consumo
        this.usagePanel = window.UsagePanel
            ? new window.UsagePanel(this.baseUrl, () => this.selectedSessionKey || this.activeSessionKey)
            : null;
        if (this.usagePanel) {
            this.usagePanel.onAlert = (threshold, pct) => this.toast(
                `Limite de 5h em ${threshold}% (usado: ${Number(pct).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%)`,
                threshold >= 95 ? 'danger' : 'warn');
        }

        // Anexos
        const tray = document.getElementById('attachTray');
        this.attachTray = window.Attachments && tray
            ? new window.Attachments.AttachmentTray(tray, { baseUrl: this.baseUrl, onError: (m) => this.toast(m, 'danger') })
            : null;

        // Initialize
        this.hydrateIcons();
        this.renderVoiceControls();
        setInterval(() => { if (this.turnStartedAt) this.renderVoiceControls(); }, 1000); // cronômetro do turno
        setInterval(() => this.updateLevelBars(), 300); // achata as barras quando o som cessa
        this.initializeTheme();
        this.initializeShortcuts();
        this.initializeAttachments();
        this.initializeBackgroundNotice();
        this.initializeSpeechRecognition();
        this.initializeTTSEvents();
        this.initializeSessionSidebar();
        this.setupEventListeners();
        this.loadPreferences();
        this.checkServerRecognition();
        this.loadData();

        // Auto-refresh every 2 seconds
        setInterval(() => this.loadData(), 2000);
        // Refresh sessions every 3 seconds
        setInterval(() => this.loadSessions(), 3000);
        setInterval(() => this.renderSessionList(), 30000); // horas relativas
        this.sessionFilterText = '';
        this.sessionFilterWrap = document.getElementById('sessionFilterWrap');
        this.sessionFilterInput = document.getElementById('sessionFilter');
        this.serverInfoEl = document.getElementById('serverInfo');
        if (this.sessionFilterInput) {
            this.sessionFilterInput.addEventListener('input', () => { this.sessionFilterText = this.sessionFilterInput.value; this.renderSessionList(); });
            this.sessionFilterInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') { this.sessionFilterInput.value = ''; this.sessionFilterText = ''; this.renderSessionList(); this.messageInput.focus(); } });
        }
        this.loadHealth();
        setInterval(() => this.loadHealth(), 60000);
    }

    debugLog(...args) {
        if (this.debug) {
            console.log(...args);
        }
    }


    initializeTTSEvents() {
        // Connect to SSE for TTS events
        this.eventSource = new EventSource(`${this.baseUrl}/api/tts-events`);

        this.eventSource.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);

                if (data.type === 'connected') {
                    // Connected (or reconnected) to server — sync voice state
                    // This handles both initial connect and reconnect after server restart
                    console.log('[SSE] Connected to server, syncing voice state');
                    this.syncVoiceStateToServer();
                } else if (data.type === 'voice-state') {
                    // Server is the single source of truth for voice state
                    this.currentVoiceState = data.state;
                    this.updateVoiceStateUI(data.state);
                } else if (data.type === 'speak') {
                    this.receiveSpokenMessage(data);
                } else if (data.type === 'tts-clear') {
                    this.stopReplyPlayback();
                } else if (data.type === 'waitStatus') {
                    this.handleWaitStatus(data.isWaiting);
                } else if (data.type === 'call-status') {
                    // chamada expirou no servidor (sem heartbeat): encerra aqui também
                    if (this.inCall && !data.active && data.sessionKey === this.selectedSessionKey) {
                        this.endCall();
                        this.toast('A chamada foi encerrada pelo servidor.', 'warn');
                    }
                } else if (data.type === 'sessions-changed') {
                    this.loadSessions();
                } else if (data.type === 'waiter-status') {
                    this.handleWaiterStatus(data);
                } else if (data.type === 'usage-update' || data.type === 'statusline-update') {
                    if (this.usagePanel) {
                        this.usagePanel.refresh();
                        if (data.type === 'statusline-update') this.usagePanel.refreshLimit();
                    }
                } else if (data.type === 'terminal-text') {
                    this.loadData(); // traz terminalText/uso da mensagem sem esperar o polling
                } else if (data.type === 'session-reset') {
                    // New Claude session started — re-sync our voice state with the server
                    console.log('[SSE] New Claude session detected, re-syncing voice state');
                    this.syncVoiceStateToServer();
                }
            } catch (error) {
                console.error('Failed to parse TTS event:', error);
            }
        };

        this.eventSource.onerror = (error) => {
            console.error('SSE connection error:', error);
            // Reset voice state to prevent stale UI while disconnected
            this.currentVoiceState = 'inactive';
            this.updateVoiceStateUI('inactive');
        };
    }

    handleWaitStatus(isWaiting) {
        // Fallback para eventos waitStatus; voice-state é a fonte principal da pílula.
        if (isWaiting && this.currentVoiceState === 'inactive') this.renderPill('listening');
        else if (!isWaiting && this.currentVoiceState === 'inactive') this.renderPill('inactive');
    }

    updateVoiceStateUI(state) {
        this.renderPill(state);
    }

    // Pílula flutuante + botões de voz: nunca ocupam espaço no fluxo; só cor/opacidade mudam.
    // Segundos desde o início do turno do Claude (Pensando → Falando); null fora do turno.
    turnSeconds() {
        return this.turnStartedAt ? Math.max(0, Math.floor((Date.now() - this.turnStartedAt) / 1000)) : null;
    }

    renderPill(state) {
        if (state) this.currentVoiceState = state;
        const busy = this.currentVoiceState === 'processing' || this.currentVoiceState === 'speaking';
        if (busy && !this.turnStartedAt) this.turnStartedAt = Date.now();
        else if (!busy) this.turnStartedAt = 0;
        this.renderVoiceControls();
    }

    voiceModel() {
        return window.VoiceState.describeState({
            micOpen: this.isListening, captureMuted: this.captureMuted, inCall: this.inCall,
            callSecs: this.callSecs, claudeState: this.currentVoiceState, turnSecs: this.turnSeconds(),
        });
    }

    renderVoiceControls() {
        if (!window.VoiceState || !this.muteBtn) return;
        const m = this.voiceModel();
        const Icons = window.Icons;
        const set = (btn, icon, label) => {
            const ic = btn.querySelector('.vb-ic');
            const key = icon;
            if (ic.dataset.icon !== key) {
                ic.innerHTML = icon === 'bars' ? '<span class="lvl-bars" aria-hidden="true">' + '<i data-l="0"></i>'.repeat(9) + '</span>'
                    : (Icons ? Icons.icon(icon, 18) : '');
                ic.dataset.icon = key;
            }
            btn.querySelector('.vb-label').textContent = label;
        };
        if (this.voiceControls) { this.voiceControls.dataset.state = m.mode; this.voiceControls.dataset.call = String(this.inCall); }
        this.muteBtn.dataset.voiceState = this.currentVoiceState;
        this.muteBtn.setAttribute('aria-pressed', String(m.mode === 'muted'));
        set(this.muteBtn, m.mode === 'muted' ? 'micOff' : 'bars', m.muteLabel);
        // o botão descreve a AÇÃO do clique
        const muteTip = m.mode === 'muted'
            ? (this.inCall ? 'Clique para reativar o microfone — você está mutado na chamada (⌘⇧M)' : 'Clique para ouvir (⌘⇧M)')
            : (this.inCall ? 'Clique para mutar — a chamada continua (⌘⇧M)' : 'Clique para mutar (⌘⇧M)');
        this.tip(this.muteBtn, muteTip);
        this.callBtn.dataset.active = String(this.inCall);
        set(this.callBtn, this.inCall ? 'phoneOff' : 'phone', m.callLabel);
        this.tip(this.callBtn, this.inCall ? `Encerrar chamada (${window.VoiceState.formatCallTime(this.callSecs)})` : 'Iniciar chamada: conversa contínua nos dois sentidos');

        const pill = this.statusPill;
        if (pill) {
            pill.dataset.state = m.key;
            if (this.statusPillText && m.label) this.statusPillText.textContent = m.label;
            pill.classList.toggle('visible', m.pillVisible);
            const canStop = this.currentVoiceState === 'speaking' || this.isSpeaking();
            pill.classList.toggle('can-stop', canStop);
            if (this.stopSpeechBtn) this.stopSpeechBtn.disabled = !canStop;
        }
        if (this.headerState) this.headerState.textContent = ''; // o botão já mostra o estado
        this.voiceKey = m.key;
        this.updateTitle(m);
        this.updateFavicon();
        this.updateLevelBars();
        this.renderCallWarning();
    }

    // Chip âmbar: em chamada, sem waiter o Claude não ouve (R2-A4). Sobreposto: não muda o layout.
    renderCallWarning() {
        if (!this.callWarning || !window.SessionUtils) return;
        const session = this.sessions.find(x => x.key === this.selectedSessionKey);
        const show = !!session && window.SessionUtils.needsWaiter(session, this.inCall);
        if (this.callWarning.hidden === !show) return;
        this.callWarning.hidden = !show;
        if (!show) {
            this.wakeSent = false;
            if (this.callWakeBtn) this.callWakeBtn.disabled = false;
        }
    }

    // Uma única fala curta, que acorda o Claude ocioso (que então relança o waiter)
    async wakeClaude() {
        if (this.wakeSent) return;
        this.wakeSent = true;
        if (this.callWakeBtn) this.callWakeBtn.disabled = true;
        const ok = await this.sendMessage('ouça');
        if (!ok) {
            this.wakeSent = false;
            if (this.callWakeBtn) this.callWakeBtn.disabled = false;
            this.toast('Não foi possível chamar o Claude.', 'danger');
        }
    }

    // Barras de nível ao vivo (botão e pílula). Sem som por >3 s ficam planas.
    updateLevelBars() {
        if (!window.VoiceState || !this.muteBtn) return;
        const active = this.voiceKey === 'listening' || this.voiceKey === 'call' || this.voiceKey === 'speaking' || this.voiceKey === 'processing';
        const levels = (!active || this.captureMuted || !this.isListening)
            ? new Array(9).fill(0)
            : window.VoiceState.levelBars(this.micRms || 0, Date.now(), this.lastSoundAt, 9);
        const sig = levels.join('');
        if (sig === this._barsSig) return;
        this._barsSig = sig;
        document.querySelectorAll('.lvl-bars').forEach((group) => {
            group.querySelectorAll('i').forEach((bar, i) => { bar.dataset.l = String(levels[i] || 0); });
        });
    }

    // Chamado a cada quadro de áudio capturado
    noteMicFrame(frame) {
        if (!window.VoiceState) return;
        const r = window.VoiceState.rms(frame);
        this.micRms = Math.max(r, (this.micRms || 0) * 0.7); // decai suave
        if (r >= 0.004) this.lastSoundAt = Date.now();
        const now = Date.now();
        if (now - (this._lastBarsAt || 0) < 80) return;
        this._lastBarsAt = now;
        this.updateLevelBars();
    }

    updateTitle(model) {
        if (!window.VoiceState) return;
        document.title = window.VoiceState.titleFor(model || this.voiceModel(), this.unseenCount, this.baseTitle);
    }

    updateFavicon() {
        const link = document.getElementById('favicon');
        if (!link || !window.VoiceState) return;
        if (!this._favBase) this._favBase = link.href;
        const color = this.unseenCount > 0 ? '#ef4444' : window.VoiceState.DOT_COLORS[this.voiceKey];
        if (!color) { if (link.href !== this._favBase) link.href = this._favBase; return; }
        link.href = "data:image/svg+xml," + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='#4f46e5'/><rect x='13' y='6' width='6' height='13' rx='3' fill='white'/><path d='M9 15a7 7 0 0 0 14 0M16 22v4' stroke='white' stroke-width='2' fill='none' stroke-linecap='round'/><circle cx='25' cy='7' r='6' fill='" + color + "' stroke='white' stroke-width='2'/></svg>");
    }

    // ---------- Mutar e chamada bilateral ----------
    // Fora de chamada, Mutar liga/desliga o microfone. Dentro da chamada, só silencia a captura.
    toggleMute() {
        if (this.inCall && this.isListening) { this.setCaptureMuted(!this.captureMuted); return; }
        this.toggleVoiceDictation();
    }

    setCaptureMuted(muted) {
        this.captureMuted = !!muted; // o próximo quadro de áudio já não é enviado (<200 ms)
        if (this.recognition && !this.useServerRecognition) {
            try { if (muted) this.recognition.stop(); else this.recognition.start(); } catch (e) { /* já no estado pedido */ }
        }
        this.renderVoiceControls();
    }

    async toggleCall() {
        if (this.inCall) await this.endCall(); else await this.startCall();
    }

    async startCall() {
        if (this.inCall) return;
        if (!this.isListening) await this.startVoiceDictation();
        if (!this.isListening) return; // microfone não abriu
        this.captureMuted = false;
        this.inCall = true;
        this.callStartedAt = Date.now();
        this.callSecs = 0;
        this.callTimer = setInterval(() => {
            this.callSecs = Math.floor((Date.now() - this.callStartedAt) / 1000);
            this.renderVoiceControls();
        }, 1000);
        this.callHeartbeat = setInterval(() => this.postCall(true), 15000);
        this.postCall(true);
        this.renderVoiceControls();
    }

    // Sai do modo chamada. Com o microfone silenciado, encerrar fecha o microfone também.
    async endCall() {
        if (!this.inCall) return;
        const wasMuted = this.captureMuted;
        this.resetCallState();
        if (wasMuted) await this.stopVoiceDictation();
        this.renderVoiceControls();
    }

    resetCallState() {
        if (!this.inCall) return;
        this.inCall = false;
        this.captureMuted = false;
        clearInterval(this.callTimer);
        clearInterval(this.callHeartbeat);
        this.callSecs = 0;
        this.postCall(false);
    }

    // Aviso ao servidor (R1-T2): melhor esforço; sem o endpoint a chamada funciona só na página.
    postCall(active) {
        if (typeof fetch !== 'function') return;
        fetch(`${this.baseUrl}/api/call`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ active, sessionKey: this.selectedSessionKey }),
        }).catch(() => {});
    }

    // Trocar de sessão durante a chamada pede confirmação inline.
    requestSessionSwitch(key) {
        if (!this.inCall) { this.switchActiveSession(key); return; }
        this.pendingSwitchKey = key;
        if (this.callConfirm) this.callConfirm.hidden = false;
    }

    async confirmCallSwitch(yes) {
        const key = this.pendingSwitchKey;
        this.pendingSwitchKey = null;
        if (this.callConfirm) this.callConfirm.hidden = true;
        if (!yes || !key) return;
        const muted = this.captureMuted;
        this.resetCallState();
        if (muted) await this.stopVoiceDictation();
        this.switchActiveSession(key);
        this.renderVoiceControls();
    }

    isSpeaking() {
        return !!(this.audioPlayer && this.audioPlayer.isPlaying()) || !!this.currentPlayback ||
            !!(this.incomingAudio && !this.incomingAudio.isSfx && !this.incomingAudio.skip);
    }

    // Para a fala já: áudio local + fila da TTS no servidor. A mensagem continua visível ("interrompida").
    stopSpeech() {
        this.stopReplyPlayback();
        this.clearServerTtsQueue();
        this.renderPill();
    }

    clearServerTtsQueue() {
        if (typeof fetch !== 'function') return;
        fetch(`${this.baseUrl}/api/tts-queue`, { method: 'DELETE' }).catch(() => {});
    }

    // ---------- Ícones, tooltips, tema, toasts ----------
    tip(el, text) {
        el.title = text;
        el.setAttribute('aria-label', text);
        el.dataset.tip = text;
    }

    hydrateIcons() {
        const Icons = window.Icons;
        const defaults = {
            sidebarOpenBtn: 'Abrir sessões', sidebarToggleBtn: 'Recolher sessões (⌘B)', settingsToggleHeader: 'Configurações', themeBtn: 'Alternar tema claro/escuro',
testTTSBtn: 'Testar voz', stopSpeechBtn: 'Interromper a fala (Esc)', usageBtn: 'Consumo (⌘.)',
            attachBtn: 'Anexar arquivo (ou cole / arraste)',
        };
        document.querySelectorAll('[data-icon]').forEach((el) => {
            const name = el.dataset.icon;
            const size = Number(el.dataset.size) || 18;
            if (Icons) {
                if (name === 'copyboth') {
                    el.innerHTML = Icons.icon('copy', size, 'class="ic-copy"') + Icons.icon('check', size, 'class="ic-check"');
                } else if (el.tagName === 'SPAN') {
                    el.innerHTML = Icons.icon(name, size);
                } else {
                    el.insertAdjacentHTML('afterbegin', Icons.icon(name, size));
                }
            }
        });
        document.querySelectorAll('[data-tip-text]').forEach((el) => this.tip(el, el.dataset.tipText));
        Object.keys(defaults).forEach((id) => {
            const el = document.getElementById(id);
            if (el && !el.dataset.tip) this.tip(el, defaults[id]);
        });
        if (this.messageInput) this.messageInput.title = 'Mensagem (⌘K para focar)';
    }

    initializeTheme() {
        if (!this.themeBtn) return;
        this.themeBtn.addEventListener('click', () => {
            const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
            document.documentElement.dataset.theme = next;
            localStorage.setItem('theme', next);
        });
    }

    toast(message, kind) {
        if (!this.toastsEl) return;
        const t = document.createElement('div');
        t.className = 'toast' + (kind ? ' ' + kind : '');
        t.textContent = message;
        this.toastsEl.appendChild(t);
        requestAnimationFrame(() => t.classList.add('show'));
        setTimeout(() => {
            t.classList.remove('show');
            setTimeout(() => t.remove(), 250);
        }, 3800);
    }

    // ---------- Atalhos globais (M1) ----------
    initializeShortcuts() {
        document.addEventListener('keydown', (e) => {
            if (!window.Shortcuts) return;
            const action = window.Shortcuts.resolveShortcut(e, { speaking: this.isSpeaking() });
            if (!action) return;
            if (this.terminalModal && !this.terminalModal.hidden && action !== 'stop-speech') return;
            e.preventDefault();
            this.runShortcut(action);
        });
        if (this.stopSpeechBtn) this.stopSpeechBtn.addEventListener('click', () => this.stopSpeech());
    }

    // Rodapé: "Servidor :5111 · há 3 h" a partir de /api/health (porta real = location.port)
    async loadHealth() {
        if (!this.serverInfoEl || typeof fetch !== 'function') return;
        let health = null;
        try {
            const r = await fetch(`${this.baseUrl || ''}/api/health`);
            if (r.ok) health = await r.json();
        } catch (e) { /* servidor antigo: mostra só a porta */ }
        this.health = health;
        this.renderServerInfo();
    }

    renderServerInfo() {
        if (!this.serverInfoEl || !window.SessionUtils) return;
        const loc = (typeof location !== 'undefined' && location.port) || '';
        const info = window.SessionUtils.serverInfo(this.health, loc);
        this.serverInfoEl.hidden = false;
        this.serverInfoEl.textContent = info.text;
        this.serverInfoEl.title = info.title;
    }

    runShortcut(action) {
        if (action === 'toggle-mic') this.toggleMute();
        else if (action === 'stop-speech') this.stopSpeech();
        else if (action === 'focus-input') {
            // com a sidebar aberta e filtro visível, ⌘K foca o filtro (a menos que já se esteja digitando a mensagem)
            const sb = this.sessionSidebar || document.getElementById('sessionSidebar');
            const open = sb && (this.isNarrow ? sb.classList.contains('overlay-open') : !sb.classList.contains('collapsed'));
            const typing = document.activeElement === this.messageInput;
            if (open && !typing && this.sessionFilterWrap && !this.sessionFilterWrap.hidden && this.sessionFilterInput) this.sessionFilterInput.focus();
            else this.messageInput.focus();
        }
        else if (action === 'toggle-sidebar') this.toggleSidebar();
        else if (action === 'toggle-usage') { if (this.usagePanel) this.usagePanel.toggle(); }
        else if (action === 'prev-session' || action === 'next-session') {
            const keys = this.visibleMainSessions().map(s => s.key);
            const next = window.Shortcuts.adjacentSession(keys, this.selectedSessionKey, action === 'next-session' ? 1 : -1);
            if (next && next !== this.selectedSessionKey) this.requestSessionSwitch(next);
        }
    }

    visibleMainSessions() {
        const hasReal = this.sessions.some(s => s.sessionId !== 'default');
        return this.sessions.filter(s => !s.agentId && (!hasReal || s.sessionId !== 'default' || s.isActive || (s.messageCount || 0) > 0 || s.utteranceCount > 0));
    }

    // ---------- Anexos (Cmd+V / arrastar) ----------
    initializeAttachments() {
        const A = window.Attachments;
        if (!A || !this.attachTray) return;
        document.addEventListener('paste', (e) => {
            const files = A.filesFrom(e.clipboardData);
            if (!files.length) return; // texto normal: segue o fluxo padrão
            e.preventDefault();
            this.attachTray.addFiles(files);
        });
        const overlay = document.getElementById('dropOverlay');
        let depth = 0;
        const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
        window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; overlay.classList.add('show'); });
        window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
        window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) overlay.classList.remove('show'); });
        window.addEventListener('drop', (e) => {
            if (!hasFiles(e)) return;
            e.preventDefault();
            depth = 0;
            overlay.classList.remove('show');
            this.attachTray.addFiles(A.filesFrom(e.dataTransfer));
        });
        if (this.attachBtn && this.attachInput) {
            this.attachBtn.addEventListener('click', () => this.attachInput.click());
            this.attachInput.addEventListener('change', () => {
                this.attachTray.addFiles(Array.from(this.attachInput.files));
                this.attachInput.value = '';
            });
        }
        // Pré-visualização ampliada
        const lightbox = document.getElementById('lightbox');
        const close = () => { lightbox.hidden = true; };
        document.getElementById('lightboxClose').addEventListener('click', close);
        lightbox.addEventListener('mousedown', (e) => { if (e.target === lightbox) close(); });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !lightbox.hidden) close(); });
        this.conversationMessages.addEventListener('click', (e) => {
            const img = e.target.closest('.bubble-attachments img');
            if (!img) return;
            document.getElementById('lightboxImg').src = img.dataset.full || img.src;
            lightbox.hidden = false;
        });
    }

    // ---------- Aviso de resposta em segundo plano (M5) ----------
    initializeBackgroundNotice() {
        document.addEventListener('visibilitychange', () => { if (!document.hidden) this.clearArrival(); });
        window.addEventListener('focus', () => this.clearArrival());
    }

    notifyArrival() {
        if (!document.hidden || !this.conversationReady) return;
        this.unseenCount++;
        if (window.VoiceState) { this.updateTitle(); this.updateFavicon(); }
        else document.title = `(${this.unseenCount}) Voz`;
        const mode = this.feedbackSoundModeSelect ? this.feedbackSoundModeSelect.value : 'continuous';
        if (mode !== 'off') this.playBeep();
    }

    clearArrival() {
        if (!this.unseenCount) return;
        this.unseenCount = 0;
        if (window.VoiceState) { this.updateTitle(); this.updateFavicon(); }
        else document.title = this.baseTitle;
    }

    playBeep() {
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            const ctx = this._beepCtx || (this._beepCtx = new Ctx());
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.frequency.value = 880;
            gain.gain.setValueAtTime(0.08, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.18);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.2);
        } catch (e) { /* som é opcional */ }
    }

    handleWaiterStatus(data) {
        const session = this.sessions.find(x => x.key === data.sessionKey);
        if (!session) return;
        session.waiterAlive = !!data.alive;
        if (data.alive) session.serverRunning = true;
        if (typeof session.needsWaiter === 'boolean') session.needsWaiter = (!!session.inCall || this.inCall) && !data.alive;
        this.renderSessionList();
        this.renderCallWarning();
    }

    get isNarrow() { return !!this.narrowMq.matches; }

    initializeSessionSidebar() {
        const sb = this.sessionSidebar;
        if (sb && localStorage.getItem('sidebarCollapsed') === 'true') sb.classList.add('collapsed');
        this.syncSidebarToggle();
        if (this.sidebarToggleBtn) this.sidebarToggleBtn.addEventListener('click', () => this.toggleSidebar());
        if (this.sidebarOpenBtn) this.sidebarOpenBtn.addEventListener('click', () => this.toggleSidebar());
        // overlay (<900px): clicar fora fecha
        document.addEventListener('mousedown', (e) => {
            if (!sb || !this.isNarrow || !sb.classList.contains('overlay-open')) return;
            if (sb.contains(e.target) || (this.sidebarOpenBtn && this.sidebarOpenBtn.contains(e.target))) return;
            this.toggleSidebar(false);
        });
        if (this.narrowMq.addEventListener) this.narrowMq.addEventListener('change', () => {
            if (sb) sb.classList.remove('overlay-open');
            this.syncSidebarToggle();
        });
        if (this.sessionList) {
            this.sessionList.addEventListener('click', (e) => {
                const clear = e.target.closest('.session-idle-clear');
                if (clear) { e.stopPropagation(); this.deleteIdleSessions(); return; }
                const idleToggle = e.target.closest('.session-idle-toggle');
                if (idleToggle) {
                    this.showIdleSessions = !this.showIdleSessions;
                    localStorage.setItem('showIdleSessions', String(this.showIdleSessions));
                    this.renderSessionList();
                    return;
                }
                const menuBtn = e.target.closest('.session-menu-btn');
                if (menuBtn) {
                    e.stopPropagation();
                    this.openSessionMenu(menuBtn, menuBtn.closest('.session-item').dataset.sessionKey);
                    return;
                }
                const expand = e.target.closest('.session-expand');
                if (expand) {
                    e.stopPropagation();
                    const sid = expand.dataset.group;
                    if (this.expandedGroups.has(sid)) this.expandedGroups.delete(sid); else this.expandedGroups.add(sid);
                    this.renderSessionList();
                    return;
                }
                const item = e.target.closest('.session-item');
                if (!item) return;
                const key = item.dataset.sessionKey;
                if (key && key !== this.selectedSessionKey) this.requestSessionSwitch(key);
                if (this.isNarrow) this.toggleSidebar(false);
            });
            // ↑/↓/Home/End movem o foco; Enter/Espaço selecionam
            this.sessionList.addEventListener('keydown', (e) => {
                const items = Array.from(this.sessionList.querySelectorAll('.session-item'));
                if (e.key === 'Enter' || e.key === ' ') {
                    const item = e.target.closest && e.target.closest('.session-item');
                    if (item && e.target === item) { e.preventDefault(); item.click(); }
                    return;
                }
                if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
                e.preventDefault();
                const idx = window.SessionUtils.nextFocusIndex(items.length, items.indexOf(document.activeElement), e.key);
                if (idx >= 0) items[idx].focus();
            });
        }
        if (this.backgroundEnforcementToggle) {
            const saved = localStorage.getItem('backgroundVoiceEnforcement');
            if (saved !== null) {
                this.backgroundEnforcementToggle.checked = saved === 'true';
                this.updateBackgroundEnforcement(saved === 'true');
            } else {
                this.loadBackgroundEnforcement();
            }
            this.backgroundEnforcementToggle.addEventListener('change', (e) => this.updateBackgroundEnforcement(e.target.checked));
        }
        this.loadSessions();
    }

    // Desktop: recolhe/expande (persistido). <900px: abre/fecha o overlay.
    toggleSidebar(open) {
        const sb = this.sessionSidebar;
        if (!sb) return;
        if (this.isNarrow) {
            const willOpen = open === undefined ? !sb.classList.contains('overlay-open') : open;
            sb.classList.toggle('overlay-open', willOpen);
        } else {
            const collapse = open === undefined ? !sb.classList.contains('collapsed') : !open;
            sb.classList.toggle('collapsed', collapse);
            localStorage.setItem('sidebarCollapsed', String(collapse));
        }
        this.syncSidebarToggle();
    }

    syncSidebarToggle() {
        const sb = this.sessionSidebar;
        if (!sb) return;
        const expanded = this.isNarrow ? sb.classList.contains('overlay-open') : !sb.classList.contains('collapsed');
        if (this.sidebarToggleBtn) {
            this.sidebarToggleBtn.setAttribute('aria-expanded', String(expanded));
            if (window.Icons) this.sidebarToggleBtn.innerHTML = window.Icons.icon(expanded ? 'chevronLeft' : 'chevronRight', 18);
            this.tip(this.sidebarToggleBtn, (expanded ? 'Recolher sessões' : 'Expandir sessões') + ' (⌘B)');
        }
        if (this.sidebarOpenBtn) this.sidebarOpenBtn.setAttribute('aria-expanded', String(expanded));
    }

    async loadSessions() {
        try {
            const response = await fetch(`${this.baseUrl}/api/sessions`);
            if (!response.ok) return;
            const data = await response.json();
            this.sessions = data.sessions || [];
            this.activeSessionKey = data.activeKey;
            // Seleção inicial = sessão ativa; sai do placeholder "default" (ou de sessão que sumiu)
            // assim que uma sessão real aparece, sem sobrescrever escolha deliberada de outra sessão real
            const target = window.resolveSelectedSession(this.selectedSessionKey, this.sessions, data.activeKey);
            if (target && target !== this.selectedSessionKey) {
                if (this.selectedSessionKey) {
                    this.switchActiveSession(target);
                } else {
                    this.selectedSessionKey = target;
                }
            }

            // Button is always visible via CSS; hidden class is only added when sidebar is open

            // Track unread counts for inactive sessions
            for (const session of this.sessions) {
                if (!session.isActive && session.pendingCount > 0) {
                    const key = session.key;
                    this.unreadCounts[key] = session.pendingCount;
                }
            }

            this.renderSessionList();
        } catch (error) {
            this.debugLog('Failed to load sessions:', error);
        }
    }

    renderSessionList() {
        if (!this.sessionList) return;
        const U = window.SessionUtils;

        if (this.sessions.length === 0) {
            this.sessionList.innerHTML = '<div class="session-empty">Nenhuma sessão conectada</div>';
            this._sessionHtml = null;
            this.renderHeaderSession();
            return;
        }

        const hasRealSessions = this.sessions.some(s => s.sessionId !== 'default');
        const base = hasRealSessions
            ? this.sessions.filter(s => s.sessionId !== 'default' || s.isActive || (s.messageCount || 0) > 0 || s.utteranceCount > 0)
            : this.sessions;
        // filtro por nome/prévia, só com muitas sessões
        const showFilter = base.length >= U.FILTER_MIN_SESSIONS;
        if (this.sessionFilterWrap) this.sessionFilterWrap.hidden = !showFilter;
        const visible = showFilter ? U.filterSessions(base, this.sessionFilterText, s => this.sessionDisplayLabel(s)) : base;

        const selected = this.sessions.find(s => s.key === this.selectedSessionKey);
        if (selected && selected.agentId) this.expandedGroups.add(selected.sessionId);

        const row = (session, subCount) => {
            const isActive = session.key === this.selectedSessionKey;
            const isSub = !!session.agentId;
            const label = this.sessionDisplayLabel(session);
            const pending = Math.max(this.unreadCounts[session.key] || 0, session.pendingCount || 0);
            const dot = U.dotState(session);
            const preview = U.previewLine(session);
            const when = session.lastMessageAt || session.lastActivity || session.lastHookAt;
            const time = U.shortTime(when);
            const sub = preview || (dot === 'alive' ? 'ouvindo' : '');
            const classes = ['session-item'];
            if (isActive) classes.push('active');
            if (isSub) classes.push('sub-agent');
            const dotTip = U.DOT_TITLES[dot];
            let html = `<div class="${classes.join(' ')}" role="listitem" tabindex="0" data-session-key="${this.escapeHtml(session.key).replace(/"/g, '&quot;')}" title="${this.escapeHtml(label)} — ${dotTip}${preview ? '\n' + this.escapeHtml(preview) : ''}"${isActive ? ' aria-current="true"' : ''}>`;
            html += `<span class="session-avatar" aria-hidden="true">${this.escapeHtml(U.avatarText(label))}<span class="waiter-dot ${dot}" title="${dotTip}"></span></span>`;
            html += `<span class="session-text"><span class="session-top"><span class="session-label">${this.escapeHtml(label)}</span>`;
            html += `<span class="session-time">${this.escapeHtml(time)}</span></span>`;
            html += `<span class="session-sub">${this.escapeHtml(sub)}</span></span>`;
            if (session.inCall) html += `<span class="session-call" title="Em chamada" aria-label="Em chamada">${window.Icons ? window.Icons.icon('phone', 14) : ''}</span>`;
            if (subCount) {
                const open = this.expandedGroups.has(session.sessionId);
                const t = `${open ? 'Recolher' : 'Mostrar'} ${subCount} agente(s)`;
                html += `<button type="button" class="session-expand" data-group="${this.escapeHtml(session.sessionId)}" aria-expanded="${open}" aria-label="${t}" title="${t}">${window.Icons ? window.Icons.icon('chevronRight', 14) : '▸'}</button>`;
            }
            if (pending > 0) html += `<span class="session-badge" title="pendentes">${pending}</span>`;
            if (!isSub) html += `<button type="button" class="session-menu-btn" aria-haspopup="menu" aria-expanded="false" aria-label="Mais ações da sessão ${this.escapeHtml(label)}" title="Mais ações">${window.Icons ? window.Icons.icon('more', 16) : '⋮'}</button>`;
            return html + '</div>';
        };

        const renderGroup = (g, idle) => {
            let h = `<div class="session-group${idle ? ' idle' : ''}">`;
            if (g.main) h += row(g.main, g.subs.length);
            if (!g.main || this.expandedGroups.has(g.main.sessionId)) g.subs.forEach(sub => { h += row(sub, 0); });
            return h + '</div>';
        };
        const { live, idle } = U.partitionGroups(U.groupSessions(visible));
        let html = '';
        live.forEach(g => { html += renderGroup(g, false); });
        if (idle.length) {
            // com filtro ativo a seção abre sozinha, para não esconder resultados
            const open = this.showIdleSessions || !!this.sessionFilterText.trim();
            const t = `${open ? 'Recolher' : 'Mostrar'} sessões inativas`;
            html += '<div class="session-idle-head">';
            html += `<button type="button" class="session-idle-toggle" aria-expanded="${open}" title="${t}"><span aria-hidden="true">${window.Icons ? window.Icons.icon('chevronRight', 14) : '▸'}</span>Inativas (${idle.length})</button>`;
            html += `<button type="button" class="session-idle-clear" title="Excluir todas as sessões inativas">limpar</button>`;
            html += '</div>';
            if (open) idle.forEach(g => { html += renderGroup(g, true); });
        }

        // Só mexe no DOM se algo mudou (preserva o foco do teclado)
        if (html !== this._sessionHtml) {
            const ae = document.activeElement;
            const focusKey = ae && this.sessionList.contains(ae) && ae.dataset ? ae.dataset.sessionKey : null;
            this._sessionHtml = html;
            this.sessionList.innerHTML = html;
            if (focusKey) {
                const again = Array.from(this.sessionList.querySelectorAll('.session-item')).find(el => el.dataset.sessionKey === focusKey);
                if (again) again.focus();
            }
        }
        this.renderHeaderSession();
    }

    // Menu ⋮ da sessão (uma única ação por enquanto: excluir)
    openSessionMenu(btn, key) {
        this.closeSessionMenu();
        const menu = document.createElement('div');
        menu.className = 'session-menu';
        menu.setAttribute('role', 'menu');
        menu.innerHTML = `<button type="button" role="menuitem">${window.Icons ? window.Icons.icon('trash', 16) : ''}Excluir sessão</button>`;
        document.body.appendChild(menu);
        const r = btn.getBoundingClientRect();
        menu.style.top = `${Math.min(r.bottom + 4, window.innerHeight - menu.offsetHeight - 8)}px`;
        menu.style.left = `${Math.max(8, Math.min(r.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8))}px`;
        btn.setAttribute('aria-expanded', 'true');
        this._sessionMenu = { menu, btn };
        const item = menu.querySelector('button');
        item.focus();
        item.addEventListener('click', () => { this.closeSessionMenu(); this.deleteSession(key); });
        this._menuOutside = (e) => { if (!menu.contains(e.target)) this.closeSessionMenu(); };
        this._menuKey = (e) => { if (e.key === 'Escape') { const b = btn; this.closeSessionMenu(); b.focus(); } };
        setTimeout(() => document.addEventListener('mousedown', this._menuOutside), 0);
        document.addEventListener('keydown', this._menuKey);
    }

    closeSessionMenu() {
        if (!this._sessionMenu) return;
        this._sessionMenu.menu.remove();
        this._sessionMenu.btn.setAttribute('aria-expanded', 'false');
        this._sessionMenu = null;
        document.removeEventListener('mousedown', this._menuOutside);
        document.removeEventListener('keydown', this._menuKey);
    }

    async deleteSession(key) {
        const session = this.sessions.find(s => s.key === key);
        if (!session) return;
        const label = this.sessionDisplayLabel(session);
        const msg = `Excluir a sessão "${label}"?\n\n` +
            '• Ela sai da lista e as falas pendentes dela são descartadas.\n' +
            '• O waiter dela é encerrado: o Claude dessa sessão para de acordar por voz até um novo Stop hook iniciar outro.\n' +
            '• O terminal e a sessão do Claude NÃO são fechados; se ela voltar a mandar hooks, reaparece na lista.';
        if (!window.confirm(msg)) return;
        try {
            const res = await fetch(`${this.baseUrl}/api/sessions/${encodeURIComponent(key)}`, { method: 'DELETE' });
            if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
        } catch (error) {
            this.debugLog('Failed to delete session:', error);
        }
        this.loadSessions();
    }

    async deleteIdleSessions() {
        const idle = this.sessions.filter(s => !s.agentId && window.SessionUtils.isInactive(s));
        if (!idle.length) return;
        const pending = idle.reduce((n, s) => n + (s.pendingCount || 0), 0);
        const msg = `Excluir ${idle.length} sessão(ões) inativa(s)?\n\n` +
            (pending ? `${pending} fala(s) pendente(s) serão descartadas.\n` : '') +
            'Sessões que voltarem a mandar hooks reaparecem na lista. Nenhum terminal é fechado.';
        if (!window.confirm(msg)) return;
        await Promise.all(idle.map(s => fetch(`${this.baseUrl}/api/sessions/${encodeURIComponent(s.key)}`, { method: 'DELETE' }).catch(() => {})));
        this.loadSessions();
    }

    sessionDisplayLabel(session) {
        if (session.agentId) return session.agentType || session.agentId || 'sub-agent';
        return session.label || this.formatSessionLabel(session.sessionId);
    }

    // Barra superior: nome da sessão atual + ponto do waiter + estado
    renderHeaderSession() {
        if (!this.currentSessionLabel) return;
        const session = this.sessions.find(x => x.key === this.selectedSessionKey);
        const label = session ? this.sessionDisplayLabel(session) : 'Sessões';
        this.currentSessionLabel.textContent = label;
        const dot = window.SessionUtils.dotState(session);
        if (this.headerWaiterDot) {
            this.headerWaiterDot.className = 'waiter-dot ' + dot;
            this.headerWaiterDot.title = window.SessionUtils.DOT_TITLES[dot];
        }
    }

    formatSessionLabel(sessionId) {
        if (sessionId === 'default') {
            const hasReal = this.sessions.some(s => s.sessionId !== 'default');
            return hasReal ? 'Sem vínculo' : 'Sessão principal';
        }
        // Truncate long session IDs
        if (sessionId.length > 16) return sessionId.substring(0, 8) + '...';
        return sessionId;
    }

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    switchActiveSession(key) {
        this.stopReplyPlayback();
        this.selectedSessionKey = key;
        this.conversationReady = false;
        // Notify server-side speech recognition which session to target
        if (this.audioWs && this.audioWs.readyState === WebSocket.OPEN) {
            this.audioWs.send(JSON.stringify({ type: 'select-session', sessionKey: key }));
        }
        // Clear unread for this session
        delete this.unreadCounts[key];
        // Clear existing messages so the new session's messages replace them
        this.conversationMessages.querySelectorAll('.message-bubble').forEach(el => el.remove());
        // Reload conversation for selected session
        this.loadData();
        this.renderSessionList();
        if (this.usagePanel) { this.usagePanel.refresh(); this.usagePanel.refreshLimit(); }
    }

    loadPreferences() {
        // Load speech rate
        const savedRate = localStorage.getItem('speechRate');
        if (savedRate) {
            this.speechRate = parseFloat(savedRate);
            if (this.speechRateSlider) this.speechRateSlider.value = this.speechRate.toString();
            if (this.speechRateInput) this.speechRateInput.value = this.speechRate.toFixed(1);
        }

        // Load recognition mode
        const savedRecognitionMode = localStorage.getItem('recognitionMode');
        if (savedRecognitionMode) {
            this.recognitionMode = savedRecognitionMode;
        }

        // Load feedback sound mode
        const VALID_FEEDBACK_MODES = ['continuous', 'once', 'off'];
        const savedFeedbackMode = localStorage.getItem('feedbackSoundMode');
        if (savedFeedbackMode && VALID_FEEDBACK_MODES.includes(savedFeedbackMode) && this.feedbackSoundModeSelect) {
            this.feedbackSoundModeSelect.value = savedFeedbackMode;
        } else if (savedFeedbackMode && !VALID_FEEDBACK_MODES.includes(savedFeedbackMode)) {
            // Invalid stored value — clear it so default ('continuous') is used
            localStorage.removeItem('feedbackSoundMode');
        }

    }

    async checkServerRecognition() {
        try {
            const response = await fetch(`${this.baseUrl}/api/speech-recognition-available`);
            if (response.ok) {
                const data = await response.json();
                this.serverRecognitionAvailable = data.available;
            }
        } catch (error) {
            this.debugLog('Failed to check server recognition:', error);
            this.serverRecognitionAvailable = false;
        }

        // If server recognition not available, fall back to browser
        if (!this.serverRecognitionAvailable && this.recognitionMode === 'server') {
            this.recognitionMode = 'browser';
        }

        // Update UI
        if (this.recognitionModeSelect) {
            this.recognitionModeSelect.value = this.recognitionMode;
            // Disable server option if not available
            const serverOption = this.recognitionModeSelect.querySelector('option[value="server"]');
            if (serverOption) {
                serverOption.disabled = !this.serverRecognitionAvailable;
                serverOption.textContent = this.serverRecognitionAvailable ? 'Servidor' : 'Servidor (indisponível)';
            }
        }
    }

    /** Whether the active recognition mode uses server-side transcription. */
    get useServerRecognition() {
        return this.recognitionMode === 'server' && this.serverRecognitionAvailable && this.wsConnected;
    }

    setupEventListeners() {
        window.addEventListener('beforeunload', () => {
            this.currentVoiceState = 'inactive';
        });

        // Text input events
        this.messageInput.addEventListener('keydown', (e) => this.handleTextInputKeydown(e));
        this.messageInput.addEventListener('input', () => this.autoGrowTextarea());

        // Microphone button
        this.muteBtn.addEventListener('click', () => this.toggleMute());
        this.callBtn.addEventListener('click', () => this.toggleCall());
        if (this.callWakeBtn) this.callWakeBtn.addEventListener('click', () => this.wakeClaude());
        document.getElementById('callConfirmYes').addEventListener('click', () => this.confirmCallSwitch(true));
        document.getElementById('callConfirmNo').addEventListener('click', () => this.confirmCallSwitch(false));

        // Recognition mode selector
        if (this.recognitionModeSelect) {
            this.recognitionModeSelect.addEventListener('change', (e) => {
                this.recognitionMode = e.target.value;
                localStorage.setItem('recognitionMode', this.recognitionMode);
            });
        }

        // Settings toggle (dropdown)
        this.settingsToggleHeader.addEventListener('click', (e) => {
            e.stopPropagation();
            const open = this.settingsContent.classList.toggle('open');
            this.settingsToggleHeader.setAttribute('aria-expanded', String(open));
        });
        // Close dropdown when clicking outside
        document.addEventListener('click', (e) => {
            if (!this.settingsContent.contains(e.target) && !this.settingsToggleHeader.contains(e.target)) {
                this.settingsContent.classList.remove('open');
                this.settingsToggleHeader.setAttribute('aria-expanded', 'false');
            }
        });

        // Voz do Claude (say -v)
        if (this.systemVoiceSelect) {
            this.loadSystemVoices();
            this.systemVoiceSelect.addEventListener('change', (e) => {
                this.systemVoice = e.target.value;
                localStorage.setItem('systemVoice', this.systemVoice);
                this.syncSelectedVoiceToServer();
            });
        }

        // Speech rate slider
        if (this.speechRateSlider) {
            this.speechRateSlider.addEventListener('input', (e) => {
                this.speechRate = parseFloat(e.target.value);
                this.speechRateInput.value = this.speechRate.toFixed(1);
                localStorage.setItem('speechRate', this.speechRate.toString());
                this.syncSelectedVoiceToServer();
            });
        }

        // Speech rate text input
        if (this.speechRateInput) {
            this.speechRateInput.addEventListener('input', (e) => {
                let value = parseFloat(e.target.value);
                if (!isNaN(value)) {
                    value = Math.max(0.5, Math.min(5, value));
                    this.speechRate = value;
                    this.speechRateSlider.value = value.toString();
                    this.speechRateInput.value = value.toFixed(1);
                    localStorage.setItem('speechRate', this.speechRate.toString());
                    this.syncSelectedVoiceToServer();
                }
            });
        }

        // Feedback sound mode select
        if (this.feedbackSoundModeSelect) {
            this.feedbackSoundModeSelect.addEventListener('change', (e) => {
                localStorage.setItem('feedbackSoundMode', e.target.value);
                this.syncSelectedVoiceToServer();
            });
        }

        // Test TTS button — triggers server-side TTS without side effects
        if (this.testTTSBtn) {
            this.testTTSBtn.addEventListener('click', async () => {
                try {
                    await fetch(`${this.baseUrl}/api/test-voice`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ text: 'This is Voice Mode for Claude Code. How can I help you today?' })
                    });
                } catch (error) {
                    console.error('Failed to test voice:', error);
                }
            });
        }
    }

    async loadData() {
        try {
            // Load full conversation
            const sessionKeyAtStart = this.selectedSessionKey;
            const sessionParam = this.selectedSessionKey ? `&session=${encodeURIComponent(this.selectedSessionKey)}` : '';
            const conversationResponse = await fetch(`${this.baseUrl}/api/conversation?limit=50${sessionParam}`);
            if (conversationResponse.ok) {
                const data = await conversationResponse.json();
                // descarta resposta de uma sessão que já deixou de ser a selecionada
                if ((this.selectedSessionKey || null) !== (sessionKeyAtStart || null)) return;
                this.updateConversation(data.messages);
                this.conversationReady = true;
            }
        } catch (error) {
            console.error('Failed to load data:', error);
        }
    }

    updateConversation(messages) {
        const container = this.conversationMessages;
        const emptyState = container.querySelector('.empty-state');

        if (messages.length === 0) {
            emptyState.style.display = 'flex';
            container.querySelectorAll('.message-bubble').forEach(el => el.remove());
            return;
        }

        emptyState.style.display = 'none';

        const existingIds = new Set();
        container.querySelectorAll('.message-bubble').forEach(bubble => {
            if (bubble.dataset.messageId) existingIds.add(bubble.dataset.messageId);
        });

        const wasAtBottom = this.isUserNearBottom();

        messages.forEach(message => {
            if (!existingIds.has(message.id)) {
                container.appendChild(this.createMessageBubble(message));
                if (message.role === 'assistant') this.notifyArrival();
                return;
            }
            const bubble = container.querySelector(`[data-message-id="${message.id}"]`);
            if (!bubble) return;
            if (message.role === 'assistant') {
                this.refreshAssistantText(bubble, message);
                this.decorateAssistantBubble(bubble, message);
            }
            if (message.role === 'user' && message.status) this.updateUserStatus(bubble, message);
        });

        if (wasAtBottom) this.scrollToBottom();
    }

    // O texto canônico (Markdown completo) chega pelo /api/conversation; o evento SSE traz só um rascunho.
    refreshAssistantText(bubble, message) {
        if (message.provisional || typeof message.text !== 'string') return;
        if (this.messageTexts.get(message.id) === message.text) return;
        this.renderAssistantText(bubble, message.id, message.text);
    }

    renderAssistantText(bubble, messageId, text) {
        const el = bubble.querySelector('.message-text');
        if (!el) return;
        this.messageTexts.set(messageId, text);
        if (window.renderMarkdown) {
            el.classList.add('markdown');
            const html = window.renderMarkdown(text);
            el.innerHTML = html;
            bubble.classList.toggle('wide', /class="[^"]*\b(table-wrap|code-block)\b/.test(html));
        } else {
            el.textContent = text;
        }
    }

    statusLabel(status) {
        return window.VoiceState ? window.VoiceState.statusLabel(status) : String(status || '');
    }

    updateUserStatus(bubble, message) {
        const statusEl = bubble.querySelector('.message-status');
        if (!statusEl) return;
        if (statusEl.classList.contains('pending') && message.status !== 'pending') {
            const actions = statusEl.querySelector('.pending-actions');
            if (actions) actions.remove();
        }
        statusEl.className = `message-status ${message.status}`;
        const statusText = statusEl.querySelector('span:last-child');
        if (statusText) statusText.textContent = this.statusLabel(message.status);
    }

    iconButton(icon, label, cls, size) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = cls;
        if (window.Icons) b.innerHTML = window.Icons.icon(icon, size || 14);
        this.tip(b, label);
        return b;
    }

    createMessageBubble(message) {
        const bubble = document.createElement('div');
        bubble.className = `message-bubble ${message.role}`;
        bubble.dataset.messageId = message.id;

        if (message.role === 'user' && message.attachments && message.attachments.length) {
            bubble.appendChild(this.renderBubbleAttachments(message.attachments));
        }

        const messageText = document.createElement('div');
        messageText.className = 'message-text';
        messageText.textContent = message.text || '';
        bubble.appendChild(messageText);

        const messageMeta = document.createElement('div');
        messageMeta.className = 'message-meta';

        const timestamp = document.createElement('span');
        timestamp.className = 'message-timestamp';
        timestamp.textContent = this.formatTimestamp(message.timestamp);
        messageMeta.appendChild(timestamp);

        if (message.role === 'user' && message.status) {
            const statusContainer = document.createElement('div');
            statusContainer.className = `message-status ${message.status}`;

            // Fala pendente: ainda dá para apagar ou editar antes de entregar (M3)
            if (message.status === 'pending') {
                const actions = document.createElement('span');
                actions.className = 'pending-actions';
                const edit = this.iconButton('edit', 'Editar e reenviar', 'msg-icon-btn edit-message-btn', 13);
                edit.onclick = (e) => { e.stopPropagation(); this.editPendingMessage(message.id, message.text); };
                const del = this.iconButton('close', 'Apagar mensagem pendente', 'msg-icon-btn delete-message-btn', 13);
                del.onclick = (e) => { e.stopPropagation(); this.deleteMessage(message.id); };
                actions.appendChild(edit);
                actions.appendChild(del);
                statusContainer.appendChild(actions);
            }

            const statusText = document.createElement('span');
            statusText.textContent = this.statusLabel(message.status);
            statusContainer.appendChild(statusText);
            messageMeta.appendChild(statusContainer);
        }

        bubble.appendChild(messageMeta);

        // Barra de ações do balão (aparece no hover/foco; não ocupa espaço)
        const actions = document.createElement('div');
        actions.className = 'bubble-actions';
        const copy = this.iconButton('copy', 'Copiar mensagem', 'icon-btn copy-btn', 14);
        if (window.Icons) copy.innerHTML = window.Icons.icon('copy', 14, 'class="ic-copy"') + window.Icons.icon('check', 14, 'class="ic-check"');
        actions.appendChild(copy);
        bubble.appendChild(actions);

        if (message.role === 'assistant') {
            this.renderAssistantText(bubble, message.id, message.text || '');
            this.decorateAssistantBubble(bubble, message);
        } else {
            this.messageTexts.set(message.id, message.text || '');
        }

        return bubble;
    }

    renderBubbleAttachments(attachments) {
        const wrap = document.createElement('div');
        wrap.className = 'bubble-attachments';
        const fmt = window.Attachments ? window.Attachments.formatSize : (n) => n + ' B';
        attachments.forEach((a) => {
            if (a.kind === 'image') {
                const img = document.createElement('img');
                img.src = `${this.baseUrl}${a.url}`;
                img.dataset.full = img.src;
                img.alt = a.name;
                img.title = `${a.name} · ${fmt(a.size)}`;
                wrap.appendChild(img);
            } else {
                const chip = document.createElement('a');
                chip.className = 'file-chip';
                chip.href = `${this.baseUrl}${a.url}`;
                chip.target = '_blank';
                chip.rel = 'noopener noreferrer';
                chip.textContent = `${a.name} · ${fmt(a.size)}`;
                wrap.appendChild(chip);
            }
        });
        return wrap;
    }

    initializeTerminalModal() {
        this.terminalModal = document.getElementById('terminalModal');
        if (!this.terminalModal) return;
        this.terminalModalBody = document.getElementById('terminalModalBody');
        this.terminalModalDialog = this.terminalModal.querySelector('.modal');
        this.terminalRawText = '';
        document.getElementById('terminalModalClose').addEventListener('click', () => this.closeTerminalModal());
        const copyAll = document.getElementById('terminalCopyAll');
        copyAll.addEventListener('click', async () => {
            this.flashCopied(copyAll, await this.copyText(this.terminalRawText));
        });
        // Fecha ao clicar no fundo
        this.terminalModal.addEventListener('mousedown', (e) => {
            if (e.target === this.terminalModal) this.closeTerminalModal();
        });
        // Copiar bloco de código / tabela (delegado, no modal e nos balões)
        this.terminalModalBody.addEventListener('click', (e) => this.handleCopyClick(e));
        this.conversationMessages.addEventListener('click', (e) => this.handleCopyClick(e));
        // Esc fecha; Tab fica dentro do modal
        this.terminalModal.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                this.closeTerminalModal();
            } else if (e.key === 'Tab') {
                const focusable = Array.from(this.terminalModalDialog.querySelectorAll('button, [href], [tabindex]:not([tabindex="-1"])'))
                    .filter(el => !el.disabled && el.offsetParent !== null);
                if (!focusable.length) { e.preventDefault(); return; }
                const first = focusable[0], last = focusable[focusable.length - 1];
                const active = document.activeElement;
                if (e.shiftKey && (active === first || active === this.terminalModalDialog)) {
                    e.preventDefault(); last.focus();
                } else if (!e.shiftKey && active === last) {
                    e.preventDefault(); first.focus();
                }
            }
        });
        // Botão "Texto do terminal" dos balões (delegado)
        this.conversationMessages.addEventListener('click', (e) => {
            const btn = e.target.closest('.terminal-text-btn');
            if (!btn) return;
            const bubble = btn.closest('.message-bubble');
            const text = bubble && this.terminalTexts.get(bubble.dataset.messageId);
            if (text) this.openTerminalModal(text, btn);
        });
    }

    openTerminalModal(text, opener) {
        this.terminalRawText = text;
        this.terminalOpener = opener || document.activeElement;
        this.terminalModalBody.innerHTML = window.renderMarkdown ? window.renderMarkdown(text) : '';
        if (!window.renderMarkdown) this.terminalModalBody.textContent = text;
        this.terminalModal.hidden = false;
        this.terminalModalBody.scrollTop = 0;
        this.terminalModalDialog.focus();
    }

    closeTerminalModal() {
        this.terminalModal.hidden = true;
        if (this.terminalOpener && this.terminalOpener.focus) this.terminalOpener.focus();
    }

    async copyText(text) {
        try {
            if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch (e) { /* cai no plano B */ }
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            return ok;
        } catch (e) {
            return false;
        }
    }

    // Tabela copiada como TSV (cola direto em planilha)
    tableToTsv(table) {
        return Array.from(table.rows).map(r => Array.from(r.cells).map(c => c.textContent.replace(/[\t\r\n]+/g, ' ').trim()).join('\t')).join('\n');
    }

    async handleCopyClick(e) {
        const btn = e.target.closest('.copy-btn, .copy-code-btn, .copy-table-btn');
        if (!btn || btn.id === 'terminalCopyAll') return;
        let text = '';
        if (btn.classList.contains('copy-code-btn')) {
            const code = btn.closest('.code-block').querySelector('code');
            text = code ? code.textContent : '';
        } else if (btn.classList.contains('copy-table-btn')) {
            text = this.tableToTsv(btn.closest('.table-wrap').querySelector('table'));
        } else {
            const bubble = btn.closest('.message-bubble');
            text = (bubble && this.messageTexts.get(bubble.dataset.messageId)) || '';
        }
        this.flashCopied(btn, await this.copyText(text));
    }

    // Feedback: o ícone vira ✓ por 1,2 s (troca de ícone, sem mudar o layout)
    flashCopied(btn, ok) {
        if (!ok) { this.toast('Não foi possível copiar.', 'danger'); return; }
        btn.classList.add('copied');
        clearTimeout(btn._flash);
        btn._flash = setTimeout(() => btn.classList.remove('copied'), 1200);
    }

    // Acrescenta/atualiza botão de terminal, contador de tokens e custo da voz no balão do assistente
    decorateAssistantBubble(bubble, message) {
        const meta = bubble.querySelector('.message-meta');
        if (!meta) return;
        const playback = this.playbackMessages.get(message.id);
        if (playback) {
            if (typeof message.spokenText === 'string') playback.spokenText = message.spokenText;
            this.renderPlaybackStatus(bubble, message.id);
        }
        // O texto do terminal só vira ação quando difere do balão (fallback sem speak)
        const terminalDiffers = message.terminalText && String(message.terminalText).trim() !== String(message.text || '').trim();
        if (terminalDiffers) {
            this.terminalTexts.set(message.id, message.terminalText);
            const actions = bubble.querySelector('.bubble-actions');
            if (actions && !actions.querySelector('.terminal-text-btn')) {
                actions.insertBefore(this.iconButton('terminal', 'Ver o texto que apareceu no terminal', 'icon-btn terminal-text-btn', 14), actions.firstChild);
            }
        }
        if (message.usage && window.UsagePanel) {
            const u = message.usage;
            const up = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
            let el = meta.querySelector('.message-usage');
            if (!el) {
                el = document.createElement('span');
                el.className = 'message-usage';
                meta.appendChild(el);
            }
            const fmt = window.UsagePanel.fmt;
            el.textContent = `↑ ${fmt(up)} · ↓ ${fmt(u.output_tokens)}`;
            el.title = `Entrada ${fmt(u.input_tokens)} · cache lido ${fmt(u.cache_read_input_tokens)} · cache gravado ${fmt(u.cache_creation_input_tokens)} · ${u.calls} chamada(s). A voz em si não gasta tokens: o custo é o modelo lendo o contexto.`;
        }
        if (message.voiceCost && window.UsagePanel) {
            const v = message.voiceCost;
            let el = meta.querySelector('.voice-cost');
            if (!el) {
                el = document.createElement('span');
                el.className = 'voice-cost';
                meta.appendChild(el);
            }
            const pct = (x) => (x * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
            el.innerHTML = (window.Icons ? window.Icons.icon('bolt', 11) : '') + `<span>${v.pctOfTurn == null ? '—' : pct(v.pctOfTurn) + '%'}</span>`;
            el.title = `custo da voz neste turno (vs. 1 chamada digitada): ${window.UsagePanel.voiceText({ calls: v.calls, pctOfTurn: v.pctOfTurn, pctOf5h: v.pctOf5h })}`;
            el.setAttribute('aria-label', el.title);
        }
    }

    isUserNearBottom() {
        const container = this.conversationContainer;
        return container.scrollHeight - container.scrollTop - container.clientHeight < 50;
    }

    scrollToBottom() {
        this.conversationContainer.scrollTo({
            top: this.conversationContainer.scrollHeight,
            behavior: 'smooth'
        });
    }

    formatTimestamp(timestamp) {
        const date = new Date(timestamp);
        return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    }

    // Text input handling
    handleTextInputKeydown(e) {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            this.sendTypedMessage();
        }
        // Shift+Enter allows new line
    }

    autoGrowTextarea() {
        const textarea = this.messageInput;
        textarea.style.height = 'auto';
        textarea.style.height = Math.min(textarea.scrollHeight, 120) + 'px';
    }

    async sendTypedMessage() {
        const text = this.messageInput.value.trim();
        const tray = this.attachTray;
        if (this.isInterimText) return;
        if (tray && tray.busy) { this.toast('Aguarde o anexo terminar de enviar.'); return; }
        const hasAttachments = !!(tray && tray.items.length);
        if (!text && !hasAttachments) return;

        this.messageInput.value = '';
        this.messageInput.style.height = 'auto';

        const ids = hasAttachments ? tray.ids : [];
        const ok = await this.sendMessage(text, ids);
        if (ok) {
            if (hasAttachments) tray.take();
        } else {
            // falhou: devolve o texto digitado (anexos continuam na bandeja)
            this.messageInput.value = text;
            this.autoGrowTextarea();
            this.toast('Não foi possível enviar a mensagem.', 'danger');
        }
    }

    async sendMessage(text, attachmentIds) {
        try {
            const payload = { text, timestamp: new Date().toISOString(), session: this.selectedSessionKey };
            if (attachmentIds && attachmentIds.length) payload.attachments = attachmentIds;
            const response = await fetch(`${this.baseUrl}/api/potential-utterances`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            if (response.ok) {
                this.loadData();
                return true;
            }
            return false;
        } catch (error) {
            console.error('Failed to send message:', error);
            return false;
        }
    }

    // Voice dictation
    toggleVoiceDictation() {
        if (this.isListening) {
            this.stopVoiceDictation();
        } else {
            this.startVoiceDictation();
        }
    }

    async startVoiceDictation() {
        try {
            if (this.isInterimText) {
                this.messageInput.value = '';
                this.isInterimText = false;
            }

            this.isListening = true;
            this.captureMuted = false;
            this.renderVoiceControls();

            // Unlock AudioPlayer on user gesture (iOS Safari requirement)
            await this.audioPlayer.unlock();

            // Open WebSocket; audio capture starts from the onopen callback
            this.connectAudioWebSocket();

            // Start browser speech recognition only if NOT using server recognition
            if (!this.useServerRecognition && this.recognition) {
                this.recognition.start();
            }

            // Activate voice input and voice responses when mic is on
            await this.updateVoiceActive(true);
        } catch (e) {
            console.error('Failed to start recognition:', e);
            this.toast('Não foi possível iniciar o reconhecimento de voz.', 'danger');
        }
    }

    async stopVoiceDictation() {
        this.isListening = false;
        this.resetCallState(); // fechar o microfone encerra a chamada
        if (this.recognition) {
            this.recognition.stop();
        }
        this.renderVoiceControls();

        // Send any accumulated text in the input (from browser recognition)
        const text = this.messageInput.value.trim();
        if (text && !this.isInterimText) {
            await this.sendMessage(text);
            this.messageInput.value = '';
        }

        this.isInterimText = false;
        this.messageInput.style.height = 'auto';

        // Stop audio capture and disconnect WebSocket
        this.stopAudioCapture();
        this.disconnectAudioWebSocket();

        // Deactivate voice input and voice responses when mic is turned off
        await this.updateVoiceActive(false);
    }

    initializeSpeechRecognition() {
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

        if (!SpeechRecognition) {
            console.error('Speech recognition not supported');
            return;
        }

        this.recognition = new SpeechRecognition();
        this.recognition.continuous = true;
        this.recognition.interimResults = true;
        this.recognition.lang = 'pt-BR';

        this.recognition.onresult = (event) => {
            // Skip browser recognition results when using server recognition
            if (this.useServerRecognition || this.captureMuted) return;
            if (Array.from(event.results).slice(event.resultIndex).some(r => r[0].transcript.trim())) this.noteUserSpeech();
            this.recognitionRetryDelay = 0;

            let interimTranscript = '';

            for (let i = event.resultIndex; i < event.results.length; i++) {
                const transcript = event.results[i][0].transcript;

                if (event.results[i].isFinal) {
                    this.isInterimText = false;
                    const finalText = transcript.trim();
                    this.sendMessage(finalText);
                    this.messageInput.value = '';
                } else {
                    interimTranscript += transcript;
                }
            }

            if (interimTranscript) {
                this.messageInput.value = interimTranscript;
                this.isInterimText = true;
                this.autoGrowTextarea();
            }
        };

        // Only errors that will not go away on retry turn the mic off; transient ones
        // (no-speech, aborted, network) end the session and onend restarts it.
        const FATAL_SPEECH_ERRORS = ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'];
        this.recognitionRetryDelay = 0;
        this.recognition.onerror = (event) => {
            if (FATAL_SPEECH_ERRORS.includes(event.error)) {
                console.error('Speech error:', event.error);
                this.stopVoiceDictation();
                return;
            }
            if (event.error !== 'no-speech') console.warn('Speech error (retrying):', event.error);
            // Back off on repeated network failures so the restart does not spin.
            this.recognitionRetryDelay = event.error === 'network' ? Math.min(5000, (this.recognitionRetryDelay || 500) * 2) : 0;
        };

        this.recognition.onend = () => {
            // Only restart browser recognition if listening and not using server
            if (!this.isListening || this.useServerRecognition || this.captureMuted) return;
            const delay = this.recognitionRetryDelay || 0;
            setTimeout(() => {
                if (!this.isListening || this.useServerRecognition || this.captureMuted) return;
                try {
                    this.recognition.start();
                } catch (e) {
                    console.error('Failed to restart recognition:', e);
                    this.stopVoiceDictation();
                }
            }, delay);
        };
    }

    async deleteMessage(messageId) {
        try {
            const response = await fetch(`${this.baseUrl}/api/utterances/${messageId}`, {
                method: 'DELETE'
            });

            if (response.ok) {
                const bubble = this.conversationMessages.querySelector(`[data-message-id="${messageId}"]`);
                if (bubble) bubble.remove();
                this.messageTexts.delete(messageId);
                this.loadData();
                return true;
            }
            let reason = '';
            try { reason = (await response.json()).error || ''; } catch (e) { /* sem corpo */ }
            this.toast(reason ? `Não foi possível apagar: ${reason}` : 'Não foi possível apagar (já entregue?).', 'danger');
            this.loadData();
        } catch (error) {
            console.error('Failed to delete message:', error);
        }
        return false;
    }

    // Edita uma fala pendente: apaga da fila e devolve o texto ao campo para reenviar como nova fala
    async editPendingMessage(messageId, text) {
        if (await this.deleteMessage(messageId)) {
            this.messageInput.value = text || '';
            this.autoGrowTextarea();
            this.messageInput.focus();
        }
    }

    async updateVoiceActive(active) {
        try {
            await fetch(`${this.baseUrl}/api/voice-active`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ active })
            });
        } catch (error) {
            console.error('Failed to update voice active state:', error);
        }
    }

    // Preenche o seletor com as vozes instaladas no macOS; vozes em português primeiro
    async loadSystemVoices() {
        try {
            const res = await fetch(`${this.baseUrl}/api/system-voices`);
            if (!res.ok) return;
            const { voices } = await res.json();
            const rank = (v) => (v.locale.startsWith('pt_') ? 0 : 1);
            const sorted = [...voices].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
            for (const v of sorted) {
                const opt = document.createElement('option');
                opt.value = v.name;
                opt.textContent = `${v.name} (${v.locale})`;
                this.systemVoiceSelect.appendChild(opt);
            }
            if (this.systemVoice && !voices.some(v => v.name === this.systemVoice)) this.systemVoice = '';
            this.systemVoiceSelect.value = this.systemVoice;
            if (this.systemVoice) this.syncSelectedVoiceToServer();
        } catch (error) {
            this.debugLog('Failed to load system voices:', error);
        }
    }

    async syncSelectedVoiceToServer() {
        try {
            await fetch(`${this.baseUrl}/api/selected-voice`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ selectedVoice: this.systemVoice ? `system:${this.systemVoice}` : 'system', speechRate: Math.round(this.speechRate * 200), feedbackSoundMode: this.feedbackSoundModeSelect ? this.feedbackSoundModeSelect.value : 'continuous' })
            });
        } catch (error) {
            this.debugLog('Failed to sync selected voice to server:', error);
        }
    }

    async syncVoiceStateToServer() {
        // Re-send current browser voice state to the server after a session reset.
        // Only a listening tab reports: a second, idle tab reconnecting must not turn
        // the voice off for the tab that is listening.
        if (this.isListening) await this.updateVoiceActive(true);
        await this.syncSelectedVoiceToServer();
    }

    async loadBackgroundEnforcement() {
        try {
            const response = await fetch(`${this.baseUrl}/api/background-voice-enforcement`);
            if (response.ok) {
                const data = await response.json();
                if (this.backgroundEnforcementToggle) {
                    this.backgroundEnforcementToggle.checked = data.enabled;
                }
                localStorage.setItem('backgroundVoiceEnforcement', data.enabled.toString());
            }
        } catch (error) {
            this.debugLog('Failed to load background enforcement:', error);
        }
    }

    async updateBackgroundEnforcement(enabled) {
        try {
            localStorage.setItem('backgroundVoiceEnforcement', enabled.toString());
            await fetch(`${this.baseUrl}/api/background-voice-enforcement`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled })
            });
        } catch (error) {
            console.error('Failed to update background enforcement:', error);
        }
    }

    // ── WebSocket audio capture ──────────────────────────────────────

    connectAudioWebSocket() {
        if (this.audioWs && (this.audioWs.readyState === WebSocket.OPEN || this.audioWs.readyState === WebSocket.CONNECTING)) {
            return; // Already connected or connecting
        }

        const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${location.host}/ws/audio`;
        console.log('[WS] Connecting to', wsUrl);

        this.audioWs = new WebSocket(wsUrl);
        this.audioWs.binaryType = 'arraybuffer';

        this.audioWs.onopen = () => {
            console.log('[WS] Connected');
            this.wsConnected = true;
            this.wsReconnectDelay = 1000; // Reset backoff on successful connect
            // Sync browser's selected session to server on WS connect/reconnect
            if (this.selectedSessionKey) {
                this.audioWs.send(JSON.stringify({ type: 'select-session', sessionKey: this.selectedSessionKey }));
            }
            // Start audio capture now that the WS connection is ready
            this.startAudioCapture();
        };

        this.audioWs.onmessage = (event) => {
            if (typeof event.data === 'string') {
                try {
                    const msg = JSON.parse(event.data);
                    this.handleWsMessage(msg);
                } catch (e) {
                    console.error('[WS] Failed to parse message:', e);
                }
            } else if (event.data instanceof ArrayBuffer) {
                // Binary frame = TTS audio PCM data
                this.handleAudioChunk(event.data);
            }
        };

        this.audioWs.onclose = () => {
            console.log('[WS] Disconnected');
            this.wsConnected = false;
            this.audioWs = null;
            // Reset TTS playback state and unmute mic on disconnect
            this.stopReplyPlayback();
            this._micMuted = false;
            // Reconnect if still listening
            if (this.isListening) {
                this.scheduleWsReconnect();
            }
        };

        this.audioWs.onerror = (err) => {
            console.error('[WS] Error:', err);
        };
    }

    handleAudioChunk(pcm) {
        const incoming = this.incomingAudio;
        if (incoming && !incoming.skip && this.audioPlayer.ttsActive) {
            if (!incoming.isSfx && this.userIsSpeaking()) {
                incoming.skip = true;
                this.stopReplyPlayback();
                this.setPlaybackStatus(incoming.messageId, 'unread', true);
            } else {
                this.audioPlayer.playPCMChunk(pcm);
                if (!incoming.isSfx && this.audioPlayer.scheduledSources.length && !this.currentPlayback) {
                    this.currentPlayback = { messageId: incoming.messageId, audioId: incoming.audioId };
                    this.setPlaybackStatus(incoming.messageId, 'playing');
                }
            }
        }
    }

    handleWsMessage(msg) {
        switch (msg.type) {
            case 'transcript-interim':
                // Display interim transcript in the message input (display only)
                if (this.useServerRecognition) {
                    if (msg.text && msg.text.trim()) this.noteUserSpeech();
                    this.messageInput.value = msg.text;
                    this.isInterimText = true;
                    this.autoGrowTextarea();
                }
                break;
            case 'transcript-final':
                // Server already created the utterance — just display it
                if (this.useServerRecognition) {
                    if (msg.text && msg.text.trim()) this.noteUserSpeech();
                    this.messageInput.value = '';
                    this.isInterimText = false;
                    this.messageInput.style.height = 'auto';
                    // Refresh conversation to show the new message
                    this.loadData();
                }
                break;
            case 'tts-start': {
                const isSfx = msg.kind === 'sfx';
                const state = this.playbackMessages.get(msg.messageId);
                if (!isSfx && !state) this.setPlaybackStatus(msg.messageId, 'unread');
                const skip = isSfx ? this.userIsSpeaking() || this.audioPlayer.isPlaying() || !!this.currentPlayback
                    : this.userIsSpeaking() || !!state?.deferred || !!this.currentPlayback?.utterance;
                this.incomingAudio = { ...msg, isSfx, skip };
                if (skip) {
                    if (!isSfx) this.setPlaybackStatus(msg.messageId, 'unread', true);
                } else {
                    this.audioPlayer.prepareForPlayback(msg.sampleRate, msg.audioId);
                }
                // Mantém captura ativa: o reconhecimento precisa detectar interrupções.
                break;
            }
            case 'tts-end': {
                const incoming = this.incomingAudio;
                if (!incoming || incoming.audioId !== msg.audioId) break;
                if (!incoming.skip) this.audioPlayer.finishPlayback();
                if (!incoming.isSfx) {
                    if (incoming.skip) this.ackPlayback(msg.audioId);
                    else this._waitForPlaybackThenAck(msg.audioId, incoming.messageId);
                }
                this.incomingAudio = null;
                break;
            }
            case 'tts-clear':
                this.stopReplyPlayback();
                break;
            case 'pong':
                this.debugLog('[WS] Received pong');
                break;
            case 'error':
                console.error('[WS] Server error:', msg.message);
                break;
            default:
                this.debugLog('[WS] Unknown message type:', msg.type);
        }
    }

    // Echo suppression: mute/unmute mic audio streaming
    _muteAudioCapture(mute) {
        this._micMuted = mute;
    }

    ackPlayback(audioId) {
        if (audioId && this.audioWs && this.audioWs.readyState === WebSocket.OPEN) {
            this.audioWs.send(JSON.stringify({ type: 'tts-ack', audioId }));
        }
    }

    _waitForPlaybackThenAck(audioId, messageId) {
        const checkDone = () => {
            if (!this.audioPlayer.isPlaying() || this.currentPlayback?.audioId !== audioId) {
                this.ackPlayback(audioId);
                if (this.currentPlayback?.audioId === audioId) {
                    this.currentPlayback = null;
                    this.setPlaybackStatus(messageId, 'read');
                }
            } else {
                setTimeout(checkDone, 100);
            }
        };
        setTimeout(checkDone, 100);
    }

    userIsSpeaking() { return Date.now() - this.lastUserSpeechAt < 1500; }

    noteUserSpeech() {
        const wasSpeaking = this.isSpeaking();
        this.lastUserSpeechAt = Date.now();
        if (this.incomingAudio && !this.incomingAudio.isSfx) {
            this.incomingAudio.skip = true;
            this.setPlaybackStatus(this.incomingAudio.messageId, 'unread', true);
        }
        this.stopReplyPlayback();
        // Falar por cima corta a TTS e zera a fila do servidor (barge-in)
        if (wasSpeaking) this.clearServerTtsQueue();
    }

    receiveSpokenMessage(data) {
        if (data.sessionKey && this.selectedSessionKey && data.sessionKey !== this.selectedSessionKey) return;
        if (!data.messageId) return;
        const old = this.playbackMessages.get(data.messageId);
        const deferred = this.userIsSpeaking() || !!old?.deferred;
        this.playbackMessages.set(data.messageId, { ...old, text: data.text, status: old?.status || 'unread', deferred });
        this.updateConversation([{ id: data.messageId, role: 'assistant', text: data.text, timestamp: new Date(), provisional: true }]);
    }

    setPlaybackStatus(messageId, status, deferred) {
        if (!messageId) return;
        const old = this.playbackMessages.get(messageId) || {};
        this.playbackMessages.set(messageId, { ...old, status, deferred: deferred ?? old.deferred });
        const bubble = Array.from(this.conversationMessages.querySelectorAll('.message-bubble')).find(b => b.dataset.messageId === messageId);
        if (bubble) this.renderPlaybackStatus(bubble, messageId);
        this.renderPill();
    }

    renderPlaybackStatus(bubble, messageId) {
        const state = this.playbackMessages.get(messageId);
        const meta = bubble.querySelector('.message-meta');
        if (!state || !meta) return;
        if (!state.text) state.text = bubble.querySelector('.message-text').textContent;
        meta.querySelector('.playback-status')?.remove();
        if (state.status === 'read') return;
        const label = document.createElement('span');
        label.className = 'playback-status';
        if (state.status === 'playing') {
            label.textContent = '🔊';
            label.setAttribute('aria-label', 'Lendo mensagem');
        } else {
            label.textContent = state.status === 'interrupted' ? 'interrompida ' : 'não lida ';
            const play = document.createElement('button');
            play.type = 'button';
            play.className = 'replay-btn';
            play.textContent = '▶';
            play.setAttribute('aria-label', 'Ler mensagem em voz alta');
            play.onclick = () => this.replayMessage(messageId);
            label.appendChild(play);
        }
        meta.appendChild(label);
    }

    stopReplyPlayback() {
        const current = this.currentPlayback;
        this.currentPlayback = null;
        if (this.incomingAudio) this.incomingAudio.skip = true;
        this.audioPlayer.clear();
        if (current?.utterance) window.speechSynthesis?.cancel();
        if (current) {
            this.setPlaybackStatus(current.messageId, 'interrupted', true);
            this.ackPlayback(current.audioId);
        }
        this._muteAudioCapture(false);
    }

    replayMessage(messageId) {
        const state = this.playbackMessages.get(messageId);
        // lê só o que é prosa (spokenText); tabelas/código/"não ler" ficam de fora
        const toRead = typeof state?.spokenText === 'string' ? state.spokenText : state?.text;
        if (!toRead || !window.speechSynthesis || this.userIsSpeaking()) return;
        this.stopReplyPlayback();
        const utterance = new SpeechSynthesisUtterance(toRead);
        utterance.lang = 'pt-BR';
        utterance.rate = Math.max(0.25, Math.min(3, this.speechRate / 200));
        const current = { messageId, utterance };
        this.currentPlayback = current;
        utterance.onstart = () => {
            if (this.currentPlayback === current) this.setPlaybackStatus(messageId, 'playing');
        };
        const finish = (status) => {
            if (this.currentPlayback !== current) return;
            this.currentPlayback = null;
            this.setPlaybackStatus(messageId, status, status !== 'read');
        };
        utterance.onend = () => finish('read');
        utterance.onerror = () => finish('interrupted');
        window.speechSynthesis.speak(utterance);
    }

    scheduleWsReconnect() {
        if (this.wsReconnectTimer) return; // Already scheduled
        this.debugLog(`[WS] Reconnecting in ${this.wsReconnectDelay}ms`);
        this.wsReconnectTimer = setTimeout(() => {
            this.wsReconnectTimer = null;
            if (this.isListening) {
                this.connectAudioWebSocket();
            }
        }, this.wsReconnectDelay);
        // Exponential backoff: 1s, 2s, 4s, 8s, max 30s
        this.wsReconnectDelay = Math.min(this.wsReconnectDelay * 2, 30000);
    }

    disconnectAudioWebSocket() {
        if (this.wsReconnectTimer) {
            clearTimeout(this.wsReconnectTimer);
            this.wsReconnectTimer = null;
        }
        if (this.audioWs) {
            this.audioWs.close();
            this.audioWs = null;
        }
    }

    async startAudioCapture() {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    channelCount: 1,
                    echoCancellation: true,
                    autoGainControl: true,
                    noiseSuppression: true,
                }
            });
            this.mediaStream = stream;

            // Create AudioContext at native rate — worklet handles downsampling
            this.audioContext = new AudioContext();
            await this.audioContext.resume(); // Required on iOS after user gesture

            const source = this.audioContext.createMediaStreamSource(stream);
            await this.audioContext.audioWorklet.addModule('/audio-capture-worklet.js');

            this.audioWorkletNode = new AudioWorkletNode(this.audioContext, 'audio-capture-processor');
            this.audioWorkletNode.port.onmessage = (e) => {
                if (e.data.type === 'audio-frame') this.noteMicFrame(e.data.frame);
                if (e.data.type === 'audio-frame' && this.audioWs && this.audioWs.readyState === WebSocket.OPEN && !this._micMuted && !this.captureMuted) {
                    // Convert Float32 [-1,1] to Int16 PCM
                    const float32 = e.data.frame;
                    const pcm16 = new Int16Array(float32.length);
                    for (let i = 0; i < float32.length; i++) {
                        const s = Math.max(-1, Math.min(1, float32[i]));
                        pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
                    }
                    this.audioWs.send(pcm16.buffer);
                }
            };

            source.connect(this.audioWorkletNode);
            // Connect through a silent GainNode to keep the worklet processing
            // without playing captured audio through speakers (avoids feedback)
            const silentGain = this.audioContext.createGain();
            silentGain.gain.value = 0;
            this.audioWorkletNode.connect(silentGain);
            silentGain.connect(this.audioContext.destination);

            // Send audio-start control message
            if (this.audioWs && this.audioWs.readyState === WebSocket.OPEN) {
                this.audioWs.send(JSON.stringify({
                    type: 'audio-start',
                    sampleRate: 16000,
                    channels: 1,
                    encoding: 'pcm16',
                }));
            }

            this.debugLog('[Audio] Capture started, native rate:', this.audioContext.sampleRate);
        } catch (err) {
            console.error('[Audio] Failed to start capture:', err);
        }
    }

    stopAudioCapture() {
        // Send audio-stop control message
        if (this.audioWs && this.audioWs.readyState === WebSocket.OPEN) {
            this.audioWs.send(JSON.stringify({ type: 'audio-stop' }));
        }

        // Clean up AudioWorklet and context
        if (this.audioWorkletNode) {
            this.audioWorkletNode.disconnect();
            this.audioWorkletNode = null;
        }
        if (this.audioContext) {
            this.audioContext.close().catch(() => {});
            this.audioContext = null;
        }
        if (this.mediaStream) {
            this.mediaStream.getTracks().forEach(track => track.stop());
            this.mediaStream = null;
        }

        this.debugLog('[Audio] Capture stopped');
    }
}

// Initialize when page loads
document.addEventListener('DOMContentLoaded', () => {
    new MessengerClient();
});
