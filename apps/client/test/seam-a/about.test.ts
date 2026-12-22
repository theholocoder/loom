import { describe, expect, it } from 'vitest';
import type { About } from '../../src/shared/api';
import { openDatabase } from '../../src/main/storage/database';
import { startMain, tempDir } from './harness';

describe('the version running', () => {
  async function run(userDataDir: string, appVersion: string): Promise<About> {
    const main = await startMain({ userDataDir, appVersion });
    const about = latest(main.api);
    await main.close();
    return about();
  }

  function latest(api: Awaited<ReturnType<typeof startMain>>['api']): () => About {
    let value: About | undefined;
    api.subscribe('about', (about) => (value = about));
    return () => value!;
  }

  it('is not an update on a first install, nor when Loom starts on it again', async () => {
    const dir = tempDir('loom-about-');
    expect(await run(dir, '0.9.0')).toEqual({ version: '0.9.0', updated: false });
    expect(await run(dir, '0.9.0')).toEqual({ version: '0.9.0', updated: false });
  });

  it('is an update on its first run after an older one only', async () => {
    const dir = tempDir('loom-about-');
    await run(dir, '0.9.0');
    expect(await run(dir, '0.10.0')).toEqual({ version: '0.10.0', updated: true });
    expect((await run(dir, '0.10.0')).updated).toBe(false);
    expect((await run(dir, '0.9.0')).updated).toBe(false);
  });

  it('is an update from beta to beta and from beta to final, never the other way', async () => {
    const dir = tempDir('loom-about-');
    await run(dir, '0.24.1');
    for (const version of ['0.25.0-beta.1', '0.25.0-beta.2', '0.25.0-beta.10', '0.25.0']) expect(await run(dir, version)).toEqual({ version, updated: true });
    for (const version of ['0.25.0-beta.10', '0.25.0-beta.2', '0.24.1']) expect(await run(dir, version)).toEqual({ version, updated: false });
  });

  it('is an update where Loom was used before it kept its version', async () => {
    const dir = tempDir('loom-about-');
    const db = await openDatabase(dir, { now: () => 0 });
    await db.insertInto('projects').values({ name: 'web', branch_prefix: 'loom/', created_at: 0 }).execute();
    await db.destroy();
    expect((await run(dir, '0.9.0')).updated).toBe(true);
  });

  it('is no longer said to be an update once dismissed', async () => {
    const dir = tempDir('loom-about-');
    await run(dir, '0.9.0');
    const main = await startMain({ userDataDir: dir, appVersion: '0.10.0' });
    const about = latest(main.api);
    await main.api.invoke('about.dismissUpdated');
    expect(about()).toEqual({ version: '0.10.0', updated: false });
  });
});
