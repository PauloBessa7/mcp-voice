// Fork local: anexos do chat (imagem/arquivo) salvos em disco para o Claude abrir com Read.
// Pasta: ~/.mcp-voice-hooks/attachments/<id>-<nome-sanitizado>; limpeza por mtime (TTL).
import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import type { Express, Request, Response, NextFunction } from 'express';
import express from 'express';

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const DEFAULT_ATTACHMENT_DIR = path.join(os.homedir(), '.mcp-voice-hooks', 'attachments');
export const SWEEP_INTERVAL_MS = 30 * 60 * 1000;

const IMAGE_EXT: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const BLOCKED_EXT = new Set(['exe', 'dll', 'bat', 'cmd', 'com', 'scr', 'msi', 'vbs', 'pif', 'cpl']);
const ID_RE = /^[a-f0-9]{8}$/;

export interface AttachmentInfo {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: 'image' | 'file';
  path: string;
  url: string;
}

export class AttachmentError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function getTtlHours(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.VOICE_HOOKS_ATTACHMENT_TTL_HOURS;
  if (raw === undefined || raw === '') return 24;
  const n = Number(raw);
  return isFinite(n) && n >= 0 ? n : 24;
}

/** Nome seguro: só o último componente, sem controles, sem "..", extensão preservada. */
export function sanitizeFilename(raw: string): string {
  let name = String(raw ?? '').split(/[\\/]/).pop() || '';
  name = name.replace(/[\u0000-\u001f\u007f]/g, '').normalize('NFC');
  name = name.replace(/[^\p{L}\p{N}._ ()\-]/gu, '_').replace(/\.{2,}/g, '.').replace(/^[.\s]+/, '').trim();
  const ext = path.extname(name);
  let stem = ext ? name.slice(0, -ext.length) : name;
  if (stem.length > 80) stem = stem.slice(0, 80);
  const safeExt = ext.slice(0, 12);
  const out = (stem || 'arquivo') + safeExt;
  return out;
}

export class AttachmentStore {
  constructor(
    public dir: string = process.env.MCP_VOICE_HOOKS_ATTACHMENTS_DIR || DEFAULT_ATTACHMENT_DIR,
    private now: () => number = Date.now,
  ) {}

  save(data: Buffer, rawName: string, mime?: string): AttachmentInfo {
    if (!data || data.length === 0) throw new AttachmentError(400, 'Arquivo vazio.');
    if (data.length > MAX_ATTACHMENT_BYTES) throw new AttachmentError(413, 'Arquivo grande demais (máximo 25 MB).');
    const name = sanitizeFilename(rawName);
    const ext = path.extname(name).slice(1).toLowerCase();
    if (BLOCKED_EXT.has(ext)) throw new AttachmentError(415, `Tipo de arquivo não permitido (.${ext}).`);
    const imageMime = IMAGE_EXT[ext];
    if (!imageMime && /^image\//i.test(mime || '') && !/^image\/(png|jpe?g|gif|webp)$/i.test(mime || '')) {
      throw new AttachmentError(415, 'Formato de imagem não suportado (use PNG, JPG, GIF ou WebP).');
    }
    fs.mkdirSync(this.dir, { recursive: true });
    const id = randomUUID().replace(/-/g, '').slice(0, 8);
    const file = path.join(path.resolve(this.dir), `${id}-${name}`);
    fs.writeFileSync(file, data, { mode: 0o600 });
    return this.info(id, name, file, data.length);
  }

  private info(id: string, name: string, file: string, size: number): AttachmentInfo {
    const ext = path.extname(name).slice(1).toLowerCase();
    const mime = IMAGE_EXT[ext] || 'application/octet-stream';
    return { id, name, mime, size, kind: IMAGE_EXT[ext] ? 'image' : 'file', path: file, url: `/api/attachments/${id}` };
  }

