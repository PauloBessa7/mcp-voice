import fs from 'fs';
import path from 'path';
import vm from 'vm';

const win: any = {};
vm.runInNewContext(fs.readFileSync(path.join(process.cwd(), 'public', 'attachments.js'), 'utf8'), { window: win, Date, encodeURIComponent, URL, document: {} });
const A = win.Attachments;

describe('anexos na página', () => {
  it('formata tamanhos', () => {
    expect(A.formatSize(500)).toBe('500 B');
    expect(A.formatSize(2048)).toBe('2 KB');
    expect(A.formatSize(5 * 1048576)).toBe('5,0 MB');
  });

  it('reconhece imagens suportadas', () => {
    expect(A.isImage('image/png')).toBe(true);
    expect(A.isImage('image/jpeg')).toBe(true);
    expect(A.isImage('image/svg+xml')).toBe(false);
    expect(A.isImage('application/pdf')).toBe(false);
  });

  it('recusa vazio e acima de 25 MB com mensagem em pt-BR', () => {
    expect(A.validateFile({ size: 0 })).toMatch(/vazio/);
    expect(A.validateFile({ size: A.MAX_BYTES + 1 })).toMatch(/25 MB/);
    expect(A.validateFile({ size: 100 })).toBeNull();
  });

  it('nomeia imagem colada sem nome com extensão correta', () => {
    expect(A.fileName({ name: 'image.png', type: 'image/png' })).toMatch(/^colado-.*\.png$/);
    expect(A.fileName({ name: '', type: 'image/jpeg' })).toMatch(/\.jpg$/);
    expect(A.fileName({ name: 'relatorio.pdf', type: 'application/pdf' })).toBe('relatorio.pdf');
  });

  it('extrai arquivos de paste/drop (files ou items)', () => {
    const f = { name: 'a.png' };
    expect(A.filesFrom({ files: [f] })).toEqual([f]);
    expect(A.filesFrom({ files: [], items: [{ kind: 'string' }, { kind: 'file', getAsFile: () => f }] })).toEqual([f]);
    expect(A.filesFrom(null)).toEqual([]);
  });

  it('envia o corpo cru com X-Filename url-encoded e devolve o anexo', async () => {
    const calls: any[] = [];
    const fetchFn = async (url: string, init: any) => { calls.push({ url, init }); return { ok: true, json: async () => ({ id: 'x1', name: 'a b.png', url: '/api/attachments/x1' }) }; };
    const file = { name: 'a b.png', type: 'image/png', size: 100 };
    const att = await A.upload('http://h', file, fetchFn);
    expect(att.id).toBe('x1');
    expect(calls[0].url).toBe('http://h/api/attachments');
    expect(calls[0].init.headers['X-Filename']).toBe('a%20b.png');
    expect(calls[0].init.headers['Content-Type']).toBe('image/png');
    expect(calls[0].init.body).toBe(file);
  });

  it('propaga o erro do servidor (ex.: 413) sem perder a mensagem', async () => {
    const fetchFn = async () => ({ ok: false, json: async () => ({ error: 'Arquivo grande demais.' }) });
    await expect(A.upload('http://h', { name: 'a', type: 'x', size: 10 }, fetchFn)).rejects.toThrow('Arquivo grande demais.');
  });
});
