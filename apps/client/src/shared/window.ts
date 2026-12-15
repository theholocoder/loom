import { PANEL_KINDS, PANEL_MAX_SIZE, PANEL_SPECS } from './panels';

/** The smallest Loom's window can be made, in pixels. */
export const MIN_WINDOW = { width: 720, height: 480 };

export const NARROW_WINDOW_WIDTH = 1100;

export const CONVERSATION_MIN_WIDTH = 360;

const DRAWER_SHARE = 0.94;

const PANEL_MIN_WIDTH = Math.max(...PANEL_KINDS.map((kind) => PANEL_SPECS[kind].width.min));

/** The Inbox's width, in pixels: until the user drags it, the least and the most it can be dragged to. */
export const INBOX_WIDTH = { min: 240, preferred: 360, max: 560 };

export const INBOX_RAIL_WIDTH = 48;

export interface InboxSettings {
  width: number;
  open: boolean;
}

export const DEFAULT_INBOX: InboxSettings = { width: INBOX_WIDTH.preferred, open: true };

export function clampInboxWidth(width: number): number {
  return Math.min(INBOX_WIDTH.max, Math.max(INBOX_WIDTH.min, Math.round(width)));
}

export function isNarrow(width: number): boolean {
  return width < NARROW_WINDOW_WIDTH;
}

export interface WindowLayout {
  width: number;
  narrow: boolean;
  inboxWidth: number;
  inboxBounds: { min: number; max: number };
  sideMaxWidth: number;
}

export function windowLayout(width: number, inbox: InboxSettings): WindowLayout {
  const narrow = isNarrow(width);
  const room = width - CONVERSATION_MIN_WIDTH - (narrow ? 0 : PANEL_MIN_WIDTH);
  const inboxBounds = { min: INBOX_WIDTH.min, max: Math.max(INBOX_WIDTH.min, Math.min(INBOX_WIDTH.max, room)) };
  const inboxWidth = inbox.open ? Math.min(Math.max(inbox.width, inboxBounds.min), inboxBounds.max) : INBOX_RAIL_WIDTH;
  const beside = width - inboxWidth;
  const sideMaxWidth = Math.min(PANEL_MAX_SIZE.width, narrow ? Math.floor(beside * DRAWER_SHARE) : beside - CONVERSATION_MIN_WIDTH);
  return { width, narrow, inboxWidth, inboxBounds, sideMaxWidth };
}
