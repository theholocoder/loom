import type { Element, ElementContent } from 'hast';
import { Check, Copy, ExternalLink, Link as LinkIcon, TriangleAlert } from 'lucide-react';
import type { Html, Nodes, PhrasingContent, Root } from 'mdast';
import { renderAsync } from 'pele/lazy';
import { createContext, memo, useContext, useEffect, useId, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components, type UrlTransform } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { localImagePath } from '../shared/image-paths';
import { isWebLink } from '../shared/links';
import { useApi } from './api';
import { InlineImage } from './Attachments';
import { addToContextMenu, copyText } from './ContextMenu';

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
  const [outcome, setOutcome] = useState<'copied' | 'failed'>();
  useEffect(() => {
    if (!outcome) return;
    const timer = setTimeout(() => setOutcome(undefined), 1500);
    return () => clearTimeout(timer);
  }, [outcome]);
  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => setOutcome('copied'),
      () => setOutcome('failed'),
    );
  };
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
const REHYPE = [rehypeHighlight];

export type MarkdownFlavour = keyof typeof REMARKS;

export const Markdown = memo(function Markdown({ text, flavour = 'agent' }: { text: string; flavour?: MarkdownFlavour }) {
  const prefix = `md${useId().replace(/[^\w-]/g, '')}-`;
  return (
    <div className="md">
      <MessageSource value={text}>
        <DrawsDiagrams value={flavour === 'forge'}>
          <ReactMarkdown remarkPlugins={REMARKS[flavour]} rehypePlugins={REHYPE} remarkRehypeOptions={{ clobberPrefix: prefix }} components={COMPONENTS} urlTransform={urlTransform}>
            {text}
          </ReactMarkdown>
        </DrawsDiagrams>
      </MessageSource>
    </div>
  );
});
