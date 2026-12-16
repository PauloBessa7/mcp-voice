import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { StatuslineStore } from '../statusline.js';
import { TestServer } from '../test-utils/test-server.js';

describe('statusline', () => {
  it('guarda só campos pequenos válidos e emite mudanças sem repetir pelo timestamp', () => {
    const changed = jest.fn();
    const store = new StatuslineStore(changed);
    const payload = { session_id: 's', model: { display_name: 'Sonnet', extra: 'ignore' }, context_window: { huge: 'ignore' },
      rate_limits: { five_hour: { used_percentage: 0, resets_at: 2000000000, junk: 'ignore' }, seven_day: { used_percentage: 80 } } };
    const first = store.update(payload)!;
    store.update(payload);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ five_hour: { used_percentage: 0, resets_at: 2000000000 }, seven_day: { used_percentage: 80 }, model: 'Sonnet', timestamp: expect.any(String) });
    expect(store.get('["s","main"]')).toEqual({ ...first, timestamp: expect.any(String) });
    store.update({ ...payload, session_id: 'other' });
    store.update({ ...payload, rate_limits: { five_hour: { used_percentage: 10 } } });
    expect(store.get('s')!.five_hour!.used_percentage).toBe(10);
    expect(store.get('other')!.five_hour!.used_percentage).toBe(0);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it('tolera campos ausentes e descarta percentuais/timestamps inválidos', () => {
    const store = new StatuslineStore();
    for (const raw of [null, [], {}, { session_id: 3 }, { session_id: '' }]) expect(store.update(raw)).toBeNull();
    for (const pct of [-1, 101, '72', NaN, Infinity]) {
      expect(store.update({ session_id: 's', rate_limits: { five_hour: { used_percentage: pct, resets_at: 'amanhã' } } })!.five_hour).toBeUndefined();
    }
    expect(store.update({ session_id: 's' })).toEqual({ timestamp: expect.any(String) });
    expect(store.get('missing')).toBeNull();
  });
});

describe('statusline: endpoints e Stop', () => {
  let server: TestServer, dir: string;
  const post = (url: string, body: any) => fetch(`${server.url}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'statusline-test-'));
    process.env.MCP_VOICE_HOOKS_USAGE_FILE = path.join(dir, 'usage.jsonl');
    server = new TestServer();
    await server.start();
  });
  afterEach(async () => {
    await server.stop();
    delete process.env.MCP_VOICE_HOOKS_USAGE_FILE;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('retorna ausência, ignora payload sem sessão, armazena sessão e emite evento', async () => {
    expect(await (await fetch(`${server.url}/api/statusline?session=s`)).json()).toEqual({ snapshot: null });
    expect(await (await post('/api/statusline', {})).json()).toEqual({ success: true, stored: false });
    await post('/api/statusline', { session_id: 's', rate_limits: { five_hour: { used_percentage: 72 } } });
    const data = await (await fetch(`${server.url}/api/statusline?session=${encodeURIComponent('["s","main"]')}`)).json() as any;
    expect(data.snapshot.five_hour.used_percentage).toBe(72);
    expect(server.sseEvents).toContainEqual({ type: 'statusline-update', sessionId: 's', snapshot: data.snapshot });
  });

  it('conecta statusline ao registro do Stop e speak à mensagem, sem depender de reprodução', async () => {
    await post('/api/voice-active', { active: true });
    await post('/api/hooks/post-tool', { session_id: 's' });
    await post('/api/hooks/pre-speak', { session_id: 's', tool_input: { text: 'Olá' } });
    const spoken = await (await post('/api/speak', { text: 'Olá' })).json() as any;
    const messages = (await (await fetch(`${server.url}/api/conversation`)).json() as any).messages;
    expect(spoken.messageId).toBe(messages[0].id);
    expect(server.sseEvents).toContainEqual(expect.objectContaining({ type: 'speak', messageId: messages[0].id, text: 'Olá' }));
    const tp = path.join(dir, 'transcript.jsonl');
    fs.writeFileSync(tp, [
      { type: 'user', message: { content: 'prompt' } },
      { type: 'assistant', message: { id: 'a', model: 'claude', usage: { output_tokens: 10 }, content: [] } },
    ].map(x => JSON.stringify(x)).join('\n') + '\n');
    await post('/api/statusline', { session_id: 's', rate_limits: { five_hour: { used_percentage: 72.4 } } });
    await post('/api/hooks/stop', { session_id: 's', transcript_path: tp });
    await server.lastStopTracking;
    expect(server.usageTracker.getRecords()[0].fiveHourPctAtStop).toBe(72.4);
  });
});

describe('bin/statusline.sh', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'statusline-shell-'));
    // Curl simulado: captura a entrada e continua rodando depois que a linha já foi impressa.
    fs.writeFileSync(path.join(dir, 'curl'), '#!/bin/sh\ncat > "$STATUSLINE_CAPTURE"\nsleep 1\n', { mode: 0o755 });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = (payload: string): Promise<string> => new Promise((resolve, reject) => {
    const child = execFile('/bin/sh', ['bin/statusline.sh'], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, STATUSLINE_CAPTURE: path.join(dir, 'payload'), MCP_VOICE_HOOKS_PORT: '5191', TZ: 'UTC' } }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin!.end(payload);
  });

  it('imprime percentual/reinício e retorna antes do curl terminar', async () => {
    const payload = JSON.stringify({ session_id: 's', rate_limits: { five_hour: { used_percentage: 72.4, resets_at: 50400 } } });
    const start = Date.now();
    expect(await run(payload)).toBe('🎙 voz · 5h: 72,4% · reinicia 14:00\n');
    expect(Date.now() - start).toBeLessThan(900);
    for (let i = 0; i < 150; i++) {
      if (fs.existsSync(path.join(dir, 'payload')) && fs.readFileSync(path.join(dir, 'payload'), 'utf8') === payload) break;
      await new Promise(r => setTimeout(r, 10));
    }
    expect(fs.readFileSync(path.join(dir, 'payload'), 'utf8')).toBe(payload);
  });
  it('omite campos ausentes e tolera JSON inválido', async () => {
    expect(await run('{}')).toBe('🎙 voz\n');
    expect(await run('invalid')).toBe('🎙 voz\n');
    expect(await run('{"rate_limits":{"five_hour":{"used_percentage":0}}}')).toBe('🎙 voz · 5h: 0%\n');
  });
});
