import { withoutUndefined } from '../../shared/objects';
import { UserError } from '../../shared/errors';
import { hasNothingToSend, type Attachment, type QueuedMessage } from '../../shared/api';
import type { Clock } from '../clock';
import type { LoomDatabase } from '../storage/database';
import { sentByParent, type Message } from './session-inputs';
import type { SessionStore } from './session-store';

export class MessageQueue {
  private nextQueuedId = 1;

  constructor(
    private readonly deps: {
      db: LoomDatabase;
      clock: Clock;
      store: Pick<SessionStore, 'get' | 'find' | 'put' | 'update' | 'write'>;
    },
  ) {}

  async load(): Promise<void> {
    const { db, store } = this.deps;
    const queued = await db.selectFrom('queued_messages').selectAll().orderBy('id').execute();
    for (const { id, session_id, text, attachments, user_commands, by_parent } of queued) {
      const session = store.find(session_id);
      const message: QueuedMessage = withoutUndefined({ id, text, attachments: attachments ? (JSON.parse(attachments) as Attachment[]) : undefined, userCommands: user_commands ? (JSON.parse(user_commands) as number[]) : undefined, byParent: sentByParent(by_parent === 1) });
      if (session) store.put(session_id, { ...session, queue: [...(session.queue ?? []), message] });
      this.nextQueuedId = Math.max(this.nextQueuedId, id + 1);
    }
  }

  queued(id: number, queuedId: number): QueuedMessage {
    const message = this.deps.store.get(id).queue?.find((m) => m.id === queuedId);
    if (!message) throw new UserError('There is no such queued message.');
    return message;
  }

  enqueue(id: number, { text, attachments, userCommands, byParent }: Message): QueuedMessage {
    const message: QueuedMessage = withoutUndefined({ id: this.nextQueuedId++, text, attachments, userCommands, byParent });
    this.put(id, message);
    return message;
  }

  put(id: number, message: QueuedMessage): void {
    const { store } = this.deps;
    store.update(id, { queue: [...(store.get(id).queue ?? []), message].sort((a, b) => a.id - b.id) });
    const { text, attachments, userCommands, byParent } = message;
    const row = { id: message.id, session_id: id, text, attachments: attachments ? JSON.stringify(attachments) : null, user_commands: userCommands ? JSON.stringify(userCommands) : null, by_parent: byParent ? 1 : 0, created_at: this.deps.clock.now() };
    store.write((trx) => trx.insertInto('queued_messages').values(row).execute());
  }

  dequeue(id: number, queuedId?: number): QueuedMessage | undefined {
    const { store } = this.deps;
    const queue = store.get(id).queue ?? [];
    const message = queuedId === undefined ? queue[0] : queue.find((m) => m.id === queuedId);
    if (!message) return undefined;
    const rest = queue.filter((m) => m !== message);
    store.update(id, { queue: rest.length ? rest : undefined });
    store.write((trx) => trx.deleteFrom('queued_messages').where('id', '=', message.id).execute());
    return message;
  }

  remove(id: number, queuedId: number): QueuedMessage {
    const message = this.queued(id, queuedId);
    this.dequeue(id, queuedId);
    return message;
  }

  dropUserCommands(id: number, queuedId: number): void {
    const { store } = this.deps;
    store.update(id, { queue: store.get(id).queue!.map((m) => (m.id === queuedId ? withoutUndefined({ ...m, userCommands: undefined }) : m)) });
    store.write((trx) => trx.updateTable('queued_messages').set({ user_commands: null }).where('id', '=', queuedId).execute());
  }

  edit(id: number, queuedId: number, typed: string): void {
    const { store } = this.deps;
    const text = typed.trim();
    const message = this.queued(id, queuedId);
    if (hasNothingToSend({ ...message, text })) throw new UserError('A queued message needs something to send: remove it instead.');
    const edited = { ...message, text };
    store.update(id, { queue: store.get(id).queue!.map((m) => (m === message ? edited : m)) });
    store.write((trx) => trx.updateTable('queued_messages').set({ text }).where('id', '=', queuedId).execute());
  }
}
