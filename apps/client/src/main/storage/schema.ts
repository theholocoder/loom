// The database's typed schema, as of the latest migration.
import type { Generated } from 'kysely';
import type { ApprovalMode, HighlightKind, MergeRequestState, SessionStatus, SubagentStatus, TranscriptItem, WaitingReason, WorkingCopyKind } from '../../shared/api';

export interface SettingsTable {
  key: string;
  /** JSON-encoded value. */
  value: string;
}

export interface ProjectsTable {
  id: Generated<number>;
  name: string;
  branch_prefix: string;
  /** Its colour, a key of PROJECT_COLORS. */
  color: Generated<string>;
  /** What its avatar shows, set by the user; null for its initials. */
  avatar: string | null;
  /** The image its avatar shows over `avatar`, Loom's own copy; null for none. */
  avatar_image: Uint8Array | null;
  /** `avatar_image`'s type, such as image/png. */
  avatar_image_type: string | null;
  /** Clock time `avatar_image` was set, which tells one image from the next. */
  avatar_image_at: number | null;
  /** The working copy a new Session starts on: a WorkingCopyChoice. */
  default_working_copy: Generated<string>;
  /** Whether the Dashboard shows it on its own: 1 or 0. */
  on_dashboard: Generated<number>;
  default_agent: string | null;
  default_model: string | null;
  /** The Effort level a new Session starts on with `default_model`; null for the model's own. */
  default_effort: string | null;
  /** The branch the user set as its default, over git's; null for git's own. */
  default_branch: string | null;
  lead_instructions: string | null;
  /** Whether the agent may trust the checkout's local files, as the user said once: 1 or 0, null until asked. */
  trusted: number | null;
  /** Clock time the Project was added. */
  created_at: number;
  /** Clock time the user removed the Project, which then has no checkout; null while it is in use. */
  removed_at: number | null;
  /**
   * What a checkout added later is matched against to restore the removed
   * Project: `<host>/<repository>` of its origin, or else `<environment>:<path>`.
   * Null while it is in use.
   */
  identity: string | null;
}

/** Where a Project's checkout is: one per Project. */
export interface CheckoutsTable {
  project_id: number;
  environment_id: string;
  path: string;
}

export interface SessionsTable {
  id: Generated<number>;
  project_id: number;
  title: string;
  working_copy_kind: WorkingCopyKind;
  working_copy_path: string;
  /** The agent's name, e.g. `OpenCode`. */
  agent: string;
  /** The agent's own id for the conversation (OpenCode's `ses_…`). */
  agent_session_id: string | null;
  status: SessionStatus;
  waiting_reason: WaitingReason | null;
  error: string | null;
  /** 1 when the user has stopped Babysit watching its Merge request, else 0. */
  babysit_off: number;
  /** 1 when its Merge request's feedback goes straight to the agent, else 0. */
  auto_prompt: number;
  /** How many auto-prompts have gone since the user's last message. */
  auto_prompts_in_a_row: number;
  /** Whether its Approval requests ask the user, or Loom approves them all. */
  approval_mode: ApprovalMode;
  /** 1 while the Session has news the user hasn't opened, else 0. */
  unread: number;
  /** Clock time it comes back from being Snoozed; null while it isn't. */
  snoozed_until: number | null;
  woke_at: number | null;
  /** The branch its working copy had checked out when last looked at. */
  branch: string | null;
  /** The linked issue: both set, or both null. */
  issue_number: number | null;
  issue_url: string | null;
  /** The linked Merge request: both set, or both null. */
  merge_request_number: number | null;
  merge_request_url: string | null;
  /** The Session's branch when its Merge request was linked: the link stays while the branch does. */
  merge_request_branch: string | null;
  /** 1 when the Merge request was linked by hand (the user, or the agent's tool) rather than found on the branch, else 0. */
  merge_request_by_hand: number;
  /** The model the user picked, `provider/model`, and its Effort level; null for the agent's own. */
  model: string | null;
  effort: string | null;
  primary_agent: string | null;
  /** How full the agent's context was after its last run that said: both set, or both null. */
  context_used: number | null;
  context_size: number | null;
  /** Clock times. */
  created_at: number;
  updated_at: number;
  /** The cost the agent last reported for its conversation, in USD, which more cost is counted from; null until known. */
  reported_cost: number | null;
  /** How long the wait for the user it is in had lasted when Loom last closed, in ms: it goes on as the same wait. */
  wait_carried_ms: number;
  /** Clock time it was archived; null while it isn't. */
  archived_at: number | null;
  /** How many times it went Waiting as stuck. */
  stuck_count: number;
  /** Its Merge request's state as Loom last saw it; null with none linked. */
  merge_request_state: MergeRequestState | null;
  kind: SessionKind;
  lead_id: number | null;
  held_notifications: string | null;
  notified_turns_in_a_row: number;
}

