import fs from 'fs';
import os from 'os';
import path from 'path';
import { AttachmentStore, sanitizeFilename, MAX_ATTACHMENT_BYTES } from '../attachments.js';
import { TestServer } from '../test-utils/test-server.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100 * 1024, 7)]);

describe('sanitizeFilename', () => {
  it('neutraliza travessia de caminho e controles', () => {
    const n = sanitizeFilename('../../etc/passwd');
    expect(n).toBe('passwd');
    expect(sanitizeFilename('..\\..\\win\\system.ini')).toBe('system.ini');
    expect(sanitizeFilename('a\u0000b\nc.png')).toBe('abc.png');
    expect(sanitizeFilename('....')).toBe('arquivo');
    expect(sanitizeFilename('')).toBe('arquivo');
    expect(sanitizeFilename('foto de verão (1).JPG')).toBe('foto de verão (1).JPG');
    expect(sanitizeFilename('a/b$c*d.png')).toBe('b_c_d.png');
  });
});

describe('AttachmentStore', () => {
  let dir: string;
  let clock: number;
  let store: AttachmentStore;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attach-'));
    clock = Date.now();
    store = new AttachmentStore(path.join(dir, 'attachments'), () => clock);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('salva PNG de 100 KB com caminho absoluto dentro da pasta', () => {
    const a = store.save(PNG, 'foto.png', 'image/png');
    expect(path.isAbsolute(a.path)).toBe(true);
    expect(fs.existsSync(a.path)).toBe(true);
    expect(fs.statSync(a.path).size).toBe(PNG.length);
    expect(a).toMatchObject({ name: 'foto.png', mime: 'image/png', kind: 'image', size: PNG.length, url: `/api/attachments/${a.id}` });
    expect(a.path.startsWith(path.join(dir, 'attachments'))).toBe(true);
  });

  it('nome ../../etc/passwd vira passwd dentro da pasta de anexos', () => {
    const a = store.save(Buffer.from('x'), '../../etc/passwd');
    expect(path.dirname(a.path)).toBe(path.resolve(path.join(dir, 'attachments')));
    expect(path.basename(a.path)).toMatch(/^[a-f0-9]{8}-passwd$/);
  });

  it('recusa arquivo grande (413), vazio (400) e executável (415)', () => {
    expect(() => store.save(Buffer.alloc(MAX_ATTACHMENT_BYTES + 1), 'a.bin')).toThrow(expect.objectContaining({ status: 413 }));
    expect(() => store.save(Buffer.alloc(0), 'a.png')).toThrow(expect.objectContaining({ status: 400 }));
    expect(() => store.save(Buffer.from('x'), 'virus.exe')).toThrow(expect.objectContaining({ status: 415 }));
  });

  it('get só aceita id hexadecimal e acha o arquivo', () => {
    const a = store.save(PNG, 'foto.png');
    expect(store.get(a.id)?.path).toBe(a.path);
    expect(store.get('../../etc')).toBeNull();
    expect(store.get('zzzzzzzz')).toBeNull();
    expect(store.get('00000000')).toBeNull();
  });

  it('sweep apaga o de 25 h, mantém o de 1 h e respeita TTL 0', () => {
    const velho = store.save(Buffer.from('v'), 'velho.txt');
    const novo = store.save(Buffer.from('n'), 'novo.txt');
    fs.utimesSync(velho.path, new Date(clock - 25 * 3600_000), new Date(clock - 25 * 3600_000));
    fs.utimesSync(novo.path, new Date(clock - 3600_000), new Date(clock - 3600_000));
    expect(store.sweep(0)).toEqual([]);
    expect(fs.existsSync(velho.path)).toBe(true);
    expect(store.sweep(24)).toEqual([velho.path]);
    expect(fs.existsSync(velho.path)).toBe(false);
    expect(fs.existsSync(novo.path)).toBe(true);
  });

  it('sweep nunca apaga fora da pasta (link simbólico e vizinhos)', () => {
    store.save(Buffer.from('x'), 'a.txt');
    const outside = path.join(dir, 'fora.txt');
    fs.writeFileSync(outside, 'importante');
    fs.utimesSync(outside, new Date(clock - 99 * 3600_000), new Date(clock - 99 * 3600_000));
    const link = path.join(dir, 'attachments', 'link-para-fora');
    fs.symlinkSync(outside, link);
    store.sweep(24);
    expect(fs.existsSync(outside)).toBe(true);
    expect(fs.readFileSync(outside, 'utf8')).toBe('importante');
  });
});

