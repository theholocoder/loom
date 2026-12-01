// The Usage service: writes usage buckets and the stretches of Session time
// the dashboard measures, and computes the dashboard from them and the
// Sessions' facts. Usage is kept indefinitely; nothing here deletes any.
import type { Kysely, Transaction } from 'kysely';
import { TOP_SESSIONS, totalTokens, USAGE_RANGES, type MergeRequestState, type SessionOutcome, type SessionStatus, type TokenCounts, type TopSession, type UsageDashboard, type UsagePlace, type UsageRange } from '../../shared/api';
import { baseName, slashed } from '../../shared/paths';
import { PROJECT_COLOR_NAMES, projectColorOf, type ProjectColor } from '../../shared/projects';
import type { Schema, SessionSpansTable } from '../storage/schema';

/** One turn's usage, as the Session service records it. */
export interface TurnUsage {
  sessionId: number;
  projectId: number;
  projectName: string;
  /** The model Loom ran the turn with. */
  model: string;
  /** Its name, as the agent gives it, when known. */
  modelName?: string;
  /** Clock time the turn ended: its day is the one it is filed under. */
  endedAt: number;
  tokens: TokenCounts;
  /** What the turn cost, in USD, as reported; null when it isn't known. */
  cost: number | null;
}

/**
 * Adds a turn's usage to its Session × day × model bucket: the Session's own
 * (`usage_buckets`), or its Session highlights' checks' (`highlight_usage`).
 */
export async function recordTurn(trx: Transaction<Schema>, turn: TurnUsage, table: 'usage_buckets' | 'highlight_usage' = 'usage_buckets'): Promise<void> {
  const { tokens, cost } = turn;
  // Both tables have the same columns; the builder is typed for one of them.
  await (trx as unknown as Transaction<Pick<Schema, 'usage_buckets'>>)
    .insertInto(table as 'usage_buckets')
    .values({
      session_id: turn.sessionId,
      day: dayOf(turn.endedAt),
      model: turn.model,
      model_name: turn.modelName ?? null,
      project_id: turn.projectId,
      project_name: turn.projectName,
      input_tokens: tokens.input,
      output_tokens: tokens.output,
      cache_read_tokens: tokens.cacheRead,
      cache_write_tokens: tokens.cacheWrite,
      reasoning_tokens: tokens.reasoning,
      cost,
    })
    .onConflict((oc) =>
      oc.columns(['session_id', 'day', 'model']).doUpdateSet((eb) => {
        const column = (name: 'input_tokens' | 'output_tokens' | 'cache_read_tokens' | 'cache_write_tokens' | 'reasoning_tokens') => eb(`${table as 'usage_buckets'}.${name}`, '+', eb.ref(`excluded.${name}`));
        return {
          project_name: eb.ref('excluded.project_name'),
          model_name: eb.fn.coalesce('excluded.model_name', `${table as 'usage_buckets'}.model_name`),
          input_tokens: column('input_tokens'),
          output_tokens: column('output_tokens'),
          cache_read_tokens: column('cache_read_tokens'),
          cache_write_tokens: column('cache_write_tokens'),
          reasoning_tokens: column('reasoning_tokens'),
          cost: eb(`${table as 'usage_buckets'}.cost`, '+', eb.ref('excluded.cost')),
        };
      }),
    )
    .execute();
}

/** Records a stretch of a Session's time: a run, or a wait for the user. */
export async function recordSpan(trx: Transaction<Schema>, span: SessionSpansTable): Promise<void> {
  if (span.ended_at <= span.started_at) return;
  await trx.insertInto('session_spans').values(span).execute();
}

/** What became of a Session, from its facts. */
export function outcomeOf({ status, mergeRequestState }: { status: SessionStatus; mergeRequestState: MergeRequestState | null }): SessionOutcome {
  if (mergeRequestState === 'merged' || mergeRequestState === 'closed') return mergeRequestState;
  if (status === 'archived' && mergeRequestState === null) return 'archived';
  return 'open';
}

