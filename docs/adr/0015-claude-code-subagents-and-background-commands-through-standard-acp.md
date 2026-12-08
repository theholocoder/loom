# Claude Code's Subagents and Background commands reach Loom through standard ACP, not JetBrains AIR

`claude-agent-acp` reports Subagents and background work in two dialects: the JetBrains AIR extensions, for a client that declares `_meta.jetbrains.air`, and standard ACP for every other client. Loom is not an AIR client. It declares ACP's subagents capability (`clientCapabilities.subagents: {}`) and the terminal channel (`_meta.terminal_output: true`), and reads:

- each Subagent as a session of its own: `subagent_update` on its parent announces it with its description and type and reports its state, the `session_message` of its prompt carries the id of the Agent call that launched it on its parent and, always, the prompt on the Subagent's own session (the first is its prompt, any later one a follow-up), its own model setting names its model, and its traffic, Approval requests and questions come under its session id;
- one Subagent stopped alone with `session/cancel` of its session, which leaves the Session's run and the other Subagents going;
- a **Background command** from its terminal: its result names a `backgroundTaskId`, and its `terminal_exit` comes only when it really ends, after the prompt if need be.

## Considered options

- **AIR, as spec #301 first said** (the AIR subagent `_meta`, async tasks, `_session/async_task/stop`): rejected. With the pinned 0.113.0, checked against the real wrapper, `_session/async_task/stop` answers `{stopped:false}` for a Subagent, which it never treats as an async task, and the AIR subagent form grants no stop. AIR's async tasks would report Background commands, but declaring AIR switches Subagents to that form, so the single stop goes.
- **No subagents capability**: Agent calls stay ordinary tool calls and the wrapper holds the prompt open while Subagents run; there is no single stop either.

## Consequences

- With the terminal channel, the wrapper sends a command's output in `_meta.terminal_output` rather than in the call's content; the adapter reads it there.
- The wrapper hides the Agent call of a Subagent it reports as a session, so Loom draws that call's card itself from the launch `session_message`. A call an Approval request showed first stays shown, and names its Subagent in a `session` content block: Loom links the two by that block only, never by the call's description, which two calls can share. A launch whose Subagent the wrapper never reports stays an ordinary tool call.
- Loom can't stop one Background command alone: only AIR's async tasks could. A Background command ends with the agent's process, though (checked against the real wrapper), so **Stop**, while only Background commands run, stops that process as an idle stop does and the next message resumes the conversation. A command that never ends, such as a dev server, keeps the Session Working until then.
