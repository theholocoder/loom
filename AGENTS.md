# AGENTS.md

## Commits and pull requests

Don't add AI attribution to commits or pull requests: no `Co-Authored-By: Claude` trailer, no "Generated with Claude Code" line.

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
