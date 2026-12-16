// Histórico de consumo de tokens por turno + extração do texto final do terminal.
// Fonte da verdade: o transcript JSONL do Claude Code (transcript_path do hook).
import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';

export interface TurnBreakdown {
  userVoiceTokens: number;
  spokenTokens: number;
  terminalTokens: number;
  thinkingTokens: number;
  otherOutputTokens: number;
}

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

export interface UsageRecord extends TurnBreakdown {
  id: string;
  timestamp: string;
  sessionId: string;
  cwd?: string;
  models: string[];
  calls: number;
  input_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  output_tokens: number;
  sidechain_calls: number;
  sidechain_input_tokens: number;
  sidechain_cache_read_input_tokens: number;
  sidechain_cache_creation_input_tokens: number;
  sidechain_output_tokens: number;
  userText?: string;
  spokenText?: string;
  assistantMessageId?: string;
  fiveHourPctAtStop: number | null;
  fiveHourPctDelta: number | null;
  fiveHourResetsAt: number | null;
}

export interface TurnSummary {
  thinkingTokens: number;
  calls: number;
  input_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  output_tokens: number;
  sidechain_calls: number;
  sidechain_input_tokens: number;
  sidechain_cache_read_input_tokens: number;
  sidechain_cache_creation_input_tokens: number;
  sidechain_output_tokens: number;
  models: string[];
}

export interface TranscriptEntry {
  type?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  timestamp?: string;
  message?: any;
  [k: string]: unknown;
}

export const DEFAULT_USAGE_FILE = path.join(os.homedir(), '.mcp-voice-hooks', 'usage.jsonl');
const TAIL_BYTES = 4 * 1024 * 1024;

/** Interpreta linhas JSONL, ignorando as vazias/malformadas. */
export function parseTranscriptLines(text: string): TranscriptEntry[] {
  const out: TranscriptEntry[] = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      const obj = JSON.parse(t);
      if (obj && typeof obj === 'object') out.push(obj);
    } catch {
      // linha parcial/corrompida: ignora
    }
  }
  return out;
}

/** É o prompt de um usuário (não um tool_result nem meta)? */
export function isUserPrompt(e: TranscriptEntry): boolean {
  if (e.type !== 'user' || e.isSidechain || e.isMeta) return false;
  const c = e.message?.content;
  if (typeof c === 'string') return c.trim().length > 0;
  if (Array.isArray(c)) {
    if (c.some((b: any) => b?.type === 'tool_result')) return false;
    return c.some((b: any) => b?.type === 'text' && typeof b.text === 'string' && b.text.trim());
  }
  return false;
}

/**
 * Offset inicial para um transcript visto pela primeira vez: início da última
 * mensagem do usuário (preenche só o turno atual, sem retroativo do histórico).
 * Se nada for achado na cauda do arquivo, começa do fim.
 */
export async function initialOffset(filePath: string): Promise<number> {
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    // linhas completas com seus offsets absolutos
    const lines: { off: number; text: string }[] = [];
    let pos = 0;
    if (start > 0) {
      const nl = buf.indexOf(0x0a);
      if (nl === -1) return size;
      pos = nl + 1;
    }
    while (pos < buf.length) {
      const nl = buf.indexOf(0x0a, pos);
      if (nl === -1) break; // linha final incompleta
      lines.push({ off: start + pos, text: buf.toString('utf8', pos, nl) });
      pos = nl + 1;
    }
    for (let i = lines.length - 1; i >= 0; i--) {
      const parsed = parseTranscriptLines(lines[i].text)[0];
      if (parsed && isUserPrompt(parsed)) return lines[i].off;
    }
    return size;
  } finally {
    await fh.close();
  }
}

