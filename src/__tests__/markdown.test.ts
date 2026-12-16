import fs from 'fs';
import path from 'path';
import vm from 'vm';

const win: any = {};
vm.runInNewContext(fs.readFileSync(path.join(process.cwd(), 'public', 'markdown.js'), 'utf8'), { window: win });
const md: (s: string) => string = win.renderMarkdown;

describe('renderMarkdown', () => {
  it('escapa HTML', () => {
    const html = md('<script>alert(1)</script> <img src=x onerror=1>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
  });

  it('renderiza títulos, negrito, itálico e código inline', () => {
    const html = md('## Título\n\n**forte** e *ênfase* com `code <b>`');
    expect(html).toContain('<h2>Título</h2>');
    expect(html).toContain('<strong>forte</strong>');
    expect(html).toContain('<em>ênfase</em>');
    expect(html).toContain('<code>code &lt;b&gt;</code>');
  });

  it('renderiza bloco cercado com botão de copiar e sem interpretar markdown dentro', () => {
    const html = md('```bash\nnpm run **build** <x>\n```');
    expect(html).toContain('copy-code-btn');
    expect(html).toContain('<pre><code>npm run **build** &lt;x&gt;</code></pre>');
    expect(html).toContain('code-lang">bash');
  });

  it('renderiza tabela GFM com alinhamento', () => {
    const html = md('| a | b |\n|---|--:|\n| 1 | **2** |');
    expect(html).toContain('<table>');
    expect(html).toContain('<th>a</th>');
    expect(html).toContain('<th style="text-align:right">b</th>');
    expect(html).toContain('<strong>2</strong>');
  });

  it('renderiza listas aninhadas e ordenadas', () => {
    expect(md('- a\n  - b\n- c')).toBe('<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
    expect(md('1. x\n2. y')).toContain('<ol><li>x</li><li>y</li></ol>');
  });

  it('só aceita links http(s)/mailto', () => {
    expect(md('[ok](https://a.com?a=1&b=2)')).toContain('href="https://a.com?a=1&amp;b=2"');
    expect(md('[x](javascript:alert(1))')).not.toContain('<a ');
  });

  it('não vira itálico em snake_case', () => {
    expect(md('snake_case_name')).toBe('<p>snake_case_name</p>');
  });

  describe('regra de leitura (.no-read)', () => {
    it('tabela e bloco de código aparecem mas não são lidos; parágrafo e lista são lidos', () => {
      const html = md('Texto\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nx\n```\n\n- item');
      expect(html).toContain('<p>Texto</p>');
      expect(html).toContain('<div class="no-read table-wrap"');
      expect(html).toContain('<div class="no-read code-block"');
      expect(html).toContain('<ul><li>item</li></ul>');
      expect(html).toContain('não é lido em voz alta');
    });

    it('marcador sem fechamento vale só para o próximo bloco', () => {
      const html = md('<!-- não ler -->\nDetalhe técnico\n\nFala normal');
      expect(html).toContain('<p class="no-read" title="não é lido em voz alta">Detalhe técnico</p>');
      expect(html).toContain('<p>Fala normal</p>');
      expect(html).not.toContain('&lt;!--');
    });

    it('marcador com fechamento vale para tudo entre os dois', () => {
      const html = md('Antes\n\n<!-- não ler -->\nUm\n\n- lista\n\n<!-- /não ler -->\n\nDepois');
      expect(html).toContain('<p>Antes</p>');
      expect(html).toContain('<p class="no-read"');
      expect(html).toContain('<ul class="no-read"');
      expect(html).toContain('<p>Depois</p>');
    });

    it('marcador aninhado em lista encerra a lista e marca o bloco seguinte', () => {
      const html = md('- a\n  <!-- não ler -->\n- b');
      expect(html).toContain('<ul><li>a</li></ul>');
      expect(html).toContain('<ul class="no-read"');
    });

    it('código em linha curto é lido; longo (>40) não', () => {
      expect(md('use `ls -la` aqui')).toContain('<code>ls -la</code>');
      const longo = 'x'.repeat(41);
      expect(md('veja `' + longo + '`')).toContain('<code class="no-read"');
    });

    it('imagem aparece mas não é lida; só http(s) vira <img>', () => {
      expect(md('![gato](https://a.com/g.png)')).toContain('<img class="no-read"');
      const local = md('![gato](file:///etc/passwd)');
      expect(local).not.toContain('<img');
      expect(local).toContain('no-read');
    });

    it('tabela e código trazem botão de copiar acessível', () => {
      const html = md('| a |\n|---|\n| 1 |\n\n```\nx\n```');
      expect(html).toContain('class="copy-table-btn"');
      expect(html).toContain('aria-label="Copiar código"');
    });
  });
});
