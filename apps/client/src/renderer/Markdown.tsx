import type { Element, ElementContent } from 'hast';
import { Check, Copy, ExternalLink, Link as LinkIcon, TriangleAlert } from 'lucide-react';
import type { Html, Nodes, PhrasingContent, Root } from 'mdast';
import { renderAsync } from 'pele/lazy';
import { cloneElement, createContext, isValidElement, memo, useContext, useEffect, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactElement, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components, type UrlTransform } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { localImagePath } from '../shared/image-paths';
import { isWebLink } from '../shared/links';
import { useApi } from './api';
import { InlineImage } from './Attachments';
import { addToContextMenu, copyText } from './ContextMenu';
import { useCopy } from './copy';
import { blockTexts, growBlocks, NO_BLOCKS } from './markdown-blocks';

const BLOCK_CONTAINERS = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition']);

function htmlLines({ value }: Html): PhrasingContent[] {
  return value.split('\n').flatMap((line, i): PhrasingContent[] => (i === 0 ? [{ type: 'text', value: line }] : [{ type: 'break' }, { type: 'text', value: line }]));
}

function remarkHideHtmlComments() {
  const visit = (node: Nodes) => {
    if (!('children' in node)) return;
    const children = node.children.flatMap((child): Nodes[] => {
      if (child.type !== 'html') return [child];
      const value = child.value.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
      return value.trim() ? [{ ...child, value }] : [];
    });
    (node as { children: Nodes[] }).children = children;
    children.forEach(visit);
  };
  return (tree: Root) => visit(tree);
}

function remarkHtmlAsText() {
  const visit = (node: Nodes) => {
    if (!('children' in node)) return;
    const children: Nodes[] = node.children.map((child) => {
      if (child.type !== 'html') return child;
      return BLOCK_CONTAINERS.has(node.type) ? { type: 'paragraph', children: htmlLines(child) } : { type: 'text', value: child.value };
    });
    (node as { children: Nodes[] }).children = children;
    children.forEach(visit);
  };
  return (tree: Root) => visit(tree);
}

function textOf(node: ElementContent): string {
  return node.type === 'text' ? node.value : 'children' in node ? node.children.map(textOf).join('') : '';
}

function languageOf(code: Element | undefined): string | undefined {
  const classes = code?.properties.className;
  const language = Array.isArray(classes) ? classes.find((c): c is string => typeof c === 'string' && c.startsWith('language-')) : undefined;
  return language?.slice('language-'.length);
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const { outcome, copy } = useCopy(text);
  const said = outcome === 'copied' ? 'Copied' : outcome === 'failed' ? 'Copy failed' : undefined;
  return (
    <button type="button" className={`copy-btn${outcome === 'failed' ? ' failed' : ''}`} aria-label={said ?? label} title={label} onClick={copy}>
      {outcome === 'copied' ? <Check className="sm" /> : outcome === 'failed' ? <TriangleAlert className="sm" /> : <Copy className="sm" />}
      {said ?? 'Copy'}
    </button>
  );
}

function CodeBlock({ node, children }: { node?: Element; children?: ReactNode }) {
  const diagrams = useContext(DrawsDiagrams);
  const code = node?.children.find((child): child is Element => child.type === 'element' && child.tagName === 'code');
  const language = languageOf(code);
  const text = code ? textOf(code).replace(/\n$/, '') : '';
  const figure = (
    <CodeFigure language={language} text={text}>
      {children}
    </CodeFigure>
  );
  return diagrams && language === 'mermaid' ? <Diagram source={text} code={figure} /> : figure;
}

const rightClickedCode = new WeakMap<Event, string>();

export function codeRightClicked(event: ReactMouseEvent): string | undefined {
  return rightClickedCode.get(event.nativeEvent);
}

function offerCopyCode(event: ReactMouseEvent, code: string) {
  rightClickedCode.set(event.nativeEvent, code);
  addToContextMenu(event, [{ label: 'Copy code', icon: Copy, run: () => copyText(code) }]);
}

function CodeFigure({ language, text, children }: { language: string | undefined; text: string; children?: ReactNode }) {
  return (
    <figure className="code-block" onContextMenu={(event) => offerCopyCode(event, text)}>
      <figcaption>
        <span className="grow tech">{language}</span>
        <CopyButton text={text} label="Copy code" />
      </figcaption>
      <pre>{children}</pre>
    </figure>
  );
}

const DrawsDiagrams = createContext(false);

