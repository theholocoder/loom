import type { AgentBilling, AgentCommand, AgentConfig, AgentPick, AgentStatus, Answer, SubscriptionLimitReport, CompactionStatus, ApprovalPolicy, BridgeInfo, FileChange, PlanEntry, QuestionField, SubagentStatus, TokenCounts, ToolStatus } from '../../shared/api';
import type { Channel, ChannelParams } from '../environments/channel';
import type { BridgeCall } from '../environments/exec';

export interface AgentEnvironment {
  label: string;
  openChannel(params: ChannelParams): Promise<Channel>;
  bridge?(): BridgeInfo | undefined;
  agentStatus?(agent: string): AgentStatus | undefined;
  detectedAgent?(agent: string): Promise<AgentStatus | undefined>;
}

export type AgentEvent =
  | { type: 'run-started'; background?: 'expected' | 'working' }
  | { type: 'text-delta'; text: string; messageId?: string }
  | { type: 'thinking-delta'; text: string }
  | { type: 'image'; image: AgentImage }
  | { type: 'plan'; entries: PlanEntry[] }
  | { type: 'compaction'; compactionId: string; status: CompactionStatus; summary?: string; error?: string }
  | { type: 'compaction-summary'; compactionId: string; text: string }
  | ({ type: 'tool-started'; title: string } & ToolCall)
  | ({ type: 'tool-updated'; title?: string } & ToolCall)
  | { type: 'question-asked'; requestId: string; message: string; fields: QuestionField[]; subagentId?: string }
  | { type: 'trust-asked'; requestId: string; message: string }
  | { type: 'approval-asked'; requestId: string; action: ApprovalAction; subagentId?: string }
  | { type: 'subagent-status'; subagent: SubagentReport }
  | { type: 'subagent-event'; subagentId: string; event: SubagentEvent }
  | { type: 'config'; config: AgentConfig }
  | { type: 'commands'; commands: AgentCommand[] }
  | { type: 'usage'; used: number; size: number; cost?: number; limits?: SubscriptionLimitReport }
  | { type: 'turn-usage'; tokens: TokenCounts }
  | { type: 'subagent-usage'; subagentId: string; tokens: TokenCounts }
  | { type: 'background-commands'; running: number }
  | { type: 'run-settled'; background?: true }
  | { type: 'run-failed'; error: string; limitResetsAt?: number }
  | { type: 'closed'; error?: string };

export type SubagentEvent = Extract<AgentEvent, { type: 'text-delta' | 'thinking-delta' | 'plan' | 'tool-started' | 'tool-updated' }>;

export interface SubagentReport {
  subagentId: string;
  parentId?: string;
  depth: number;
  status: SubagentStatus;
  description?: string;
  prompt?: string;
  toolCallId?: string;
  agent?: string;
  model?: string;
  error?: string;
}

export type AgentImage = { mimeType: string; data: string } | { path: string };

export interface ToolCall {
  toolCallId: string;
  toolKind?: string;
  name?: string;
  command?: string;
  subject?: string;
  status?: ToolStatus;
  input?: string;
  output?: string;
  diffs?: FileChange[];
  scriptCalls?: ScriptCall[];
  subagentId?: string;
}

export interface ScriptCall {
  name: string;
  status: ToolStatus;
  input?: string;
}

export interface ApprovalAction {
  toolCallId?: string;
  tool: string;
  toolKind?: string;
  title: string;
  command?: string;
  cwd?: string;
  paths: string[];
  extension: boolean;
  loomTool?: true;
  always?: true;
}

export interface EnvVariable {
  name: string;
  value: string;
}

export interface LoomTools {
  command: string;
  args: string[];
  env?: EnvVariable[];
  instructions?: string;
}

export interface OpenOptions {
  environment: AgentEnvironment;
  workingCopy: string;
  tempDir: string;
  attachmentsDir?: string;
  approvals: ApprovalPolicy;
  toolsOff?: boolean;
  primaryAgent?: string;
  loomTools?: LoomTools;
  resume?: string;
  fork?: ConversationFork;
  onEvent: (event: AgentEvent) => void;
}

export interface ConversationFork {
  conversation: string;
  throughMessage?: string;
}

export type ForksConversations = 'at-message' | 'at-end';

export class ResumeRefused extends Error {}

export class ForkRefused extends Error {}

export interface AgentUsageSource {
  needsSupportedAgent?: boolean;
  conversations(call: BridgeCall, since?: number): Promise<AgentConversation[]>;
  steps(call: BridgeCall, id: string, since?: number): Promise<UsageStep[]>;
  subagentId?(conversationId: string): string;
  billing?(call: BridgeCall): Promise<AgentBilling | undefined>;
  limits?(call: BridgeCall): Promise<SubscriptionLimitReport | undefined>;
}

export interface AgentConversation {
  id: string;
  parentId?: string;
  directory?: string;
  updatedAt: number;
  createdAt?: number;
  total?: UsageTotal;
}

export interface UsageTotal {
  tokens: TokenCounts;
  cost: number | null;
}

export interface UsageStep {
  id: string;
  at: number;
  startedAt?: number;
  endsRun: boolean;
  model?: string;
  tokens: TokenCounts;
  cost: number | null;
}

export interface AgentAdapter {
  readonly name: string;
  readonly canSteer?: boolean;
  readonly primaryAgentFixed?: boolean;
  readonly forks?: ForksConversations;
  readonly usage?: AgentUsageSource;
  open(options: OpenOptions): Promise<AgentSession>;
}

export interface AgentSession {
  readonly id: string;
  configure(choice: AgentPick): Promise<void>;
  prompt(prompt: AgentPrompt): void;
  answer(requestId: string, response: AgentResponse): void;
  cancel(): void;
  stopSubagent?(subagentId: string): Promise<void>;
  steer?(prompt: AgentPrompt): Promise<Steered>;
  close(): Promise<void>;
}

export type Steered = 'taken' | 'handed-back' | 'stopped';

export interface AgentPrompt {
  context?: string;
  text: string;
  files: PromptFile[];
}

export interface PromptFile {
  path: string;
  name: string;
  mimeType: string;
  size: number;
  data?: Uint8Array;
}

export type AgentResponse = { kind: 'question'; answer: Answer | null } | { kind: 'trust'; trusted: boolean } | { kind: 'approval'; approved: boolean; always?: boolean };