/** Lê as linhas completas a partir de `offset`. A linha final incompleta fica para a próxima leitura. */
export async function readNewLines(filePath: string, offset: number): Promise<{ text: string; newOffset: number }> {
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const { size } = await fh.stat();
    if (size < offset) offset = 0; // arquivo truncado/rotacionado
    if (size === offset) return { text: '', newOffset: offset };
    const buf = Buffer.alloc(size - offset);
    await fh.read(buf, 0, buf.length, offset);
    const lastNl = buf.lastIndexOf(0x0a);
    if (lastNl === -1) return { text: '', newOffset: offset };
    return { text: buf.toString('utf8', 0, lastNl + 1), newOffset: offset + lastNl + 1 };
  } finally {
    await fh.close();
  }
}

const num = (v: unknown): number => (typeof v === 'number' && isFinite(v) ? v : 0);

/** Soma o uso das chamadas ao modelo, deduplicando por message.id (campo a campo, pelo maior valor). */
export function summarizeTurn(entries: TranscriptEntry[]): TurnSummary {
  const byId = new Map<string, { side: boolean; model?: string; u: Record<string, number> }>();
  let anon = 0;
  for (const e of entries) {
    if (e.type !== 'assistant') continue;
    const usage = e.message?.usage;
    if (!usage) continue;
    const model = e.message?.model;
    if (model === '<synthetic>') continue;
    const id = e.message?.id || `anon-${anon++}`;
    const cur = byId.get(id) || { side: !!e.isSidechain, model, u: {} as Record<string, number> };
    for (const k of ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens']) {
      cur.u[k] = Math.max(cur.u[k] || 0, num(usage[k]));
    }
    cur.u.thinkingTokens = Math.max(cur.u.thinkingTokens || 0, num(usage.output_tokens_details?.thinking_tokens));
    byId.set(id, cur);
  }
  const s: TurnSummary = {
    thinkingTokens: 0, calls: 0, input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0,
    sidechain_calls: 0, sidechain_input_tokens: 0, sidechain_cache_read_input_tokens: 0,
    sidechain_cache_creation_input_tokens: 0, sidechain_output_tokens: 0, models: [],
  };
  const models = new Set<string>();
  for (const c of byId.values()) {
    if (c.model) models.add(c.model);
    if (c.side) {
      s.sidechain_calls++;
      s.sidechain_input_tokens += c.u.input_tokens || 0;
      s.sidechain_cache_read_input_tokens += c.u.cache_read_input_tokens || 0;
      s.sidechain_cache_creation_input_tokens += c.u.cache_creation_input_tokens || 0;
      s.sidechain_output_tokens += c.u.output_tokens || 0;
    } else {
      s.thinkingTokens += c.u.thinkingTokens || 0;
      s.calls++;
      s.input_tokens += c.u.input_tokens || 0;
      s.cache_read_input_tokens += c.u.cache_read_input_tokens || 0;
      s.cache_creation_input_tokens += c.u.cache_creation_input_tokens || 0;
      s.output_tokens += c.u.output_tokens || 0;
    }
  }
  s.models = [...models];
  return s;
}

/**
 * Texto final do terminal: blocos `text` das mensagens do assistente (fora de subagentes)
 * depois do último tool_use `speak` do turno; sem `speak`, todos os blocos de texto do turno.
 */
export function extractTerminalText(entries: TranscriptEntry[]): string | undefined {
  const main = entries.filter(e => e.type === 'assistant' && !e.isSidechain && Array.isArray(e.message?.content));
  let lastSpeak = -1;
  main.forEach((e, i) => {
    if (e.message.content.some((b: any) => b?.type === 'tool_use' && typeof b.name === 'string' && /speak$/.test(b.name))) {
      lastSpeak = i;
    }
  });
  const parts: string[] = [];
  for (let i = lastSpeak + 1; i < main.length; i++) {
    for (const b of main[i].message.content) {
      if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) parts.push(b.text.trim());
    }
  }
  const text = parts.join('\n\n').trim();
  return text || undefined;
}

