import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  parseTranscriptLines, summarizeTurn, extractTerminalText, aggregate, UsageTracker,
  initialOffset, readNewLines, sessionIdFromParam, isUserPrompt,
} from '../usage.js';
import { TestServer } from '../test-utils/test-server.js';

const u = (input: number, out: number, cr = 0, cc = 0) => ({
  input_tokens: input, output_tokens: out, cache_read_input_tokens: cr, cache_creation_input_tokens: cc,
});
const asst = (id: string, content: any[], usage = u(1, 10, 100, 5), extra: any = {}) =>
  JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id, model: 'claude-x', content, usage }, ...extra });
const user = (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } });
const toolResult = () => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } });
const speakUse = { type: 'tool_use', name: 'mcp__plugin_x__voice-hooks__speak', input: { text: 'oi' } };

describe('usage: parsing e agregação', () => {
  it('ignora linhas malformadas/parciais', () => {
    const r = parseTranscriptLines(`${user('a')}\n{"type":"assis\nlixo\n\n${user('b')}`);
    expect(r).toHaveLength(2);
  });

  it('isUserPrompt distingue prompt de tool_result', () => {
    expect(isUserPrompt(JSON.parse(user('oi')))).toBe(true);
    expect(isUserPrompt(JSON.parse(toolResult()))).toBe(false);
  });

  it('deduplica por message.id e separa sidechain', () => {
    const lines = [
      asst('m1', [{ type: 'text', text: 'a' }], u(2, 50, 1000, 10)),
      asst('m1', [{ type: 'tool_use', name: 'Bash' }], u(2, 50, 1000, 10)),
      asst('m2', [{ type: 'text', text: 'b' }], u(3, 7, 2000, 0)),
      asst('s1', [{ type: 'text', text: 'sub' }], u(9, 99, 500, 0), { isSidechain: true }),
    ].join('\n');
    const s = summarizeTurn(parseTranscriptLines(lines));
    expect(s.calls).toBe(2);
    expect(s.input_tokens).toBe(5);
    expect(s.cache_read_input_tokens).toBe(3000);
    expect(s.cache_creation_input_tokens).toBe(10);
    expect(s.output_tokens).toBe(57);
    expect(s.sidechain_calls).toBe(1);
    expect(s.sidechain_output_tokens).toBe(99);
    expect(s.models).toEqual(['claude-x']);
  });

  it('extractTerminalText pega o texto depois do último speak', () => {
    const lines = [
      asst('a', [{ type: 'text', text: 'antes' }]),
      asst('b', [speakUse]),
      asst('c', [{ type: 'text', text: '| a | b |\n|---|---|\n| 1 | 2 |' }]),
      asst('d', [{ type: 'text', text: 'sub' }], u(1, 1), { isSidechain: true }),
    ].join('\n');
    expect(extractTerminalText(parseTranscriptLines(lines))).toContain('| a | b |');
    expect(extractTerminalText(parseTranscriptLines(lines))).not.toContain('antes');
    expect(extractTerminalText(parseTranscriptLines(lines))).not.toContain('sub');
  });

  it('extractTerminalText sem speak usa todos os blocos de texto', () => {
    const lines = [asst('a', [{ type: 'text', text: 'um' }]), asst('b', [{ type: 'text', text: 'dois' }])].join('\n');
    expect(extractTerminalText(parseTranscriptLines(lines))).toBe('um\n\ndois');
  });

  it('aggregate soma por sessão e por dia', () => {
    const base: any = { calls: 1, input_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 4, sidechain_output_tokens: 0 };
    const agg = aggregate([
      { ...base, sessionId: 'a', timestamp: '2026-01-02T12:00:00' },
      { ...base, sessionId: 'b', timestamp: '2026-01-02T13:00:00' },
    ] as any);
    expect(agg.total.output_tokens).toBe(8);
    expect(agg.bySession.a.turns).toBe(1);
    expect(Object.keys(agg.byDay)).toEqual(['2026-01-02']);
  });

  it('sessionIdFromParam aceita chave composta', () => {
    expect(sessionIdFromParam('["abc","main"]')).toBe('abc');
    expect(sessionIdFromParam('abc')).toBe('abc');
  });
});

