import { describe, expect, it } from 'vitest';
import { keyStroke } from '../../src/main/browser/page-keys';

describe('a key the agent presses', () => {
  it.each([
    ['Enter', { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0, text: '\r' }],
    ['space', { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, modifiers: 0, text: ' ' }],
    ['a', { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 0, text: 'a' }],
    ['Shift+a', { key: 'A', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 8, text: 'A' }],
    ['Control+a', { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 }],
    ['Ctrl+Shift+Enter', { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 10 }],
    ['F5', { key: 'F5', code: 'F5', windowsVirtualKeyCode: 116, modifiers: 0 }],
    ['+', { key: '+', code: '', windowsVirtualKeyCode: 0, modifiers: 0, text: '+' }],
    ['Control++', { key: '+', code: '', windowsVirtualKeyCode: 0, modifiers: 2 }],
  ])('is %s', (name, stroke) => expect(keyStroke(name)).toEqual(stroke));

  it.each(['', 'Entre', 'Hyper+a', 'Control+'])('is nothing Loom knows: %j', (name) => expect(keyStroke(name)).toBeUndefined());
});
