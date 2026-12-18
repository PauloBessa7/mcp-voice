import { findClearPredecessor } from '../session-clear.js';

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

