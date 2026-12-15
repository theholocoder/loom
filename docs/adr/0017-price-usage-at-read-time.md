---
status: amended: Session highlights were removed (#471), with their checks' usage; their old folder still counts as Loom's own
---

# Usage an agent reports no cost for is priced when the Dashboard is worked out

Some agents report tokens but no cost: Claude Code's transcripts carry none (ADR 0012), so its usage is kept with its cost null. OpenCode records $0 for a model whose price it doesn't know, a custom provider's or a gateway's, as for a free one: Loom can't tell them apart, so it keeps no $0 an agent reports as a reported cost: it is null too. Loom prices it from its tokens with a **Model price**: Loom's own, kept in the code for the most used models from the providers' pricing pages (and the date they were checked), or the user's, set in Settings over Loom's. A model is priced under one id whichever agent names it (`modelKey`: no `provider/` prefix, no dated suffix), as the Dashboard already counts it as one model.

The usage tables keep every kind of token per bucket (Session or place × day × model), so the Dashboard prices each bucket as it is worked out, rather than storing a cost. The past is priced too, and a changed price reprices all of its model's usage; the Dashboard is worked out again at once (the `usage` topic).

A bucket is priced as:
- **its reported cost**, if an agent reported one;
- **its tokens at its Model price**, if its cost is null and its model has one: input, output, cache read and cache write each at their own rate, reasoning at the output rate;
- **tokens of unknown cost** otherwise.

## Billing periods

What a subscription includes isn't what the user pays per use. `claude auth status --json` says how Claude Code is signed in: `authMethod: "claude.ai"` with a `subscriptionType` is a subscription's plan, anything else (an API key, Bedrock or Vertex in `apiProvider`) is the API. An agent's usage source may say how it is billed (`AgentUsageSource.billing`), and Loom asks at each reading of its records. Each change is kept as a **Billing period** per agent and Environment (`agent_billing`): since when, and the plan, or none for the API.

A priced bucket is classed by the Billing period in force at the end of its day, through the agent and Environment that ran it: a Session's (its Project's checkout's Environment), a Session highlights check's (its conversation's), or the bucket's own for use outside Loom. Priced on the API, it is an **Estimated cost** and counts in the Dashboard's Cost; priced on a plan, it is **API-equivalent**, and counts in the Cost too, the Dashboard saying how much of it the plan covered: most users run on a subscription and want what their use is worth, not the little it costs them per use. An agent with no billing to tell (OpenCode) is billed by the API.

## Considered options

- **Store a cost when the usage is counted**: rejected. The past would need migrating, and a changed price would leave old usage at the old one.
- **Fetch prices** (models.dev, as OpenCode does): rejected. A network call to a third party, which Loom, with no server, avoids. The user's prices cover what Loom's table lacks or has wrong.
- **Keep OpenCode's $0 as a reported cost**: the first choice, reversed. OpenCode records $0 for every model it has no price for, so usage on a priced model through a gateway, and models the user priced in Settings, counted as free. A local or free model's usage is now of unknown cost, or priced if the user gives it a price.
- **Ask the user how each agent is billed**: rejected. Claude Code says so itself.

## Consequences

- **A Billing period is how Claude Code is signed in when Loom asks**, not how each step was billed. The usage from before Loom first asked takes the first period's billing, and a switch between two readings takes effect at the second.
- **Buckets are per day**: a day with a switch is classed whole by the period in force at its end.
- **A bucket mixing reported and unknown costs** has a null cost already (a null makes the sum null), so it is priced whole from its tokens.
- **The $0 counted before** this was decided became null in a migration.
- **Counted from ACP** (an OpenCode older than its `api` command, ADR 0012), a turn's tokens and the cost reported during it arrive apart: a turn no cost was reported during is of unknown cost. A Subagent's tokens, reported when it ends, are of unknown cost only while its Session has reported none: the cost Claude Code reports covers its Subagents.
- **What a conversation's total has beyond its steps** (OpenCode's title) takes what is left of the total's cost, $0 included, when the total's cost is known: it is filed with its conversation's steps, and a null would price their reported cost from their tokens.
- **The Session header and Session details** still show the reported cost only.
- **Loom's prices go stale** between releases; the date they were checked shows in Settings.
- **Long-context tiers and 1-hour cache writes** aren't priced: the transcripts don't say which applied. Cache writes are at Anthropic's 5-minute rate; OpenAI and Google charge none.
