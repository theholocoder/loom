import type { SubscriptionLimitReport } from '../../shared/api';
import type { Clock, TimerHandle } from '../clock';
import type { BridgeCall } from '../environments/exec';

export const LIMITS_POLL_MS = 2 * 60_000;

export interface LimitsPollOptions {
  clock: Clock;
  agents: Array<{ name: string; limits: (call: BridgeCall) => Promise<SubscriptionLimitReport | undefined> }>;
  watched: () => Array<{ agent: string; environmentId: string }>;
  environment: (id: string) => BridgeCall | undefined;
  subscribed: (agent: string, environmentId: string) => Promise<boolean>;
  onLimits: (agent: string, environmentId: string, limits: SubscriptionLimitReport) => void;
}

export class LimitsPoll {
  private timer: TimerHandle | undefined;
  private stopped = false;
  private polling: Promise<void> | undefined;
  private readonly failures = new Map<string, string>();

  constructor(private readonly options: LimitsPollOptions) {}

  start(): void {
    this.tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) this.options.clock.clearTimeout(this.timer);
    await this.polling;
  }

  private tick(): void {
    if (this.stopped) return;
    this.polling = this.poll().finally(() => {
      if (!this.stopped) this.timer = this.options.clock.setTimeout(() => this.tick(), LIMITS_POLL_MS);
    });
  }

  private async poll(): Promise<void> {
    const pairs = new Map(this.options.watched().map((pair) => [`${pair.agent}\n${pair.environmentId}`, pair]));
    await Promise.all(
      [...pairs.entries()].map(async ([key, { agent, environmentId }]) => {
        const limits = this.options.agents.find((each) => each.name === agent)?.limits;
        const call = this.options.environment(environmentId);
        if (!limits || !call) return;
        try {
          if (!(await this.options.subscribed(agent, environmentId))) return;
          const report = await limits(call);
          this.failures.delete(key);
          if (report && !this.stopped) this.options.onLimits(agent, environmentId, report);
        } catch (error) {
          const message = (error as Error).message;
          if (this.failures.get(key) !== message) console.error(`could not ask ${agent}'s subscription limits in Environment ${environmentId}:`, message);
          this.failures.set(key, message);
        }
      }),
    );
  }
}
