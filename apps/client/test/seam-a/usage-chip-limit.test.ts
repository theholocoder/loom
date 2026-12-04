import { describe, expect, it } from 'vitest';
import { startMain, tempDir, waitFor } from './harness';

describe('the subscription limit the usage chip shows', () => {
  it('is the one closest to running out until picked, and is kept across a restart', async () => {
    const userDataDir = tempDir('loom-usage-chip-');
    const main = await startMain({ userDataDir });
    expect((await waitFor(main.api, 'settings', () => true)).usageChipLimit).toBe('auto');

    expect((await main.api.invoke('settings.setUsageChipLimit', { limit: 'fiveHour' })).usageChipLimit).toBe('fiveHour');
    await main.close();

    const again = await startMain({ userDataDir });
    expect((await waitFor(again.api, 'settings', () => true)).usageChipLimit).toBe('fiveHour');
    await again.close();
  });

  it('refuses a limit Loom does not know', async () => {
    const main = await startMain({ userDataDir: tempDir('loom-usage-chip-') });
    await expect(main.api.invoke('settings.setUsageChipLimit', { limit: 'monthly' as never })).rejects.toThrow('not a subscription limit');
    await main.close();
  });
});