/** The usage dashboard over the last `days` days up to `now`, today included. */
export async function dashboard(db: Kysely<Schema>, days: UsageRange, now: number, knownModelName: (model: string) => string | undefined): Promise<UsageDashboard> {
  if (!USAGE_RANGES.includes(days)) throw new Error(`The dashboard covers ${USAGE_RANGES.join(', ')} days, not ${String(days)}.`);
  const first = new Date(now);
  first.setHours(0, 0, 0, 0);
  first.setDate(first.getDate() - (days - 1));
  const since = first.getTime();
  const dayList = Array.from({ length: days }, (_, i) => {
    const day = new Date(first);
    day.setDate(first.getDate() + i);
    return dayOf(day.getTime());
  });
  const from = dayList[0]!;
  const to = dayList.at(-1)!;

  const [sessionBuckets, highlightBuckets, outsideBuckets, sessions, spans, projectRows, checkouts, outsideRuns, outsideStarted] = await Promise.all([
    db.selectFrom('usage_buckets').selectAll().where('day', '>=', from).where('day', '<=', to).execute(),
    db.selectFrom('highlight_usage').selectAll().where('day', '>=', from).where('day', '<=', to).execute(),
    db.selectFrom('outside_usage').selectAll().where('day', '>=', from).where('day', '<=', to).execute(),
    db.selectFrom('sessions').selectAll().execute(),
    db.selectFrom('session_spans').selectAll().where('ended_at', '>=', since).where('ended_at', '<=', now).execute(),
    db.selectFrom('projects').select(['id', 'name', 'color', 'removed_at']).execute(),
    db.selectFrom('checkouts').select(['project_id', 'environment_id', 'path']).execute(),
    db
      .selectFrom('outside_runs')
      .innerJoin('agent_conversations', (join) =>
        join.onRef('agent_conversations.agent', '=', 'outside_runs.agent').onRef('agent_conversations.environment_id', '=', 'outside_runs.environment_id').onRef('agent_conversations.id', '=', 'outside_runs.conversation_id'),
      )
      .where('agent_conversations.owner', '=', 'outside')
      .where('outside_runs.ended_at', '>=', since)
      .where('outside_runs.ended_at', '<=', now)
      .select(['outside_runs.started_at', 'outside_runs.ended_at'])
      .execute(),
    db
      .selectFrom('agent_conversations')
      .where('owner', '=', 'outside')
      .where('started_at', '>=', since)
      .where('started_at', '<=', now)
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .executeTakeFirstOrThrow(),
  ]);
  // Every Project by id, removed ones too: removing a Project keeps its row.
  const projectsById = new Map(projectRows.map((r) => [r.id, r]));
  const removedFlag = (projectId: number) => (projectsById.get(projectId)?.removed_at != null ? (true as const) : undefined);
  /** A Project's name: its own, renamed or not, or else as its usage last recorded it. */
  const projectName = (projectId: number) => projectsById.get(projectId)?.name ?? projectNames.get(projectId)!.name;
  /** A Project's colour; one with no row takes the first. */
  const projectColor = (projectId: number) => projectColorOf(projectsById.get(projectId)?.color);

  const mix: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
  let reportedCost = 0;
  let unknownCostTokens = 0;
  const perDay = new Map(dayList.map((day) => [day, { day, tokens: 0, byPlace: {} as Record<string, number> }]));
  const perPlace = new Map<string, number>();
  /** Each Project's name, as of the latest day its usage was recorded. */
  const projectNames = new Map<number, { name: string; day: string }>();
  const perModel = new Map<string, number>();
  /** Each model's name, as of the latest day the agent gave it. */
  const modelNames = new Map<string, { name: string; day: string }>();
  const perSession = new Map<number, { tokens: number; projectId: number; byModel: Map<string, number> }>();
  const count = (b: { day: string; model: string; cost: number | null } & TokenColumns, place: string) => {
    const tokens = b.input_tokens + b.output_tokens + b.cache_read_tokens + b.cache_write_tokens + b.reasoning_tokens;
    mix.input += b.input_tokens;
    mix.output += b.output_tokens;
    mix.cacheRead += b.cache_read_tokens;
    mix.cacheWrite += b.cache_write_tokens;
    mix.reasoning += b.reasoning_tokens;
    if (b.cost === null) unknownCostTokens += tokens;
    else reportedCost += b.cost;
    const day = perDay.get(b.day)!;
    day.tokens += tokens;
    day.byPlace[place] = (day.byPlace[place] ?? 0) + tokens;
    add(perPlace, place, tokens);
    add(perModel, b.model, tokens);
    return tokens;
  };
  // Session highlights' checks count as usage like any other, but are no Session's own: left out of the top Sessions.
  const buckets = [...sessionBuckets.map((b) => ({ ...b, own: true })), ...highlightBuckets.map((b) => ({ ...b, own: false }))];
  for (const b of buckets) {
    const tokens = count(b, projectKey(b.project_id));
    const named = projectNames.get(b.project_id);
    if (!named || named.day < b.day) projectNames.set(b.project_id, { name: b.project_name, day: b.day });
    const modelNamed = modelNames.get(b.model);
    if (b.model_name !== null && (!modelNamed || modelNamed.day < b.day)) modelNames.set(b.model, { name: b.model_name, day: b.day });
    if (!b.own) continue;
    let s = perSession.get(b.session_id);
    if (!s) perSession.set(b.session_id, (s = { tokens: 0, projectId: b.project_id, byModel: new Map() }));
    s.tokens += tokens;
    add(s.byModel, b.model, tokens);
  }

  const runs = spans.filter((s) => s.kind === 'run');
  const waits = spans.filter((s) => s.kind === 'wait');
  const workingMs = new Map<number, number>();
  for (const run of runs) add(workingMs, run.session_id, run.ended_at - run.started_at);

  const byId = new Map(sessions.map((s) => [s.id, s]));
  const outcomeOfRow = (row: (typeof sessions)[number]) => outcomeOf({ status: row.status, mergeRequestState: row.merge_request_state });
  const started = sessions.filter((s) => s.created_at >= since && s.created_at <= now);
  const outcomes = { merged: 0, closed: 0, archived: 0, open: 0, stuck: 0 };
  for (const s of started) {
    outcomes[outcomeOfRow(s)]++;
    if (s.stuck_count > 0) outcomes.stuck++;
  }

  const topSessions: TopSession[] = [...perSession.entries()]
    .sort(([a, x], [b, y]) => y.tokens - x.tokens || a - b)
    .slice(0, TOP_SESSIONS)
    .map(([sessionId, usage]) => {
      const row = byId.get(sessionId);
      const model = byTokens(usage.byModel)[0]!.key;
      return withoutUndefined({
        sessionId,
        // Only a deleted Session has no row: its usage still counts.
        title: row?.title ?? 'Deleted Session',
        projectId: usage.projectId,
        project: projectName(usage.projectId),
        projectRemoved: removedFlag(usage.projectId),
        issue: row ? linkOf(row.issue_number, row.issue_url) : undefined,
        mergeRequest: row ? linkOf(row.merge_request_number, row.merge_request_url) : undefined,
        model,
        modelName: modelNames.get(model)?.name,
        tokens: usage.tokens,
        workingMs: workingMs.get(sessionId) ?? 0,
        outcome: row ? outcomeOfRow(row) : 'archived',
      });
    });

  const projectOf = projectFinder([
    ...checkouts.map((c) => ({ projectId: c.project_id, environmentId: c.environment_id, path: c.path })),
    ...sessions.flatMap((s) => {
      const checkout = checkouts.find((c) => c.project_id === s.project_id);
      return checkout ? [{ projectId: s.project_id, environmentId: checkout.environment_id, path: s.working_copy_path }] : [];
    }),
  ]);
  const outside = outsideBuckets.map((b) => ({ ...b, projectId: projectOf(b.environment_id, b.directory) }));
  const perFolder = new Map<string, number>();
  for (const b of outside) if (b.projectId === undefined && b.directory) add(perFolder, folderKey(b.environment_id, b.directory), totalTokens(tokensOf(b)));
  const folders = new Set(byTokens(perFolder).filter(({ tokens }) => tokens > 0).slice(0, MAX_FOLDERS).map(({ key }) => key));
  const folderPaths = new Map<string, string>();
  for (const b of outside) {
    const folder = folderKey(b.environment_id, b.directory);
    const place = b.projectId !== undefined ? projectKey(b.projectId) : folders.has(folder) ? folder : OTHER_FOLDERS;
    if (place === folder) folderPaths.set(folder, b.directory);
    count(b, place);
  }
  const colorsTaken = new Set<ProjectColor>();
  const ranked = byTokens(perPlace).filter(({ tokens }) => tokens > 0);
  for (const { key } of ranked) if (key.startsWith(PROJECT_PREFIX)) colorsTaken.add(projectColor(projectIdOf(key)));
  const freeColors = PROJECT_COLOR_NAMES.filter((c) => !colorsTaken.has(c));
  const places: UsagePlace[] = ranked.map(({ key, tokens }) => {
    if (key.startsWith(PROJECT_PREFIX)) {
      const projectId = projectIdOf(key);
      return withoutUndefined({ key, projectId, label: projectName(projectId), color: projectColor(projectId), tokens, removed: removedFlag(projectId) });
    }
    if (key === OTHER_FOLDERS) return { key, label: 'Other folders', tokens };
    const folder = folderPaths.get(key)!;
    return withoutUndefined({ key, label: baseName(folder), folder, color: freeColors.shift(), tokens });
  });

  const prompt = mix.input + mix.cacheRead + mix.cacheWrite;
  return withoutUndefined({
    days,
    perDay: [...perDay.values()],
    tokens: totalTokens(mix),
    reportedCost,
    unknownCostTokens,
    sessionsStarted: started.length,
    outsideConversationsStarted: Number(outsideStarted.count),
    mergeRequestsMerged: sessions.filter((s) => s.merge_request_state === 'merged' && s.archived_at !== null && s.archived_at >= since && s.archived_at <= now).length,
    medianRunMs: median([...runs, ...outsideRuns].map((s) => s.ended_at - s.started_at)),
    medianWaitMs: median(waits.map((s) => s.ended_at - s.started_at)),
    perPlace: places,
    perModel: sameModels(perModel).map(({ models, tokens }) => {
      const model = models[0]!;
      const name = models.map((m) => modelNames.get(m)?.name).find((n) => n !== undefined) ?? models.map(knownModelName).find((n) => n !== undefined);
      return withoutUndefined({ model, name, tokens });
    }),
    mix,
    cacheHitRate: prompt > 0 ? mix.cacheRead / prompt : undefined,
    outcomes,
    topSessions,
  });
}

