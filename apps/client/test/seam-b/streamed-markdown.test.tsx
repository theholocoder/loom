import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiProvider } from '../../src/renderer/api';
import { Markdown } from '../../src/renderer/Markdown';
import type { LoomApi } from '../../src/shared/api';

afterEach(cleanup);

const api = {} as LoomApi;

const shown = (text: string, streaming: boolean) => (
  <ApiProvider api={api}>
    <Markdown text={text} streaming={streaming} />
  </ApiProvider>
);

function looksOf(container: HTMLElement): string {
  const copy = container.querySelector('.md')!.cloneNode(true) as HTMLElement;
  for (const node of [...copy.childNodes]) if (node.nodeType === Node.TEXT_NODE && !node.textContent!.trim()) node.remove();
  return copy.innerHTML.replace(/md[\w-]*?-(?=fn|user)/g, '');
}

function renderedWhole(text: string): string {
  const { container, unmount } = render(shown(text, false));
  const looks = looksOf(container);
  unmount();
  return looks;
}

const MESSAGES: Record<string, string> = {
  'headings, paragraphs and code': '# Title\n\nSome **bold** text\nover two lines.\n\nSetext\n===\n\n```ts\nconst a = 1;\n\n# not a heading\n```\nright after\n\n    indented\n\n    code\n\n---\nend',
  'lists that go on after a blank line': '1. one\n\n2. two\n\n   more of two\n\n10. ten\n\n- a\n  - b\n\n    c\n\n* other list\n- [x] done\n- [ ] to do\n\nAfter',
  'quotes and tables': '> quote\nlazy\n>\n> - in it\n\n> another\n\ntext\n| a | b |\n|---|:-:|\n| 1 | 2 |\n3\n\nafter\n~~~\nopen fence\n\nstill open',
  'HTML': '<div>\nkept\n\n</div>\n\n<!-- a\n\ncomment --> <b>x</b>\n\nLine <br> break',
  'links defined later': 'See [the docs][d] and [other].\n\n- [d]\n\nMore\n\n[d]: https://example.com/a\n[other]: https://example.com/b "Title"\n\nThen [d] again\n\n[d]: https://example.com/ignored',
  'a link defined on the last line': 'See [docs].\n\nMore\n\n[docs]: https://example.com',
  'a link defined in a quote': 'See [docs].\n\n> [docs]: https://example.com\n\nMore [docs]',
  'footnotes': 'One[^1] and two[^b].\n\nMore\n\n[^1]: The first.\n\n[^b]: The second\n\n    goes on\n\nEnd[^1]',
  'a line of only a non-breaking space': '# h\n\u00a0\n\nnext\n',
  'lone carriage returns': '- a\n\n  b\r# head\n\nafter\n',
  'a byte order mark in the middle': 'para\n\n\ufeffnext\n\nend',
  'Windows line endings': 'a\r\n\r\n- b\r\n\r\n- c\r\n\r\nd\r\n',
};

describe('a message as it streams in', () => {
  it.each(Object.entries(MESSAGES))('looks at every character as it does read whole: %s', (_, message) => {
    const { container, rerender } = render(shown('', true));
    for (let length = 1; length <= message.length; length++) {
      const text = message.slice(0, length);
      rerender(shown(text, true));
      expect(looksOf(container)).toBe(renderedWhole(text));
    }
    rerender(shown(message, false));

    expect(looksOf(container)).toBe(renderedWhole(message));
  });

  it('keeps the elements of its finished blocks as it goes on, and once it ends', () => {
    const finished = '## Heading\n\nA paragraph.\n\n```ts\nconst a = 1;\n```\n\n- item\n\n';
    const { container, rerender } = render(shown(finished + 'N', true));
    const before = [...container.querySelectorAll('h2, p, figure, ul')];
    expect(before).toHaveLength(5);

    for (const more of ['Ne', 'Next', 'Next\n\n', 'Next\n\n1. more']) rerender(shown(finished + more, true));
    rerender(shown(finished + 'Next\n\n1. more\n', false));

    expect([...container.querySelectorAll('h2, p, figure, ul')].slice(0, 5)).toEqual(before);
    before.forEach((element) => expect(element.isConnected).toBe(true));
  });

  it.each([
    ['a footnote', 'Claim[^1]\n\n> quoted\n\nSecond\n\n', '[^1]: note'],
    ['a link defined in a quote', 'See [a]\n\n> quoted\n\nSecond\n\n', '> [a]: http://b.com'],
    ['a link', 'See [a]\n\n> quoted\n\nSecond\n\n', '[a]: http://b.com'],
  ])('keeps them, and the focus in them, when %s ties them together', (_, finished, definition) => {
    const { container, rerender } = render(shown('', true));
    for (const text of [finished.slice(0, 12), finished]) rerender(shown(text, true));
    const before = [...container.querySelectorAll('p, blockquote')];
    const copy = container.querySelector('button')!;
    copy.focus();

    for (let length = 1; length <= definition.length; length++) rerender(shown(finished + definition.slice(0, length), true));
    rerender(shown(finished + definition, false));

    expect(looksOf(container)).toBe(renderedWhole(finished + definition));
    before.forEach((element) => expect(element.isConnected).toBe(true));
    expect(document.activeElement).toBe(copy);
  });
});
