// Atalhos de teclado globais (puro, testável): traduz um KeyboardEvent na ação da página.
(function (root) {
    function isTyping(target) {
        if (!target) return false;
        const tag = String(target.tagName || '').toUpperCase();
        return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!target.isContentEditable;
    }

    /**
     * Retorna 'toggle-mic' | 'stop-speech' | 'focus-input' | 'toggle-usage' | 'toggle-sidebar' | 'prev-session' | 'next-session' | null.
     * ctx.speaking: há fala tocando. Esc só age quando algo está falando (e nunca atrapalha
     * quem digita sem fala em curso). Teclas simples (sem ⌘/Ctrl) ficam fora de campos de texto.
     */
    function resolveShortcut(e, ctx) {
        ctx = ctx || {};
        const mod = !!(e.metaKey || e.ctrlKey);
        const key = String(e.key || '');
        if (e.altKey) return null;
        if (mod && e.shiftKey && key.toLowerCase() === 'm') return 'toggle-mic';
        if (mod && !e.shiftKey) {
            if (key.toLowerCase() === 'k') return 'focus-input';
            if (key.toLowerCase() === 'b') return 'toggle-sidebar';
            if (key === '.') return 'toggle-usage';
            if (key === '[') return 'prev-session';
            if (key === ']') return 'next-session';
            return null;
        }
        if (!mod && !e.shiftKey && key === 'Escape') return ctx.speaking ? 'stop-speech' : null;
        return null;
    }

    // Próxima sessão (delta = +1/-1) dentro da lista visível; circular.
    function adjacentSession(keys, current, delta) {
        if (!keys || !keys.length) return null;
        const i = keys.indexOf(current);
        if (i === -1) return keys[0];
        return keys[(i + delta + keys.length) % keys.length];
    }

    root.Shortcuts = { resolveShortcut, adjacentSession, isTyping };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.Shortcuts;
})(typeof window !== 'undefined' ? window : globalThis);
