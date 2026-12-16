// Fork local: deriva do Markdown completo da resposta o texto que a TTS deve ler.
// Regra determinística (tabela no item 2 da nota "voz-pacote"):
//   lê: parágrafo, título, item de lista, citação, texto de link, código curto em linha
//   não lê: tabela, bloco de código, código em linha > 40 caracteres, URL solta, imagem,
//           seção marcada com <!-- não ler -->
// Marcador sem fechamento vale só para o PRÓXIMO bloco (parágrafo, lista, tabela ou código);
// com <!-- /não ler --> vale para tudo entre os dois.

export const INLINE_CODE_MAX_SPOKEN = 40;

const MARKER_RE = /^\s*<!--\s*(\/)?\s*n[ãa]o\s+ler\s*-->\s*$/i;
const FENCE_RE = /^(\s*)(```+|~~~+)/;
const LIST_ITEM_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)+\|?\s*$/;
const HEADING_RE = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;

interface ListEntry { indent: number; text?: string; marker?: 'open' | 'close' }
type Block =
  | { type: 'marker'; kind: 'open' | 'close' }
  | { type: 'code' }
  | { type: 'table' }
  | { type: 'list'; entries: ListEntry[] }
  | { type: 'text'; text: string };

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function isBlockStart(line: string, next: string | undefined): boolean {
  return MARKER_RE.test(line) || FENCE_RE.test(line) || LIST_ITEM_RE.test(line) || HEADING_RE.test(line) ||
    isTableStart(line, next) || /^\s*>/.test(line);
}

function isTableStart(line: string, next: string | undefined): boolean {
  return line.includes('|') && next !== undefined && TABLE_SEP_RE.test(next);
}

function parseBlocks(md: string): Block[] {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    const m = MARKER_RE.exec(line);
    if (m) { blocks.push({ type: 'marker', kind: m[1] ? 'close' : 'open' }); i++; continue; }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const ch = fence[2][0];
      const len = fence[2].length;
      i++;
      while (i < lines.length) {
        const t = lines[i].trim();
        if (t.length >= len && t.split('').every(c => c === ch)) { i++; break; }
        i++;
      }
      blocks.push({ type: 'code' });
      continue;
    }

    if (isTableStart(line, lines[i + 1])) {
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) i++;
      blocks.push({ type: 'table' });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) { blocks.push({ type: 'text', text: heading[1] }); i++; continue; }

    if (LIST_ITEM_RE.test(line)) {
      const entries: ListEntry[] = [];
      while (i < lines.length) {
        const l = lines[i];
        if (!l.trim()) {
          // linha em branco: a lista continua se o que vem depois ainda é item/continuação recuada
          let j = i + 1;
          while (j < lines.length && !lines[j].trim()) j++;
          if (j < lines.length && (LIST_ITEM_RE.test(lines[j]) || (indentOf(lines[j]) >= 2 && !FENCE_RE.test(lines[j]) && !MARKER_RE.test(lines[j])))) { i = j; continue; }
          break;
        }
        const mk = MARKER_RE.exec(l);
        if (mk) {
          if (indentOf(l) >= 2) { entries.push({ indent: indentOf(l), marker: mk[1] ? 'close' : 'open' }); i++; continue; }
          break;
        }
        if (FENCE_RE.test(l) && indentOf(l) < 2) break;
        const it = LIST_ITEM_RE.exec(l);
        if (it) { entries.push({ indent: it[1].length, text: it[3] }); i++; continue; }
        if (FENCE_RE.test(l)) {
          // bloco de código recuado dentro de um item: não é lido
          const f = FENCE_RE.exec(l)!;
          const ch = f[2][0]; const len = f[2].length;
          i++;
          while (i < lines.length) {
            const t = lines[i].trim();
            if (t.length >= len && t.split('').every(c => c === ch)) { i++; break; }
            i++;
          }
          continue;
        }
        if (indentOf(l) >= 2 && entries.length && entries[entries.length - 1].text !== undefined) {
          // continuação do item anterior
          entries[entries.length - 1].text += ' ' + l.trim();
          i++;
          continue;
        }
        break;
      }
      blocks.push({ type: 'list', entries });
      continue;
    }

    if (/^\s*>/.test(line)) {
      const parts: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) { parts.push(lines[i].replace(/^\s*>+\s?/, '')); i++; }
      blocks.push({ type: 'text', text: parts.join(' ') });
      continue;
    }

    // parágrafo
    const parts: string[] = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i], lines[i + 1])) { parts.push(lines[i].trim()); i++; }
    blocks.push({ type: 'text', text: parts.join(' ') });
  }
  return blocks;
}

/** Limpa o Markdown em linha para fala. */
export function cleanInline(text: string): string {
  let t = text;
  t = t.replace(/<!--[\s\S]*?-->/g, '');
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, '');                       // imagem
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');                      // link → só o texto
  t = t.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1');                     // link por referência
  t = t.replace(/`([^`]+)`/g, (_m, code: string) => {
    const c = code.trim();
    return c.length > INLINE_CODE_MAX_SPOKEN ? '' : c;                // código curto lê; longo não
  });
  t = t.replace(/<(https?:\/\/[^>\s]+)>/g, '');
  t = t.replace(/\bhttps?:\/\/\S+/gi, '').replace(/\bwww\.\S+/gi, '');  // URL solta
  t = t.replace(/<\/?[a-zA-Z][^>]*>/g, '');                           // tags HTML
  t = t.replace(/\*\*\*(.+?)\*\*\*/g, '$1').replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(?!\s)(.+?)\*/g, '$1');
  t = t.replace(/(^|[^\w])___(.+?)___(?=[^\w]|$)/g, '$1$2').replace(/(^|[^\w])__(.+?)__(?=[^\w]|$)/g, '$1$2').replace(/(^|[^\w])_(?!\s)(.+?)_(?=[^\w]|$)/g, '$1$2');
  t = t.replace(/~~(.+?)~~/g, '$1');
  t = t.replace(/\\([\\`*_{}\[\]()#+\-.!|>~])/g, '$1');
  t = t.replace(/^\[[ xX]\]\s+/, '');
  t = t.replace(/\s+([,.;:!?])/g, '$1').replace(/\(\s*\)/g, '');
  return t.replace(/\s+/g, ' ').trim();
}

function sentence(text: string): string {
  const c = cleanInline(text);
  if (!c || !/[\p{L}\p{N}]/u.test(c)) return '';
  return /[.!?…:;]$/.test(c) ? c : c + '.';
}

function speakList(entries: ListEntry[]): string[] {
  const out: string[] = [];
  let hidden = 0;            // profundidade de <!-- não ler --> fechado
  let skipNext = false;      // marcador sem fechamento: só o próximo item (e filhos)
  let skipIndent = -1;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.marker === 'open') {
      const closes = entries.slice(i + 1).some(x => x.marker === 'close');
      if (closes) hidden++; else skipNext = true;
      continue;
    }
    if (e.marker === 'close') { if (hidden > 0) hidden--; continue; }
    if (hidden > 0) continue;
    if (skipIndent >= 0) {
      if (e.indent > skipIndent) continue;   // filho do item ocultado
      skipIndent = -1;
    }
    if (skipNext) { skipNext = false; skipIndent = e.indent; continue; }
    const s = sentence(e.text ?? '');
    if (s) out.push(s);
  }
  return out;
}

/** Texto que a TTS lê a partir do Markdown completo da resposta. '' = não há nada para ler. */
export function toSpokenText(md: string): string {
  if (!md || !md.trim()) return '';
  const blocks = parseBlocks(md);
  const out: string[] = [];
  let hidden = 0;
  let skipNext = false;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === 'marker') {
      if (b.kind === 'open') {
        let depth = 0; let closed = false;
        for (let j = i + 1; j < blocks.length; j++) {
          const x = blocks[j];
          if (x.type !== 'marker') continue;
          if (x.kind === 'open') depth++;
          else if (depth === 0) { closed = true; break; }
          else depth--;
        }
        if (closed) hidden++; else skipNext = true;
      } else if (hidden > 0) hidden--;
      continue;
    }
    if (hidden > 0) continue;
    if (skipNext) { skipNext = false; continue; }
    if (b.type === 'text') {
      const s = sentence(b.text);
      if (s) out.push(s);
    } else if (b.type === 'list') {
      const items = speakList(b.entries);
      if (items.length) out.push(items.join('\n'));
    }
    // code / table: não lê
  }
  return out.join('\n\n').trim();
}
