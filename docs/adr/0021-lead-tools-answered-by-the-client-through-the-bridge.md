# A Lead's tools are answered by the Client, through the bridge

_Its Lead model is superseded by ADR 0023: the bridge, token and tools stay._

A **Lead** (#365) needs tools that return what Loom knows: the Sessions it started, what one of them did, the Session it just started. Loom's tools so far (`link_merge_request`, `link_issue`, `render_html`) return nothing of the sort: `loom-bridge mcp` answers them on its own and Loom acts on seeing the agent call them. Only the Client holds Sessions and their state, so the Lead's tools are answered there.

`loom-bridge mcp` runs inside the **Environment**, started by the agent. Loom passes it, in the MCP server's env, the address of a local socket its Environment's bridge listens on and a token naming the Lead's Session. It relays each call of a Lead tool over that socket to the bridge, which relays it to the Client over the channel it already holds (ADR 0008); the Client answers, and the answer goes back the same way. Without a token, or for a Session that isn't a Lead, the Lead's tools aren't listed.

The socket is TCP on the loopback address (`127.0.0.1`, a port the system picks), which the bridge reports in its handshake and Loom passes as `LOOM_BRIDGE_ADDRESS`; the token is a random one Loom makes each time it starts the Lead's agent, passed as `LOOM_LEAD_TOKEN`. A call is one connection: the call as a line of JSON, then the answer as one. The call names how long the bridge waits for the Client's answer, which Loom passes as `LOOM_LEAD_CALL_TIMEOUT_MS`: longer than the slowest start of a Session, which can wait on `origin` (a Lead told "timed out" while its Session starts anyway would start it again). Claude Code and OpenCode wait hours on an MCP tool call by default, so they never cut in first. The bridge sends it to the Client as a `lead.call` event, and the Client answers with a `lead.answer` request. TCP works the same on Linux, in WSL and on native Windows with Go's standard library alone: a Unix socket needs a short path Windows' temp folders don't promise, and a named pipe exists only on Windows and needs a library. A loopback port is open to every local user's processes, which the token guards against as the consequences below say.

This amends ADR 0006: Loom's tools now hold no knowledge of their own still, but some answer with Loom's own state.

## Considered options

- **The MCP server reads Loom's database itself:** the database is the Client's, on the Client machine (ADR 0007), not in a WSL Environment, and the Client's state isn't all in it.
- **A tool that blocks until something happens to a Session:** keeps the Lead **Working** for as long as it waits, and agents time tools out. Loom tells the Lead instead, with **Lead notifications**.
- **A second MCP server served by the Client:** it would need a way into WSL distros that the bridge already is.

## Consequences

- A Lead's tool calls fail while its Environment's bridge is disconnected from the Client, like everything else in its Session.
- The token is no secret from the Environment's other processes, which can read the agent's env: like **Approval requests**, it guards against mistakes, not attacks.
