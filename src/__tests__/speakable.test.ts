import { toSpokenText } from '../speakable.js';

describe('toSpokenText', () => {
  it('lê parágrafo, título, citação e item de lista', () => {
    const md = '# Título\n\nUm parágrafo.\n\n> Uma citação\n\n- item um\n- item dois\n';
    expect(toSpokenText(md)).toBe('Título.\n\nUm parágrafo.\n\nUma citação.\n\nitem um.\nitem dois.');
  });

  it('não lê tabela', () => {
    const md = 'Antes.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nDepois.';
    expect(toSpokenText(md)).toBe('Antes.\n\nDepois.');
  });

  it('não lê bloco de código (``` e ~~~)', () => {
    const md = 'Veja:\n\n```ts\nconst x = 1;\n```\n\nPronto.\n\n~~~\nls\n~~~\n';
    expect(toSpokenText(md)).toBe('Veja:\n\nPronto.');
  });

  it('código em linha: curto lê, longo (>40) não', () => {
    expect(toSpokenText('Rode `npm test` agora.')).toBe('Rode npm test agora.');
    const longo = 'x'.repeat(41);
    expect(toSpokenText(`Rode \`${longo}\` agora.`)).toBe('Rode agora.');
    expect(toSpokenText(`Rode \`${'y'.repeat(40)}\` agora.`)).toContain('y'.repeat(40));
  });

  it('link lê só o texto; URL solta e imagem não', () => {
    expect(toSpokenText('Veja [a documentação](https://x.dev/doc) e https://exemplo.com/a ok.')).toBe('Veja a documentação e ok.');
    expect(toSpokenText('Foto ![alt](img.png) fim.')).toBe('Foto fim.');
    expect(toSpokenText('![só imagem](a.png)')).toBe('');
  });

  it('ênfase é lida sem símbolos', () => {
    expect(toSpokenText('Isto é **forte**, _suave_ e ~~riscado~~; snake_case_ok fica.')).toBe('Isto é forte, suave e riscado; snake_case_ok fica.');
  });

  it('marcador sem fechamento vale só para o próximo bloco', () => {
    const md = 'Um.\n\n<!-- não ler -->\nParágrafo oculto\ncom duas linhas.\n\nDois.';
    expect(toSpokenText(md)).toBe('Um.\n\nDois.');
    const md2 = 'Um.\n\n<!-- não ler -->\n\n| a |\n|---|\n| 1 |\n\nDois.';
    expect(toSpokenText(md2)).toBe('Um.\n\nDois.');
    const md3 = 'Um.\n\n<!-- não ler -->\n- a\n- b\n\nDois.';
    expect(toSpokenText(md3)).toBe('Um.\n\nDois.');
    const md4 = 'Um.\n\n<!-- não ler -->\n```\ncódigo\n```\n\nDois.';
    expect(toSpokenText(md4)).toBe('Um.\n\nDois.');
  });

  it('marcador com fechamento vale para tudo entre os dois', () => {
    const md = 'Um.\n\n<!-- não ler -->\nA.\n\nB.\n\n- c\n<!-- /não ler -->\n\nDois.';
    expect(toSpokenText(md)).toBe('Um.\n\nDois.');
  });

  it('aceita o marcador sem acento', () => {
    expect(toSpokenText('Um.\n\n<!-- nao ler -->\nOculto.\n\nDois.')).toBe('Um.\n\nDois.');
  });

  it('marcador aninhado em lista oculta só o item seguinte (e seus filhos)', () => {
    const md = '- primeiro\n  <!-- não ler -->\n- segundo oculto\n  - filho oculto\n- terceiro';
    expect(toSpokenText(md)).toBe('primeiro.\nterceiro.');
  });

  it('marcador fechado dentro de lista', () => {
    const md = '- a\n  <!-- não ler -->\n- b\n- c\n  <!-- /não ler -->\n- d';
    expect(toSpokenText(md)).toBe('a.\nd.');
  });

  it('texto só com tabela ou código → string vazia', () => {
    expect(toSpokenText('| a | b |\n|---|---|\n| 1 | 2 |')).toBe('');
    expect(toSpokenText('```\nx\n```')).toBe('');
    expect(toSpokenText('   ')).toBe('');
  });

  it('bloco de código dentro de item de lista não é lido', () => {
    const md = '- passo um\n  ```\n  rm -rf x\n  ```\n- passo dois';
    expect(toSpokenText(md)).toBe('passo um.\npasso dois.');
  });
});
