const isElement = (node, tag) => node?.type === 'JSXElement' && node.openingElement.name.name === tag;

const hasClass = (element, name) =>
  element.openingElement.attributes.some((attribute) => attribute.type === 'JSXAttribute' && attribute.name.name === 'className' && attribute.value?.value === name);

export default {
  meta: {
    type: 'problem',
    docs: { description: 'A data table scrolls inside its card: it is the direct child of <div className="table-scroll">, as the Environments table is.' },
    messages: { unwrapped: 'Wrap this table in <div className="table-scroll"> so it scrolls inside its card, as the Environments table does.' },
    schema: [],
  },
  create(context) {
    return {
      JSXElement(node) {
        if (!isElement(node, 'table') || !hasClass(node, 'data')) return;
        if (isElement(node.parent, 'div') && hasClass(node.parent, 'table-scroll')) return;
        context.report({ node: node.openingElement, messageId: 'unwrapped' });
      },
    };
  },
};
