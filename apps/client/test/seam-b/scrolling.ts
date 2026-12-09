import { act, fireEvent } from '@testing-library/react';
import { onTestFinished, vi } from 'vitest';

export function recordScrollsIntoView(): Element[] {
  const scrolled: Element[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
  onTestFinished(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });
  return scrolled;
}

export interface FakeScrolling {
  size: { scrollHeight: number; clientHeight: number };
  topOf: (element: Element) => number;
  scrollTo: (element: Element, top: number) => void;
  resize: (change: Partial<FakeScrolling['size']>) => void;
}

export function fakeScrolling(size = { scrollHeight: 1000, clientHeight: 300 }): FakeScrolling {
  const tops = new WeakMap<Element, number>();
  const spies = [
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => size.scrollHeight),
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => size.clientHeight),
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) {
      return tops.get(this) ?? 0;
    }),
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, top: number) {
      tops.set(this, top);
    }),
  ];
  const observers = new Set<() => void>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly resized: () => void;
      constructor(resized: () => void) {
        this.resized = resized;
        observers.add(resized);
      }
      observe() {}
      disconnect() {
        observers.delete(this.resized);
      }
    },
  );
  onTestFinished(() => {
    spies.forEach((spy) => spy.mockRestore());
    vi.unstubAllGlobals();
  });
  return {
    size,
    topOf: (element) => tops.get(element) ?? 0,
    scrollTo: (element, top) => {
      tops.set(element, top);
      fireEvent.scroll(element);
    },
    resize: (change) => {
      Object.assign(size, change);
      act(() => observers.forEach((resized) => resized()));
    },
  };
}
