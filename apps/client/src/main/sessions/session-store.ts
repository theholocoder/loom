import type { Transaction } from 'kysely';
import { withoutUndefined } from '../../shared/objects';
import type { ForgeLink, Session } from '../../shared/api';
import type { LoomDatabase } from '../storage/database';
import type { Schema, SessionsTable } from '../storage/schema';
import type { PerSession } from './per-session';

export type Write = (trx: Transaction<Schema>) => Promise<unknown>;

export class SessionStore {
  private readonly sessions: Map<number, Session>;
  private readonly deleted = new Set<number>();
  private pending: Write[] = [];
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private readonly db: LoomDatabase,
    perSession: PerSession,
    private readonly onChange: (sessions: Session[]) => void,
  ) {
    this.sessions = perSession.map<Session>();
  }

  get(id: number): Session {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`unknown Session ${id}`);
    return session;
  }

  find(id: number): Session | undefined {
    return this.sessions.get(id);
  }

  has(id: number): boolean {
    return this.sessions.has(id);
  }

  values(): IterableIterator<Session> {
    return this.sessions.values();
  }

  list(): Session[] {
    return [...this.sessions.values()].sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
  }

  put(id: number, session: Session): void {
    this.sessions.set(id, session);
  }

  drop(id: number): void {
    this.sessions.delete(id);
  }

  update(id: number, change: Partial<Session>): void {
    if (this.deleted.has(id)) return;
    this.sessions.set(id, withoutUndefined({ ...this.get(id), ...change }));
    this.publish();
  }

  save(id: number, change: Partial<Omit<SessionsTable, 'id'>>): void {
    this.write((trx) => trx.updateTable('sessions').set(change).where('id', '=', id).execute());
  }

  write(write: Write): void {
    this.pending.push(write);
    if (this.pending.length === 1) queueMicrotask(() => this.commit());
  }

  async flush(): Promise<void> {
    this.commit();
    await this.saving;
  }

  publish(): void {
    this.onChange(this.list());
  }

  isDeleted(id: number): boolean {
    return this.deleted.has(id);
  }

  delete(id: number): Promise<void> {
    this.deleted.add(id);
    this.write((trx) => trx.deleteFrom('sessions').where('id', '=', id).execute());
    this.publish();
    return this.flush();
  }

  private commit(): void {
    const writes = this.pending;
    if (!writes.length) return;
    this.pending = [];
    this.saving = this.saving
      .then(() =>
        this.db.transaction().execute(async (trx) => {
          for (const write of writes) await write(trx);
        }),
      )
      .catch((error: unknown) => console.error('could not save Sessions:', error));
  }
}

export function fromRow(row: Omit<SessionsTable, 'id'> & { id: number }): Session {
  return withoutUndefined({
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    workingCopy: { kind: row.working_copy_kind, path: row.working_copy_path },
    agent: row.agent,
    agentSessionId: row.agent_session_id ?? undefined,
    branch: row.branch ?? undefined,
    issue: linkOf(row.issue_number, row.issue_url),
    mergeRequest: linkOf(row.merge_request_number, row.merge_request_url),
    mergeRequestState: row.merge_request_number === null ? undefined : (row.merge_request_state ?? undefined),
    model: row.model ?? undefined,
    effort: row.effort ?? undefined,
    primaryAgent: row.primary_agent ?? undefined,
    context: row.context_used === null || row.context_size === null ? undefined : { used: row.context_used, size: row.context_size },
    status: row.status,
    waitingReason: row.waiting_reason ?? undefined,
    error: row.error ?? undefined,
    unread: row.unread !== 0,
    snoozedUntil: row.snoozed_until ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    autoPrompt: row.auto_prompt !== 0 || undefined,
    babysitOff: row.babysit_off !== 0 || undefined,
    fullAccess: row.approval_mode === 'full' || undefined,
    lead: row.kind === 'lead' || undefined,
    leadId: row.lead_id ?? undefined,
  });
}

function linkOf(number: number | null, url: string | null): ForgeLink | undefined {
  return number === null || url === null ? undefined : { number, url };
}
