import { randomBytes } from 'node:crypto';
import type { Session, TranscriptItem } from '../../shared/api';
import { UserError } from '../../shared/errors';
import { pageDocument } from '../../shared/pages';
import type { ToolAnswer } from '../environments/bridge-connection';
import type { Attachments } from './attachments';
import { localFileRefusal, READ_FILE_TIMEOUT_MS, rootsOf } from './local-files';
import { askedPage, askedPageIn, embedImages, imageReader, inputWithoutHtml, isRenderTool, type PageFile, type RenderedPage } from './pages';
import type { PerSession } from './per-session';
import type { SessionEnvironment } from './sessions';
import type { SessionStore } from './session-store';
import type { RecordedCall, ToolEvent, Transcripts } from './transcripts';

type PageItem = Extract<TranscriptItem, { kind: 'html' }>;

export class RenderedPages {
  private readonly renderCalls: Map<number, Map<string, string | undefined>>;
  private readonly filesRead: Map<number, Array<PageFile & RenderedPage>>;

  constructor(
    private readonly deps: {
      perSession: PerSession;
      store: Pick<SessionStore, 'get' | 'isDeleted'>;
      transcripts: Pick<Transcripts, 'of' | 'loaded' | 'load' | 'add' | 'replace' | 'endStreaming' | 'recordTool'>;
      attachments: Attachments;
      environmentOf: (session: Pick<Session, 'projectId'>) => SessionEnvironment;
      shuttingDown: () => boolean;
    },
  ) {
    this.renderCalls = deps.perSession.map();
    this.filesRead = deps.perSession.map();
  }

  async readFile(session: Session, args: Record<string, unknown>): Promise<ToolAnswer> {
    const file = askedPage(args);
    if (!file || !('path' in file)) return { text: 'Give the page a title, and the path of its file.', isError: true };
    const environment = this.deps.environmentOf(session);
    try {
      const { html } = await environment.request<{ html: string }>('files.readPage', READ_FILE_TIMEOUT_MS, { path: file.path, roots: rootsOf(session, environment) });
      this.filesRead.set(session.id, [...(this.filesRead.get(session.id) ?? []), { ...file, html }]);
      return { text: "Loom shows the page to the user, in the conversation. Don't describe it or repeat what it says.", isError: false };
    } catch (error) {
      return { text: `Loom can't show ${file.path}: ${localFileRefusal('pages', file.path, error)}.`, isError: true };
    }
  }

  toolReported(id: number, event: RecordedCall): void {
    const pages = this.pagesRendered(id, event);
    const rendering = this.renderCalls.get(id)?.has(event.toolCallId);
    this.deps.transcripts.recordTool(id, rendering && event.input !== undefined ? { ...event, input: inputWithoutHtml(event.input) } : event);
    if (rendering && (event.status === 'completed' || event.status === 'failed')) this.renderCalls.get(id)?.set(event.toolCallId, undefined);
    for (const page of pages) this.showPage(id, page);
  }

  endRun(id: number): void {
    this.renderCalls.delete(id);
    this.filesRead.delete(id);
  }

  async page(id: number, itemId: number, key: string): Promise<string> {
    const { page, key: own } = await this.pageItem(id, itemId);
    if (!page || key !== own) throw new UserError('Loom has no page here.');
    return pageDocument(await this.deps.attachments.readPage(id, page));
  }

  async source(id: number, itemId: number): Promise<string> {
    const { source } = await this.pageItem(id, itemId);
    if (!source) throw new UserError('Loom has no page here.');
    return this.deps.attachments.readPage(id, source);
  }

  private async pageItem(id: number, itemId: number): Promise<PageItem> {
    this.deps.store.get(id);
    const item = (await this.deps.transcripts.load(id)).value.find((i) => i.id === itemId);
    if (item?.kind !== 'html') throw new UserError('Loom has no page here.');
    return item;
  }

  private pagesRendered(id: number, { toolCallId, name, title, status, input, scriptCalls }: ToolEvent): RenderedPage[] {
    if (this.deps.transcripts.of(id).value.some((i) => i.kind === 'tool' && i.toolCallId === toolCallId && i.status !== 'running')) return [];
    const calls = this.renderCalls.get(id) ?? new Map<string, string | undefined>();
    if (isRenderTool(name ?? '') || isRenderTool(title ?? '') || calls.has(toolCallId)) {
      calls.set(toolCallId, input ?? calls.get(toolCallId));
      this.renderCalls.set(id, calls);
      if (status !== 'completed') return [];
      const page = this.pageOf(id, calls.get(toolCallId));
      return page ? [page] : [];
    }
    if (status !== 'completed' && status !== 'failed') return [];
    return (scriptCalls ?? []).flatMap((call) => {
      const page = call.status === 'completed' && isRenderTool(call.name) ? this.pageOf(id, call.input) : undefined;
      return page ?? [];
    });
  }

  private pageOf(id: number, input: string | undefined): RenderedPage | undefined {
    const page = askedPageIn(input);
    if (!page || 'html' in page) return page;
    const read = this.filesRead.get(id) ?? [];
    const newest = read.findLastIndex((file) => file.path === page.path && file.title === page.title);
    return newest < 0 ? undefined : read.splice(newest, 1)[0];
  }

  private showPage(id: number, { title, html }: RenderedPage): void {
    const { transcripts } = this.deps;
    transcripts.endStreaming(id);
    const itemId = transcripts.of(id).value.length;
    transcripts.add(id, { kind: 'html', title, key: randomBytes(16).toString('hex') });
    const settle = (change: Partial<PageItem>) => {
      const item = transcripts.loaded(id)?.value[itemId];
      if (item?.kind === 'html' && !this.deps.shuttingDown()) transcripts.replace(id, { ...item, ...change });
    };
    void this.keepPage(id, html).then(settle, (error: unknown) => {
      console.error(`could not keep a page of Session ${id}:`, error);
      settle({ error: "Loom couldn't keep this page." });
    });
  }

  private async keepPage(id: number, html: string): Promise<Pick<PageItem, 'source' | 'page'>> {
    const { attachments, store } = this.deps;
    const session = store.get(id);
    const environment = this.deps.environmentOf(session);
    try {
      const source = await attachments.storePage(id, html);
      const shown = await embedImages(html, imageReader(environment.request, rootsOf(session, environment)));
      return { source, page: shown === html || store.isDeleted(id) ? source : await attachments.storePage(id, shown) };
    } finally {
      if (store.isDeleted(id)) await attachments.remove(id);
    }
  }
}