/** Leitura dos inputs de speak, sem contar novamente blocos repetidos no transcript. */
export function spokenTokenEstimate(entries: TranscriptEntry[]): number {
  const tools = new Map<string, number>();
  entries.forEach((e, index) => {
    if (e.type !== 'assistant' || e.isSidechain || e.message?.model === '<synthetic>' || !Array.isArray(e.message?.content)) return;
    for (const b of e.message?.content || []) {
      if (b?.type !== 'tool_use' || typeof b.name !== 'string' || !/speak$/.test(b.name) || typeof b.input?.text !== 'string') continue;
      const key = b.id || JSON.stringify([e.message?.id || index, b.name, b.input.text]);
      tools.set(key, Math.max(tools.get(key) || 0, estimateTokens(b.input.text)));
    }
  });
  return [...tools.values()].reduce((a, b) => a + b, 0);
}

export interface Totals extends TurnBreakdown {
  turns: number;
  calls: number;
  input_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  output_tokens: number;
  sidechain_output_tokens: number;
}

function emptyTotals(): Totals {
  return { userVoiceTokens: 0, spokenTokens: 0, terminalTokens: 0, thinkingTokens: 0, otherOutputTokens: 0, turns: 0, calls: 0, input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0, sidechain_output_tokens: 0 };
}

function addTotals(t: Totals, r: UsageRecord) {
  for (const k of ['userVoiceTokens', 'spokenTokens', 'terminalTokens', 'thinkingTokens', 'otherOutputTokens'] as const) t[k] += r[k] || 0;
  t.turns++;
  t.calls += r.calls;
  t.input_tokens += r.input_tokens;
  t.cache_read_input_tokens += r.cache_read_input_tokens;
  t.cache_creation_input_tokens += r.cache_creation_input_tokens;
  t.output_tokens += r.output_tokens;
  t.sidechain_output_tokens += r.sidechain_output_tokens || 0;
}

export function localDay(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function aggregate(records: UsageRecord[]) {
  const total = emptyTotals();
  const bySession: Record<string, Totals> = {};
  const byDay: Record<string, Totals> = {};
  for (const r of records) {
    addTotals(total, r);
    addTotals((bySession[r.sessionId] ||= emptyTotals()), r);
    addTotals((byDay[localDay(r.timestamp)] ||= emptyTotals()), r);
  }
  return { total, bySession, byDay };
}

/** Aceita session id puro ou a chave composta JSON.stringify([sessionId, agentId]). */
export function sessionIdFromParam(param: string): string {
  if (param.startsWith('[')) {
    try {
      const arr = JSON.parse(param);
      if (Array.isArray(arr) && typeof arr[0] === 'string') return arr[0];
    } catch { /* usa como está */ }
  }
  return param;
}

const clip = (s: string, n = 200) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export interface TrackerMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: Date;
  status?: 'pending' | 'delivered' | 'responded';
}

export interface StopInput {
  transcriptPath?: string;
  sessionId: string;
  cwd?: string;
  messages: TrackerMessage[];
  /** Campo `last_assistant_message` do payload do hook Stop (string ou objeto com text/content). */
  lastAssistantMessage?: unknown;
  fiveHour?: { used_percentage?: number; resets_at?: number };
  stoppedAt?: number;
}

/** Extrai texto de `last_assistant_message`, aceitando string ou objeto ({text} / {content: string | blocos}). */
export function normalizeLastAssistantMessage(v: unknown): string | undefined {
  const fromBlocks = (arr: unknown[]): string =>
    arr.map(b => (typeof b === 'string' ? b : (b as any)?.type === 'text' && typeof (b as any).text === 'string' ? (b as any).text : '')).filter(Boolean).join('\n\n');
  let t = '';
  if (typeof v === 'string') t = v;
  else if (Array.isArray(v)) t = fromBlocks(v);
  else if (v && typeof v === 'object') {
    const o = v as any;
    if (typeof o.text === 'string') t = o.text;
    else if (typeof o.content === 'string') t = o.content;
    else if (Array.isArray(o.content)) t = fromBlocks(o.content);
    else if (o.message && typeof o.message === 'object') return normalizeLastAssistantMessage(o.message);
  }
  t = t.trim();
  return t || undefined;
}

