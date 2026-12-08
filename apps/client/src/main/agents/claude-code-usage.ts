// Claude Code's own record of its conversations' usage, Loom's and the user's
// own alike (ADR 0012): its JSONL transcripts in the Environment, Subagents'
// included, which the bridge reads and pages (`claude.conversations`,
// `claude.steps`) as they outgrow what `exec` passes on. They carry no cost:
// a step's is unknown.
import type { AgentBilling, SubscriptionLimit, SubscriptionLimitReport, TokenCounts } from '../../shared/api';
import { exec, type BridgeCall } from '../environments/exec';
import type { AgentConversation, AgentUsageSource, UsageStep } from './adapter';

const PAGE_TIMEOUT_MS = 60_000;
const AUTH_STATUS_TIMEOUT_MS = 10_000;
const LIMITS_TIMEOUT_MS = 30_000;
/** How many pages one listing reads at most. */
const MAX_PAGES = 500;

interface ConversationsPage {
  conversations: Array<{ id: string; parentId?: string; directory?: string; updatedAt: number; createdAt?: number }>;
  next?: unknown;
}

interface StepsPage {
  steps: Array<{ id: string; at: number; startedAt?: number; endsRun: boolean; model?: string; tokens: TokenCounts }>;
  next?: unknown;
}

export const claudeCodeUsage: AgentUsageSource = {
  async conversations(call: BridgeCall, since?: number): Promise<AgentConversation[]> {
    const found: AgentConversation[] = [];
    await pages<ConversationsPage>(call, 'claude.conversations', since === undefined ? {} : { since }, (page) => found.push(...page.conversations));
    return found;
  },

  async steps(call: BridgeCall, id: string, since?: number): Promise<UsageStep[]> {
    const found: UsageStep[] = [];
    await pages<StepsPage>(call, 'claude.steps', { id, ...(since === undefined ? {} : { since }) }, (page) => found.push(...page.steps.map((step) => ({ ...step, cost: null }))));
    return found;
  },

  subagentId: (conversationId) => conversationId.replace(/^agent-/, ''),

  async billing(call: BridgeCall): Promise<AgentBilling | undefined> {
    const { stdout } = await exec(call, 'claude', ['auth', 'status', '--json'], AUTH_STATUS_TIMEOUT_MS);
    return billingOf(JSON.parse(stdout) as AuthStatus);
  },

  async limits(call: BridgeCall): Promise<SubscriptionLimitReport | undefined> {
    const { windows } = await call<{ windows: Record<string, unknown> }>('claude.limits', LIMITS_TIMEOUT_MS);
    return unifiedWindowsReport(windows);
  },
};

const UNIFIED_WINDOWS = { fiveHour: 'five_hour', weekly: 'seven_day', fableWeekly: 'seven_day_overage_included' } as const;

export function unifiedWindowsReport(windows: Record<string, unknown>): SubscriptionLimitReport | undefined {
  const found = Object.entries(UNIFIED_WINDOWS).flatMap(([key, name]) => {
    const limit = unifiedWindow(windows[name]);
    return limit ? [[key, limit] as const] : [];
  });
  return found.length ? Object.fromEntries(found) : undefined;
}

function unifiedWindow(reported: unknown): SubscriptionLimit | undefined {
  const { utilization, resetsAt } = (reported ?? {}) as { utilization?: unknown; resetsAt?: unknown };
  if (typeof utilization !== 'number' || !Number.isFinite(utilization) || utilization < 0) return undefined;
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return undefined;
  return { used: utilization, resetsAt: resetsAt * 1000 };
}

interface AuthStatus {
  loggedIn?: unknown;
  authMethod?: unknown;
  apiProvider?: unknown;
  subscriptionType?: unknown;
}

function billingOf({ loggedIn, authMethod, apiProvider, subscriptionType }: AuthStatus): AgentBilling | undefined {
  if (loggedIn !== true) return undefined;
  const firstParty = apiProvider === undefined || apiProvider === 'firstParty';
  if (!firstParty || authMethod !== 'claude.ai' || typeof subscriptionType !== 'string' || subscriptionType === '') return {};
  return { plan: subscriptionType[0]!.toUpperCase() + subscriptionType.slice(1) };
}

async function pages<T extends { next?: unknown }>(call: BridgeCall, method: string, params: Record<string, unknown>, each: (page: T) => void): Promise<void> {
  let after: unknown;
  for (let page = 0; page < MAX_PAGES; page++) {
    const listed = await call<T>(method, PAGE_TIMEOUT_MS, after === undefined ? params : { ...params, after });
    each(listed);
    if (listed.next === undefined || listed.next === null) return;
    after = listed.next;
  }
}
