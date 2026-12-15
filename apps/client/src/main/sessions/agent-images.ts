// Images the agent shows in its answer (ADR 0022): attached with Loom's
// attach_file tool, written as Markdown images in its text, or sent as ACP
// image blocks. Each is filed by its hash in the Session's folder in the
// Environment, as the user's Attachments are, and read from there each time
// it shows; only one sent as data is kept by the Client.
import type { AgentAttachment, Session, TranscriptItem } from '../../shared/api';
import { UserError } from '../../shared/errors';
import { localImagePath } from '../../shared/image-paths';
import type { AgentImage } from '../agents/adapter';
import { BridgeRequestError } from '../environments/bridge-connection';
import type { LeadAnswer } from '../environments/bridge-connection';
import type { Attachments } from './attachments';
import type { LocalImage } from './pages';
import type { PerSession } from './per-session';
import type { SessionEnvironment } from './sessions';
import type { SessionStore } from './session-store';
import type { Transcripts } from './transcripts';

const IMAGE_TIMEOUT_MS = 30_000;
const MAX_CAPTION = 200;
const MAX_SENT_IMAGE_BYTES = 10 * 1024 * 1024;
const EXTENSIONS: Record<string, string> = { 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' };

type Agent = Extract<TranscriptItem, { kind: 'agent' }>;
type Filed = Pick<AgentAttachment, 'name' | 'mimeType' | 'size' | 'hash'>;

export class AgentImages {
  /** The images the agent attached in its run going, for the answer it ends on. */
  private readonly attached: Map<number, Array<Promise<AgentAttachment | undefined>>>;
  /** How many images the agent sent as data in its run going, to name the next. */
  private readonly sentAsData: Map<number, number>;

  constructor(
    private readonly deps: {
      perSession: PerSession;
      store: Pick<SessionStore, 'get' | 'isDeleted' | 'values'>;
      transcripts: Pick<Transcripts, 'of' | 'loaded' | 'load' | 'add' | 'replace'>;
      attachments: Attachments;
      environmentOf: (session: Pick<Session, 'projectId'>) => SessionEnvironment;
      shuttingDown: () => boolean;
    },
  ) {
    this.attached = deps.perSession.map();
    this.sentAsData = deps.perSession.map();
  }

  /** Answers the agent's call of attach_file: files the image, or says why not. */
  async attach(session: Session, args: Record<string, unknown>): Promise<LeadAnswer> {
    const path = typeof args.path === 'string' ? args.path.trim() : '';
    if (!path) return { text: "Give the image's path.", isError: true };
    const caption = typeof args.caption === 'string' ? args.caption.trim().slice(0, MAX_CAPTION) : '';
    try {
      const filed = await this.file(session, path);
      this.attachToAnswer(session.id, Promise.resolve({ ...filed, path, ...(caption && { caption }) }));
      return { text: `Loom shows ${filed.name} to the user with your answer.`, isError: false };
    } catch (error) {
      return { text: `Loom can't show ${path}: ${refusal(path, error, session)}.`, isError: true };
    }
  }

  /** An image the agent sent in its message, as data or as a link to its file. */
  received(id: number, image: AgentImage): void {
    const session = this.deps.store.get(id);
    const nth = 'data' in image ? (this.sentAsData.get(id) ?? 0) + 1 : 0;
    if (nth) this.sentAsData.set(id, nth);
    const shown = 'data' in image ? this.keep(id, image, nth) : this.file(session, image.path).then((filed): AgentAttachment => ({ ...filed, path: image.path }));
    this.attachToAnswer(
      id,
      shown.catch((error: unknown) => {
        console.error(`could not show an image of Session ${id}:`, error);
        return undefined;
      }),
    );
  }

  /**
   * At the end of a run, files the Markdown images in its messages, each
   * listed with its own, and lists those it attached with its last.
   */
  endRun(id: number): void {
    const attached = this.attached.get(id) ?? [];
    this.attached.delete(id);
    this.sentAsData.delete(id);
    const items = this.deps.transcripts.of(id).value;
    const said = items.slice(items.findLastIndex((i) => i.kind === 'user') + 1).filter((i): i is Agent => i.kind === 'agent');
    const inline = said.flatMap((item) => {
      const images = markdownImages(item.text);
      return images.length ? [{ itemId: item.id, images }] : [];
    });
    if (!attached.length && !inline.length) return;
    let answer = said.at(-1)?.id;
    if (answer === undefined) {
      answer = items.length;
      this.deps.transcripts.add(id, { kind: 'agent', text: '', streaming: false });
    }
    const session = this.deps.store.get(id);
    void (async () => {
      for (const { itemId, images } of inline) {
        const filed = await Promise.all(
          images.map(({ path, caption }) =>
            this.file(session, path).then(
              (image): AgentAttachment => ({ ...image, path, ...(caption && { caption }), inline: true }),
              () => undefined,
            ),
          ),
        );
        this.list(id, itemId, filed);
      }
      this.list(id, answer, await Promise.all(attached));
    })().catch((error: unknown) => console.error(`could not show the images of Session ${id}:`, error));
  }

  /** An image of an answer, from its copy; throws saying so when the copy is gone. */
  async read(id: number, itemId: number, index: number): Promise<Uint8Array> {
    const session = this.deps.store.get(id);
    const item = (await this.deps.transcripts.load(id)).value.find((i) => i.id === itemId);
    const image = item?.kind === 'agent' ? item.attachments?.[index] : undefined;
    if (!image) throw new UserError('Loom has no image here.');
    if (image.kept) return this.deps.attachments.read(id, image);
    const environment = this.deps.environmentOf(session);
    const folder = folderOf(environment, id);
    try {
      const { data } = await environment.request<LocalImage>('files.readImage', IMAGE_TIMEOUT_MS, { path: `${folder}/${image.hash}/${image.name}`, roots: [folder] });
      return Buffer.from(data, 'base64');
    } catch (error) {
      if (error instanceof BridgeRequestError) throw new UserError(`Loom no longer has "${image.name}".`, { cause: error });
      throw error;
    }
  }

  private attachToAnswer(id: number, image: Promise<AgentAttachment | undefined>): void {
    this.attached.set(id, [...(this.attached.get(id) ?? []), image]);
  }

  private async file(session: Session, path: string): Promise<Filed> {
    const environment = this.deps.environmentOf(session);
    return environment.request<Filed>('files.keepImage', IMAGE_TIMEOUT_MS, { path, roots: this.roots(session, environment), folder: folderOf(environment, session.id) });
  }

  private async keep(id: number, { mimeType, data }: { mimeType: string; data: string }, nth: number): Promise<AgentAttachment> {
    const bytes = Buffer.from(data, 'base64');
    if (bytes.byteLength > MAX_SENT_IMAGE_BYTES) throw new Error(`an image of ${bytes.byteLength} bytes`);
    const extension = EXTENSIONS[mimeType] ?? mimeType.replace(/^image\//, '').replace(/[^a-z0-9]/g, '');
    const [kept] = await this.deps.attachments.store(id, [{ name: `image-${nth}.${extension}`, mimeType, data: bytes }]);
    return { ...kept!, kept: true };
  }

  /** The working copy and the temp directory, and a Lead's Sessions' working copies. */
  private roots(session: Session, environment: SessionEnvironment): string[] {
    const own = [session.workingCopy.path, environment.tempDir()];
    if (!session.lead) return own;
    return [...own, ...[...this.deps.store.values()].filter((s) => s.leadId === session.id).map((s) => s.workingCopy.path)];
  }

  private list(id: number, itemId: number, images: Array<AgentAttachment | undefined>): void {
    const shown = images.filter((image) => image !== undefined);
    if (!shown.length || this.deps.shuttingDown() || this.deps.store.isDeleted(id)) return;
    const item = this.deps.transcripts.loaded(id)?.value.find((i) => i.id === itemId);
    if (item?.kind === 'agent') this.deps.transcripts.replace(id, { ...item, attachments: [...(item.attachments ?? []), ...shown] });
  }
}

function folderOf(environment: SessionEnvironment, id: number): string {
  return `${environment.attachmentsDir()}/${id}`;
}

function refusal(path: string, error: unknown, session: Session): string {
  if (!(error instanceof BridgeRequestError)) return (error as Error).message;
  if (error.code === 'outside') return `${path} is outside the folders Loom shows images from: the working copy and the temp directory${session.lead ? ", and your Sessions' working copies" : ''}`;
  if (error.code === 'read_failed') return `${path} can't be read (${error.message})`;
  return error.message;
}

/**
 * The local images a message's Markdown shows, once each, in order: not those
 * in code, nor web images.
 */
export function markdownImages(text: string): Array<{ path: string; caption?: string }> {
  const found = new Map<string, string | undefined>();
  for (const line of linesOutsideCode(text)) {
    const prose = line.replace(/(`+)[^`]*?\1/g, '');
    for (const [, alt, destination] of prose.matchAll(/!\[([^\]]*)\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g)) {
      const path = localImagePath(destination!.startsWith('<') ? destination!.slice(1, -1) : destination!);
      if (path && !found.has(path)) found.set(path, alt!.trim() || undefined);
    }
  }
  return [...found].map(([path, caption]) => ({ path, ...(caption && { caption }) }));
}

function linesOutsideCode(text: string): string[] {
  const lines: string[] = [];
  let fence: string | undefined;
  for (const line of text.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && !line.slice(line.indexOf(marker) + marker.length).trim()) fence = undefined;
    } else if (marker) {
      fence = marker;
    } else {
      lines.push(line);
    }
  }
  return lines;
}
