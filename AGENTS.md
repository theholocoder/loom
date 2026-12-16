# AGENTS.md

## Commits and pull requests

Don't add AI attribution to commits or pull requests: no `Co-Authored-By: Claude` trailer, no "Generated with Claude Code" line.

## Comments

Don't write code comments. Say it with a name, a type or a test instead. The exceptions are a directive a tool reads (`@ts-expect-error`, `//go:build`) and a reason the code can't state: a platform quirk, a protocol requirement, a link to an upstream bug. Never use a comment to describe a past change, to repeat the code, or to justify breaking a rule.

## Working cheaply

- While you work, run only the test file that covers your change, from `apps/client`: `pnpm test:seam-a test/seam-a/<file>.test.ts` or `pnpm test:seam-b test/seam-b/<file>.test.tsx` (seconds). Don't put `--` before the path: the whole seam then runs. Don't run a full seam locally: CI runs every suite on the pull request. Before you push, run the test files that cover your change. The git hooks lint and typecheck: fix what they report, don't skip them with `--no-verify`.
- Once the pull request is open, don't watch CI (`gh pr checks --watch`, polling `gh run`): Loom's babysit tells you when a check fails.
- To review a branch, start with `git diff --stat`, then read the diff one file at a time. Don't print the diff of the whole branch.
- Search `CONTEXT.md`, `docs/adr/` and `docs/development.md` for the entry you need (`grep -n`), then read those lines. Don't print them whole.
- Read part of a long file (`sessions.ts` is over 2,000 lines): find the line with a search, then read around it.

## Real Claude Code contract tests

Don't run `apps/client/test/claude-code-contract` unless the user asks: each test starts real `claude` sessions on the user's own subscription. Seam A's stand-ins cover day-to-day work. On an integration branch such as `feat/leads`, the real-instance check happens once, at the end, before the PR to `main`.

The suite runs only with `LOOM_CLAUDE_CODE_CONTRACT=1`, and starts at most 30 sessions a run; `LOOM_CLAUDE_CODE_CONTRACT_MAX_SESSIONS` changes the cap. See `docs/development.md`.

## Agent skills

### Issue tracker

Issues are tracked in this repo's GitHub Issues, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five default label names: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Seeing the app run

To see a change in the real app, screenshot it, or explore its UX, follow `.claude/skills/drive-loom/SKILL.md`: it drives the built app headless in a sandbox.
