# Claude Code is steered through the wrapper's `_session/steering` extension

ACP has no way to give a running prompt another message: a second `session/prompt` waits behind the first. `claude-agent-acp` adds an extension request, `_session/steering`, which pushes the message into the turn going, and it advertises it in the `initialize` result's `_meta.steering`. Loom steers a Claude Code Session's **Queued message** with it. It always sends `_meta.steering.idleBehavior: "promptRequired"`, so that with no turn going the wrapper hands the message back (`promptRequired`) instead of starting a turn of its own, which Loom couldn't follow: the run's events would arrive with no `session/prompt` for Loom to settle.

## Considered options

- **The wrapper's default idle behaviour** (`startedNewTurn`, a detached prompt): rejected for the reason above.
- **Cancel and prompt again**, as Send now does: interrupts the run, which steering exists to avoid.

## Consequences

- The wrapper is pinned (ADR 0014), so Loom doesn't read its advertisement: a Claude Code Session can always steer, and the contract suite pins the request down against the real wrapper.
- A message joins the transcript only once Claude Code has taken it. One it hands back, or takes into a run Stop then cancels, goes back to its place in the queue: the run's end sends it next, as any Queued message, unless the run was stopped. If the run has ended by then, Background commands and Subagents aside, it is sent at once.
- OpenCode's ACP bridge has no such request: its Sessions keep Send now (ADR 0005).