describe('HTTP /api/attachments', () => {
  let server: TestServer;
  beforeEach(async () => { server = new TestServer(); await server.start(); });
  afterEach(async () => { await server.stop(); });

  const upload = (body: Buffer, name: string, type = 'image/png') => fetch(`${server.url}/api/attachments`, {
    method: 'POST', headers: { 'Content-Type': type, 'X-Filename': encodeURIComponent(name) }, body,
  });

  it('upload devolve metadados, GET serve inline com nosniff, id inválido → 404', async () => {
    const r = await upload(PNG, 'captura de tela.png');
    expect(r.status).toBe(200);
    const a = await r.json() as any;
    expect(a).toMatchObject({ name: 'captura de tela.png', mime: 'image/png', kind: 'image', size: PNG.length });
    expect(path.isAbsolute(a.path)).toBe(true);
    const g = await fetch(`${server.url}${a.url}`);
    expect(g.status).toBe(200);
    expect(g.headers.get('content-type')).toBe('image/png');
    expect(g.headers.get('x-content-type-options')).toBe('nosniff');
    expect(g.headers.get('content-disposition')).toMatch(/^inline/);
    expect(Buffer.from(await g.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await fetch(`${server.url}/api/attachments/nao-existe`)).status).toBe(404);
    expect((await fetch(`${server.url}/api/attachments/${encodeURIComponent('../../etc/passwd')}`)).status).toBe(404);
  });

  it('>25 MB → 413 com mensagem em pt-BR', async () => {
    const r = await upload(Buffer.alloc(MAX_ATTACHMENT_BYTES + 1024), 'enorme.bin', 'application/octet-stream');
    expect(r.status).toBe(413);
    expect(((await r.json()) as any).error).toMatch(/grande demais/);
  });

  it('formato bloqueado → 415', async () => {
    const r = await upload(Buffer.from('MZ'), 'x.exe', 'application/octet-stream');
    expect(r.status).toBe(415);
    expect(((await r.json()) as any).error).toMatch(/não permitido/);
  });

  it('fala com anexo (texto vazio ok) é entregue com [anexo: <path>] e aparece em /api/conversation', async () => {
    await fetch(`${server.url}/api/hooks/post-tool`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: 's1' }) });
    const a = await (await upload(PNG, 'foto.png')).json() as any;
    const p = await fetch(`${server.url}/api/potential-utterances`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '', attachments: [a.id] }),
    });
    expect(p.status).toBe(200);
    const conv = await (await fetch(`${server.url}/api/conversation`)).json() as any;
    expect(conv.messages[0].attachments[0]).toMatchObject({ id: a.id, path: a.path, url: a.url });

    const w = await fetch(`${server.url}/api/wait-utterance?session=s1&timeout=1`);
    expect(w.status).toBe(200);
    expect(((await w.json()) as any).formatted).toContain(`[anexo: ${a.path}]`);
  });

  it('anexo desconhecido → 400; sem texto e sem anexo → 400', async () => {
    const bad = await fetch(`${server.url}/api/potential-utterances`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'oi', attachments: ['deadbeef'] }),
    });
    expect(bad.status).toBe(400);
    const empty = await fetch(`${server.url}/api/potential-utterances`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '  ' }),
    });
    expect(empty.status).toBe(400);
  });
});
