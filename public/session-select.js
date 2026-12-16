// Decide qual sessão a página deve ter selecionada (puro, testável).
(function (root) {
    function isReal(s) { return !!s && s.sessionId !== 'default'; }

    /**
     * Retorna a chave que deve ficar selecionada.
     * - sem seleção: usa a ativa do servidor;
     * - seleção é o placeholder "default" ou não existe mais: migra para a sessão real ativa
     *   (ou, na falta dela, a sessão principal real mais recente);
     * - qualquer outra sessão real existente é escolha deliberada e nunca é sobrescrita.
     */
    function resolveSelectedSession(selectedKey, sessions, activeKey) {
        sessions = sessions || [];
        if (!selectedKey) return activeKey || null;
        const selected = sessions.find(function (s) { return s.key === selectedKey; });
        if (selected && isReal(selected)) return selectedKey;
        // placeholder "default" ou sessão que sumiu
        const active = sessions.find(function (s) { return s.key === activeKey; });
        if (isReal(active)) return active.key;
        const reals = sessions.filter(function (s) { return isReal(s) && !s.agentId; });
        if (reals.length > 0) {
            reals.sort(function (a, b) { return new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime(); });
            return reals[0].key;
        }
        return selectedKey;
    }

    root.resolveSelectedSession = resolveSelectedSession;
    if (typeof module !== 'undefined' && module.exports) module.exports = { resolveSelectedSession };
})(typeof window !== 'undefined' ? window : globalThis);
