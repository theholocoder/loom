import { configure } from '@testing-library/react';
import { SEAM_B_FIND_TIMEOUT_MS } from '../timeouts';

configure({ asyncUtilTimeout: SEAM_B_FIND_TIMEOUT_MS });

// jsdom's window is 1024px wide, narrower than Loom's drawer breakpoint: the
// tests work in a desktop-sized window unless they make it narrower themselves.
Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 });

// jsdom has no canvas, and says so on every try: Pele, measuring a diagram's text, then estimates it.
HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;

let objectUrls = 0;
URL.createObjectURL = () => `blob:loom/${++objectUrls}`;
URL.revokeObjectURL = () => {};

// jsdom lays nothing out, and has no rects for a Range: CodeMirror, measuring the prompt box's text, gets empty ones.
Range.prototype.getClientRects = function getClientRects() {
  return Object.assign([], { item: () => null }) as unknown as DOMRectList;
};
Range.prototype.getBoundingClientRect = function getBoundingClientRect() {
  return new DOMRect();
};
