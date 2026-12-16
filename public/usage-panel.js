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
            if (!this.panel || !this.btn) return;
            this.btn.addEventListener('click', () => this.toggle());
            if (this.closeBtn) this.closeBtn.addEventListener('click', () => this.toggle(false));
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
                this.render(today, session, status.snapshot);
            } catch (e) {
                this.body.textContent = 'Não foi possível carregar o consumo.';
            }
        }

        totalsCard(title, t) {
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
                card.appendChild(el('p', 'usage-empty', 'sem dados do limite — a barra de status da sessão de voz envia esse número'));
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
            cards.appendChild(this.totalsCard('Hoje', today.aggregates && today.aggregates.total));
            cards.appendChild(this.totalsCard('Sessão atual', session.aggregates && session.aggregates.total));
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

            b.appendChild(el('p', 'usage-help',
                'Reler a conversa (cache lido) domina o consumo. A voz em si, capturada/reproduzida pelo navegador, não gasta tokens do modelo. Responder em duas versões (falada + terminal) adiciona saída.'));
            const help = el('details', 'usage-breakdown');
            help.appendChild(el('summary', null, 'Como os valores são calculados'));
            help.appendChild(el('p', null, '≈ Voz enviada e resposta falada: soma de caracteres ÷ 4, arredondados para cima por texto. ≈ Terminal: caracteres ÷ 4, arredondados para cima. Pensamento, entrada e caches vêm do transcript; pensamento ausente conta como zero. ≈ Outras saídas (ferramentas e outros textos): saída − fala − terminal − pensamento, mínimo zero.'));
            help.appendChild(el('p', null, 'A divisão cobre novos registros; registros antigos aparecem com —. ↑ = entrada + cache; ↓ = saída. Subagentes são contabilizados à parte. O percentual de 5h vem da barra de status, não é estimado a partir de tokens.'));
            b.appendChild(help);
        }
    }

    UsagePanel.fmt = fmt;
    UsagePanel.inputTotal = inputTotal;
    window.UsagePanel = UsagePanel;
})();
