# A Fork uses the agent's own, or a transcript in the first prompt

A **Fork** starts a **Session** that goes on from an earlier message of another one, most often to try another **Agent** or model. The user sees the earlier conversation because Loom copies it into the new Session's history. The agent has to know it too, and Agents keep their conversations in formats of their own that no other Agent reads.

When the Agent stays the same, Loom asks it to fork its own conversation (ACP `session/fork`), which keeps all it knew, tool results included:

- **Claude Code** forks at any agent message, in any folder. `claude-agent-acp` takes the id of the message to go through, so Loom keeps that id with each agent message in the conversation.
- **OpenCode** forks only its whole conversation, and only in the same folder, so Loom asks it only when the Fork is at the end of the conversation, in the same working copy, while the source isn't running.

In every other case, and when the Agent refuses, Loom puts the earlier conversation in the first prompt, as context the user's message comes after. It holds what was said and which tools ran, not their results. Past 64,000 characters it keeps the first turn and the latest ones, and the whole of it goes into a file in the **Environment**'s cache folder, whose path the prompt gives. A slash command must come first in a prompt, so when the first message is one, the conversation goes with the next message that isn't.

## Considered options

- **Always a transcript:** one way for all Agents, but Claude Code to Claude Code, the common case, would lose the tool results it could have kept.
- **Only the Agent's own fork:** no Fork to another Agent, which is much of the reason to fork.
- **Ask an agent for a summary to hand over:** shorter, but it costs a run before the user's first message, and the user can't see what it dropped.
- **Write the other Agent's conversation files:** private formats that change with each release.

## Consequences

- A Session from before this change has no message ids, so a Fork of it gets the transcript. So does a Fork of a Fork whose agent hasn't been given its own earlier conversation yet.
- The user isn't told which way was used: both show the same conversation.
- The copied conversation costs tokens again with the first message, but its earlier usage stays the source's: Loom doesn't count it twice. Claude Code marks each line it copies with the conversation it came from (`forkedFrom`), and the bridge leaves those steps out: the last one bears the time of the fork, so ADR 0012's comparison by time would miss it.
- A Fork outlives its source: the copied history and its **Attachments** are the Fork's own.
