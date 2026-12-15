import type { Generated } from 'kysely';
import type { ApprovalMode, HighlightKind, MergeRequestState, SessionStatus, SubagentStatus, TranscriptItem, WaitingReason, WorkingCopyKind } from '../../shared/api';

export interface SettingsTable {
  key: string;
  value: string;
}

export interface ProjectsTable {
  id: Generated<number>;
  name: string;
  branch_prefix: string;
  color: Generated<string>;
  avatar: string | null;
  avatar_image: Uint8Array | null;
  avatar_image_type: string | null;
  avatar_image_at: number | null;
  default_working_copy: Generated<string>;
  on_dashboard: Generated<number>;
  default_agent: string | null;
  default_model: string | null;
  default_effort: string | null;
  default_branch: string | null;
  lead_instructions: string | null;
  trusted: number | null;
  created_at: number;
  removed_at: number | null;
  identity: string | null;
}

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
  agent: string;
  agent_session_id: string | null;
  status: SessionStatus;
  waiting_reason: WaitingReason | null;
  error: string | null;
  babysit_off: number;
  auto_prompt: number;
  auto_prompts_in_a_row: number;
  approval_mode: ApprovalMode;
  unread: number;
  snoozed_until: number | null;
  woke_at: number | null;
  branch: string | null;
  issue_number: number | null;
  issue_url: string | null;
  merge_request_number: number | null;
  merge_request_url: string | null;
  merge_request_branch: string | null;
  merge_request_by_hand: number;
  model: string | null;
  effort: string | null;
  primary_agent: string | null;
  context_used: number | null;
  context_size: number | null;
  created_at: number;
  updated_at: number;
  /** The cost the agent last reported for its conversation, in USD, which more cost is counted from; null until known. */
  reported_cost: number | null;
  /** How long the wait for the user it is in had lasted when Loom last closed, in ms: it goes on as the same wait. */
  wait_carried_ms: number;
  archived_at: number | null;
  stuck_count: number;
  merge_request_state: MergeRequestState | null;
  kind: SessionKind;
  lead_id: number | null;
  held_notifications: string | null;
  notified_turns_in_a_row: number;
}

export type SessionKind = 'session' | 'lead';

export interface UsageBucketsTable {
  session_id: number;
  /** The day the turns ended, `YYYY-MM-DD` in local time. */
  day: string;
  model: string;
  model_name: string | null;
  project_id: number;
  project_name: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
  /** In USD, as the agent reported it; null when it isn't known (the agent records none). */
  cost: number | null;
}

export interface SessionSpansTable {
  session_id: number;
  kind: 'run' | 'wait';
  started_at: number;
  ended_at: number;
}

export interface EventsTable {
  session_id: number;
  seq: number;
  kind: TranscriptItem['kind'];
  data: string;
}

export interface SubagentsTable {
  session_id: number;
  id: string;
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
  started_at: number;
  ended_at: number | null;
}

export interface SubagentEventsTable {
  session_id: number;
  subagent_id: string;
  seq: number;
  kind: TranscriptItem['kind'];
  data: string;
}

export interface QueuedMessagesTable {
  id: number;
  session_id: number;
  text: string;
  attachments: string | null;
  created_at: number;
}

export interface BabysitTable {
  session_id: number;
  state: string;
}

export interface SessionPanelsTable {
  session_id: number;
  state: string;
}

export interface HighlightsTable {
  id: Generated<number>;
  session_id: number;
  kind: HighlightKind;
  text: string;
  item_id: number;
  created_at: number;
  resolved_by: 'model' | 'user' | null;
  resolved_reason: string | null;
  resolved_item_id: number | null;
  resolved_at: number | null;
}

export interface HighlightChecksTable {
  session_id: number;
  /** The last transcript item a check covered, or that was left unchecked (Session highlights off); -1 for none. */
  checked_through: number;
  seen_through: number;
  error: string | null;
}

export type ConversationOwner = 'session' | 'highlights' | 'outside';

export interface AgentConversationsTable {
  agent: string;
  environment_id: string;
  id: string;
  owner: ConversationOwner;
  session_id: number | null;
  seen_through: number;
  counted_through: number;
  counted_step: string;
  backfill_through: number | null;
  model: string | null;
  past_total: string | null;
  recount: number;
  started_at: number | null;
  run_started_at: number | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
  cost: number;
}

export interface UsageSyncsTable {
  agent: string;
  environment_id: string;
  synced_through: number;
}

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
