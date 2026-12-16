// Renderizador Markdown pequeno e seguro (sem dependências): escapa todo HTML e
// suporta títulos, negrito/itálico, código inline, blocos cercados, listas,
// citações, links e tabelas GFM. Retorna uma string HTML.
(function (root) {
    function esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    // Regra de leitura (espelha src/speakable.ts): tabela, bloco de código, código em linha
    // longo (>40), imagem e seções <!-- não ler --> aparecem, mas não são lidos em voz alta.
    const NOREAD_TITLE = 'não é lido em voz alta';
    const OPEN_RE = /^\s*<!--\s*n[ãa]o\s+ler\s*-->\s*$/i;
    const CLOSE_RE = /^\s*<!--\s*\/\s*n[ãa]o\s+ler\s*-->\s*$/i;
    const ICON_COPY = '<svg class="ic-copy" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z"/></svg>' +
        '<svg class="ic-check" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>';

    // Acrescenta a classe no-read (e o tooltip) à primeira tag do bloco já renderizado.
    function markNoRead(html) {
        return html.replace(/^<([a-z][a-z0-9]*)([^>]*)>/i, (m, tag, attrs) => {
            if (/\bno-read\b/.test(attrs)) return m;
            attrs = /\sclass="/.test(attrs) ? attrs.replace(/\sclass="/, ' class="no-read ') : attrs + ' class="no-read"';
            if (!/\stitle=/.test(attrs)) attrs += ' title="' + NOREAD_TITLE + '"';
            return '<' + tag + attrs + '>';
        });
    }

    function inline(text) {
        const codes = [];
        let s = String(text).replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _t, code) => {
            const c = code.trim();
            codes.push(c.length > 40
                ? '<code class="no-read" title="' + NOREAD_TITLE + '">' + esc(c) + '</code>'
                : '<code>' + esc(c) + '</code>');
            return '\u0000' + (codes.length - 1) + '\u0000';
        });
        s = esc(s);
        s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, url) => {
            const raw = url.replace(/&amp;/g, '&');
            if (!/^https?:\/\//i.test(raw)) return '<span class="no-read" title="' + NOREAD_TITLE + '">[imagem' + (alt ? ': ' + alt : '') + ']</span>';
            return '<img class="no-read" title="' + NOREAD_TITLE + '" loading="lazy" referrerpolicy="no-referrer" src="' + url + '" alt="' + alt + '">';
        });
        s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
            const raw = url.replace(/&amp;/g, '&');
            if (!/^(https?:\/\/|mailto:)/i.test(raw)) return m;
            return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
        });
        s = s.replace(/\*\*([^*\n]+?)\*\*|__([^_\n]+?)__/g, (_, a, b) => '<strong>' + (a || b) + '</strong>');
        s = s.replace(/(^|[^*\w])\*([^*\s][^*\n]*?)\*(?!\*)/g, '$1<em>$2</em>');
        s = s.replace(/(^|[^_\w])_([^_\s][^_\n]*?)_(?![_\w])/g, '$1<em>$2</em>');
        s = s.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
        return s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
    }

    function splitRow(line) {
        let t = line.trim();
        if (t.startsWith('|')) t = t.slice(1);
        if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
        return t.split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
    }

    const isSep = (line) => /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(line) && line.includes('-') && (line.includes('|') || /^\s*:?-+:?\s*$/.test(line));
    const listRe = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

    function renderList(items) {
        // items: [{indent, ordered, text}] -> HTML com aninhamento por indentação
        let html = '';
        const stack = []; // {indent, tag}
        for (const it of items) {
            while (stack.length && it.indent < stack[stack.length - 1].indent) {
                html += '</li></' + stack.pop().tag + '>';
            }
            const top = stack[stack.length - 1];
            const tag = it.ordered ? 'ol' : 'ul';
            if (!top || it.indent > top.indent) {
                html += '<' + tag + '><li>';
                stack.push({ indent: it.indent, tag });
            } else {
                html += '</li><li>';
            }
            html += inline(it.text);
        }
        while (stack.length) html += '</li></' + stack.pop().tag + '>';
        return html;
    }

    function renderMarkdown(src) {
        const lines = String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n');
        const out = [];
        const state = { range: false, next: false };
        const push = (html, forced) => {
            out.push(forced || state.range || state.next ? markNoRead(html) : html);
            state.next = false;
        };
        let i = 0;
        while (i < lines.length) {
            const line = lines[i];

            const fence = line.match(/^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/);
            if (fence) {
                const marker = fence[1];
                const buf = [];
                i++;
                while (i < lines.length && !new RegExp('^\\s*' + marker[0] + '{' + marker.length + ',}\\s*$').test(lines[i])) {
                    buf.push(lines[i]);
                    i++;
                }
                i++; // fecha o bloco (ou fim do texto)
                const lang = fence[2] ? '<span class="code-lang">' + esc(fence[2]) + '</span>' : '';
                push('<div class="code-block"><div class="code-head">' + lang +
                    '<button type="button" class="copy-code-btn" title="Copiar código" aria-label="Copiar código">' + ICON_COPY + '</button></div><pre><code>' +
                    esc(buf.join('\n')) + '</code></pre></div>', true);
                continue;
            }

            if (OPEN_RE.test(line)) {
                let closes = false;
                for (let j = i + 1; j < lines.length; j++) if (CLOSE_RE.test(lines[j])) { closes = true; break; }
                state.range = closes;
                state.next = !closes;
                i++;
                continue;
            }
            if (CLOSE_RE.test(line)) { state.range = false; i++; continue; }

            if (!line.trim()) { i++; continue; }

            const h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
            if (h) { push('<h' + h[1].length + '>' + inline(h[2]) + '</h' + h[1].length + '>'); i++; continue; }

            if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { push('<hr>'); i++; continue; }

            if (line.includes('|') && i + 1 < lines.length && isSep(lines[i + 1]) && splitRow(line).length >= 1) {
                const head = splitRow(line);
                const aligns = splitRow(lines[i + 1]).map(c => (c.startsWith(':') && c.endsWith(':')) ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : '');
                i += 2;
                const rows = [];
                while (i < lines.length && lines[i].trim() && lines[i].includes('|')) { rows.push(splitRow(lines[i])); i++; }
                const cell = (tag, txt, n) => '<' + tag + (aligns[n] ? ' style="text-align:' + aligns[n] + '"' : '') + '>' + inline(txt || '') + '</' + tag + '>';
                push('<div class="table-wrap"><button type="button" class="copy-table-btn" title="Copiar tabela" aria-label="Copiar tabela">' + ICON_COPY + '</button><table><thead><tr>' + head.map((c, n) => cell('th', c, n)).join('') + '</tr></thead><tbody>' +
                    rows.map(r => '<tr>' + head.map((_, n) => cell('td', r[n], n)).join('') + '</tr>').join('') + '</tbody></table></div>', true);
                continue;
            }

            if (/^\s*>/.test(line)) {
                const buf = [];
                while (i < lines.length && /^\s*>/.test(lines[i])) { buf.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
                push('<blockquote>' + renderMarkdown(buf.join('\n')) + '</blockquote>');
                continue;
            }

            if (listRe.test(line)) {
                const items = [];
                while (i < lines.length) {
                    const m = lines[i].match(listRe);
                    if (m) {
                        items.push({ indent: m[1].replace(/\t/g, '    ').length, ordered: /\d/.test(m[2]), text: m[3] });
                        i++;
                    } else if (/^\s+\S/.test(lines[i]) && items.length && !/^\s*(`{3}|~{3})/.test(lines[i]) && !OPEN_RE.test(lines[i]) && !CLOSE_RE.test(lines[i])) {
                        items[items.length - 1].text += ' ' + lines[i].trim(); // continuação
                        i++;
                    } else break;
                }
                push(renderList(items));
                continue;
            }

            const buf = [];
            while (i < lines.length && lines[i].trim() && !/^\s*(`{3,}|~{3,}|#{1,6}\s|>)/.test(lines[i]) && !listRe.test(lines[i]) && !OPEN_RE.test(lines[i]) && !CLOSE_RE.test(lines[i]) &&
                !(lines[i].includes('|') && i + 1 < lines.length && isSep(lines[i + 1]))) {
                buf.push(lines[i]);
                i++;
            }
            if (!buf.length) { buf.push(lines[i]); i++; }
            push('<p>' + buf.map(inline).join('<br>') + '</p>');
        }
        return out.join('\n');
    }

    root.renderMarkdown = renderMarkdown;
    if (typeof module !== 'undefined' && module.exports) module.exports = { renderMarkdown };
})(typeof window !== 'undefined' ? window : globalThis);