const MAX_FOLDERS = 5;
const PROJECT_PREFIX = 'project:';
const OTHER_FOLDERS = 'other';

type TokenColumns = { input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number; reasoning_tokens: number };

function projectKey(projectId: number): string {
  return `${PROJECT_PREFIX}${projectId}`;
}

function projectIdOf(key: string): number {
  return Number(key.slice(PROJECT_PREFIX.length));
}

function folderKey(environmentId: string, directory: string): string {
  return `folder:${environmentId}:${comparable(directory)}`;
}

function comparable(path: string): string {
  const plain = slashed(path);
  return /^[A-Za-z]:(\/|$)/.test(plain) ? plain.toLowerCase() : plain;
}

function tokensOf(b: TokenColumns): TokenCounts {
  return { input: b.input_tokens, output: b.output_tokens, cacheRead: b.cache_read_tokens, cacheWrite: b.cache_write_tokens, reasoning: b.reasoning_tokens };
}

function projectFinder(places: Array<{ projectId: number; environmentId: string; path: string }>): (environmentId: string, directory: string) => number | undefined {
  const all = places.map((p) => ({ ...p, path: comparable(p.path) })).filter((p) => p.path).sort((a, b) => b.path.length - a.path.length);
  const found = new Map<string, number | undefined>();
  return (environmentId, directory) => {
    const key = `${environmentId}\0${directory}`;
    if (found.has(key)) return found.get(key);
    const path = comparable(directory);
    const projectId = path ? all.find((p) => p.environmentId === environmentId && (path === p.path || path.startsWith(`${p.path}/`)))?.projectId : undefined;
    found.set(key, projectId);
    return projectId;
  };
}