export interface SettleOptions { pollMs: number; maxMs: number }
export const DEFAULT_SETTLE: SettleOptions = { pollMs: 100, maxMs: 2000 };

/** Espera o transcript "assentar": tamanho estável em 2 leituras seguidas e último byte '\n' (máx. maxMs). */
export async function waitForTranscriptSettle(filePath: string, opts: SettleOptions = DEFAULT_SETTLE): Promise<boolean> {
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const deadline = Date.now() + opts.maxMs;
  let lastSize = -1;
  let stable = 0;
  while (true) {
    try {
      const st = await fs.promises.stat(filePath);
      if (st.size === lastSize) stable++; else { stable = 0; lastSize = st.size; }
      if (stable >= 2) {
        if (st.size === 0) return true;
        const fh = await fs.promises.open(filePath, 'r');
        try {
          const b = Buffer.alloc(1);
          await fh.read(b, 0, 1, st.size - 1);
          if (b[0] === 0x0a) return true;
        } finally { await fh.close(); }
      }
    } catch { return false; }
    if (Date.now() >= deadline) return false;
    await sleep(opts.pollMs);
  }
}

export interface StopResult {
  record?: UsageRecord;
  terminalText?: string;
  assistantMessageId?: string;
}

export class UsageTracker {
  private offsets = new Map<string, number>();
  private chains = new Map<string, Promise<unknown>>();
  private countedUsers = new Map<string, Set<string>>();
  private lastStopAt = new Map<string, number>();
  private records: UsageRecord[] = [];
  private loaded = false;
  private listeners: Array<(r: UsageRecord) => void> = [];

  constructor(
    private filePath: string = process.env.MCP_VOICE_HOOKS_USAGE_FILE || DEFAULT_USAGE_FILE,
    private settle: SettleOptions = DEFAULT_SETTLE,
  ) {}

  onRecord(cb: (r: UsageRecord) => void) { this.listeners.push(cb); }

