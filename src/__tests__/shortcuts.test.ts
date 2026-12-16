import fs from 'fs';
import path from 'path';
import vm from 'vm';

const win: any = {};
vm.runInNewContext(fs.readFileSync(path.join(process.cwd(), 'public', 'shortcuts.js'), 'utf8'), { window: win });
const { resolveShortcut, adjacentSession, isTyping } = win.Shortcuts;
const ev = (key: string, mods: any = {}) => ({ key, ...mods });

describe('atalhos globais', () => {
  it('Cmd+Shift+M liga/desliga o microfone (também Ctrl+Shift+M)', () => {
    expect(resolveShortcut(ev('m', { metaKey: true, shiftKey: true }))).toBe('toggle-mic');
    expect(resolveShortcut(ev('M', { ctrlKey: true, shiftKey: true }))).toBe('toggle-mic');
    expect(resolveShortcut(ev('m', { metaKey: true }))).toBeNull();
  });

  it('Cmd+K foca o campo, Cmd+. abre o consumo, Cmd+[ e ] trocam sessão', () => {
    expect(resolveShortcut(ev('k', { metaKey: true }))).toBe('focus-input');
    expect(resolveShortcut(ev('.', { metaKey: true }))).toBe('toggle-usage');
    expect(resolveShortcut(ev('[', { metaKey: true }))).toBe('prev-session');
    expect(resolveShortcut(ev(']', { metaKey: true }))).toBe('next-session');
  });

  it('Esc só para a fala quando algo está falando; sem fala não faz nada', () => {
    expect(resolveShortcut(ev('Escape'), { speaking: true })).toBe('stop-speech');
    expect(resolveShortcut(ev('Escape'), { speaking: false })).toBeNull();
    expect(resolveShortcut(ev('Escape'))).toBeNull();
  });

  it('tecla simples comum e combinações com Alt são ignoradas', () => {
    expect(resolveShortcut(ev('k'))).toBeNull();
    expect(resolveShortcut(ev('.'))).toBeNull();
    expect(resolveShortcut(ev('k', { metaKey: true, altKey: true }))).toBeNull();
  });

  it('detecta foco em campo de texto', () => {
    expect(isTyping({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTyping({ tagName: 'input' })).toBe(true);
    expect(isTyping({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTyping({ tagName: 'BUTTON' })).toBe(false);
    expect(isTyping(null)).toBe(false);
  });

  it('troca de sessão é circular', () => {
    const keys = ['a', 'b', 'c'];
    expect(adjacentSession(keys, 'a', 1)).toBe('b');
    expect(adjacentSession(keys, 'c', 1)).toBe('a');
    expect(adjacentSession(keys, 'a', -1)).toBe('c');
    expect(adjacentSession(keys, 'x', 1)).toBe('a');
    expect(adjacentSession([], 'a', 1)).toBeNull();
  });
});
