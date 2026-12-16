import fs from 'fs';
import os from 'os';
import path from 'path';
import { summarizeVoice, voiceCostOf, aggregate, UsageTracker, type UsageRecord } from '../usage.js';

const usage = (out: number) => ({ input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0, output_tokens: out });
const asst = (id: string, content: any[], out = 100) => ({ type: 'assistant', message: { id, model: 'm', content, usage: usage(out) } });
const tu = (id: string, name: string, input: any) => ({ type: 'tool_use', id, name, input });
const hookFeedback = (reason: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', content: `Hook feedback:\n${reason}` }] } });

describe('custo da voz por turno', () => {
  const entries = [
    { type: 'user', message: { content: 'pergunta' } },
    asst('m1', [tu('t1', 'mcp__v__speak', { text: 'resposta' })]),
    asst('m2', [tu('t2', 'Bash', { command: '/p/bin/wait-voice.sh sess', run_in_background: true })]),
    asst('m3', [tu('t3', 'Bash', { command: 'cat /private/tmp/claude-1/x/tasks/abc.output' })]),
    hookFeedback('Assistant must speak after using tools. Please use the speak tool to respond before proceeding.'),
    asst('m4', [tu('t4', 'mcp__v__speak', { text: 'Estou ouvindo' })]),
  ];

  it('classifica 1 speak, 1 launch, 1 read, 1 forçado → totalCalls=4', () => {
    const v = summarizeVoice(entries);
    expect(v).toMatchObject({ speakCalls: 1, waiterLaunches: 1, outputReads: 1, forcedSpeaks: 1, totalCalls: 4, typedCalls: 1 });
    expect(v.voiceTokens).toBeGreaterThan(0);
  });

  it('a entrega normal de fala não marca o speak seguinte como forçado', () => {
    const v = summarizeVoice([
      hookFeedback('Assistant received voice input from the user (1 utterance): "oi"\nUse the speak tool to respond'),
      asst('m1', [tu('t1', 'mcp__v__speak', { text: 'oi' })]),
    ]);
    expect(v).toMatchObject({ speakCalls: 1, forcedSpeaks: 0, totalCalls: 1 });
  });

  it('chamada mista conta só a cota proporcional; outras ferramentas não contam', () => {
    const v = summarizeVoice([
      asst('m1', [tu('a', 'Bash', { command: 'ls' }), tu('b', 'mcp__v__speak', { text: 'x' })], 100),
    ]);
    // (10 + 1000 + 100) * 1/2
    expect(v.voiceTokens).toBe(555);
    expect(v.totalCalls).toBe(1);
  });

  it('deduplica a mesma chamada repetida no transcript', () => {
    const v = summarizeVoice([asst('m1', [tu('t1', 'mcp__v__speak', { text: 'x' })]), asst('m1', [tu('t1', 'mcp__v__speak', { text: 'x' })])]);
    expect(v.speakCalls).toBe(1);
  });

  it('pctOfTurn fica em [0,1] e pctOf5h = delta × pctOfTurn', () => {
    const v = summarizeVoice(entries);
    const rec = { voice: v, input_tokens: 40, cache_read_input_tokens: 4000, cache_creation_input_tokens: 0, output_tokens: 400, fiveHourPctDelta: 2 } as UsageRecord;
    const c = voiceCostOf(rec)!;
    expect(c.pctOfTurn).toBeGreaterThanOrEqual(0);
    expect(c.pctOfTurn).toBeLessThanOrEqual(1);
    expect(c.pctOf5h).toBeCloseTo(2 * c.pctOfTurn, 5);
    expect(c.calls).toBe(4);
    expect(voiceCostOf({ ...rec, fiveHourPctDelta: null })!.pctOf5h).toBeNull();
    expect(voiceCostOf({ ...rec, voice: undefined })).toBeUndefined();
  });

  it('aggregates.voice soma e calcula avgCallsPerTurn (ignora registros antigos sem voice)', () => {
    const v = summarizeVoice(entries);
    const mk = (voice?: any) => ({ timestamp: new Date().toISOString(), sessionId: 's', calls: 1, input_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 1, voice }) as unknown as UsageRecord;
    const a = aggregate([mk(v), mk({ ...v, totalCalls: 2, speakCalls: 2 }), mk(undefined)]);
    expect(a.voice.turns).toBe(2);
    expect(a.voice.totalCalls).toBe(6);
    expect(a.voice.avgCallsPerTurn).toBe(3);
  });

  it('o registro persistido no Stop traz voice', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-'));
    try {
      const tp = path.join(dir, 't.jsonl');
      fs.writeFileSync(tp, entries.map(e => JSON.stringify(e)).join('\n') + '\n');
      const t = new UsageTracker(path.join(dir, 'u.jsonl'), { pollMs: 1, maxMs: 50 });
      const r = await t.handleStop({ transcriptPath: tp, sessionId: 's', messages: [] });
      expect(r!.record!.voice).toMatchObject({ totalCalls: 4 });
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'u.jsonl'), 'utf8').trim()).voice.totalCalls).toBe(4);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
