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
     * Descreve o que mostrar. s = {micOpen, captureMuted, inCall, callSecs, claudeState, turnSecs?}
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
        // tempo decorrido do turno (desde o início do Pensando), só na pílula
        if ((key === 'speaking' || key === 'processing') && s.turnSecs != null) label += ' ' + formatCallTime(s.turnSecs);
        return {
            mode: mode,
            key: key,
            label: label,
            // o botão já mostra ouvindo/chamada/mutado: a pílula é só para o que ele não mostra
            pillVisible: key === 'speaking' || key === 'processing',
            muteLabel: mode === 'muted' ? (s.inCall ? 'Mutado na chamada' : 'Mutado') : 'Ouvindo',
            callLabel: s.inCall ? t : 'Chamada',
        };
    }

    // Escala logarítmica do RMS (0..1) em 0..8 degraus: ~0,003 = piso de ruído, 1 = fundo de escala.
    const FLOOR = 0.003, STEPS = 8;
    function rmsLevel(rms) {
        if (!(rms >= FLOOR)) return 0;
        const v = Math.min(1, Math.log(rms / FLOOR) / Math.log(1 / FLOOR));
        return Math.max(1, Math.round(v * STEPS));
    }

    // Níveis das n barras (padrão 9), com perfil mais alto no centro.
    // Sem som há mais de 3 s, tudo plano (não finge atividade).
    function levelBars(rms, now, lastSoundAt, n) {
        n = n || 9;
        if (!(rms > 0) || (lastSoundAt != null && now - lastSoundAt > 3000)) return new Array(n).fill(0);
        const lvl = rmsLevel(rms);
        const c = (n - 1) / 2 || 1;
        const bars = [];
        for (let i = 0; i < n; i++) {
            const shape = 1 - 0.55 * Math.abs(i - c) / c;
            bars.push(lvl > 0 ? Math.max(1, Math.round(lvl * shape)) : 0);
        }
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

    // Rótulos de status das mensagens em pt-BR (o servidor manda o código em inglês)
    const STATUS_LABELS = { pending: 'Pendente', delivered: 'Entregue', responded: 'Respondida', interrupted: 'Interrompida' };
    function statusLabel(status) { return STATUS_LABELS[status] || String(status || ''); }

    const DOT_COLORS = { listening: '#16a34a', call: '#16a34a', speaking: '#6366f1', processing: '#f59e0b', muted: '#6b7280' };

    root.VoiceState = { statusLabel, STATUS_LABELS, voiceMode, formatCallTime, describeState, rmsLevel, levelBars, rms, titleFor, DOT_COLORS };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.VoiceState;
})(typeof window !== 'undefined' ? window : globalThis);
