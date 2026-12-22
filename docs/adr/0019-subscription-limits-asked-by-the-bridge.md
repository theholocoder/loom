# The bridge asks Claude Code's usage endpoint for its Subscription limits every ten minutes

ADR 0018 had Loom learn Claude Code's **Subscription limits** only from the `_claude/rateLimit` meta of a run, so between runs the usage chip stood still and missed what the account used elsewhere: another Session, Claude Code outside Loom, claude.ai. Loom keeps reading that meta, and also asks what Claude Code's own `/usage` shows, once it has connected to the Environment and checked its billing, then every ten minutes: `GET https://api.anthropic.com/api/oauth/usage`, with the claude.ai login Claude Code keeps in the **Environment** (`.credentials.json` in its config folder, or the macOS login keychain). The bridge does the asking (`claude.limits`), so the token is read where it lives and never reaches main: Loom still holds no provider credentials (ADR 0003). The answer's `five_hour` and `seven_day` windows, and the Fable limit, become a report like a run's. The answer has no Fable window: the Fable limit is a `weekly_scoped` entry of its `limits` array, scoped to a model by its `display_name` (its `id` is `null`), so the bridge passes each such entry on as a `seven_day_<model>` window, the Fable one as `seven_day_fable`. A run's report still names the Fable limit `seven_day_overage_included`. The endpoint's answer covers the whole account, so it replaces what Loom knew; a run's report updates only the windows it has (ADR 0018). Loom saves what it knows, so after a restart the last known limits show until the next answer or run, and forgets it when `auth status` goes from a plan to none. A login that never names a plan, such as a `CLAUDE_CODE_OAUTH_TOKEN`, keeps what its runs report. Loom can't tell two accounts on the same plan apart, so after a switch the old account's Fable limit can stay until the endpoint next answers.

Loom asks only for an **Agent** and Environment worth asking about: one with a **Session** not archived (a Working one too, as that is when the limits move most) and billed through a subscription, as Claude Code's `auth status` last said (ADR 0012's billing check).

## Considered options

- **Only the run's meta** (ADR 0018): no token handling, but out of date between runs and blind to use outside Loom.
- **Main reads the token and asks**: simpler, but the token would cross the bridge and live in main's memory.
- **Refreshing an expired token**: would make Loom a second writer of Claude Code's login. Loom only reads it; Claude Code refreshes it whenever it runs.

## Consequences

- The endpoint is Claude Code's, not a documented API: if it changes, the poll fails, says so once in the log, and the limits fall back to what runs report.
- The endpoint rate-limits: asked every two minutes, as Loom first did, it answered 429 (#351). On a 429 Loom waits for its `Retry-After`, or else 20 minutes, doubling up to an hour, before asking that Agent and Environment again, also when the Environment connects anew; an answer restores the normal pace. It doesn't report the 429, and the limits stay what they last were.
- An expired token gets a refusal until Claude Code next refreshes it; until then the limits are what the last answer or run said.
- An Environment Loom hasn't checked the billing of yet isn't asked until its first usage sync notes it.
- Seam A points the bridge at a local stand-in with `LOOM_TEST_CLAUDE_USAGE_URL`, as it does WSL with `LOOM_TEST_WSL`.
