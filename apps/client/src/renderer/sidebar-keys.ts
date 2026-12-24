import { useEffect, useRef, type RefObject } from 'react';
import { isFocusLost } from './modal-focus';

const CONTROLS = 'button, summary, a[href]';
const OVERLAYS = '[role="dialog"], [role="alertdialog"], .popover';

type ItemKey = `session-${number}` | `tree-${number}` | `group-${string}` | `clone-${string}` | 'section' | 'draft';

export const sidebarList = (name: string) => ({ 'data-sidebar-list': name });
export const sidebarItem = (key: ItemKey) => ({ 'data-sidebar-item': key });
export const emptySidebarList = { 'data-sidebar-empty': '', tabIndex: -1 };

interface Place {
  element: HTMLElement;
  list: string;
  item: string | undefined;
  order?: string[];
}

const listOf = (element: Element) => element.closest<HTMLElement>('[data-sidebar-list]');
const itemsIn = (list: Element) => [...list.querySelectorAll<HTMLElement>('[data-sidebar-item]')];
const controlsIn = (within: Element) => [...within.querySelectorAll<HTMLElement>(CONTROLS)].filter((control) => !control.closest(OVERLAYS));
const itemOf = (element: Element) => element.closest<HTMLElement>('[data-sidebar-item]') ?? element.closest('.item')?.querySelector<HTMLElement>('[data-sidebar-item]') ?? undefined;

export function sidebarSessionId(element: EventTarget | null): number | undefined {
  if (!(element instanceof Element)) return undefined;
  const id = /^session-(\d+)$/.exec(itemOf(element)?.dataset.sidebarItem ?? '')?.[1];
  return id === undefined ? undefined : Number(id);
}

const actionsOf = (item: Element) => {
  const row = item.closest('.item');
  return row ? controlsIn(row).filter((control) => control !== item) : [];
};
const canHoldFocus = (element: HTMLElement) => element.isConnected && !element.matches(':disabled');

function closest(order: string[], from: string | undefined, items: HTMLElement[]): HTMLElement | undefined {
  const at = from === undefined ? -1 : order.indexOf(from);
  const byKey = new Map(items.map((item) => [item.dataset.sidebarItem!, item]));
  if (from === undefined || at < 0) return items[0];
  if (byKey.has(from)) return byKey.get(from);
  if (!from.startsWith('session-')) return items[Math.min(at, items.length - 1)];
  const near = [...order.slice(at + 1), ...order.slice(0, at).reverse()].filter((key) => byKey.has(key));
  const key = near.find((k) => k.startsWith('session-')) ?? near[0];
  return key === undefined ? items[0] : byKey.get(key);
}

export function useSidebarKeys(): RefObject<HTMLDivElement | null> {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sidebar = root.current!;
    let focused: Place | undefined;
    const orders = new Map<string, string[]>();
    const selections = new Map<string, HTMLElement | undefined>();
    const left = new Map<string, HTMLElement>();
    const lists = () => [...sidebar.querySelectorAll<HTMLElement>('[data-sidebar-list]')];

    const setTabStops = () => {
      for (const list of lists()) {
        const name = list.dataset.sidebarList!;
        const items = itemsIn(list);
        const selected = items.find((item) => item.getAttribute('aria-current') === 'true');
        if (selections.get(name) !== selected) left.delete(name);
        selections.set(name, selected);
        orders.set(name, items.map((item) => item.dataset.sidebarItem!));
        const holding = list.contains(document.activeElement) ? itemOf(document.activeElement!) : undefined;
        const stop = holding ?? items.find((item) => item === left.get(name)) ?? selected ?? items[0];
        if (holding) left.set(name, holding);
        for (const control of controlsIn(list)) control.tabIndex = control === stop ? 0 : -1;
      }
    };

    const keepFocus = () => {
      if (!focused || !isFocusLost()) return;
      const { element, list: name, item, order = orders.get(name) ?? [] } = focused;
      if (element.isConnected) {
        if (canHoldFocus(element)) focused = undefined;
        return;
      }
      const list = lists().find((l) => l.dataset.sidebarList === name) ?? lists().find((l) => l.dataset.sidebarList === 'Inbox');
      const next = list && (closest(order, item, itemsIn(list)) ?? list.querySelector<HTMLElement>('[data-sidebar-empty]'));
      if (next) next.focus();
      else focused = undefined;
    };

    const onFocusIn = ({ target }: FocusEvent) => {
      if (!(target instanceof HTMLElement)) return;
      const list = listOf(target);
      if (!list && focused && target.closest(OVERLAYS)) {
        focused = { order: orders.get(focused.list), ...focused, element: target };
        return;
      }
      focused = list ? { element: target, list: list.dataset.sidebarList!, item: itemOf(target)?.dataset.sidebarItem } : undefined;
      setTabStops();
      if (list && target.matches(':focus-visible')) target.scrollIntoView?.({ block: 'nearest' });
    };

    const onFocusOut = ({ target }: FocusEvent) => {
      const element = target as HTMLElement;
      if (!listOf(element) && element.closest(OVERLAYS)) return;
      queueMicrotask(() => {
        if (canHoldFocus(element) && document.activeElement !== element && !sidebar.contains(document.activeElement)) focused = undefined;
      });
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const { target, key } = event;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (!(target instanceof HTMLElement) || !target.matches(CONTROLS) || target.closest(OVERLAYS)) return;
      const list = listOf(target);
      const item = itemOf(target);
      if (!list || !item) return;
      if (key === 'Enter' && event.repeat) return event.preventDefault();
      const items = itemsIn(list);
      const actions = actionsOf(item);
      const next = {
        ArrowDown: () => items[items.indexOf(item) + 1],
        ArrowUp: () => items[items.indexOf(item) - 1],
        ArrowRight: () => actions[(actions.indexOf(target) + 1) % actions.length],
        ArrowLeft: () => item,
      }[key];
      if (!next) return;
      event.preventDefault();
      next()?.focus();
    };

    const observer = new MutationObserver(() => {
      keepFocus();
      setTabStops();
    });
    observer.observe(sidebar, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-current'] });
    sidebar.addEventListener('focusin', onFocusIn);
    sidebar.addEventListener('focusout', onFocusOut);
    sidebar.addEventListener('keydown', onKeyDown);
    setTabStops();
    return () => {
      observer.disconnect();
      sidebar.removeEventListener('focusin', onFocusIn);
      sidebar.removeEventListener('focusout', onFocusOut);
      sidebar.removeEventListener('keydown', onKeyDown);
    };
  }, []);
  return root;
}