export type SessionKind = 'session' | 'lead';

/** The usage of one Session's turns on one day with one model: what they add up to. */
export interface UsageBucketsTable {
  session_id: number;
  /** The day the turns ended, `YYYY-MM-DD` in local time. */
  day: string;
  /** The model Loom ran them with, `provider/model`. */
  model: string;
  /** What the agent last called it, when it said; null when it didn't, as before Loom kept it. */
  model_name: string | null;
  project_id: number;
  /** The Project's name when they were recorded, so usage outlives the Project. */
  project_name: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
  /** In USD, as the agent reported it; null when it isn't known (the agent records none). */
  cost: number | null;
}

/**
 * A stretch of a Session's time: a `run` (Working until it went Waiting or
 * was archived) or a `wait` for the user (Waiting on a question or Approval
 * request, or finished, while Loom ran).
 */
export interface SessionSpansTable {
  session_id: number;
  kind: 'run' | 'wait';
  started_at: number;
  ended_at: number;
}

/** A Session's transcript: its normalized events, in order. */
export interface EventsTable {
  session_id: number;
  /** The event's position in its Session's transcript, from 0. */
  seq: number;
  kind: TranscriptItem['kind'];
  /** The event's fields but its kind, JSON-encoded. */
  data: string;
}

/** A Session's Subagent (shared/api's Subagent), by the agent's id for it. */
export interface SubagentsTable {
  session_id: number;
  id: string;
  /** The Subagent that started it; null for one the Session's agent started. */
  parent_id: string | null;
  depth: number;
  tool_call_id: string | null;
  agent: string | null;
  description: string;
  prompt: string | null;
  model: string | null;
  tokens: number | null;
  status: SubagentStatus;
  error: string | null;
  /** Clock times. */
  started_at: number;
  ended_at: number | null;
}

/** A Subagent's transcript, as `events` is a Session's. */
export interface SubagentEventsTable {
  session_id: number;
  subagent_id: string;
  seq: number;
  kind: TranscriptItem['kind'];
  data: string;
}

/** The messages queued for Sessions while Working, sent in `id` order. */
export interface QueuedMessagesTable {
  id: number;
  session_id: number;
  text: string;
  /** What is attached to it (Attachment[], JSON-encoded); null when nothing is. */
  attachments: string | null;
  /** Clock time it was queued. */
  created_at: number;
}

/** What Babysit remembers of the Merge request a Session has linked. */
export interface BabysitTable {
  session_id: number;
  /** The Merge request's URL, its seen items, what is waiting to be told and its last poll, JSON-encoded. */
  state: string;
}

/** Each Session's Panels as the user left them (shared/panels' SessionPanels, JSON-encoded); none until changed. */
export interface SessionPanelsTable {
  session_id: number;
  state: string;
}

/** A Session's Highlight (shared/api's Highlight): the resolution's columns all null while open. */
export interface HighlightsTable {
  id: Generated<number>;
  session_id: number;
  kind: HighlightKind;
  text: string;
  /** The transcript item the turn it came from starts at. */
  item_id: number;
  created_at: number;
  resolved_by: 'model' | 'user' | null;
  resolved_reason: string | null;
  resolved_item_id: number | null;
  resolved_at: number | null;
}

/** How far a Session's turns have been checked for Highlights, and what the user has seen of them. */
export interface HighlightChecksTable {
  session_id: number;
  /** The last transcript item a check covered, or that was left unchecked (Session highlights off); -1 for none. */
  checked_through: number;
  /** The greatest Highlight id the user has seen in the Panel. */
  seen_through: number;
  /** Why the last check failed; null once one succeeds. */
  error: string | null;
}

/** Whose usage one of an agent's conversations is: a Session's (its own, or its Subagents'), its Session highlights checks', or the user's own, outside Loom. */
export type ConversationOwner = 'session' | 'highlights' | 'outside';

