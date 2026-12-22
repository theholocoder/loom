---
status: superseded in part by ADR-0019
---

# Claude Code's Subscription limits come from the wrapper's `_claude/rateLimit` meta

Claude Code reads its account's **Subscription limits** from the `anthropic-ratelimit-unified-*` headers of each response and emits a `rate_limit_event` whenever one moves. `claude-agent-acp` forwards that event's `rate_limit_info` unchanged as `_meta["_claude/rateLimit"]` on a `usage_update`. Loom reads its `unifiedWindows` (`five_hour`, `seven_day`, and `seven_day_overage_included`, which Claude Code calls the Fable limit), each a fraction used and a reset time in epoch seconds, and keeps the latest report per **Agent** and **Environment**, since that is where the account's login lives. A report updates only the windows it has: they come from the headers of one response, and a response need not carry the Fable window, so a window left out says nothing about the account.

## Considered options

- **The wrapper's `/usage` command**: a fuller answer (per-model windows, extra usage), but it is a prompt, so it would show in the conversation or need a hidden run; Loom only gets what a run reports.
- **Calling Anthropic's usage endpoint**: needs the user's OAuth token, which Loom never holds (ADR 0003).

## Consequences

- Limits arrive only while a Claude Code Session runs; between runs they can be out of date, and after Loom restarts they are the last ones it saved. A window whose reset time has passed is left out rather than guessed at.
- The wrapper is pinned (ADR 0014), so Loom doesn't check that the meta is there; a report it can't read is ignored.
