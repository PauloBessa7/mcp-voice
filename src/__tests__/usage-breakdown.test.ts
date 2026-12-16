import fs from 'fs';
import os from 'os';
import path from 'path';
import { UsageTracker, aggregate, summarizeTurn, spokenTokenEstimate, estimateTokens } from '../usage.js';

const assistant = (id: string, content: any[], output = 100, thinking?: number, isSidechain = false) => ({
  type: 'assistant', isSidechain,
  message: { id, model: 'claude', content, usage: {
    input_tokens: 5, cache_read_input_tokens: 2000, cache_creation_input_tokens: 10, output_tokens: output,
    ...(thinking == null ? {} : { output_tokens_details: { thinking_tokens: thinking } }),
  } },
});
const speak = (id: string, text: string) => ({ type: 'tool_use', id, name: 'mcp__voice__speak', input: { text } });

describe('divisão de consumo por turno', () => {
  let dir: string, transcript: string, file: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-breakdown-'));
    transcript = path.join(dir, 'transcript.jsonl');
    file = path.join(dir, 'usage.jsonl');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  function append(entries: any[]) {
    fs.appendFileSync(transcript, entries.map(e => JSON.stringify(e)).join('\n') + '\n');
  }
  const tracker = () => new UsageTracker(file, { pollMs: 1, maxMs: 50 });

  it('arredonda cada texto para cima, inclusive vazio e pt-BR', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('ação!')).toBe(2);
    expect(estimateTokens('abcd')).toBe(1);
  });

  it('deduplica speak por tool id e pensamento por message.id, separando subagentes', () => {
    const entries = [
      assistant('a', [speak('tool-a', '12345')], 100, 7),
      assistant('a', [speak('tool-a', '12345'), speak('tool-b', 'a')], 120, 9),
      assistant('b', [speak('tool-c', 'abcd')], 20),
      assistant('sub', [speak('tool-sub', 'a'.repeat(100))], 500, 300, true),
    ];
    expect(summarizeTurn(entries).thinkingTokens).toBe(9);
    expect(summarizeTurn(entries).output_tokens).toBe(140);
    expect(spokenTokenEstimate(entries)).toBe(4);
    expect(spokenTokenEstimate([{ type: 'assistant', message: { content: 'texto' } }])).toBe(0);
  });

  it('conta textos completos entregues, exclui pendentes e usa terminal do hook', async () => {
    append([{ type: 'user', message: { content: 'prompt' } }, assistant('a', [speak('t', 'a'.repeat(201))], 100, 8)]);
    const t = tracker();
    const messages: any[] = [
      { id: 'u', role: 'user', text: 'u'.repeat(205), timestamp: new Date(1), status: 'responded' },
      { id: 'u2', role: 'user', text: 'x', timestamp: new Date(1), status: 'delivered' },
      { id: 'pending', role: 'user', text: '12345', timestamp: new Date(1), status: 'pending' },
    ];
    const input = { transcriptPath: transcript, sessionId: 's', messages, lastAssistantMessage: '123456789' };
    const r = (await t.handleStop(input))!.record!;
    expect(r).toMatchObject({ userVoiceTokens: 53, spokenTokens: 51, terminalTokens: 3, thinkingTokens: 8, otherOutputTokens: 38,
      input_tokens: 5, cache_read_input_tokens: 2000, cache_creation_input_tokens: 10 });
    expect(r.userText!.length).toBeLessThanOrEqual(200);
    messages[2].status = 'delivered';
    append([assistant('b', [], 1)]);
    const second = (await t.handleStop({ ...input, lastAssistantMessage: 'long terminal text' }))!.record!;
    expect(second.userVoiceTokens).toBe(2); // fala pendente antiga, entregue só agora
    expect(second.otherOutputTokens).toBe(0);
    const totals = aggregate([r, second]);
    expect(totals.total.userVoiceTokens).toBe(55);
    expect(totals.bySession.s.spokenTokens).toBe(51);
    expect(totals.total.thinkingTokens).toBe(8);
    expect(totals.total.terminalTokens).toBe(8);
    expect(totals.total.otherOutputTokens).toBe(38);
  });

  it('captura percentual na chegada do Stop e calcula delta por sessão, mesmo após recarregar histórico', async () => {
    append([{ type: 'user', message: { content: 'prompt' } }, assistant('a', [])]);
    let t = tracker();
    const window = { used_percentage: 72, resets_at: Math.floor(Date.now() / 1000) + 3600 };
    const input = { transcriptPath: transcript, sessionId: 's', messages: [], fiveHour: window };
    const pending = t.handleStop(input);
    window.used_percentage = 99; // statusline atualiza enquanto transcript assenta
    const first = (await pending)!.record!;
    expect(first.fiveHourPctAtStop).toBe(72);
    expect(first.fiveHourPctDelta).toBeNull();
    // Um tracker novo carrega o registro anterior do disco, sem refazer o turno anterior.
    fs.writeFileSync(transcript, JSON.stringify({ type: 'user', message: { content: 'novo' } }) + '\n');
    append([assistant('b', [])]);
    t = tracker();
    const second = (await t.handleStop({ ...input, fiveHour: { ...window, used_percentage: 72.4 } }))!.record!;
    expect(second.fiveHourPctDelta).toBe(0.4);
    append([assistant('c', [])]);
    expect((await t.handleStop({ ...input, sessionId: 'other' }))!.record!.fiveHourPctDelta).toBeNull();
    append([assistant('d', [])]);
    expect((await t.handleStop({ ...input, fiveHour: undefined }))!.record!.fiveHourPctAtStop).toBeNull();
    append([assistant('e', [])]);
    expect((await t.handleStop(input))!.record!.fiveHourPctDelta).toBeNull();
  });

  it.each(['changed', 'elapsed', 'decreased'])('não calcula delta quando janela reiniciou: %s', async (mode) => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    const t = tracker();
    append([{ type: 'user', message: { content: 'a' } }, assistant('a', [])]);
    const input = { transcriptPath: transcript, sessionId: 's', messages: [] };
    await t.handleStop({ ...input, fiveHour: { used_percentage: 50, resets_at: mode === 'elapsed' ? future - 7200 : future } });
    append([assistant('b', [])]);
    const next = await t.handleStop({ ...input, fiveHour: { used_percentage: mode === 'decreased' ? 1 : 51, resets_at: mode === 'changed' ? future + 3600 : future } });
    expect(next!.record!.fiveHourPctDelta).toBeNull();
  });
});
