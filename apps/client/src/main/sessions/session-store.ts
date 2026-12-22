import type { Transaction } from 'kysely';
import { withoutUndefined } from '../../shared/objects';
import type { ForgeLink, Session } from '../../shared/api';
import type { LoomDatabase } from '../storage/database';
import type { Schema, SessionsTable } from '../storage/schema';
import type { PerSession } from './per-session';

export type Write = (trx: Transaction<Schema>) => Promise<unknown>;

type Row = Omit<SessionsTable, 'id'>;

export type NewSession = Omit<Session, 'id'>;

export type RowOnly = Pick<Row, 'woke_at' | 'merge_request_branch' | 'merge_request_by_hand' | 'reported_cost' | 'wait_carried_ms' | 'archived_at' | 'stuck_count' | 'auto_prompts_in_a_row' | 'held_notifications' | 'notified_turns_in_a_row'>;

const NEW_ROW_ONLY: RowOnly = {
  woke_at: null,
  merge_request_branch: null,
  merge_request_by_hand: 0,
  reported_cost: 0,
  wait_carried_ms: 0,
  archived_at: null,
  stuck_count: 0,
  auto_prompts_in_a_row: 0,
  held_notifications: null,
  notified_turns_in_a_row: 0,
};

const LIVE = 'live';

const COLUMNS = {
  projectId: (projectId) => ({ project_id: projectId }),
  title: (title) => ({ title }),
  workingCopy: ({ kind, path }) => ({ working_copy_kind: kind, working_copy_path: path }),
  agent: (agent) => ({ agent }),
  agentSessionId: (agentSessionId) => ({ agent_session_id: agentSessionId ?? null }),
  branch: (branch) => ({ branch: branch ?? null }),
  issue: (issue) => ({ issue_number: issue?.number ?? null, issue_url: issue?.url ?? null }),
  mergeRequest: (mergeRequest) => ({ merge_request_number: mergeRequest?.number ?? null, merge_request_url: mergeRequest?.url ?? null }),
  mergeRequestState: (state) => ({ merge_request_state: state ?? null }),
  babysit: LIVE,
  babysitOff: (off) => ({ babysit_off: off ? 1 : 0 }),
  autoPrompt: (on) => ({ auto_prompt: on ? 1 : 0 }),
  autoMerge: (on) => ({ auto_merge: on ? 1 : 0 }),
  fullAccess: (full) => ({ approval_mode: full ? 'full' : 'supervised' }),
  parentId: (parentId) => ({ parent_id: parentId ?? null }),
  treeId: (treeId) => ({ tree_id: treeId ?? null }),
  scheduleId: (scheduleId) => ({ schedule_id: scheduleId ?? null }),
  status: (status) => ({ status }),
  setup: LIVE,
  worktreeMissing: LIVE,
  archiving: LIVE,
  diffStat: (stat) => ({ diff_files: stat?.files ?? null, diff_added: stat?.added ?? null, diff_removed: stat?.removed ?? null }),
  queue: LIVE,
  canSteer: LIVE,
  canStopSubagents: LIVE,
  runningSubagents: LIVE,
  backgroundCommands: LIVE,
  backgroundOnly: LIVE,
  runningUserCommands: LIVE,
  model: (model) => ({ model: model ?? null }),
  effort: (effort) => ({ effort: effort ?? null }),
  primaryAgent: (primaryAgent) => ({ primary_agent: primaryAgent ?? null }),
  primaryAgentFixed: LIVE,
  agentConfig: LIVE,
  context: (context) => ({ context_used: context?.used ?? null, context_size: context?.size ?? null }),
  usage: LIVE,
  waitingReason: (reason) => ({ waiting_reason: reason ?? null }),
  asks: LIVE,
  error: (error) => ({ error: error ?? null }),
  unread: (unread) => ({ unread: unread ? 1 : 0 }),
  pinned: (pinned) => ({ pinned: pinned ? 1 : 0 }),
  snoozedUntil: (until) => ({ snoozed_until: until ?? null }),
  continuesAt: (at) => ({ continues_at: at ?? null }),
  createdAt: (createdAt) => ({ created_at: createdAt }),
  updatedAt: (updatedAt) => ({ updated_at: updatedAt }),
} satisfies { [K in keyof NewSession]-?: ((value: Session[K]) => Partial<Row>) | typeof LIVE };

export type StoredField = { [K in keyof typeof COLUMNS]: (typeof COLUMNS)[K] extends typeof LIVE ? never : K }[keyof typeof COLUMNS];

const FIELDS = Object.keys(COLUMNS) as Array<keyof NewSession>;

function columnsOf(change: Partial<NewSession>, fields = Object.keys(change) as Array<keyof NewSession>): Partial<Row> {
  const columns: Partial<Row> = {};
  for (const field of fields) {
    const column = COLUMNS[field] as ((value: unknown) => Partial<Row>) | typeof LIVE | undefined;
    if (column && column !== LIVE) Object.assign(columns, column(change[field]));
  }
  return columns;
}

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

  async insert(session: NewSession): Promise<Session> {
    const row = { ...(columnsOf(session, FIELDS) as Row), ...NEW_ROW_ONLY };
    const { id } = await this.db.insertInto('sessions').values(row).returning('id').executeTakeFirstOrThrow();
    return fromRow({ id, ...row });
  }

  update(id: number, change: Partial<NewSession>): void {
    if (this.deleted.has(id)) return;
    this.sessions.set(id, withoutUndefined({ ...this.get(id), ...change }));
    const columns = columnsOf(change);
    if (Object.keys(columns).length > 0) this.saveColumns(id, columns);
    this.publish();
  }

  saveRowOnly(id: number, change: Partial<RowOnly>): void {
    this.saveColumns(id, change);
  }

  private saveColumns(id: number, columns: Partial<Row>): void {
    this.write((trx) => trx.updateTable('sessions').set(columns).where('id', '=', id).execute());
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

export function fromRow(row: Row & { id: number }): Session {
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
    diffStat: row.diff_files === null || row.diff_added === null || row.diff_removed === null ? undefined : { files: row.diff_files, added: row.diff_added, removed: row.diff_removed },
    status: row.status,
    waitingReason: row.waiting_reason ?? undefined,
    error: row.error ?? undefined,
    unread: row.unread !== 0,
    pinned: row.pinned !== 0 || undefined,
    snoozedUntil: row.snoozed_until ?? undefined,
    continuesAt: row.continues_at ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    autoPrompt: row.auto_prompt !== 0 || undefined,
    autoMerge: row.auto_merge !== 0 || undefined,
    babysitOff: row.babysit_off !== 0 || undefined,
    fullAccess: row.approval_mode === 'full' || undefined,
    parentId: row.parent_id ?? undefined,
    treeId: row.tree_id ?? undefined,
    scheduleId: row.schedule_id ?? undefined,
  });
}

function linkOf(number: number | null, url: string | null): ForgeLink | undefined {
  return number === null || url === null ? undefined : { number, url };
}