  private load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const text = fs.readFileSync(this.filePath, 'utf8');
      this.records = parseTranscriptLines(text) as unknown as UsageRecord[];
    } catch { /* sem histórico ainda */ }
  }

  getRecords(opts: { session?: string; since?: string; limit?: number } = {}): UsageRecord[] {
    this.load();
    let r = this.records;
    if (opts.session) {
      const sid = sessionIdFromParam(opts.session);
      r = r.filter(x => x.sessionId === sid);
    }
    if (opts.since) {
      const t = Date.parse(opts.since);
      if (!isNaN(t)) r = r.filter(x => Date.parse(x.timestamp) >= t);
    }
    if (opts.limit && opts.limit > 0) r = r.slice(-opts.limit);
    return r;
  }

  query(opts: { session?: string; since?: string; limit?: number } = {}) {
    const records = this.getRecords(opts);
    return { records, aggregates: aggregate(records) };
  }

  /** Processa o Stop: serializado por transcript; nunca lança. */
  handleStop(input: StopInput): Promise<StopResult | null> {
    input = { ...input, stoppedAt: Date.now(), fiveHour: input.fiveHour ? { ...input.fiveHour } : undefined };
    const key = input.transcriptPath || `session:${input.sessionId}`;
    const prev = this.chains.get(key) || Promise.resolve();
    const next = prev.then(() => this.doStop(input)).catch(() => null);
    this.chains.set(key, next);
    return next as Promise<StopResult | null>;
  }

  private async doStop(input: StopInput): Promise<StopResult | null> {
    const now = input.stoppedAt!;
    const windowStart = this.lastStopAt.get(input.sessionId) ?? 0;
    this.lastStopAt.set(input.sessionId, now);
    const tp = input.transcriptPath;
    if (!tp) return null;

    // O Claude Code acabou de gravar a última linha: espera o arquivo assentar antes de ler
    await waitForTranscriptSettle(tp, this.settle);
    let offset = this.offsets.get(tp);
    if (offset === undefined) offset = await initialOffset(tp);
    const { text, newOffset } = await readNewLines(tp, offset);
    this.offsets.set(tp, newOffset);
    const entries = parseTranscriptLines(text);
    if (entries.length === 0) return null;

    const summary = summarizeTurn(entries);
    // Preferência: texto final informado pelo próprio hook; senão, o que foi extraído do transcript
    const terminalText = normalizeLastAssistantMessage(input.lastAssistantMessage) ?? extractTerminalText(entries);

    const inWindow = input.messages.filter(m => m.timestamp.getTime() > windowStart);
    const counted = this.countedUsers.get(input.sessionId) || new Set<string>();
    const deliveredUsers = input.messages.filter(m => m.role === 'user' && !counted.has(m.id) &&
      (m.status === 'delivered' || m.status === 'responded' || (!m.status && m.timestamp.getTime() > windowStart)));
    const users = deliveredUsers.map(m => m.text);
    const spoken = inWindow.filter(m => m.role === 'assistant');
    const lastAssistant = spoken[spoken.length - 1]; // só mensagens faladas neste turno

    const result: StopResult = { terminalText, assistantMessageId: lastAssistant?.id };
    if (summary.calls + summary.sidechain_calls > 0) {
      const userVoiceTokens = users.reduce((n, text) => n + estimateTokens(text), 0);
      const spokenTokens = spokenTokenEstimate(entries);
      const terminalTokens = estimateTokens(terminalText || '');
      this.load();
      const previous = [...this.records].reverse().find(r => r.sessionId === input.sessionId);
      const pct = input.fiveHour?.used_percentage ?? null;
      const reset = input.fiveHour?.resets_at ?? null;
      const prevPct = previous?.fiveHourPctAtStop;
      const prevReset = previous?.fiveHourResetsAt;
      const resetBetween = (prevReset != null && prevReset * 1000 <= now) ||
        (prevReset != null && reset != null && prevReset !== reset) ||
        (pct != null && prevPct != null && pct < prevPct);
      const delta = pct != null && prevPct != null && !resetBetween ? Number((pct - prevPct).toFixed(6)) : null;
      const record: UsageRecord = {
        id: randomUUID(),
        timestamp: new Date(now).toISOString(),
        sessionId: input.sessionId,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...summary,
        userVoiceTokens, spokenTokens, terminalTokens,
        otherOutputTokens: Math.max(0, summary.output_tokens - spokenTokens - terminalTokens - summary.thinkingTokens),
        fiveHourPctAtStop: pct, fiveHourPctDelta: delta, fiveHourResetsAt: reset,
        ...(users.length ? { userText: clip(users.join(' | ')) } : {}),
        ...(spoken.length ? { spokenText: clip(spoken.map(m => m.text).join(' | ')) } : {}),
        ...(lastAssistant ? { assistantMessageId: lastAssistant.id } : {}),
      };
      this.load(); // antes de gravar, para não duplicar o registro novo
      try {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        fs.appendFileSync(this.filePath, JSON.stringify(record) + '\n');
      } catch { /* falha de disco não pode afetar o hook */ }
      deliveredUsers.forEach(m => counted.add(m.id));
      this.countedUsers.set(input.sessionId, counted);
      this.records.push(record);
      result.record = record;
      for (const l of this.listeners) { try { l(record); } catch { /* ignore */ } }
    }
    return result;
  }
}

export interface MessageUsage {
  calls: number;
  input_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  output_tokens: number;
}

/** Anexa texto do terminal e consumo do turno à última mensagem do assistente. */
export function applyStopResult(
  msg: { terminalText?: string; usage?: MessageUsage },
  result: StopResult,
): void {
  if (result.terminalText) msg.terminalText = result.terminalText;
  const r = result.record;
  if (r) {
    const u = msg.usage || { calls: 0, input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 };
    u.calls += r.calls;
    u.input_tokens += r.input_tokens;
    u.cache_read_input_tokens += r.cache_read_input_tokens;
    u.cache_creation_input_tokens += r.cache_creation_input_tokens;
    u.output_tokens += r.output_tokens;
    msg.usage = u;
  }
}
