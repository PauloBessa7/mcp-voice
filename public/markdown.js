// Renderizador Markdown pequeno e seguro (sem dependências): escapa todo HTML e
// suporta títulos, negrito/itálico, código inline, blocos cercados, listas,
// citações, links e tabelas GFM. Retorna uma string HTML.
(function (root) {
    function esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function inline(text) {
        const codes = [];
        let s = String(text).replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _t, code) => {
            codes.push('<code>' + esc(code.trim()) + '</code>');
            return '\u0000' + (codes.length - 1) + '\u0000';
        });
        s = esc(s);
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
                out.push('<div class="code-block"><div class="code-head">' + lang +
                    '<button type="button" class="copy-code-btn">Copiar</button></div><pre><code>' +
                    esc(buf.join('\n')) + '</code></pre></div>');
                continue;
            }

            if (!line.trim()) { i++; continue; }

            const h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
            if (h) { out.push('<h' + h[1].length + '>' + inline(h[2]) + '</h' + h[1].length + '>'); i++; continue; }

            if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }

            if (line.includes('|') && i + 1 < lines.length && isSep(lines[i + 1]) && splitRow(line).length >= 1) {
                const head = splitRow(line);
                const aligns = splitRow(lines[i + 1]).map(c => (c.startsWith(':') && c.endsWith(':')) ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : '');
                i += 2;
                const rows = [];
                while (i < lines.length && lines[i].trim() && lines[i].includes('|')) { rows.push(splitRow(lines[i])); i++; }
                const cell = (tag, txt, n) => '<' + tag + (aligns[n] ? ' style="text-align:' + aligns[n] + '"' : '') + '>' + inline(txt || '') + '</' + tag + '>';
                out.push('<div class="table-wrap"><table><thead><tr>' + head.map((c, n) => cell('th', c, n)).join('') + '</tr></thead><tbody>' +
                    rows.map(r => '<tr>' + head.map((_, n) => cell('td', r[n], n)).join('') + '</tr>').join('') + '</tbody></table></div>');
                continue;
            }

            if (/^\s*>/.test(line)) {
                const buf = [];
                while (i < lines.length && /^\s*>/.test(lines[i])) { buf.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
                out.push('<blockquote>' + renderMarkdown(buf.join('\n')) + '</blockquote>');
                continue;
            }

            if (listRe.test(line)) {
                const items = [];
                while (i < lines.length) {
                    const m = lines[i].match(listRe);
                    if (m) {
                        items.push({ indent: m[1].replace(/\t/g, '    ').length, ordered: /\d/.test(m[2]), text: m[3] });
                        i++;
                    } else if (/^\s+\S/.test(lines[i]) && items.length && !/^\s*(`{3}|~{3})/.test(lines[i])) {
                        items[items.length - 1].text += ' ' + lines[i].trim(); // continuação
                        i++;
                    } else break;
                }
                out.push(renderList(items));
                continue;
            }

            const buf = [];
            while (i < lines.length && lines[i].trim() && !/^\s*(`{3,}|~{3,}|#{1,6}\s|>)/.test(lines[i]) && !listRe.test(lines[i]) &&
                !(lines[i].includes('|') && i + 1 < lines.length && isSep(lines[i + 1]))) {
                buf.push(lines[i]);
                i++;
            }
            if (!buf.length) { buf.push(lines[i]); i++; }
            out.push('<p>' + buf.map(inline).join('<br>') + '</p>');
        }
        return out.join('\n');
    }

    root.renderMarkdown = renderMarkdown;
    if (typeof module !== 'undefined' && module.exports) module.exports = { renderMarkdown };
})(typeof window !== 'undefined' ? window : globalThis);
