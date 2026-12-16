import fs from 'fs';
import path from 'path';

// R3-A1: nenhum rótulo visível em inglês na página (texto, title, aria-label, placeholder).
const pub = path.join(process.cwd(), 'public');
const ENGLISH = /^(PENDING|DELIVERED|RESPONDED|INTERRUPTED|Pending|Delivered|Responded|Interrupted|Failed|Unknown|Loading|Error|Copy|Copied|Close|Cancel|Delete|Settings|Sessions|Listening|Muted|Thinking|Speaking|Retry|Success|Warning|Click|Remove|Attach|Mute|Unmute|Theme|Server Recognition|Test voice|Show|Hide|Expand|Collapse)\b/;

function stripJsComments(src: string) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

function jsLiterals(src: string): string[] {
  const out: string[] = [];
  const re = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
  let m: RegExpExecArray | null;
  // logs de console/depuração não são interface
  const code = stripJsComments(src).split('\n').filter(l => !/console\.|debugLog\(/.test(l)).join('\n');
  while ((m = re.exec(code))) out.push((m[1] ?? m[2] ?? m[3] ?? '').replace(/<[^>]+>/g, ' ').trim());
  return out.filter(Boolean);
}

describe('página em pt-BR (R3-A1)', () => {
  const jsFiles = fs.readdirSync(pub).filter(f => f.endsWith('.js'));

  it.each(jsFiles)('%s não tem rótulos visíveis em inglês', (file) => {
    const bad = jsLiterals(fs.readFileSync(path.join(pub, file), 'utf8')).filter(t => ENGLISH.test(t));
    expect(bad).toEqual([]);
  });

  it('index.html: textos, title, aria-label e placeholder em português', () => {
    const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8')
      .replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<!--[\s\S]*?-->/g, '');
    const texts = Array.from(html.matchAll(/>([^<>]+)</g)).map(m => m[1].trim()).filter(Boolean);
    const attrs = Array.from(html.matchAll(/\s(?:title|aria-label|placeholder|alt|data-tip-text)="([^"]*)"/g)).map(m => m[1]);
    expect([...texts, ...attrs].filter(t => ENGLISH.test(t))).toEqual([]);
  });

  it('status das mensagens têm rótulo em pt-BR', () => {
    const win: any = {};
    new Function('window', fs.readFileSync(path.join(pub, 'voice-state.js'), 'utf8'))(win);
    const V = win.VoiceState;
    expect(V.statusLabel('pending')).toBe('Pendente');
    expect(V.statusLabel('delivered')).toBe('Entregue');
    expect(V.statusLabel('responded')).toBe('Respondida');
    expect(V.statusLabel('interrupted')).toBe('Interrompida');
    expect(fs.readFileSync(path.join(pub, 'app.js'), 'utf8')).not.toMatch(/status\.toUpperCase\(\)/);
  });
});
