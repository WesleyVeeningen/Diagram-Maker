import { shortcutFor } from './shortcuts.ts';

function key(init: KeyboardEventInit, target: EventTarget = document.body): KeyboardEvent {
    const event = new KeyboardEvent('keydown', init);
    Object.defineProperty(event, 'target', { value: target });
    return event;
}

describe('shortcutFor', () => {
    it('maps Cmd/Ctrl+Z to undo and with Shift to redo', () => {
        expect(shortcutFor(key({ key: 'z', metaKey: true }))).toBe('undo');
        expect(shortcutFor(key({ key: 'z', ctrlKey: true }))).toBe('undo');
        expect(shortcutFor(key({ key: 'Z', metaKey: true, shiftKey: true }))).toBe('redo');
        expect(shortcutFor(key({ key: 'Z', ctrlKey: true, shiftKey: true }))).toBe('redo');
        expect(shortcutFor(key({ key: 'y', ctrlKey: true }))).toBe('redo');
    });

    it('ignores plain keys, Alt and text fields', () => {
        expect(shortcutFor(key({ key: 'z' }))).toBeUndefined();
        expect(shortcutFor(key({ key: 'z', ctrlKey: true, altKey: true }))).toBeUndefined();
        const input = document.createElement('input');
        expect(shortcutFor(key({ key: 'z', metaKey: true }, input))).toBeUndefined();
    });
});
