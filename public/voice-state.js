// Estado de voz da página (puro, testável): mutado / ouvindo / em chamada + o que Claude faz.
(function (root) {
    // mutado = microfone fechado (ou silenciado dentro da chamada); chamada = mic aberto + chamada ativa
    function voiceMode(s) {
        if (!s.micOpen || s.captureMuted) return 'muted';
        return s.inCall ? 'call' : 'listening';
    }

    function formatCallTime(sec) {
        sec = Math.max(0, Math.floor(sec || 0));
        const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), r = sec % 60;
        const mm = String(m).padStart(2, '0'), ss = String(r).padStart(2, '0');
        return h ? h + ':' + mm + ':' + ss : mm + ':' + ss;
    }

    /**
     * Descreve o que mostrar. s = {micOpen, captureMuted, inCall, callSecs, claudeState}
     * claudeState: estado do servidor (listening|processing|speaking|stopped|inactive).
     * key (para cor/ícone): speaking | processing | call | listening | muted | stopped | idle.
     */
    function describeState(s) {
        const mode = voiceMode(s);
        const t = formatCallTime(s.callSecs);
        let key, label;
        if (s.claudeState === 'speaking') { key = 'speaking'; label = 'Falando'; }
        else if (s.claudeState === 'processing') { key = 'processing'; label = 'Pensando'; }
        else if (mode === 'call') { key = 'call'; label = 'Chamada ' + t; }
        else if (mode === 'listening') { key = 'listening'; label = 'Ouvindo'; }
        else if (s.inCall) { key = 'muted'; label = 'Mutado'; }
        else if (s.claudeState === 'stopped') { key = 'stopped'; label = 'Turno encerrado'; }
        else { key = 'idle'; label = ''; }
        if ((key === 'speaking' || key === 'processing') && s.inCall) label += ' · ' + t;
        return {
            mode: mode,
            key: key,
            label: label,
            pillVisible: key !== 'idle',
            muteLabel: mode === 'muted' ? 'Mutado' : 'Ouvindo',
            callLabel: s.inCall ? t : 'Chamada',
        };
    }

    // Quantiza o RMS (0..1) em 0..4 por barra; cada barra tem um limiar crescente.
    const BAR_THRESHOLDS = [0.004, 0.012, 0.03, 0.07];
    function rmsLevel(rms) {
        let l = 0;
        for (let i = 0; i < BAR_THRESHOLDS.length; i++) if (rms >= BAR_THRESHOLDS[i]) l = i + 1;
        return l;
    }

    // Níveis das n barras. Sem som há mais de 3 s, tudo plano (não finge atividade).
    function levelBars(rms, now, lastSoundAt, n) {
        n = n || 5;
        if (!(rms > 0) || (lastSoundAt != null && now - lastSoundAt > 3000)) return new Array(n).fill(0);
        const lvl = rmsLevel(rms);
        const shape = [0.6, 0.85, 1, 0.85, 0.6]; // perfil: centro mais alto
        const bars = [];
        for (let i = 0; i < n; i++) bars.push(Math.max(lvl > 0 ? 1 : 0, Math.round(lvl * shape[i % shape.length])));
        return bars;
    }

    function rms(frame) {
        if (!frame || !frame.length) return 0;
        let sum = 0;
        for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
        return Math.sqrt(sum / frame.length);
    }

    // Título da aba: "(n) " de respostas não vistas + estado.
    function titleFor(model, unseen, baseTitle) {
        const prefix = unseen > 0 ? '(' + unseen + ') ' : '';
        if (model && model.key !== 'idle' && model.key !== 'stopped') return prefix + model.label + ' — Voz';
        return unseen > 0 ? prefix + 'Voz' : baseTitle;
    }

    const DOT_COLORS = { listening: '#16a34a', call: '#16a34a', speaking: '#6366f1', processing: '#f59e0b', muted: '#6b7280' };

    root.VoiceState = { voiceMode, formatCallTime, describeState, rmsLevel, levelBars, rms, titleFor, DOT_COLORS };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.VoiceState;
})(typeof window !== 'undefined' ? window : globalThis);
