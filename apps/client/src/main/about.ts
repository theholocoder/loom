import type { About as AboutValue } from '../shared/api';
import type { LoomDatabase } from './storage/database';
import { Topic } from './topic';

const LAST_VERSION_KEY = 'lastVersion';

export class About {
  readonly topic: Topic<AboutValue>;

  private constructor(version: string, updated: boolean) {
    this.topic = new Topic<AboutValue>({ version, updated });
  }

  static async load(db: LoomDatabase, version: string): Promise<About> {
    const updated = await updatedSinceLastRun(db, version);
    const value = JSON.stringify(version);
    await db
      .insertInto('settings')
      .values({ key: LAST_VERSION_KEY, value })
      .onConflict((c) => c.column('key').doUpdateSet({ value }))
      .execute();
    return new About(version, updated);
  }

  dismissUpdated(): void {
    this.topic.set({ ...this.topic.value, updated: false });
  }
}

async function updatedSinceLastRun(db: LoomDatabase, version: string): Promise<boolean> {
  const last = await db.selectFrom('settings').select('value').where('key', '=', LAST_VERSION_KEY).executeTakeFirst();
  if (!last) return usedBeforeVersionsWereKept(db);
  return isNewer(version, JSON.parse(last.value) as string);
}

function isNewer(version: string, than: string): boolean {
  const [release = '', beta] = version.split('-');
  const [thanRelease = '', thanBeta] = than.split('-');
  const order = release.localeCompare(thanRelease, 'en', { numeric: true });
  if (order !== 0) return order > 0;
  if (beta === undefined || thanBeta === undefined) return beta === undefined && thanBeta !== undefined;
  return beta.localeCompare(thanBeta, 'en', { numeric: true }) > 0;
}

async function usedBeforeVersionsWereKept(db: LoomDatabase): Promise<boolean> {
  return (await db.selectFrom('projects').select('id').limit(1).executeTakeFirst()) !== undefined;
}
