import { describe, expect, it } from 'vitest';
import { linesOf, nodesOf, type AxNode } from '../../src/main/browser/page-tree';

const ax = (nodeId: string, role: string, name = '', { children = [], parent, ignored, value, properties }: { children?: string[]; parent?: string; ignored?: boolean; value?: string; properties?: [string, unknown][] } = {}): AxNode => ({
  nodeId,
  ...(parent && { parentId: parent }),
  childIds: children,
  ignored: ignored ?? false,
  backendDOMNodeId: Number(nodeId),
  role: { value: role },
  name: { value: name },
  ...(value !== undefined && { value: { value } }),
  ...(properties && { properties: properties.map(([property, held]) => ({ name: property, value: { value: held } })) }),
});
const ref = ({ id }: { id: number }) => `e${id}`;

describe('what the agent reads of a page', () => {
  it('keeps the elements that say something, indented as they sit in each other', () => {
    const tree = [
      ax('1', 'RootWebArea', 'Shop', { children: ['2', '3'] }),
      ax('2', 'generic', '', { parent: '1', children: ['4'] }),
      ax('4', 'link', 'Cart', { parent: '2', children: ['5'] }),
      ax('5', 'StaticText', 'Cart', { parent: '4' }),
      ax('3', 'list', '', { parent: '1', children: ['6', '9'] }),
      ax('6', 'listitem', '', { parent: '3', children: ['7'] }),
      ax('7', 'StaticText', 'Two\n  apples', { parent: '6', children: ['8'] }),
      ax('8', 'InlineTextBox', 'Two apples', { parent: '7' }),
      ax('9', 'none', '', { parent: '3', ignored: true, children: ['10'] }),
      ax('10', 'button', 'Buy', { parent: '9' }),
    ];

    expect(linesOf([{ url: 'http://localhost/', nodes: nodesOf(tree) }], ref)).toEqual(['- link "Cart" [ref=e4]', '- list [ref=e3]', '  - listitem [ref=e6]', '    - text "Two apples"', '  - button "Buy" [ref=e10]']);
  });

  it('says the state and the value of an element', () => {
    const tree = [ax('1', 'checkbox', 'Gift', { properties: [['checked', 'true'], ['focused', true], ['disabled', false]] }), ax('2', 'textbox', 'Name', { value: 'Ada', properties: [['invalid', 'false']], children: ['3'] }), ax('3', 'StaticText', 'Ada', { parent: '2' })];

    expect(linesOf([{ url: '', nodes: nodesOf(tree) }], ref)).toEqual(['- checkbox "Gift" checked=true focused [ref=e1]', '- textbox "Name" value="Ada" [ref=e2]']);
  });

  it('puts a frame in its place, and says when it doesn’t read one', () => {
    const main = { url: 'http://localhost/', nodes: nodesOf([ax('1', 'Iframe', 'Map'), ax('2', 'Iframe', 'Ads')]) };
    const map = { url: 'http://localhost:4000/', owner: 1, nodes: nodesOf([ax('3', 'button', 'Zoom')]) };

    expect(linesOf([main, map], ref)).toEqual([
      '- Iframe "Map" from "http://localhost:4000/" [ref=e1]',
      '  - button "Zoom" [ref=e3]',
      '- Iframe "Ads" [ref=e2]',
      "  - (a frame of another site: Loom doesn't read what is in it)",
    ]);
  });
});
