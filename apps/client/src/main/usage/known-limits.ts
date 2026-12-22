import type { SubscriptionLimitReport, SubscriptionLimits } from '../../shared/api';
import type { LoomDatabase } from '../storage/database';
import { Topic } from '../topic';

const KNOWN_LIMITS_KEY = 'subscriptionLimits';

export class KnownLimits {
  readonly topic: Topic<SubscriptionLimits[]>;
  private saving = Promise.resolve();

  private constructor(
    private readonly db: LoomDatabase,
    saved: SubscriptionLimits[],
  ) {
    this.topic = new Topic(saved);
  }

  static async load(db: LoomDatabase): Promise<KnownLimits> {
    const saved = await db.selectFrom('settings').select('value').where('key', '=', KNOWN_LIMITS_KEY).executeTakeFirst();
    return new KnownLimits(db, saved ? (JSON.parse(saved.value) as SubscriptionLimits[]) : []);
  }

  replace(agent: string, environmentId: string, limits: SubscriptionLimitReport): void {
    this.set([...this.others(agent, environmentId), { agent, environmentId, ...limits }]);
  }

  merge(agent: string, environmentId: string, limits: SubscriptionLimitReport): void {
    this.replace(agent, environmentId, { ...this.of(agent, environmentId), ...limits });
  }

  forget(agent: string, environmentId: string): void {
    if (this.of(agent, environmentId)) this.set(this.others(agent, environmentId));
  }

  flush(): Promise<void> {
    return this.saving;
  }

  private of(agent: string, environmentId: string): SubscriptionLimits | undefined {
    return this.topic.value.find((known) => known.agent === agent && known.environmentId === environmentId);
  }

  private others(agent: string, environmentId: string): SubscriptionLimits[] {
    return this.topic.value.filter((known) => known.agent !== agent || known.environmentId !== environmentId);
  }

  private set(known: SubscriptionLimits[]): void {
    this.topic.set(known);
    this.saving = this.saving.then(() => this.save(known));
  }

  private async save(known: SubscriptionLimits[]): Promise<void> {
    const value = JSON.stringify(known);
    try {
      await this.db
        .insertInto('settings')
        .values({ key: KNOWN_LIMITS_KEY, value })
        .onConflict((c) => c.column('key').doUpdateSet({ value }))
        .execute();
    } catch (error) {
      console.error('could not save the subscription limits:', error);
    }
  }
}
