import { randomBytes } from 'node:crypto';
import type { Session, TranscriptItem } from '../../shared/api';
import { UserError } from '../../shared/errors';
import { pageDocument } from '../../shared/pages';
import type { Attachments } from './attachments';
import { embedImages, imageReader, inputWithoutHtml, isRenderTool, renderedPage, type RenderedPage } from './pages';
import type { PerSession } from './per-session';
import type { SessionEnvironment } from './sessions';
import type { SessionStore } from './session-store';
import type { ToolEvent, Transcripts } from './transcripts';

type PageItem = Extract<TranscriptItem, { kind: 'html' }>;

export class RenderedPages {
  private readonly renderCalls: Map<number, Map<string, string | undefined>>;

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
  }

  toolReported(id: number, event: ToolEvent): void {
    const pages = this.pagesRendered(id, event);
    const rendering = this.renderCalls.get(id)?.has(event.toolCallId);
    this.deps.transcripts.recordTool(id, rendering && event.input !== undefined ? { ...event, input: inputWithoutHtml(event.input) } : event);
    if (rendering && (event.status === 'completed' || event.status === 'failed')) this.renderCalls.get(id)?.set(event.toolCallId, undefined);
    for (const page of pages) this.showPage(id, page);
  }

  endRun(id: number): void {
    this.renderCalls.delete(id);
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
      const page = renderedPage(calls.get(toolCallId));
      return page ? [page] : [];
    }
    if (status !== 'completed' && status !== 'failed') return [];
    return (scriptCalls ?? []).flatMap((call) => {
      const page = call.status === 'completed' && isRenderTool(call.name) ? renderedPage(call.input) : undefined;
      return page ?? [];
    });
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
      const shown = await embedImages(html, imageReader(environment.request, [session.workingCopy.path, environment.tempDir()]));
      return { source, page: shown === html || store.isDeleted(id) ? source : await attachments.storePage(id, shown) };
    } finally {
      if (store.isDeleted(id)) await attachments.remove(id);
    }
  }
}
