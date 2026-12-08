import type { SubscriptionLimitReport } from '../../shared/api';
import { isExpected } from '../../shared/errors';
import type { Clock, TimerHandle } from '../clock';
import { BridgeRequestError } from '../environments/bridge-connection';
import type { BridgeCall } from '../environments/exec';
import { keyOf, type UsageAgent } from './usage-sync';

export const LIMITS_POLL_MS = 10 * 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;

export interface LimitsPollOptions {
  clock: Clock;
  agents: ReadonlyArray<UsageAgent>;
  watched: () => Array<{ agent: string; environmentId: string }>;
  environment: (id: string) => BridgeCall | undefined;
  subscribed: (agent: string, environmentId: string) => Promise<boolean>;
  onLimits: (agent: string, environmentId: string, limits: SubscriptionLimitReport) => void;
}

export class LimitsPoll {
  private timer: TimerHandle | undefined;
  private stopped = false;
  private readonly polls = new Set<Promise<void>>();
  private readonly failures = new Map<string, string>();
  private readonly asking = new Set<string>();
  private readonly refusals = new Map<string, { count: number; until: number }>();

  constructor(private readonly options: LimitsPollOptions) {}

  start(): void {
    this.arm();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) this.options.clock.clearTimeout(this.timer);
    await Promise.all(this.polls);
  }

  poll(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    const polling = this.pollAll().finally(() => this.polls.delete(polling));
    this.polls.add(polling);
    return polling;
  }

  private arm(): void {
    this.timer = this.options.clock.setTimeout(
      () => {
        void this.poll().finally(() => {
          if (!this.stopped) this.arm();
        });
      },
      LIMITS_POLL_MS,
    );
  }

  private async pollAll(): Promise<void> {
    const pairs = new Map(this.options.watched().map((pair) => [keyOf(pair.agent, pair.environmentId), pair]));
    await Promise.all(
      [...pairs.entries()].map(async ([key, { agent, environmentId }]) => {
        const usage = this.options.agents.find((each) => each.name === agent)?.usage;
        const call = this.options.environment(environmentId);
        if (!usage?.limits || !call) return;
        try {
          if (!(await this.options.subscribed(agent, environmentId))) return;
          if (this.asking.has(key) || this.backingOff(key)) return;
          this.asking.add(key);
          const report = await usage.limits(call).finally(() => this.asking.delete(key));
          this.failures.delete(key);
          this.refusals.delete(key);
          if (report && !this.stopped) this.options.onLimits(agent, environmentId, report);
        } catch (error) {
          if (error instanceof BridgeRequestError && error.code === 'rate_limited') {
            this.backOff(key, error.retryAfterMs);
            return;
          }
          const message = (error as Error).message;
          if (!isExpected(error) && this.failures.get(key) !== message) console.error(`could not ask ${agent}'s subscription limits in Environment "${environmentId}":`, error);
          this.failures.set(key, message);
        }
      }),
    );
  }

  private backingOff(key: string): boolean {
    const refusal = this.refusals.get(key);
    return refusal !== undefined && this.options.clock.now() < refusal.until;
  }

  private backOff(key: string, retryAfterMs: number | undefined): void {
    const count = (this.refusals.get(key)?.count ?? 0) + 1;
    const wait = retryAfterMs ?? Math.min(LIMITS_POLL_MS * 2 ** count, MAX_BACKOFF_MS);
    this.refusals.set(key, { count, until: this.options.clock.now() + wait });
  }
}
