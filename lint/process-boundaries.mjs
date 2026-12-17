import { builtinModules } from 'node:module';
import path from 'node:path';

const src = path.resolve(import.meta.dirname, '../apps/client/src');

const reaches = {
  main: ['main', 'shared'],
  preload: ['preload', 'shared'],
  renderer: ['renderer', 'shared'],
  shared: ['shared'],
};

const reachesNode = new Set(['main', 'preload']);

const folderOf = (file) => path.relative(src, file).split(path.sep)[0];

const isNode = (specifier) => specifier.startsWith('node:') || specifier === 'electron' || builtinModules.includes(specifier.split('/')[0]);

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Each Electron process imports only its own folder and src/shared: main and the renderer talk through the API in src/shared/api.ts, and only main and the preload run on Node.',
    },
    messages: {
      crossProcess: '{{from}} must not import from {{to}}: each process imports only its own folder and src/shared. Move what both need to src/shared; the renderer reaches main through window.loom (src/shared/api.ts).',
      node: '{{from}} must not import {{specifier}}: its code runs in the sandboxed renderer, which has no Node or Electron. Do that work in main, behind window.loom.',
    },
    schema: [],
  },
  create(context) {
    const from = folderOf(context.filename);
    if (!(from in reaches)) return {};
    const check = (node) => {
      const specifier = node.source?.value;
      if (typeof specifier !== 'string') return;
      if (specifier.startsWith('.')) {
        const to = folderOf(path.resolve(path.dirname(context.filename), specifier));
        if (to in reaches && !reaches[from].includes(to)) context.report({ node: node.source, messageId: 'crossProcess', data: { from, to } });
      } else if (isNode(specifier) && !reachesNode.has(from)) {
        context.report({ node: node.source, messageId: 'node', data: { from, specifier } });
      }
    };
    return { ImportDeclaration: check, ExportNamedDeclaration: check, ExportAllDeclaration: check, ImportExpression: check };
  },
};
