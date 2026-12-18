// Fork local: /clear no Claude Code gera um novo session_id na mesma pasta.
// Decide qual sessão (a selecionada na página) deve ser substituída pela nova.

export interface ClearCandidate {
  key: string;
  sessionId: string;
  agentId: string | null;
  cwd?: string | null;
}

/**
 * Devolve a chave da sessão que o `/clear` substituiu, ou null.
 * Só vale a sessão atualmente selecionada: principal (sem agente), real (não "default"),
 * diferente da nova e com o mesmo `cwd`. Outras sessões da mesma pasta não são tocadas.
 */
export function findClearPredecessor(
  sessions: Iterable<ClearCandidate>,
  selectedKey: string | null,
  newKey: string,
  newCwd: string | null | undefined,
): string | null {
  if (!selectedKey || selectedKey === newKey || !newCwd) return null;
  for (const s of sessions) {
    if (s.key !== selectedKey) continue;
    if (s.agentId || s.sessionId === 'default') return null;
    return s.cwd && s.cwd === newCwd ? s.key : null;
  }
  return null;
}
