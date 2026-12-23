import { PANEL_KINDS, PANEL_MAX_SIZE, PANEL_SPECS } from './panels';

/** The smallest Loom's window can be made, in pixels. */
export const MIN_WINDOW = { width: 720, height: 480 };

export const NARROW_WINDOW_WIDTH = 1100;

export const INBOX_FOLDS_WIDTH = 860;

export const CONVERSATION_MIN_WIDTH = 360;

const DRAWER_SHARE = 0.94;

const PANEL_MIN_WIDTH = Math.max(...PANEL_KINDS.map((kind) => PANEL_SPECS[kind].width.min));

/** The Inbox's width, in pixels: until the user drags it, in a narrow window and in a wider one, and the least and the most it can be dragged to. */
export const INBOX_WIDTH = { min: 240, narrow: 280, preferred: 360, max: 560 };

export const INBOX_RAIL_WIDTH = 48;

/** What the user chose for the Inbox. Null leaves it to the window's width. */
export interface InboxSettings {
  width: number | null;
  open: boolean | null;
}

export const DEFAULT_INBOX: InboxSettings = { width: null, open: null };

export function clampInboxWidth(width: number): number {
  return Math.min(INBOX_WIDTH.max, Math.max(INBOX_WIDTH.min, Math.round(width)));
}

export function isNarrow(width: number): boolean {
  return width < NARROW_WINDOW_WIDTH;
}

export interface WindowLayout {
  width: number;
  narrow: boolean;
  inboxOpen: boolean;
  inboxFoldsItself: boolean;
  inboxWidth: number;
  inboxBounds: { min: number; max: number; preferred: number };
  sideIsDrawer: boolean;
  sideMaxWidth: number;
}

export function windowLayout(width: number, inbox: InboxSettings, sideShown: boolean): WindowLayout {
  const narrow = isNarrow(width);
  const room = width - CONVERSATION_MIN_WIDTH - (narrow ? 0 : PANEL_MIN_WIDTH);
  const max = Math.max(INBOX_WIDTH.min, Math.min(INBOX_WIDTH.max, room));
  const preferred = narrow ? INBOX_WIDTH.narrow : INBOX_WIDTH.preferred;
  const openWidth = Math.min(Math.max(inbox.width ?? preferred, INBOX_WIDTH.min), max);
  const foldsItself = (besideSide: boolean) => width < INBOX_FOLDS_WIDTH || (narrow && besideSide);
  const isOpen = (besideSide: boolean) => inbox.open ?? !foldsItself(besideSide);
  const widthOf = (open: boolean) => (open ? openWidth : INBOX_RAIL_WIDTH);
  const besideInbox = width - widthOf(isOpen(true));
  const sideIsDrawer = besideInbox < CONVERSATION_MIN_WIDTH + PANEL_MIN_WIDTH;
  return {
    width,
    narrow,
    inboxOpen: isOpen(sideShown),
    inboxFoldsItself: foldsItself(sideShown),
    inboxWidth: widthOf(isOpen(sideShown)),
    inboxBounds: { min: INBOX_WIDTH.min, max: sideShown && !sideIsDrawer ? Math.min(max, width - CONVERSATION_MIN_WIDTH - PANEL_MIN_WIDTH) : max, preferred },
    sideIsDrawer,
    sideMaxWidth: Math.min(PANEL_MAX_SIZE.width, sideIsDrawer ? Math.floor(besideInbox * DRAWER_SHARE) : besideInbox - CONVERSATION_MIN_WIDTH),
  };
}

export function toggledInbox({ inboxOpen, inboxFoldsItself }: WindowLayout): InboxSettings['open'] {
  if (inboxOpen) return false;
  return inboxFoldsItself ? true : null;
}
