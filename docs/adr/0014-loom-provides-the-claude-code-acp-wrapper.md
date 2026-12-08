# Loom provides the ACP wrapper that drives the user's Claude Code

Claude Code speaks ACP only through `claude-agent-acp`, a wrapper around the Claude Agent SDK, which is no use to the user outside Loom. So the user doesn't install it: each Loom release pins one version of it, with the SHA-256 of each platform's standalone binary. The first time Claude Code is found in an Environment, main downloads that binary from the wrapper's GitHub release, checks it, keeps only `claude-agent-acp` (about 107 MB, a Bun executable needing no Node) and installs it in the Environment as it does the bridge (ADR 0008), under `<loom data>/claude-agent-acp/<version>/`, pruning older versions. It always runs with `CLAUDE_CODE_EXECUTABLE` set to the user's own `claude`, so ADR 0003 holds: Loom ships the glue, but drives the user's own install, login, settings, plugins and MCP servers. The Claude CLI the release bundles is thrown away.

Sessions are driven only through the wrapper. For something the wrapper doesn't report, Loom may ask `claude` directly, as it does for its **Subagent types**, if the request:

- only reads, and sends no prompt;
- is for something Loom works without, so that a failure costs only that;
- stays in one module, checked by the Claude Code contract suite.

Once the wrapper reports it, Loom asks the wrapper instead.

## Considered options

- **The user installs it** (`npm i -g @agentclientprotocol/claude-agent-acp`): rejected; Loom would ask the user to set up something only Loom uses, and couldn't pin the version it was tested with.
- **Bundled in Loom's installers**: rejected; over 200 MB more on Windows, which needs the Windows build and the Linux one for WSL, for users who may never run Claude Code.
- **`npx` on each launch**: needs Node and the network in the Environment, and starts slowly.
- **Speaking Claude Code's SDK control protocol directly**: no wrapper, but the protocol is private and changes with Claude Code's releases; the wrapper exists to hide it.

## Consequences

- The first Claude Code Session in an Environment waits for a ~100 MB download; Settings shows its progress and failures on the Environment's agent row.
- The wrapper's version is Loom's, the `claude` it drives is the user's: detection requires a minimum `claude` version, the one the pinned wrapper was tested against.
- With `CLAUDE_CODE_EXECUTABLE` set, the wrapper passes a session's MCP servers on `claude`'s command line. Loom passes only its own, which hold no secrets.