  /** Procura o arquivo pelo id (sem confiar em nada vindo do cliente além do id hexadecimal). */
  get(id: string): AttachmentInfo | null {
    if (!ID_RE.test(id)) return null;
    try {
      const entry = fs.readdirSync(this.dir).find(f => f.startsWith(`${id}-`));
      if (!entry) return null;
      const file = path.join(path.resolve(this.dir), entry);
      const st = fs.statSync(file);
      if (!st.isFile()) return null;
      return this.info(id, entry.slice(id.length + 1), file, st.size);
    } catch { return null; }
  }

  /** Apaga arquivos com mtime mais velho que o TTL. Só olha dentro de `dir`; ttl 0 = não apaga. Retorna os removidos. */
  sweep(ttlHours: number = getTtlHours()): string[] {
    if (!(ttlHours > 0)) return [];
    const removed: string[] = [];
    const limit = this.now() - ttlHours * 3600 * 1000;
    let entries: string[];
    try { entries = fs.readdirSync(this.dir); } catch { return removed; }
    const base = path.resolve(this.dir);
    for (const f of entries) {
      const file = path.join(base, f);
      if (path.dirname(file) !== base) continue;
      try {
        const st = fs.lstatSync(file); // lstat: nunca segue link simbólico para fora da pasta
        if (!st.isFile() && !st.isSymbolicLink()) continue;
        if (st.mtimeMs < limit) { fs.unlinkSync(file); removed.push(file); }
      } catch { /* ignora */ }
    }
    return removed;
  }

  startSweeper(intervalMs: number = SWEEP_INTERVAL_MS): NodeJS.Timeout {
    this.sweep();
    const t = setInterval(() => this.sweep(), intervalMs);
    t.unref?.();
    return t;
  }
}

/** Monta POST /api/attachments e GET /api/attachments/:id. */
export function mountAttachments(app: Express, store: AttachmentStore): void {
  app.post('/api/attachments',
    express.raw({ type: () => true, limit: MAX_ATTACHMENT_BYTES }),
    (req: Request, res: Response) => {
      try {
        let name = 'arquivo';
        const h = req.headers['x-filename'];
        if (typeof h === 'string' && h) { try { name = decodeURIComponent(h); } catch { name = h; } }
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const mime = String(req.headers['content-type'] || '').split(';')[0].trim();
        const { path: p, ...rest } = store.save(body, name, mime);
        res.json({ ...rest, path: p });
      } catch (e) {
        if (e instanceof AttachmentError) { res.status(e.status).json({ error: e.message }); return; }
        res.status(500).json({ error: 'Falha ao salvar o anexo.' });
      }
    },
    // erros do parser (ex.: corpo acima do limite)
    (err: any, _req: Request, res: Response, next: NextFunction) => {
      if (err?.type === 'entity.too.large' || err?.status === 413) { res.status(413).json({ error: 'Arquivo grande demais (máximo 25 MB).' }); return; }
      next(err);
    });

  app.get('/api/attachments/:id', (req: Request<{ id: string }>, res: Response) => {
    const a = store.get(req.params.id);
    if (!a) { res.status(404).json({ error: 'Anexo não encontrado.' }); return; }
    res.setHeader('Content-Type', a.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(a.name)}`);
    fs.createReadStream(a.path).on('error', () => { if (!res.headersSent) res.status(404).end(); else res.end(); }).pipe(res);
  });
}

/** Linhas "[anexo: /caminho]" para entregar ao Claude. */
export function attachmentLines(attachments?: Array<{ path: string }>): string {
  return (attachments || []).map(a => `[anexo: ${a.path}]`).join('\n');
}

/** Corpo de uma fala entregue: o texto entre aspas (se houver) e uma linha por anexo. */
export function formatUtteranceBody(u: { text?: string; attachments?: Array<{ path: string }> }): string {
  const parts: string[] = [];
  if (u.text && u.text.trim()) parts.push(`"${u.text}"`);
  const lines = attachmentLines(u.attachments);
  if (lines) parts.push(lines);
  return parts.join('\n');
}