describe('usage: offsets e tracker', () => {
  let dir: string;
  let tp: string;
  let usageFile: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-test-'));
    tp = path.join(dir, 't.jsonl');
    usageFile = path.join(dir, 'sub', 'usage.jsonl');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('primeira leitura começa no último prompt do usuário (só o turno atual)', async () => {
    fs.writeFileSync(tp, [user('velho'), asst('old', [{ type: 'text', text: 'x' }]), user('atual'), toolResult(), asst('n', [{ type: 'text', text: 'y' }])].join('\n') + '\n');
    const off = await initialOffset(tp);
    const { text } = await readNewLines(tp, off);
    const entries = parseTranscriptLines(text);
    expect(entries.map(e => e.type)).toEqual(['user', 'user', 'assistant']);
    expect(summarizeTurn(entries).calls).toBe(1);
  });

  it('readNewLines deixa a linha parcial para depois', async () => {
    fs.writeFileSync(tp, user('a') + '\n' + '{"type":"assi');
    const r1 = await readNewLines(tp, 0);
    expect(parseTranscriptLines(r1.text)).toHaveLength(1);
    fs.appendFileSync(tp, 'stant"}\n');
    const r2 = await readNewLines(tp, r1.newOffset);
    expect(parseTranscriptLines(r2.text)[0].type).toBe('assistant');
  });

  it('grava um registro por turno, sem repetir chamadas já contadas', async () => {
    fs.writeFileSync(tp, [user('oi'), asst('a', [speakUse], u(1, 20, 100, 0))].join('\n') + '\n');
    const tracker = new UsageTracker(usageFile);
    const seen: any[] = [];
    tracker.onRecord(r => seen.push(r));
    const t0 = new Date(Date.now() - 1000);
    const msgs = [
      { id: 'u1', role: 'user' as const, text: 'fala oi', timestamp: t0 },
      { id: 'a1', role: 'assistant' as const, text: 'Oi!', timestamp: new Date() },
    ];
    const r1 = await tracker.handleStop({ transcriptPath: tp, sessionId: 's1', cwd: '/x', messages: msgs });
    expect(r1?.record?.output_tokens).toBe(20);
    expect(r1?.record?.userText).toBe('fala oi');
    expect(r1?.record?.spokenText).toBe('Oi!');
    expect(r1?.assistantMessageId).toBe('a1');

    fs.appendFileSync(tp, [user('mais'), asst('b', [{ type: 'text', text: 'ok' }], u(1, 5, 200, 0))].join('\n') + '\n');
    const r2 = await tracker.handleStop({ transcriptPath: tp, sessionId: 's1', messages: msgs });
    expect(r2?.record?.output_tokens).toBe(5);
    expect(r2?.record?.calls).toBe(1);

    const lines = fs.readFileSync(usageFile, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]).cwd).toBe('/x');
    expect(seen).toHaveLength(2);
    expect(tracker.query({ session: 's1' }).aggregates.total.output_tokens).toBe(25);
  });

  it('não lança com transcript inexistente', async () => {
    const tracker = new UsageTracker(usageFile);
    await expect(tracker.handleStop({ transcriptPath: path.join(dir, 'nao-existe'), sessionId: 's', messages: [] })).resolves.toBeNull();
  });
});

describe('usage: endpoints (test server)', () => {
  let server: TestServer;
  let dir: string;
  let tp: string;
  const post = (p: string, body: any) => fetch(`${server.url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-srv-'));
    process.env.MCP_VOICE_HOOKS_USAGE_FILE = path.join(dir, 'usage.jsonl');
    tp = path.join(dir, 't.jsonl');
    server = new TestServer();
    await server.start();
  });
  afterEach(async () => {
    await server.stop();
    delete process.env.MCP_VOICE_HOOKS_USAGE_FILE;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('Stop anexa terminalText e uso à última mensagem falada e expõe /api/usage', async () => {
    await post('/api/hooks/post-tool', { session_id: 'sess1' });
    const session = server.sessions.get(JSON.stringify(['sess1', 'main']))!;
    session.queue.addAssistantMessage('Resposta falada');
    fs.writeFileSync(tp, [
      user('pergunta'),
      asst('a', [speakUse], u(1, 30, 1000, 0)),
      asst('b', [{ type: 'text', text: '| x | y |\n|---|---|\n| 1 | 2 |' }], u(1, 40, 1100, 0)),
    ].join('\n') + '\n');

    const res = await post('/api/hooks/stop', { session_id: 'sess1', transcript_path: tp, cwd: '/proj' });
    expect(res.status).toBe(200);
    await server.lastStopTracking;

    const conv = await (await fetch(`${server.url}/api/conversation`)).json() as any;
    const msg = conv.messages.find((m: any) => m.role === 'assistant');
    expect(msg.terminalText).toContain('| x | y |');
    expect(msg.usage.output_tokens).toBe(70);

    const usage = await (await fetch(`${server.url}/api/usage?session=sess1`)).json() as any;
    expect(usage.records).toHaveLength(1);
    expect(usage.records[0].cwd).toBe('/proj');
    expect(usage.aggregates.bySession.sess1.output_tokens).toBe(70);

    const none = await (await fetch(`${server.url}/api/usage?session=outra`)).json() as any;
    expect(none.records).toHaveLength(0);
  });
});
