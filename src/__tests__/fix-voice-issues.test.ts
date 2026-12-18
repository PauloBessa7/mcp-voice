import { findClearPredecessor } from '../session-clear.js';
import { parseSayVoices, resolveSayVoice } from '../system-voices.js';

const key = (sid: string, agent = 'main') => JSON.stringify([sid, agent]);
const s = (sid: string, cwd: string | null, agentId: string | null = null) => ({ key: key(sid, agentId || 'main'), sessionId: sid, agentId, cwd });

describe('#8 findClearPredecessor (/clear troca o session_id)', () => {
  it('devolve a sessão selecionada da mesma pasta', () => {
    const list = [s('velha', '/p/akson'), s('nova', '/p/akson')];
    expect(findClearPredecessor(list, key('velha'), key('nova'), '/p/akson')).toBe(key('velha'));
  });
  it('não toca quando a selecionada é de outra pasta, é a própria nova, "default" ou subagente', () => {
    expect(findClearPredecessor([s('velha', '/outra')], key('velha'), key('nova'), '/p/akson')).toBeNull();
    expect(findClearPredecessor([s('nova', '/p')], key('nova'), key('nova'), '/p')).toBeNull();
    expect(findClearPredecessor([s('default', '/p')], key('default'), key('nova'), '/p')).toBeNull();
    expect(findClearPredecessor([s('velha', '/p', 'ag')], key('velha', 'ag'), key('nova'), '/p')).toBeNull();
  });
  it('sem seleção ou sem cwd, nada a migrar', () => {
    expect(findClearPredecessor([s('velha', '/p')], null, key('nova'), '/p')).toBeNull();
    expect(findClearPredecessor([s('velha', '/p')], key('velha'), key('nova'), undefined)).toBeNull();
  });
});

describe('#3 vozes do sistema', () => {
  const out = [
    'Eddy (Português (Brasil)) pt_BR    # Olá, meu nome é Eddy.',
    'Luciana             pt_BR    # Olá, meu nome é Luciana.',
    'Alex                en_US    # Most people recognize me by my voice.',
    '',
  ].join('\n');
  it('parseSayVoices lê nomes com espaços e parênteses', () => {
    expect(parseSayVoices(out)).toEqual([
      { name: 'Eddy (Português (Brasil))', locale: 'pt_BR' },
      { name: 'Luciana', locale: 'pt_BR' },
      { name: 'Alex', locale: 'en_US' },
    ]);
  });
  it('resolveSayVoice só aceita nomes da lista; "system" e inválidos usam a voz padrão', () => {
    const v = parseSayVoices(out);
    expect(resolveSayVoice('system:Luciana', v)).toBe('Luciana');
    expect(resolveSayVoice('system', v)).toBeNull();
    expect(resolveSayVoice('browser', v)).toBeNull();
    expect(resolveSayVoice('system:-o /etc/passwd', v)).toBeNull();
    expect(resolveSayVoice('system:Inexistente', v)).toBeNull();
  });
});