function Diagram({ source, code }: { source: string; code: ReactNode }) {
  const idPrefix = `pele${useId().replace(/[^\w-]/g, '')}-`;
  const [drawn, setDrawn] = useState<{ source: string; svg?: string; error?: string }>();
  useEffect(() => {
    let current = true;
    renderAsync(source, { idPrefix, links: false, images: false }).then(
      ({ svg }) => current && setDrawn({ source, svg: inertSvg(svg) }),
      (e: unknown) => current && setDrawn({ source, error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      current = false;
    };
  }, [source, idPrefix]);
  const mine = drawn?.source === source ? drawn : undefined;
  if (mine?.svg) return <figure className="diagram" role="img" aria-label="Diagram" onContextMenu={(event) => offerCopyCode(event, source)} dangerouslySetInnerHTML={{ __html: mine.svg }} />;
  return (
    <>
      {code}
      {mine?.error && (
        <p className="diagram-error muted" role="note">
          {`Couldn't draw this diagram: ${firstAndLast(mine.error)}`}
        </p>
      )}
    </>
  );
}

function inertSvg(svg: string): string {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  if (doc.querySelector('parsererror')) return '';
  doc.querySelectorAll('script, style, foreignObject, iframe, image').forEach((element) => element.remove());
  for (const element of doc.querySelectorAll('*')) {
    for (const { name, value } of [...element.attributes]) if (/^on/i.test(name) || (/(^|:)href$/i.test(name) && !value.startsWith('#'))) element.removeAttribute(name);
  }
  return new XMLSerializer().serializeToString(doc.documentElement);
}

function firstAndLast(message: string): string {
  const lines = message.split('\n');
  return lines.length > 1 ? `${lines[0]} ${lines.at(-1)}` : message;
}

const MessageSource = createContext('');

function quoteText(source: string, node: Element | undefined): string {
  const { start, end } = node?.position ?? {};
  if (start?.offset === undefined || end?.offset === undefined) return node ? textOf(node).trim() : '';
  return source
    .slice(start.offset, end.offset)
    .split('\n')
    .map((line) => line.replace(/^\s*> ?/, ''))
    .join('\n')
    .trim();
}

function Quote({ node, children }: { node?: Element; children?: ReactNode }) {
  const source = useContext(MessageSource);
  return (
    <div className="quote-block">
      <blockquote>{children}</blockquote>
      <CopyButton text={quoteText(source, node)} label="Copy quote" />
    </div>
  );
}

function Link({ href, children, ...rest }: { href?: string; children?: ReactNode; id?: string }) {
  const api = useApi();
  if (href?.startsWith('#'))
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    );
  if (!href || !isWebLink(href)) return <span title={href}>{children}</span>;
  const open = () => void api.invoke('links.open', { url: href }).catch(() => {});
  return (
    <a
      href={href}
      title={href}
      onClick={(event) => {
        event.preventDefault();
        open();
      }}
      onContextMenu={(event) =>
        addToContextMenu(event, [
          { label: 'Open link', icon: ExternalLink, run: open },
          { label: 'Copy link address', icon: LinkIcon, run: () => copyText(href) },
        ])
      }
    >
      {children}
    </a>
  );
}

const COMPONENTS: Components = {
  pre: ({ node, children }) => <CodeBlock node={node}>{children}</CodeBlock>,
  blockquote: ({ node, children }) => <Quote node={node}>{children}</Quote>,
  a: ({ node: _, ...props }) => <Link {...props} />,
  img: ({ src, alt }) => <InlineImage path={typeof src === 'string' ? localImagePath(src) : undefined} alt={alt ?? ''} />,
};

const urlTransform: UrlTransform = (url, key) => (key === 'src' ? url : defaultUrlTransform(url));

const REMARK = [remarkGfm, remarkHtmlAsText];
const USER_REMARK = [...REMARK, remarkBreaks];
const FORGE_REMARK = [remarkGfm, remarkHideHtmlComments, remarkHtmlAsText];
const REMARKS = { agent: REMARK, user: USER_REMARK, forge: FORGE_REMARK };
let highlighter: ReturnType<typeof rehypeHighlight> | undefined;
const REHYPE = [() => (highlighter ??= rehypeHighlight())];

export type MarkdownFlavour = keyof typeof REMARKS;

interface RenderedBlock {
  source: string;
  elements: { tag: string; element: ReactElement }[];
}

function renderBlock(source: string, flavour: MarkdownFlavour, idPrefix: string): RenderedBlock {
  const root = ReactMarkdown({
    remarkPlugins: REMARKS[flavour],
    rehypePlugins: REHYPE,
    remarkRehypeOptions: { clobberPrefix: idPrefix },
    components: COMPONENTS,
    urlTransform,
    children: source,
  }) as ReactElement<{ children?: ReactNode }>;
  const elements = [root.props.children].flat().filter((child) => isValidElement(child));
  return { source, elements: elements.map((element) => ({ tag: String(element.key).replace(/-\d+$/, ''), element: cloneElement(element, { key: 'block' }) })) };
}

function useRenderedBlocks(text: string, flavour: MarkdownFlavour, streaming: boolean): RenderedBlock[] {
  const idPrefix = `md${useId().replace(/[^\w-]/g, '')}-`;
  const [startedStreaming] = useState(streaming);
  const blocks = useRef(NO_BLOCKS);
  const rendered = useRef(new Map<string, RenderedBlock>());
  return useMemo(() => {
    if (!startedStreaming) return [renderBlock(text, flavour, idPrefix)];
    blocks.current = growBlocks(blocks.current, text);
    const shown = blockTexts(blocks.current).map((source) => rendered.current.get(source) ?? renderBlock(source, flavour, idPrefix));
    rendered.current = new Map(shown.map((block) => [block.source, block]));
    return shown;
  }, [text, flavour, idPrefix, startedStreaming]);
}

function asOneDocument(blocks: RenderedBlock[]): ReactNode[] {
  const counts = new Map<string, number>();
  return blocks.flatMap(({ source, elements }, block) =>
    elements.map(({ tag, element }, at) => {
      const nth = counts.get(tag) ?? 0;
      counts.set(tag, nth + 1);
      return (
        <MessageSource key={`${tag}-${nth}`} value={source}>
          {block + at > 0 && '\n'}
          {element}
        </MessageSource>
      );
    }),
  );
}

export const Markdown = memo(function Markdown({ text, flavour = 'agent', streaming = false }: { text: string; flavour?: MarkdownFlavour; streaming?: boolean }) {
  return (
    <div className="md">
      <DrawsDiagrams value={flavour === 'forge'}>{asOneDocument(useRenderedBlocks(text, flavour, streaming))}</DrawsDiagrams>
    </div>
  );
});