/** How far Loom has counted one of an agent's conversations, step by step (ADR 0012), and whose it is. */
export interface AgentConversationsTable {
  /** The agent's name, e.g. `OpenCode`. */
  agent: string;
  environment_id: string;
  /** The agent's own id for it. */
  id: string;
  owner: ConversationOwner;
  /** The Session it counts for, unless `outside`; null for a Session highlights check of a Session Loom doesn't know. */
  session_id: number | null;
  /** When it had last changed (the agent's clock) as Loom last read its steps: it is read again only once it changes. */
  seen_through: number;
  /** Its steps counted so far: every one completed before `counted_through`, and at it, every one up to `counted_step` (by id). */
  counted_through: number;
  counted_step: string;
  /** Its steps up to this time, completed before Loom first read the agent's records, are yet to be counted into the past; null once they have been. */
  backfill_through: number | null;
  /** The model its latest step counted ran with, `provider/model`: what it used outside its steps is filed under it. */
  model: string | null;
  /** All it had used when Loom first read the agent's records ({tokens, cost}, JSON), while its past is yet to be counted; null without a total. */
  past_total: string | null;
  recount: number;
  started_at: number | null;
  run_started_at: number | null;
  /**
   * All Loom has accounted for of it: its steps counted, what it used outside
   * them, and, until counted, its past (all it had used when Loom first read
   * the agent's records).
   */
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
  cost: number;
}

/** How far an agent's records have been read in an Environment: what changed before `synced_through` (clock time) has been counted. */
export interface UsageSyncsTable {
  agent: string;
  environment_id: string;
  synced_through: number;
}

/**
 * What Loom had recorded of a Session's runs on one day with one model when
 * it first read the agent's records in an Environment: the Session's steps
 * from before then count beyond it.
 */
export interface UsageBaselineTable {
  agent: string;
  environment_id: string;
  session_id: number;
  day: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
  /** In USD; null when it isn't known. */
  cost: number | null;
}

/** A step Loom has counted, by when it completed, its model and what it used: a copy of it (in a forked conversation) isn't counted again. */
export interface UsageStepsTable {
  agent: string;
  environment_id: string;
  /** `at:model:input:output:reasoning:cacheRead:cacheWrite`. */
  print: string;
  recounted: Generated<number>;
}

export interface OutsideRunsTable {
  agent: string;
  environment_id: string;
  conversation_id: string;
  started_at: number;
  ended_at: number;
}

/** What an agent used outside Loom on one day with one model, as its own records count it. */
export interface OutsideUsageTable {
  agent: string;
  environment_id: string;
  directory: string;
  /** The day Loom found it, `YYYY-MM-DD` in local time. */
  day: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
  /** In USD; null when it isn't known. */
  cost: number | null;
}

export interface AgentBillingTable {
  agent: string;
  environment_id: string;
  since: number;
  plan: string | null;
}

export interface FolderRepositoriesTable {
  environment_id: string;
  directory: string;
  repository: string;
}

export interface RepositoryOriginsTable {
  environment_id: string;
  repository: string;
  origin: string | null;
}

export interface Schema {
  settings: SettingsTable;
  projects: ProjectsTable;
  checkouts: CheckoutsTable;
  sessions: SessionsTable;
  events: EventsTable;
  subagents: SubagentsTable;
  subagent_events: SubagentEventsTable;
  queued_messages: QueuedMessagesTable;
  usage_buckets: UsageBucketsTable;
  session_spans: SessionSpansTable;
  babysit: BabysitTable;
  session_panels: SessionPanelsTable;
  highlights: HighlightsTable;
  highlight_checks: HighlightChecksTable;
  /** Session highlights' checks' usage, by Session × day × model: as usage_buckets, but no Session's own. */
  highlight_usage: UsageBucketsTable;
  agent_conversations: AgentConversationsTable;
  usage_syncs: UsageSyncsTable;
  outside_usage: OutsideUsageTable;
  outside_runs: OutsideRunsTable;
  folder_repositories: FolderRepositoriesTable;
  repository_origins: RepositoryOriginsTable;
  usage_baseline: UsageBaselineTable;
  usage_steps: UsageStepsTable;
  agent_billing: AgentBillingTable;
}
