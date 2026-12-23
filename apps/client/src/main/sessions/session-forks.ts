import type { Attachment, ForkPoint, Session, TranscriptItem } from '../../shared/api';
import { UserError } from '../../shared/errors';
import { forkableLength, forkedLength } from '../../shared/fork';
import { PAGE_SOURCE_NAME } from '../../shared/pages';
import type { ConversationFork, ForksConversations } from '../agents/adapter';
import type { AgentImages } from './agent-images';
import type { Attachments } from './attachments';
import { handoverContext, handoverOf } from './fork-handover';
import { isSlashCommand } from './session-inputs';
import type { SessionStore } from './session-store';
import { settledItem, type Transcripts } from './transcripts';

const HANDOVER_FILE = 'earlier-conversation.md';

const COPIED = new Set<TranscriptItem['kind']>(['user', 'agent', 'thinking', 'tool', 'plan', 'compaction', 'question', 'trust', 'approval', 'error', 'interruption', 'model', 'html', 'forked', 'user-command']);

const SAID_OR_DONE = new Set<TranscriptItem['kind']>(['user', 'agent', 'tool']);

type Forked = Extract<TranscriptItem, { kind: 'forked' }>;

export interface ForkSource {
  session: Session;
  history: TranscriptItem[];
}

export interface GivenContext {
  file?: Attachment;
  textWith: (filePath: string | undefined) => string;
}

export interface NativeFork {
  sourceId: number;
  costFrom?: number;
  conversation: ConversationFork;
}

export class SessionForks {
  constructor(
    private readonly deps: {
      store: Pick<SessionStore, 'find'>;
      transcripts: Pick<Transcripts, 'of' | 'load' | 'start' | 'add' | 'replace'>;
      attachments: Pick<Attachments, 'copy' | 'store'>;
      agentImages: Pick<AgentImages, 'read'>;
      forksOf: (session: Session) => ForksConversations | undefined;
      inRun: (session: Session) => boolean;
    },
  ) {}

  async source({ sessionId, itemId }: ForkPoint, projectId: number): Promise<ForkSource> {
    const session = this.deps.store.find(sessionId);
    if (!session) throw new UserError('The Session to fork was deleted.');
    if (session.projectId !== projectId) throw new Error('A fork stays in the Project of the Session it comes from.');
    const items = (await this.deps.transcripts.load(sessionId)).value;
    const item = items[itemId];
    if (item?.kind !== 'user' && item?.kind !== 'agent') throw new Error('Only a message can be forked.');
    const length = forkedLength(item);
    if (length > forkableLength(items, this.deps.inRun(session))) throw new UserError('Wait for the agent to finish this turn before forking it.');
    return { session, history: items.slice(0, length) };
  }

  async copyTo(id: number, { session, history }: ForkSource): Promise<void> {
    const kept = history.filter((item) => COPIED.has(item.kind) && !(item.kind === 'user-command' && !item.ended));
    const copied = await Promise.all(kept.map((item, at) => this.copyItem(session.id, id, item).then((copy) => ({ ...placedAt(copy, kept), id: at }) as TranscriptItem)));
    this.deps.transcripts.start(id, copied);
    this.deps.transcripts.add(id, { kind: 'forked', sessionId: session.id, title: session.title, length: history.length, ...(copied.length ? {} : { handedOver: true as const }) });
  }

  async native(forked: Session): Promise<NativeFork | undefined> {
    const fork = this.pending(forked.id);
    const source = fork && this.deps.store.find(fork.sessionId);
    if (!fork || !source?.agentSessionId || source.agent !== forked.agent) return undefined;
    const said = (await this.deps.transcripts.load(source.id)).value;
    if (this.pending(source.id)) return undefined;
    const conversation = source.agentSessionId;
    switch (this.deps.forksOf(forked)) {
      case 'at-message': {
        const throughMessage = lastMessageId(this.deps.transcripts.of(forked.id).value.slice(0, fork.id));
        return throughMessage === undefined ? undefined : { sourceId: source.id, conversation: { conversation, throughMessage } };
      }
      case 'at-end': {
        if (source.workingCopy.path !== forked.workingCopy.path || this.deps.inRun(source)) return undefined;
        const goneOn = said.slice(fork.length).some((item) => SAID_OR_DONE.has(item.kind));
        return goneOn ? undefined : { sourceId: source.id, costFrom: source.id, conversation: { conversation } };
      }
      default:
        return undefined;
    }
  }

  async contextFor(id: number, text: string): Promise<GivenContext | undefined> {
    const fork = this.pending(id);
    if (!fork || isSlashCommand(text)) return undefined;
    const handover = handoverOf(this.deps.transcripts.of(id).value.slice(0, fork.id));
    if (!handover) return undefined;
    const textWith = (path: string | undefined) => handoverContext(handover, path);
    if (handover.kept === undefined) return { textWith };
    const [file] = await this.deps.attachments.store(id, [{ name: HANDOVER_FILE, mimeType: 'text/markdown', data: new TextEncoder().encode(handover.whole) }]);
    return { textWith, file: file! };
  }

  handedOver(id: number): void {
    const fork = this.pending(id);
    if (fork) this.deps.transcripts.replace(id, { ...fork, handedOver: true });
  }

  private pending(id: number): Forked | undefined {
    const fork = this.deps.transcripts.of(id).value.findLast((item): item is Forked => item.kind === 'forked');
    return fork?.handedOver ? undefined : fork;
  }

  private async copyItem(from: number, to: number, item: TranscriptItem): Promise<TranscriptItem> {
    const { attachments } = this.deps;
    const settled = settledItem(item);
    switch (settled.kind) {
      case 'user':
        await Promise.all((settled.attachments ?? []).map((file) => attachments.copy(from, to, file)));
        return settled;
      case 'agent': {
        if (!settled.attachments) return settled;
        const images = settled.attachments.map(async (image, index) => {
          const data = await this.deps.agentImages.read(from, settled.id, index).catch(() => undefined);
          if (!data) return image;
          const [stored] = await attachments.store(to, [{ name: image.name, mimeType: image.mimeType, data }]);
          return { ...image, ...stored!, kept: true as const };
        });
        return { ...settled, attachments: await Promise.all(images) };
      }
      case 'tool':
        await Promise.all((settled.images ?? []).map((image) => attachments.copy(from, to, image)));
        return settled;
      case 'html':
        await Promise.all([settled.source, settled.page].flatMap((hash) => (hash ? [attachments.copy(from, to, { name: PAGE_SOURCE_NAME, hash })] : [])));
        return settled;
      case 'forked':
        return { ...settled, handedOver: true };
      default:
        return settled;
    }
  }
}

function placedAt(item: TranscriptItem, kept: readonly TranscriptItem[]): TranscriptItem {
  if (item.kind === 'user' && item.userCommands) return { ...item, userCommands: item.userCommands.map((itemId) => kept.findIndex((other) => other.id === itemId)) };
  if (item.kind === 'user-command' && item.ended) {
    const sent = kept.some((other) => other.kind === 'user' && other.userCommands?.includes(item.id));
    return { ...item, ended: { ...item.ended, delivery: sent ? 'sent' : 'excluded' } };
  }
  if (item.kind !== 'agent' || !item.endedRun) return item;
  const { at, lastItem } = item.endedRun;
  return { ...item, endedRun: { at, lastItem: kept.findLastIndex((other) => other.id <= lastItem) } };
}

function lastMessageId(history: readonly TranscriptItem[]): string | undefined {
  const last = history.findLast((item) => SAID_OR_DONE.has(item.kind));
  return last?.kind === 'agent' ? last.messageId : undefined;
}
