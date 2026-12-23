export interface KeyStroke {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  text?: string;
  modifiers: number;
}

const MODIFIERS: Record<string, number> = { alt: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 };

const NAMED: Record<string, { key: string; code?: string; vk: number; text?: string }> = {
  enter: { key: 'Enter', vk: 13, text: '\r' },
  tab: { key: 'Tab', vk: 9 },
  escape: { key: 'Escape', vk: 27 },
  esc: { key: 'Escape', vk: 27 },
  backspace: { key: 'Backspace', vk: 8 },
  delete: { key: 'Delete', vk: 46 },
  space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  arrowleft: { key: 'ArrowLeft', vk: 37 },
  arrowup: { key: 'ArrowUp', vk: 38 },
  arrowright: { key: 'ArrowRight', vk: 39 },
  arrowdown: { key: 'ArrowDown', vk: 40 },
  pageup: { key: 'PageUp', vk: 33 },
  pagedown: { key: 'PageDown', vk: 34 },
  end: { key: 'End', vk: 35 },
  home: { key: 'Home', vk: 36 },
  insert: { key: 'Insert', vk: 45 },
};

const CLIPBOARD_KEYS = new Set(['v', 'c', 'x', 'insert']);

export function usesClipboard({ key, modifiers }: KeyStroke): boolean {
  const name = key.toLowerCase();
  if (modifiers & (MODIFIERS.control! | MODIFIERS.meta!)) return CLIPBOARD_KEYS.has(name);
  return !!(modifiers & MODIFIERS.shift!) && (name === 'insert' || name === 'delete');
}

const TYPES_NOTHING = MODIFIERS.control! | MODIFIERS.alt! | MODIFIERS.meta!;

export function keyStroke(typed: string): KeyStroke | undefined {
  const parts = typed === '+' ? ['+'] : typed.endsWith('++') ? [...typed.slice(0, -2).split('+'), '+'] : typed.split('+').map((part) => part.trim());
  const last = parts.pop();
  let modifiers = 0;
  for (const part of parts) {
    const modifier = MODIFIERS[part.toLowerCase()];
    if (modifier === undefined) return undefined;
    modifiers |= modifier;
  }
  const base = last && keyOf(last, (modifiers & MODIFIERS.shift!) !== 0);
  if (!base) return undefined;
  const { text, ...key } = base;
  return { ...key, modifiers, ...(text !== undefined && !(modifiers & TYPES_NOTHING) && { text }) };
}

function keyOf(name: string, shifted: boolean): Omit<KeyStroke, 'modifiers'> | undefined {
  const named = NAMED[name.toLowerCase()];
  if (named) return { key: named.key, code: named.code ?? named.key, windowsVirtualKeyCode: named.vk, ...(named.text !== undefined && { text: named.text }) };
  const numbered = /^f([1-9]|1[0-2])$/i.exec(name);
  if (numbered) return { key: `F${numbered[1]}`, code: `F${numbered[1]}`, windowsVirtualKeyCode: 111 + Number(numbered[1]) };
  if ([...name].length !== 1) return undefined;
  const letter = /^[a-z]$/i.test(name);
  const key = letter && shifted ? name.toUpperCase() : name;
  const upper = name.toUpperCase();
  return { key, code: letter ? `Key${upper}` : /^\d$/.test(name) ? `Digit${name}` : '', windowsVirtualKeyCode: letter || /^\d$/.test(name) ? upper.charCodeAt(0) : 0, text: key };
}
