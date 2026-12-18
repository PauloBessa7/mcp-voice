import fs from 'fs';
import os from 'os';
import path from 'path';
import { TestServer, ttsCommands } from '../test-utils/test-server.js';

const MD = 'Resumo do resultado.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nconsole.log(1)\n```\n\n- primeiro\n- segundo\n\n<!-- não ler -->\nDetalhe interno.\n\nFim.';

describe('mensagem rica única por resposta', () => {
  let server: TestServer;
  let dir: string;
  const post = (p: string, body: any) => fetch(`${server.url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rich-'));
    process.env.MCP_VOICE_HOOKS_USAGE_FILE = path.join(dir, 'usage.jsonl');
    server = new TestServer();
    await server.start();
    await post('/api/voice-active', { active: true });
    ttsCommands.length = 0;
  });
  afterEach(async () => {
    await server.stop();
    delete process.env.MCP_VOICE_HOOKS_USAGE_FILE;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function speak(text: string) {
    await post('/api/hooks/pre-speak', { session_id: 's1', tool_input: { text } });
    return post('/api/speak', { text });
  }
  const conversation = async () => (await (await fetch(`${server.url}/api/conversation`)).json() as any).messages;

  it('guarda o Markdown íntegro em text e só a prosa em spokenText; a TTS recebe spokenText', async () => {
    const r = await (await speak(MD)).json() as any;
    expect(r.success).toBe(true);
    const msg = (await conversation()).find((m: any) => m.role === 'assistant');
    expect(msg.text).toBe(MD);
    expect(msg.spokenText).toBe('Resumo do resultado.\n\nprimeiro.\nsegundo.\n\nFim.');
    expect(ttsCommands).toHaveLength(1);
    expect(ttsCommands[0]).toContain('primeiro.');
    expect(ttsCommands[0]).not.toContain('console.log');
    expect(ttsCommands[0]).not.toContain('Detalhe');
    const ev = server.sseEvents.find(e => e.type === 'speak') as any;
    expect(ev.text).toBe(MD);
    expect(ev.spokenText).toBe(msg.spokenText);
  });

  it('texto só com tabela: spokenText vazio e a TTS não dispara', async () => {
    const t = '| a | b |\n|---|---|\n| 1 | 2 |';
    await speak(t);
    const msg = (await conversation()).find((m: any) => m.role === 'assistant');
    expect(msg.text).toBe(t);
    expect(msg.spokenText).toBe('');
    expect(ttsCommands).toHaveLength(0);
  });

  describe('texto do terminal (Stop)', () => {
    const tp = () => path.join(dir, 't.jsonl');
    const u = { input_tokens: 1, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 };
    const asst = (id: string, content: any[]) => JSON.stringify({ type: 'assistant', message: { id, model: 'm', content, usage: u } });
    const userLine = JSON.stringify({ type: 'user', message: { content: 'pergunta' } });
    const stop = async (last: string) => {
      await post('/api/hooks/stop', { session_id: 's1', transcript_path: tp(), last_assistant_message: last });
      await server.lastStopTracking;
    };

    it('speak + Stop com terminalText → 1 só mensagem do assistente, com terminalText para o botão do terminal', async () => {
      await post('/api/potential-utterances', { text: 'oi' });
      await post('/api/dequeue-utterances', {}); // entrega a fala
      await speak('Resposta falada.');
      fs.writeFileSync(tp(), [userLine, asst('a', [{ type: 'tool_use', id: 't', name: 'mcp__v__speak', input: { text: 'Resposta falada.' } }]), asst('b', [{ type: 'text', text: 'Pronto.' }])].join('\n') + '\n');
      await stop('Pronto.');
      const assistants = (await conversation()).filter((m: any) => m.role === 'assistant');
      expect(assistants).toHaveLength(1);
      expect(assistants[0].terminalText).toBe('Pronto.');
    });

    it('turno sem speak → o texto final vira um balão não lido (fallback)', async () => {
      await post('/api/potential-utterances', { text: 'oi' });
      await post('/api/dequeue-utterances', {});
      fs.writeFileSync(tp(), [userLine, asst('a', [{ type: 'text', text: 'Resposta só no terminal' }])].join('\n') + '\n');
      await stop('Resposta só no terminal');
      const assistants = (await conversation()).filter((m: any) => m.role === 'assistant');
      expect(assistants).toHaveLength(1);
      expect(assistants[0]).toMatchObject({ text: 'Resposta só no terminal', spokenText: '', fallback: true });
      expect(ttsCommands).toHaveLength(0);
    });
  });
});
