import { describe, expect, it } from 'vitest';
import { session, waitFor } from './harness';
import { GITHUB, GITLAB, pr, mr, machineOn, withSession } from './merge-requests';

describe("the Merge request Panel's Diff tab", () => {
  it('reads each file of the pull request from GitHub with its patch, under the headers git would give it', async () => {
    const { machine, checkout } = machineOn('gh', GITHUB, {
      mergeRequests: [
        {
          number: 12,
          url: pr(12),
          branch: 'loom/fix-login',
          files: [
            { filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1,2 +1,2 @@\n-old\n+new\n context' },
            { filename: 'src/new.ts', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+fresh' },
            { filename: 'src/gone.ts', status: 'removed', additions: 0, deletions: 1, patch: '@@ -1 +0,0 @@\n-gone' },
            { filename: 'src/moved.ts', previous_filename: 'src/was.ts', status: 'renamed', additions: 0, deletions: 0 },
            { filename: 'logo.png', status: 'added', additions: 0, deletions: 0 },
            { filename: 'pnpm-lock.yaml', status: 'modified', additions: 30000, deletions: 2 },
          ],
        },
      ],
    });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 12));

    expect(await main.api.invoke('sessions.mergeRequestDiff', { id })).toEqual({
      files: [
        { path: 'src/a.ts', status: 'committed', added: 1, removed: 1, binary: false, truncated: false, text: 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n context\n' },
        { path: 'src/new.ts', status: 'committed', added: 1, removed: 0, binary: false, truncated: false, text: 'diff --git a/src/new.ts b/src/new.ts\n--- /dev/null\n+++ b/src/new.ts\n@@ -0,0 +1 @@\n+fresh\n' },
        { path: 'src/gone.ts', status: 'committed', change: 'deleted', added: 0, removed: 1, binary: false, truncated: false, text: 'diff --git a/src/gone.ts b/src/gone.ts\n--- a/src/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n' },
        { path: 'src/moved.ts', oldPath: 'src/was.ts', status: 'committed', change: 'renamed', added: 0, removed: 0, binary: false, truncated: false, text: 'diff --git a/src/was.ts b/src/moved.ts\n--- a/src/was.ts\n+++ b/src/moved.ts\n' },
        { path: 'logo.png', status: 'committed', added: 0, removed: 0, binary: true, truncated: false, text: '' },
        { path: 'pnpm-lock.yaml', status: 'committed', added: 30000, removed: 2, binary: false, truncated: true, text: '' },
      ],
    });
    const call = machine.forgeCliInvocations('gh').findLast((args) => args[0] === 'api' && args.some((a) => a.includes('/files')));
    expect(call).toEqual(['api', '--hostname', 'github.com', 'repos/theholocoder/loom/pulls/12/files?per_page=100']);
  });

  it('reads one whose files come to megabytes', async () => {
    const patch = `@@ -0,0 +1,4000 @@\n${`+${'x'.repeat(99)}\n`.repeat(4000)}`;
    const files = Array.from({ length: 10 }, (_, i) => ({ filename: `src/${i}.ts`, status: 'added', additions: 4000, deletions: 0, patch }));
    const { machine, checkout } = machineOn('gh', GITHUB, { mergeRequests: [{ number: 12, url: pr(12), branch: 'loom/fix-login', files }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 12));

    const diff = await main.api.invoke('sessions.mergeRequestDiff', { id });

    expect(diff.files.map((f) => f.path)).toEqual(files.map((f) => f.filename));
    expect(diff.files.every((f) => !f.truncated && f.text.length > 400_000)).toBe(true);
  });

  it('lists the first files, and says there are more, when together they are too much to read', async () => {
    const patch = `@@ -0,0 +1,1000 @@\n${`+${'x'.repeat(98)}\n`.repeat(1000)}`;
    const files = Array.from({ length: 80 }, (_, i) => ({ filename: `src/${i}.ts`, status: 'added', additions: 1000, deletions: 0, patch }));
    const { machine, checkout } = machineOn('gh', GITHUB, { mergeRequests: [{ number: 12, url: pr(12), branch: 'loom/fix-login', files }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 12));

    const diff = await main.api.invoke('sessions.mergeRequestDiff', { id });

    expect(diff.files.map((f) => f.path)).toEqual(files.slice(0, 50).map((f) => f.filename));
    expect(diff.moreFiles).toBe(true);
  });

  it('says it is too much to read when even one file is', async () => {
    const files = [{ filename: 'src/huge.ts', status: 'added', additions: 1, deletions: 0, patch: `@@ -0,0 +1 @@\n+${'x'.repeat(7 * 1024 * 1024)}` }];
    const { machine, checkout } = machineOn('gh', GITHUB, { mergeRequests: [{ number: 12, url: pr(12), branch: 'loom/fix-login', files }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 12));

    await expect(main.api.invoke('sessions.mergeRequestDiff', { id })).rejects.toThrow('more than Loom can read');
  });

  it("reads a GitLab merge request, and the diff's first files, when together they are too much to read", async () => {
    const diff = `@@ -0,0 +1,1000 @@\n${`+${'x'.repeat(98)}\n`.repeat(1000)}`;
    const diffs = Array.from({ length: 80 }, (_, i) => ({ old_path: `lib/${i}.rb`, new_path: `lib/${i}.rb`, new_file: true, diff }));
    const { machine, checkout } = machineOn('glab', GITLAB, { mergeRequests: [{ number: 87, url: mr(87), branch: 'loom/fix-login', diffs }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 87));

    expect(await main.api.invoke('sessions.mergeRequest', { id })).toMatchObject({ files: 50, moreFiles: true, added: 50_000 });
    const read = await main.api.invoke('sessions.mergeRequestDiff', { id });
    expect(read.files).toHaveLength(50);
    expect(read.moreFiles).toBe(true);
  });

  it('reads it from GitLab through glab, in the working copy', async () => {
    const { machine, checkout } = machineOn('glab', GITLAB, {
      mergeRequests: [
        {
          number: 87,
          url: mr(87),
          branch: 'loom/fix-login',
          diffs: [
            { old_path: 'lib/a.rb', new_path: 'lib/a.rb', diff: '@@ -1,2 +1,2 @@\n-old\n+new\n+more\n context\n' },
            { old_path: 'lib/old.rb', new_path: 'lib/b.rb', renamed_file: true, diff: '' },
            { old_path: 'lib/c.rb', new_path: 'lib/c.rb', new_file: true, diff: '@@ -0,0 +1 @@\n+c\n' },
            { old_path: 'big.sql', new_path: 'big.sql', diff: '', too_large: true },
          ],
        },
      ],
    });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 87));

    expect(await main.api.invoke('sessions.mergeRequestDiff', { id })).toEqual({
      files: [
        { path: 'lib/a.rb', status: 'committed', added: 2, removed: 1, binary: false, truncated: false, text: 'diff --git a/lib/a.rb b/lib/a.rb\n--- a/lib/a.rb\n+++ b/lib/a.rb\n@@ -1,2 +1,2 @@\n-old\n+new\n+more\n context\n' },
        { path: 'lib/b.rb', oldPath: 'lib/old.rb', status: 'committed', change: 'renamed', added: 0, removed: 0, binary: false, truncated: false, text: 'diff --git a/lib/old.rb b/lib/b.rb\n--- a/lib/old.rb\n+++ b/lib/b.rb\n' },
        { path: 'lib/c.rb', status: 'committed', added: 1, removed: 0, binary: false, truncated: false, text: 'diff --git a/lib/c.rb b/lib/c.rb\n--- /dev/null\n+++ b/lib/c.rb\n@@ -0,0 +1 @@\n+c\n' },
        { path: 'big.sql', status: 'committed', added: 0, removed: 0, binary: false, truncated: true, text: '' },
      ],
    });
    const at = machine.forgeCliInvocations('glab').findLastIndex((args) => args[0] === 'api' && /\/merge_requests\/87\/diffs\?per_page=100$/.test(args[1]!));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(machine.forgeCliCwds('glab')[at]).toBe(checkout);
  });

  it('says there are more files when the Forge lists as many as it lists at once, and why it could not read them', async () => {
    const files = Array.from({ length: 100 }, (_, i) => ({ filename: `f${i}.ts`, status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\n a\n+b' }));
    const { machine, checkout, forge } = machineOn('gh', GITHUB, { mergeRequests: [{ number: 12, url: pr(12), branch: 'loom/fix-login', files }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 12));
    const diff = await main.api.invoke('sessions.mergeRequestDiff', { id });
    expect(diff.files).toHaveLength(100);
    expect(diff.moreFiles).toBe(true);

    forge([]);
    await expect(main.api.invoke('sessions.mergeRequestDiff', { id })).rejects.toThrow('Not Found (HTTP 404)');
  });
});
