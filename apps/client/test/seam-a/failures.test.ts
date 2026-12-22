import { describe, expect, it } from 'vitest';
import { commandFailure, describeFailure } from '../../src/main/environments/failures';
import { splitDetails, UserError } from '../../src/shared/errors';

const result = (command: string, stderr: string, exitCode: number) => ({ path: `/usr/bin/${command}`, exitCode, stdout: '', stderr });
const failed = (command: string, stderr: string, exitCode = 128) => splitDetails(describeFailure(command, result(command, stderr, exitCode)));

describe('why git or a Forge CLI failed, in a sentence', () => {
  it.each([
    ['git', 'fatal: not a git repository (or any of the parent directories): .git', "it isn't in a git repository"],
    ['git', "fatal: a branch named 'loom/fix-it' already exists", 'there\'s already a branch named "loom/fix-it"'],
    ['git', "fatal: 'main' is already checked out at '/home/dev/billing-api'", '"main" is already checked out in /home/dev/billing-api'],
    ['git', "fatal: 'main' is already used by worktree at '/home/dev/billing-api'", '"main" is already checked out in /home/dev/billing-api'],
    ['git', "fatal: '/home/dev/worktrees/fix-it' already exists", "there's already a folder at /home/dev/worktrees/fix-it"],
    ['git', 'fatal: invalid reference: origin/nope', 'there\'s no branch or commit "origin/nope"'],
    ['git', "fatal: ambiguous argument 'nope': unknown revision or path not in the working tree.\nUse '--' to separate paths from revisions", 'there\'s no branch or commit "nope"'],
    ['git', "fatal: Not a valid object name: 'nope'.", 'there\'s no branch or commit "nope"'],
    ['git', "fatal: Unable to create '/home/dev/billing-api/.git/index.lock': File exists.\n\nAnother git process seems to be running in this repository", 'another git command is running there, or one stopped and left /home/dev/billing-api/.git/index.lock behind; wait for it, or delete that file'],
    ['git', "fatal: '/srv/gone.git' does not appear to be a git repository\nfatal: Could not read from remote repository.", "the repository wasn't found, or you don't have access to it"],
    ['git', "fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com", "couldn't reach github.com: check your network connection"],
    ['git', "ssh: Could not resolve hostname gitlab.example.org: Name or service not known\nfatal: Could not read from remote repository.", "couldn't reach gitlab.example.org: check your network connection"],
    ['git', 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.', 'the server refused your SSH key'],
    ['glab', 'ERROR  \n          \n  Get "https://gitlab.example.org/api/v4/projects/7/pipelines/1/jobs?per_page=100": dial tcp: lookup gitlab.example.org: no such host.', "couldn't reach gitlab.example.org: check your network connection"],
    ['glab', 'ERROR  \n          \n  Get "https://gitlab.example.org/api/v4/projects/7/pipelines/1/jobs?per_page=100": read tcp 10.0.0.2:51234->10.0.0.1:443: read: connection reset by peer.', "couldn't connect to the server: check your network connection"],
    ['glab', 'ERROR  \n          \n  Get "https://gitlab.example.org/api/v4/projects/7/pipelines/1/jobs?per_page=100": context deadline exceeded (Client.Timeout exceeded while awaiting headers).', "couldn't connect to the server: check your network connection"],
    ['gh', 'Post "https://api.github.com/graphql": net/http: TLS handshake timeout', "couldn't connect to the server: check your network connection"],
    ['glab', 'ERROR  \n          \n  Get "https://gitlab.example.org/api/v4/projects/7/merge_requests/3": dial tcp: lookup  \n  gitlab.example.org: no such host.', "couldn't reach gitlab.example.org: check your network connection"],
    ['glab', 'ERROR  \n          \n  Get "https://gitlab.example.org/api/v4/projects/7/merge_requests/3": net/http: TLS  \r\n  handshake timeout.', "couldn't connect to the server: check your network connection"],
    ['gh', 'Get "https://api.github.com/repos/a/b/pulls/1": unexpected EOF', "couldn't connect to the server: check your network connection"],
    ['glab', 'Get "https://gitlab.example.org/api/v4/user": EOF', "couldn't connect to the server: check your network connection"],
    ['git', "fatal: could not read Username for 'https://github.com': terminal prompts disabled", "the server didn't accept your credentials"],
    ['git', "fatal: '/home/dev/worktrees/fix-it' contains modified or untracked files, use --force to delete it", 'it has changes that would be lost'],
    ['git', 'Auto-merging a.txt\nCONFLICT (content): Merge conflict in a.txt\nAutomatic merge failed; fix conflicts and then commit the result.', 'there are merge conflicts to resolve'],
    ['gh', 'GraphQL: Pull Request has merge conflicts (mergePullRequest)', 'there are merge conflicts to resolve'],
    ['gh', 'X Pull request a/b#401 is not mergeable: the merge commit cannot be cleanly created.\nTo have the pull request merged after all the requirements have been met, add the `--auto` flag.', 'there are merge conflicts to resolve'],
    ['glab', 'ERROR  \n          \n  Merge conflicts exist; resolve the conflicts and try again, or merge  \n  locally.', 'there are merge conflicts to resolve'],
    ['gh', 'To get started with GitHub CLI, please run:  gh auth login', "gh isn't signed in: run `gh auth login`"],
    ['glab', 'ERROR: 401 Unauthorized', "glab isn't signed in: run `glab auth login`"],
    ['gh', 'GraphQL: Could not resolve to a PullRequest with the number of 99. (repository.pullRequest)', "there's no such pull request"],
    ['gh', 'gh: Not Found (HTTP 404)', "it wasn't found, or you don't have access to it"],
    ['gh', 'API rate limit exceeded for user ID 1. (HTTP 403)', 'the Forge API rate limit is used up: try again in a while'],
  ])('%s: %s', (command, stderr, sentence) => {
    expect(failed(command, stderr)).toEqual({ message: sentence, details: stderr });
  });

  it.each([
    ['gh', 'GraphQL: Pull Request has merge conflicts (mergePullRequest)'],
    ['glab', 'merge conflicts exist; resolve the conflicts and try again, or merge locally'],
  ])('expects %s to refuse a merge over conflicts', (command, stderr) => {
    const failure = commandFailure(`${command} merge failed`, command, result(command, stderr, 1));
    expect(failure).toBeInstanceOf(UserError);
    expect(splitDetails(failure.message).message).toBe(`${command} merge failed: there are merge conflicts to resolve`);
  });

  it("doesn't take a git hook's check for merge conflicts for a conflict", () => {
    const stderr = 'lint: 2 errors\nCheck for merge conflicts: passed';
    expect(failed('git', stderr, 1)).toEqual({ message: 'lint: 2 errors', details: stderr });
  });

  it("gives the first line of a message it doesn't know, without the tool's prefix, and all of it as Details", () => {
    const stderr = 'GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)';
    expect(failed('gh', stderr, 1)).toEqual({ message: 'Head branch was modified. Review and try the merge again', details: stderr });
    expect(failed('git', 'fatal: something new\nhint: and a hint')).toEqual({ message: 'something new', details: 'fatal: something new\nhint: and a hint' });
    const hookFailure = ".git/hooks/pre-commit: line 3: unexpected EOF while looking for matching `\"'\n.git/hooks/pre-commit: line 4: context deadline exceeded";
    expect(failed('git', hookFailure, 1)).toEqual({ message: ".git/hooks/pre-commit: line 3: unexpected EOF while looking for matching `\"'", details: hookFailure });
  });

  it("gives the line after glab's ERROR heading when it doesn't know the message", () => {
    const stderr = '          \n   ERROR  \n          \n  Get "https://gitlab.example.org/api/v4/projects/7/pipelines/1/jobs?per_page=100": tls: failed to verify certificate.              \n';
    expect(failed('glab', stderr, 1)).toEqual({
      message: 'Get "https://gitlab.example.org/api/v4/projects/7/pipelines/1/jobs?per_page=100": tls: failed to verify certificate',
      details: stderr.trim(),
    });
  });

  it('says only the exit code when nothing was printed', () => {
    expect(failed('git', '', 1)).toEqual({ message: 'git exited with code 1' });
  });
});
