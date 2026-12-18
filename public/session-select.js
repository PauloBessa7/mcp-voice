// Decide qual sessão a página deve ter selecionada (puro, testável).
(function (root) {
    function isReal(s) { return !!s && s.sessionId !== 'default'; }

    /**
     * Retorna a chave que deve ficar selecionada.
     * - sem seleção: usa a ativa do servidor;
     * - seleção é o placeholder "default" ou não existe mais: migra para a sessão real ativa
     *   (ou, na falta dela, a sessão principal real mais recente);
     * - qualquer outra sessão real existente é escolha deliberada e nunca é sobrescrita.
     */
    function resolveSelectedSession(selectedKey, sessions, activeKey) {
        sessions = sessions || [];
        if (!selectedKey) return activeKey || null;
        const selected = sessions.find(function (s) { return s.key === selectedKey; });
        if (selected && isReal(selected)) return selectedKey;
        // placeholder "default" ou sessão que sumiu
        const active = sessions.find(function (s) { return s.key === activeKey; });
        if (isReal(active)) return active.key;
        const reals = sessions.filter(function (s) { return isReal(s) && !s.agentId; });
        if (reals.length > 0) {
            reals.sort(function (a, b) { return new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime(); });
            return reals[0].key;
        }
        return selectedKey;
    }

    // Servidor/waiter ativo nesta sessão (R1-T1: serverRunning; antes dele, waiterAlive).
    function isServerRunning(s) {
        if (!s) return false;
        return s.serverRunning != null ? !!s.serverRunning : !!s.waiterAlive;
    }

    // "agora", "há 3 min", "há 2 h", "há 1 d" a partir de um ISO/ms.
    function relativeTime(when, now) {
        if (!when) return '';
        const t = typeof when === 'number' ? when : new Date(when).getTime();
        if (!Number.isFinite(t)) return '';
        const sec = Math.max(0, Math.round(((now == null ? Date.now() : now) - t) / 1000));
        if (sec < 45) return 'agora';
        const min = Math.round(sec / 60);
        if (min < 60) return 'há ' + min + ' min';
        const h = Math.round(min / 60);
        if (h < 24) return 'há ' + h + ' h';
        return 'há ' + Math.round(h / 24) + ' d';
    }

    function sessionInitial(label) {
        const m = String(label || '').match(/[\p{L}\p{N}]/u);
        return m ? m[0].toUpperCase() : '?';
    }

    // Texto do avatar: 2 letras (iniciais das palavras) ou, para duplicatas "nome · 2" / "nome · 950f", letra + sufixo.
    function avatarText(label) {
        label = String(label || '');
        const dup = label.match(/^(.*?)\s*·\s*(\S+)\s*$/);
        const base = dup ? dup[1] : label;
        const first = sessionInitial(base);
        if (dup) return first + (/^\d+$/.test(dup[2]) ? dup[2] : dup[2].slice(0, 2));
        const words = base.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
        if (words.length >= 2) return (sessionInitial(words[0]) + sessionInitial(words[1]));
        const letters = (base.match(/[\p{L}\p{N}]/gu) || []);
        return letters.length >= 2 ? (letters[0] + letters[1]).toUpperCase() : first;
    }

    // Ponto da sessão: alive = waiter ouvindo de verdade; running = servidor ativo sem waiter; idle = inativa.
    function dotState(s) {
        if (!s) return 'idle';
        if (s.waiterAlive) return 'alive';
        return s.serverRunning ? 'running' : 'idle';
    }
    // Hora relativa curta da lista: "agora", "5 min", "2 h", "3 d".
    function shortTime(when, now) {
        const r = relativeTime(when, now);
        return r.replace(/^há /, '');
    }

    // Prévia de 1 linha da última mensagem; "Você: " quando for do usuário. '' se não houver.
    function previewLine(s) {
        if (!s || !s.lastMessagePreview) return '';
        const t = String(s.lastMessagePreview).replace(/\s+/g, ' ').trim();
        return s.lastMessageRole === 'user' ? 'Você: ' + t : t;
    }

    // Filtro por nome ou prévia (sem acento/maiúscula). labelFn dá o nome exibido.
    function norm(x) { return String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }
    function filterSessions(list, query, labelFn) {
        const q = norm(query).trim();
        if (!q) return list;
        return list.filter(function (s) {
            return norm(labelFn ? labelFn(s) : s.label).indexOf(q) !== -1 || norm(s.lastMessagePreview).indexOf(q) !== -1;
        });
    }
    const FILTER_MIN_SESSIONS = 7;

    // "Servidor :5111 · há 3 h" e o tooltip completo, a partir de /api/health.
    function serverInfo(health, locPort, now) {
        const port = locPort || (health && health.port) || '';
        const head = 'Servidor' + (port ? ' :' + port : '');
        if (!health) return { text: head, title: head };
        const up = health.startedAt ? relativeTime(health.startedAt, now) : '';
        const parts = ['Porta HTTP ' + health.port];
        if (health.httpsPort) parts.push('HTTPS ' + health.httpsPort);
        parts.push('versão ' + health.version, 'PID ' + health.pid);
        return { text: up ? head + ' · ' + up : head, title: parts.join(' · ') };
    }

    // Chamada sem waiter: o Claude não está ouvindo. Prefere o needsWaiter do servidor (R2-T2).
    function needsWaiter(s, localInCall) {
        if (!s) return false;
        if (typeof s.needsWaiter === 'boolean') return s.needsWaiter;
        return !!(s.inCall || localInCall) && !s.waiterAlive;
    }
    const DOT_TITLES = {
        alive: 'Claude ouvindo nesta sessão',
        running: 'Ativa, sem waiter — fale para tentar acordar',
        idle: 'Sessão inativa',
    };

    // Agrupa: principais (ordem recebida) com seus subagentes aninhados por sessionId.
    function groupSessions(list) {
        const mains = [];
        const subs = {};
        (list || []).forEach(function (s) {
            if (s.agentId) (subs[s.sessionId] = subs[s.sessionId] || []).push(s);
            else mains.push(s);
        });
        const groups = mains.map(function (m) { return { main: m, subs: subs[m.sessionId] || [] }; });
        Object.keys(subs).forEach(function (sid) {
            if (!mains.some(function (m) { return m.sessionId === sid; })) groups.push({ main: null, subs: subs[sid] });
        });
        return groups;
    }

    // Sessão inativa: sem servidor/waiter vivo, não selecionada e fora de chamada (vai para a seção recolhida "Inativas").
    function isInactive(s) {
        return !!s && !s.isActive && !s.inCall && !isServerRunning(s);
    }

    // Separa os grupos em ativos e inativos (o grupo só é inativo se a principal e todos os subagentes forem).
    function partitionGroups(groups) {
        const live = [], idle = [];
        (groups || []).forEach(function (g) {
            const all = (g.main ? [g.main] : []).concat(g.subs);
            (all.every(isInactive) ? idle : live).push(g);
        });
        return { live: live, idle: idle };
    }

    // Próximo item em foco para ↑/↓ (circular não: para nas pontas).
    function nextFocusIndex(count, current, key) {
        if (!count) return -1;
        if (key === 'Home') return 0;
        if (key === 'End') return count - 1;
        if (current < 0) return 0;
        return Math.max(0, Math.min(count - 1, current + (key === 'ArrowDown' ? 1 : -1)));
    }

    root.resolveSelectedSession = resolveSelectedSession;
    root.SessionUtils = { shortTime: shortTime, previewLine: previewLine, filterSessions: filterSessions, FILTER_MIN_SESSIONS: FILTER_MIN_SESSIONS, serverInfo: serverInfo, needsWaiter: needsWaiter, dotState: dotState, DOT_TITLES: DOT_TITLES, avatarText: avatarText, isServerRunning: isServerRunning, relativeTime: relativeTime, sessionInitial: sessionInitial, groupSessions: groupSessions, isInactive: isInactive, partitionGroups: partitionGroups, nextFocusIndex: nextFocusIndex };
    if (typeof module !== 'undefined' && module.exports) module.exports = { resolveSelectedSession, ...root.SessionUtils };
})(typeof window !== 'undefined' ? window : globalThis);
