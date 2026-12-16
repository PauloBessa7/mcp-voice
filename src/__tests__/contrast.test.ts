import fs from 'fs';
import path from 'path';

// R3-A1: contraste WCAG ≥ 4,5:1 nos dois temas, calculado sobre os tokens de cor do index.html.
const html = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');

function vars(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const light = vars(html.match(/:root\s*\{([\s\S]*?)\n        \}/)![1]);
const dark = { ...light, ...vars(html.match(/:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n        \}/)![1]) };

function resolve(v: string, theme: Record<string, string>): string {
  const m = v.match(/^var\(--([\w-]+)\)$/);
  return m ? resolve(theme[m[1]], theme) : v;
}
function rgb(c: string): [number, number, number] {
  let m = c.match(/^#([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map(i => parseInt(m![1].slice(i, i + 2), 16)) as any;
  m = c.match(/^#([0-9a-f]{3})$/i);
  if (m) return [0, 1, 2].map(i => parseInt(m![1][i] + m![1][i], 16)) as any;
  throw new Error('cor não suportada: ' + c);
}
function lum([r, g, b]: number[]) {
  const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function ratio(fg: string, bg: string, theme: Record<string, string>) {
  const a = lum(rgb(resolve(fg, theme))), b = lum(rgb(resolve(bg, theme)));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// pares (primeiro plano, fundo) por elemento exigido na R3-A1 — espelham as regras do CSS
const PAIRS: Array<[string, string, string]> = [
  ['rótulo "Mutado" em repouso', 'var(--text)', 'var(--surface)'],
  ['borda do botão Mutado (componente de UI)', 'var(--text-muted)', 'var(--surface)'],
  ['pílula Pensando/Falando', 'var(--text)', 'var(--surface)'],
  ['timestamp (assistente)', 'var(--text-muted)', 'var(--bubble-assistant)'],
  ['timestamp (usuário)', '#ffffff', 'var(--bubble-user)'],
  ['subtexto da sidebar', 'var(--text-muted)', 'var(--surface)'],
  ['subtexto da sidebar (ativa)', 'var(--accent)', 'var(--accent-soft)'],
];

describe.each([['claro', light], ['escuro', dark]] as Array<[string, Record<string, string>]>)('contraste AA, tema %s', (_n, theme) => {
  it.each(PAIRS)('%s ≥ 4,5:1', (_name, fg, bg) => {
    expect(ratio(fg, bg, theme)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('o CSS usa mesmo esses pares', () => {
  it('Mutado em repouso: var(--text) sobre var(--surface), nunca disabled', () => {
    expect(html).toMatch(/\[data-state="muted"\] \.mute-btn \{ background: var\(--surface\); color: var\(--text\);/);
    expect(html).not.toMatch(/<button[^>]*id="muteBtn"[^>]*disabled/);
    expect(fs.readFileSync(path.join(process.cwd(), 'public', 'app.js'), 'utf8')).not.toMatch(/muteBtn\.disabled/);
  });
  it('pílula: texto var(--text) sobre var(--surface) em Pensando/Falando', () => {
    expect(html).toMatch(/\.status-pill \{[^}]*background: var\(--surface\);[^}]*color: var\(--text\);/);
    expect(html).not.toMatch(/\.status-pill\[data-state="(processing|speaking)"\] \{[^}]*background/);
  });
  it('timestamps e subtexto sem opacity reduzida', () => {
    expect(html).not.toMatch(/\.message-timestamp \{[^}]*opacity/);
    expect(html).not.toMatch(/\.session-item\.active \.session-sub \{[^}]*opacity/);
  });
});
