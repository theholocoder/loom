import { Check, Copy, Ellipsis, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Popover } from './Popover';
import { ariaShortcut, shortcutLabel, useBindings, type ShortcutName } from './shortcuts';

export interface ContextMenuItem {
  label: string;
  icon?: LucideIcon;
  disabled?: boolean;
  chosen?: boolean;
  shortcut?: ShortcutName;
  run?: () => void;
  open?: (anchor: RefObject<HTMLElement | null>, close: () => void) => ReactNode;
}

export type ContextMenuSection = ContextMenuItem[];

const added = new WeakMap<Event, ContextMenuSection[]>();

export function addToContextMenu(event: ReactMouseEvent | MouseEvent, ...sections: ContextMenuSection[]): void {
  const native = 'nativeEvent' in event ? event.nativeEvent : event;
  added.set(native, [...(added.get(native) ?? []), ...sections.filter((section) => section.length > 0)]);
}

export function copyable(what: string, value: string | undefined): { 'data-copy'?: string; 'data-copy-what'?: string } {
  return value ? { 'data-copy': value, 'data-copy-what': what } : {};
}

export function copyText(text: string): void {
  navigator.clipboard.writeText(text).catch((error: unknown) => console.error('could not copy:', error));
}

export function selectedText(): string {
  const selection = window.getSelection();
  return selection && !selection.isCollapsed ? selection.toString() : '';
}

function commonSections(target: Element | null): ContextMenuSection[] {
  const copies: ContextMenuSection = [];
  const seen = new Set<string>();
  for (let at = target?.closest('[data-copy]'); at; at = at.parentElement?.closest('[data-copy]')) {
    const what = at.getAttribute('data-copy-what') ?? 'text';
    const value = at.getAttribute('data-copy')!;
    if (seen.has(what)) continue;
    seen.add(what);
    copies.push({ label: `Copy ${what}`, icon: Copy, run: () => copyText(value) });
  }
  const inField = !!target?.closest('input, textarea, [contenteditable="true"]');
  const text = inField ? '' : selectedText();
  return [text ? [{ label: 'Copy', icon: Copy, run: () => copyText(text) }] : [], copies].filter((section) => section.length > 0);
}

interface Open {
  x: number;
  y: number;
  sections: ContextMenuSection[];
  returnFocus: HTMLElement | null;
  item?: ContextMenuItem;
}

export function ContextMenuHost() {
  const [open, setOpen] = useState<Open>();
  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('.terminal-screen')) return;
      if (target?.closest('.context-menu')) {
        event.preventDefault();
        return;
      }
      const sections = [...(added.get(event) ?? []), ...commonSections(target)];
      event.preventDefault();
      if (!sections.length) {
        setOpen(undefined);
        return;
      }
      const box = target?.getBoundingClientRect();
      const fromKeyboard = event.clientX === 0 && event.clientY === 0 && box;
      const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOpen({ x: fromKeyboard ? box.left : event.clientX, y: fromKeyboard ? box.bottom : event.clientY, sections, returnFocus });
    };
    document.addEventListener('contextmenu', onContextMenu);
    return () => document.removeEventListener('contextmenu', onContextMenu);
  }, []);
  if (!open) return null;
  return createPortal(<OpenMenu key={`${open.x}:${open.y}`} open={open} onPick={(item) => setOpen({ ...open, item })} onClose={() => setOpen(undefined)} />, document.body);
}

function OpenMenu({ open, onPick, onClose }: { open: Open; onPick: (item: ContextMenuItem) => void; onClose: () => void }) {
  const point = useRef<HTMLDivElement>(null);
  const close = () => {
    open.returnFocus?.focus();
    onClose();
  };
  return (
    <>
      <div ref={point} className="context-point" style={{ left: open.x, top: open.y }} />
      {open.item?.open ? open.item.open(point, () => close()) : <MenuItems anchor={point} label="Context menu" sections={open.sections} onPick={onPick} onClose={close} />}
    </>
  );
}

export function MenuButtonMenu({ anchor, label, sections, onClose }: { anchor: RefObject<HTMLElement | null>; label: string; sections: ContextMenuSection[]; onClose: () => void }) {
  const [item, setItem] = useState<ContextMenuItem>();
  const close = () => {
    anchor.current?.focus();
    onClose();
  };
  if (item?.open) return <>{item.open(anchor, close)}</>;
  return <MenuItems anchor={anchor} label={label} sections={sections.filter((section) => section.length > 0)} onPick={setItem} onClose={close} maxHeight={MENU_MAX_HEIGHT} />;
}

export function MenuButton({ title, label, menuLabel = label, className, sections }: { title: string; label: string; menuLabel?: string; className?: string; sections: ContextMenuSection[] }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={trigger} className={className} type="button" title={title} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Ellipsis className={className ? undefined : 'sm'} />
      </button>
      {open && <MenuButtonMenu anchor={trigger} label={menuLabel} sections={sections} onClose={() => setOpen(false)} />}
    </>
  );
}

const MENU_MAX_HEIGHT = 520;

function MenuItems({ anchor, label, sections, onPick, onClose, maxHeight }: { anchor: RefObject<HTMLElement | null>; label: string; sections: ContextMenuSection[]; onPick: (item: ContextMenuItem) => void; onClose: () => void; maxHeight?: number }) {
  const pick = (item: ContextMenuItem) => {
    if (item.open) {
      onPick(item);
      return;
    }
    onClose();
    item.run?.();
  };
  return (
    <Popover anchor={anchor} role="menu" label={label} className="context-menu" maxHeight={maxHeight} onClose={onClose}>
      {sections.map((section, index) => (
        <Section key={index} first={index === 0} section={section} onPick={pick} />
      ))}
    </Popover>
  );
}

function Section({ first, section, onPick }: { first: boolean; section: ContextMenuSection; onPick: (item: ContextMenuItem) => void }) {
  const bindings = useBindings();
  return (
    <>
      {!first && <div role="separator" className="menu-separator" />}
      {section.map((item) => {
        const Icon = item.icon;
        const shortcut = item.shortcut && bindings[item.shortcut];
        return (
          <button key={item.label} type="button" role={item.chosen === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.chosen} aria-label={item.label} aria-keyshortcuts={shortcut && ariaShortcut(shortcut)} disabled={item.disabled} onClick={() => onPick(item)}>
            {Icon ? <Icon className="sm" /> : <span className="menu-icon-space" />}
            <span className="grow">{item.label}</span>
            {item.chosen && <Check className="sm" />}
            {shortcut && <kbd aria-hidden="true">{shortcutLabel(shortcut)}</kbd>}
          </button>
        );
      })}
    </>
  );
}