/** A clock time's day, `YYYY-MM-DD` in local time. */
export function dayOf(time: number): string {
  const date = new Date(time);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function add<K>(map: Map<K, number>, key: K, value: number): void {
  map.set(key, (map.get(key) ?? 0) + value);
}

/** Token counts by key, most first, then by key. */
function byTokens<K extends string | number>(map: Map<K, number>): Array<{ key: K; tokens: number }> {
  return [...map.entries()].sort(([a, x], [b, y]) => y - x || String(a).localeCompare(String(b))).map(([key, tokens]) => ({ key, tokens }));
}

/**
 * Token counts per model, most first, the same model under several agents'
 * ids together (OpenCode's `anthropic/claude-x`, Claude Code's `claude-x`
 * or its dated `claude-x-20261101`): each with its ids, the most used first.
 */
function sameModels(perModel: Map<string, number>): Array<{ models: string[]; tokens: number }> {
  const groups = new Map<string, { models: string[]; tokens: number }>();
  for (const { key, tokens } of byTokens(perModel)) {
    const id = key.slice(key.lastIndexOf('/') + 1).replace(/-\d{8}$/, '');
    const group = groups.get(id) ?? groups.set(id, { models: [], tokens: 0 }).get(id)!;
    group.models.push(key);
    group.tokens += tokens;
  }
  return [...groups.values()].sort((a, b) => b.tokens - a.tokens || a.models[0]!.localeCompare(b.models[0]!));
}

function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const ordered = [...values].sort((a, b) => a - b);
  const mid = ordered.length >> 1;
  return ordered.length % 2 ? ordered[mid] : (ordered[mid - 1]! + ordered[mid]!) / 2;
}

function linkOf(number: number | null, url: string | null) {
  return number === null || url === null ? undefined : { number, url };
}

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}
