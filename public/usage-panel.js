// Painel "Consumo": totais do dia/sessão, gráfico de barras e lista por turno.
// A voz (entrada/saída) não gasta tokens; o custo vem do modelo reler o contexto.
(function () {
    const NS = 'http://www.w3.org/2000/svg';

    function fmt(n) {
        n = Number(n) || 0;
        if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace('.0', '') + 'M';
        if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace('.0', '') + 'k';
        return String(n);
    }

    function inputTotal(r) {
        return (r.input_tokens || 0) + (r.cache_read_input_tokens || 0) + (r.cache_creation_input_tokens || 0);
    }

    // ---------- Funções puras (testáveis) ----------
    const RING_R = 9;
    const RING_C = 2 * Math.PI * RING_R; // perímetro do anel (viewBox 24)
    const ALERT_THRESHOLDS = [80, 95];
    const ALERT_KEY = 'voiceHooksLimitAlerts';

    function formatDuration(ms) {
        const min = Math.max(0, Math.round(ms / 60000));
        const h = Math.floor(min / 60), m = min % 60;
        if (h === 0) return m + 'min';
        return h + 'h' + String(m).padStart(2, '0');
    }

    function ringLevel(pct) {
        return pct >= 90 ? 'crit' : pct >= 70 ? 'warn' : 'ok';
    }

    // Estado do anel do limite de 5h a partir do snapshot da barra de status.
    function limitRing(snapshot, nowMs) {
        nowMs = nowMs == null ? Date.now() : nowMs;
        const w = snapshot && snapshot.five_hour;
        if (!w || typeof w.used_percentage !== 'number') {
            return { state: 'none', pct: null, level: 'none', circumference: RING_C, dashoffset: RING_C, tooltip: 'sem dados do limite' };
        }
        if (w.resets_at && w.resets_at * 1000 < nowMs) {
            return { state: 'expired', pct: 0, level: 'ok', circumference: RING_C, dashoffset: RING_C, tooltip: 'janela renovada; aguardando barra de status' };
        }
        const pct = Math.max(0, Math.min(100, w.used_percentage));
        const shown = Number.isInteger(pct) ? String(pct) : pct.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
        let tooltip = '5h: ' + shown + '%';
        if (w.resets_at) {
            const at = new Date(w.resets_at * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
            tooltip += ' · renova às ' + at + ' (em ' + formatDuration(w.resets_at * 1000 - nowMs) + ')';
        }
        return { state: 'ok', pct, level: ringLevel(pct), circumference: RING_C, dashoffset: RING_C * (1 - pct / 100), tooltip };
    }

    // Quais limiares (80/95) acabaram de ser cruzados nesta janela de 5h e ainda não foram avisados.
    // `store` tem getItem/setItem (localStorage). Controle por resets_at: nova janela zera.
    function alertsToFire(snapshot, store, nowMs) {
        const ring = limitRing(snapshot, nowMs);
        if (ring.state !== 'ok') return [];
        const resetsAt = snapshot.five_hour.resets_at || 0;
        let saved = null;
        try { saved = JSON.parse(store.getItem(ALERT_KEY) || 'null'); } catch (e) { saved = null; }
        const fired = saved && saved.resetsAt === resetsAt && Array.isArray(saved.fired) ? saved.fired : [];
        const crossed = ALERT_THRESHOLDS.filter(t => ring.pct >= t && !fired.includes(t));
        if (crossed.length || !saved || saved.resetsAt !== resetsAt) {
            try { store.setItem(ALERT_KEY, JSON.stringify({ resetsAt, fired: fired.concat(crossed) })); } catch (e) { /* sem storage */ }
        }
        return crossed;
    }

    // Custo da voz: { calls, pctOfTurn (0-1|null), pctOf5h (pontos|null) }.
    function voiceSummary(voice, turnTokens, fiveHourDelta) {
        if (!voice) return null;
        const calls = voice.totalCalls != null ? voice.totalCalls
            : (voice.speakCalls || 0) + (voice.waiterLaunches || 0) + (voice.outputReads || 0) + (voice.forcedSpeaks || 0);
        const pctOfTurn = voice.pctOfTurn != null ? voice.pctOfTurn
            : (turnTokens > 0 && voice.voiceTokens != null ? Math.min(1, voice.voiceTokens / turnTokens) : null);
        const pctOf5h = voice.pctOf5h != null ? voice.pctOf5h
            : (fiveHourDelta != null && pctOfTurn != null ? fiveHourDelta * pctOfTurn : null);
        return { calls, pctOfTurn, pctOf5h };
    }

    function voiceText(sum) {
        if (!sum) return '—';
        const pct = (v, d) => (v * (d || 1)).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
        let t = sum.calls + (sum.calls === 1 ? ' chamada' : ' chamadas');
        if (sum.pctOfTurn != null) t += ' · ' + pct(sum.pctOfTurn, 100) + '% do turno';
        if (sum.pctOf5h != null) t += ' · ' + pct(sum.pctOf5h) + '% dos 5h';
        return t;
    }

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    class UsagePanel {
        constructor(baseUrl, getSessionKey) {
            this.baseUrl = baseUrl;
            this.getSessionKey = getSessionKey;
            this.panel = document.getElementById('usagePanel');
            this.btn = document.getElementById('usageBtn');
            this.closeBtn = document.getElementById('usageCloseBtn');
            this.body = document.getElementById('usageBody');
            this.timer = null;
            this.snapshot = null;
            this.onAlert = null; // (threshold, pct) => void; a página mostra o toast
            this.ring = document.getElementById('usageRingFill');
            if (!this.panel || !this.btn) return;
            this.btn.addEventListener('click', () => this.toggle());
            if (this.closeBtn) this.closeBtn.addEventListener('click', () => this.toggle(false));
            this.refreshLimit();
            setInterval(() => this.renderRing(), 30000); // contagem regressiva e janela expirada
            setInterval(() => this.refreshLimit(), 120000);
        }

        async refreshLimit() {
            try {
                const key = this.getSessionKey();
                let snap = null;
                if (key) snap = (await (await fetch(`${this.baseUrl}/api/statusline?session=${encodeURIComponent(key)}`)).json()).snapshot;
                if (!snap) snap = (await (await fetch(`${this.baseUrl}/api/statusline`)).json()).snapshot;
                this.snapshot = snap || null;
            } catch (e) { /* mantém o último valor */ }
            this.renderRing();
            if (this.onAlert && this.snapshot) {
                const pct = this.snapshot.five_hour && this.snapshot.five_hour.used_percentage;
                alertsToFire(this.snapshot, window.localStorage).forEach(t => this.onAlert(t, pct));
            }
        }

        renderRing() {
            const r = limitRing(this.snapshot);
            if (this.ring) {
                this.ring.setAttribute('stroke-dasharray', String(r.circumference));
                this.ring.setAttribute('stroke-dashoffset', String(r.dashoffset));
            }
            this.btn.dataset.level = r.level;
            this.btn.dataset.ring = r.state;
            const label = 'Consumo · ' + r.tooltip;
            this.btn.title = label + ' (⌘.)';
            this.btn.dataset.tip = this.btn.title;
            this.btn.setAttribute('aria-label', label);
        }

        get isOpen() { return this.panel && this.panel.classList.contains('open'); }

        toggle(open) {
            const willOpen = open === undefined ? !this.isOpen : open;
            this.panel.classList.toggle('open', willOpen);
            this.btn.setAttribute('aria-expanded', String(willOpen));
            clearInterval(this.timer);
            if (willOpen) {
                this.refresh();
                this.timer = setInterval(() => this.refresh(), 15000);
            }
        }

        async fetchUsage(query) {
            const r = await fetch(`${this.baseUrl}/api/usage?${query}`);
            if (!r.ok) throw new Error('usage ' + r.status);
            return r.json();
        }

        async refresh() {
            if (!this.isOpen) return;
            try {
                const startOfDay = new Date();
                startOfDay.setHours(0, 0, 0, 0);
                const key = this.getSessionKey();
                const [today, session, status] = await Promise.all([
                    this.fetchUsage(`since=${encodeURIComponent(startOfDay.toISOString())}`),
                    key ? this.fetchUsage(`session=${encodeURIComponent(key)}`) : Promise.resolve({ records: [], aggregates: { total: null } }),
                    key ? fetch(`${this.baseUrl}/api/statusline?session=${encodeURIComponent(key)}`).then(r => r.json()) : Promise.resolve({ snapshot: null }),
                ]);
                if (key !== this.getSessionKey()) return;
                if (status.snapshot) { this.snapshot = status.snapshot; this.renderRing(); }
                this.render(today, session, status.snapshot);
            } catch (e) {
                this.body.textContent = 'Não foi possível carregar o consumo.';
            }
        }

        totalsCard(title, t, voice) {
            const card = el('div', 'usage-card');
            card.appendChild(el('h4', null, title));
            const rows = t ? [
                ['Entrada', t.input_tokens],
                ['Cache lido', t.cache_read_input_tokens],
                ['Cache gravado', t.cache_creation_input_tokens],
                ['Saída', t.output_tokens],
                ['≈ Voz enviada', t.userVoiceTokens],
                ['≈ Resposta falada', t.spokenTokens],
                ['≈ Terminal', t.terminalTokens],
                ['Pensamento', t.thinkingTokens],
                ['≈ Outras saídas', t.otherOutputTokens],
            ] : [];
            if (!t || !t.turns) {
                card.appendChild(el('p', 'usage-empty', 'Sem turnos registrados.'));
                return card;
            }
            const grid = el('dl', 'usage-grid');
            rows.forEach(([k, v]) => {
                const wrap = el('div');
                wrap.appendChild(el('dt', null, k));
                const dd = el('dd', null, fmt(v));
                dd.title = Number(v).toLocaleString('pt-BR') + ' tokens';
                wrap.appendChild(dd);
                grid.appendChild(wrap);
            });
            card.appendChild(grid);
            card.appendChild(el('p', 'usage-sub', `${t.turns} turno(s) · ${t.calls} chamada(s) ao modelo`));
            if (voice) {
                const total = inputTotal(t) + (t.output_tokens || 0);
                const v = voiceSummary(voice, 0, null);
                const pctTurn = total > 0 && voice.voiceTokens != null ? Math.min(1, voice.voiceTokens / total) : null;
                const line = el('p', 'usage-voice');
                line.innerHTML = window.Icons ? window.Icons.icon('bolt', 13) : '';
                const txt = voiceText({ calls: v.calls, pctOfTurn: pctTurn, pctOf5h: null });
                line.appendChild(document.createTextNode(' Voz: ' + txt + (voice.avgCallsPerTurn != null ? ' · média ' + voice.avgCallsPerTurn.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '/turno' : '')));
                line.title = 'custo do mecanismo de voz (falar, relançar o waiter, ler saída) — linha de base digitada: 1 chamada';
                card.appendChild(line);
            }
            return card;
        }

        chart(records) {
            const data = records.slice(-30);
            const W = 320, H = 90, pad = 2;
            const svg = document.createElementNS(NS, 'svg');
            svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
            svg.setAttribute('class', 'usage-chart');
            svg.setAttribute('role', 'img');
            svg.setAttribute('aria-label', 'Entrada por turno (últimos turnos)');
            const max = Math.max(1, ...data.map(inputTotal));
            const bw = (W - pad * 2) / Math.max(data.length, 1);
            data.forEach((r, i) => {
                let y = H;
                const parts = [
                    ['seg-read', r.cache_read_input_tokens],
                    ['seg-write', r.cache_creation_input_tokens],
                    ['seg-in', r.input_tokens],
                ];
                const g = document.createElementNS(NS, 'g');
                const t = document.createElementNS(NS, 'title');
                t.textContent = `${new Date(r.timestamp).toLocaleTimeString('pt-BR')} · ↑ ${fmt(inputTotal(r))} · ↓ ${fmt(r.output_tokens)}`;
                g.appendChild(t);
                parts.forEach(([cls, v]) => {
                    const h = ((v || 0) / max) * (H - 4);
                    if (h <= 0) return;
                    y -= h;
                    const rect = document.createElementNS(NS, 'rect');
                    rect.setAttribute('class', cls);
                    rect.setAttribute('x', String(pad + i * bw + 1));
                    rect.setAttribute('y', String(y));
                    rect.setAttribute('width', String(Math.max(bw - 2, 1)));
                    rect.setAttribute('height', String(h));
                    g.appendChild(rect);
                });
                svg.appendChild(g);
            });
            return svg;
        }

        limitCard(snapshot) {
            const card = el('div', 'usage-card');
            const w = snapshot && snapshot.five_hour;
            if (!w || w.used_percentage == null) {
                const none = el('p', 'usage-empty', 'sem dados do limite');
                none.title = 'a barra de status da sessão de voz envia esse número';
                card.appendChild(none);
                return card;
            }
            const reset = w.resets_at ? ` (reinicia às ${new Date(w.resets_at * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })})` : '';
            card.appendChild(el('p', null, `Limite de 5h: ${w.used_percentage.toLocaleString('pt-BR')}%${reset}`));
            const progress = el('progress', 'usage-limit');
            progress.max = 100;
            progress.value = w.used_percentage;
            progress.setAttribute('aria-label', 'Limite de 5 horas utilizado');
            card.appendChild(progress);
            if (w.resets_at && w.resets_at * 1000 <= Date.now()) card.appendChild(el('p', 'usage-sub', 'Janela encerrada; aguardando atualização da barra de status.'));
            return card;
        }

        breakdown(r) {
            const details = el('details', 'usage-breakdown');
            details.appendChild(el('summary', null, 'Ver divisão'));
            const rows = [
                ['≈ Voz enviada', r.userVoiceTokens], ['≈ Resposta falada', r.spokenTokens],
                ['≈ Terminal', r.terminalTokens], ['Pensamento', r.thinkingTokens], ['≈ Outras saídas', r.otherOutputTokens],
                ['Cache lido', r.cache_read_input_tokens], ['Cache gravado', r.cache_creation_input_tokens], ['Entrada', r.input_tokens],
            ];
            rows.forEach(([label, value]) => details.appendChild(el('div', null, `${label}: ${value == null ? '—' : Number(value).toLocaleString('pt-BR')}`)));
            return details;
        }

        render(today, session, snapshot) {
            const b = this.body;
            b.textContent = '';
            b.appendChild(this.limitCard(snapshot));
            const cards = el('div', 'usage-cards');
            cards.appendChild(this.totalsCard('Hoje', today.aggregates && today.aggregates.total, today.aggregates && today.aggregates.voice));
            cards.appendChild(this.totalsCard('Sessão atual', session.aggregates && session.aggregates.total, session.aggregates && session.aggregates.voice));
            b.appendChild(cards);

            const recs = session.records || [];
            b.appendChild(el('h4', 'usage-section', 'Entrada por turno (sessão atual)'));
            if (recs.length) {
                b.appendChild(this.chart(recs));
                const legend = el('div', 'usage-legend');
                [['seg-read', 'cache lido'], ['seg-write', 'cache gravado'], ['seg-in', 'entrada']].forEach(([c, l]) => {
                    const s = el('span');
                    s.appendChild(el('i', c));
                    s.appendChild(document.createTextNode(l));
                    legend.appendChild(s);
                });
                b.appendChild(legend);

                b.appendChild(el('h4', 'usage-section', 'Turnos recentes'));
                const table = el('table', 'usage-table');
                const head = el('tr');
                ['Hora', 'Pedido / divisão', '↑', '↓', 'Δ 5h'].forEach(h => head.appendChild(el('th', null, h)));
                table.appendChild(head);
                recs.slice(-30).reverse().forEach(r => {
                    const tr = el('tr');
                    tr.appendChild(el('td', null, new Date(r.timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })));
                    const what = el('td', 'usage-what');
                    what.appendChild(el('div', 'usage-prompt', r.userText || r.spokenText || '—'));
                    const vs = voiceSummary(r.voice, inputTotal(r) + (r.output_tokens || 0), r.fiveHourPctDelta);
                    if (vs) {
                        const vl = el('div', 'usage-voice', 'Voz: ' + voiceText(vs));
                        vl.title = 'custo da voz neste turno (vs. 1 chamada digitada)';
                        what.appendChild(vl);
                    }
                    what.appendChild(this.breakdown(r));
                    what.title = (r.userText || '') + (r.spokenText ? '\n→ ' + r.spokenText : '');
                    tr.appendChild(what);
                    const up = el('td', 'num', fmt(inputTotal(r)));
                    up.title = `entrada ${fmt(r.input_tokens)} · cache lido ${fmt(r.cache_read_input_tokens)} · cache gravado ${fmt(r.cache_creation_input_tokens)} · ${r.calls} chamada(s)`;
                    tr.appendChild(up);
                    const down = el('td', 'num', fmt(r.output_tokens));
                    if (r.sidechain_output_tokens) down.title = `+ ${fmt(r.sidechain_output_tokens)} em subagentes`;
                    tr.appendChild(down);
                    tr.appendChild(el('td', 'num', r.fiveHourPctDelta == null ? '—' : '+' + r.fiveHourPctDelta.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%'));
                    table.appendChild(tr);
                });
                b.appendChild(table);
            } else {
                b.appendChild(el('p', 'usage-empty', 'Nenhum turno registrado nesta sessão ainda.'));
            }

            const help = el('button', 'usage-info');
            help.type = 'button';
            help.innerHTML = window.Icons ? window.Icons.icon('info', 16) : 'i';
            const tip = 'Reler a conversa (cache lido) domina o consumo; a voz capturada/reproduzida pelo navegador não gasta tokens. ' +
                '≈ Voz enviada e resposta falada: caracteres ÷ 4 (arredondado para cima). ≈ Terminal: caracteres ÷ 4. ' +
                'Pensamento, entrada e caches vêm do transcript. ≈ Outras saídas = saída − fala − terminal − pensamento (mín. 0). ' +
                '↑ = entrada + cache; ↓ = saída; subagentes à parte. O % de 5h vem da barra de status, não é estimado.';
            help.title = tip;
            help.setAttribute('aria-label', tip);
            b.appendChild(help);
        }
    }

    UsagePanel.fmt = fmt;
    UsagePanel.inputTotal = inputTotal;
    UsagePanel.limitRing = limitRing;
    UsagePanel.alertsToFire = alertsToFire;
    UsagePanel.voiceSummary = voiceSummary;
    UsagePanel.voiceText = voiceText;
    UsagePanel.formatDuration = formatDuration;
    UsagePanel.RING_C = RING_C;
    window.UsagePanel = UsagePanel;
})();
