# Images an agent shows are filed in the Environment and read live

_Its Lead model is superseded by ADR 0023: `LOOM_NESTED_SESSIONS=1` replaces `LOOM_LEAD=1`, and a Session's own Nested sessions' working copies replace a Lead's Sessions'. The Client also answers `render_html` when it is given a file (ADR 0020)._

An agent can show the user images in its answers: with Loom's `show_image` tool, with a Markdown image (`![caption](path)`) in its text, or with ACP `image` blocks in its message. Most are screenshots, the proof of UI work, and an agent can take many in one Session. To keep what Loom stores small, images go only where the agent took them, not into the **Client**:

- **Filed on attach.** When the agent attaches or inlines an image, the bridge copies it into the **Session**'s folder in the **Environment**'s cache, at `<session>/<hash>/<name>`, the same place an **Attachment** the user sends gets its copy. A screenshot saved to the same path on every turn can't overwrite the one shown before, and Loom doesn't rely on the agent picking unique names.
- **Read live.** The conversation keeps only where the copy is. The window asks the bridge for the image each time it shows it, through `files.readImage` and its checks. A copy that is gone shows an "image unavailable" placeholder. An Environment that isn't running shows "Environment not running", and the image once it comes back.
- **Only from the working copy or the temp directory.** Like a **Page**'s images (ADR 0020), plus, for a **Lead**, its Sessions' working copies. The tool refuses anything else, and says why.
- **Kept until Delete.** The Session's folder goes when the Session is deleted, as it does for the user's Attachments. Archiving keeps it.

An ACP `image` block has no file to read later, so the Client keeps it, as it keeps a user's Attachments. Agents seldom send them.

This amends ADR 0006: `show_image` is the fourth of Loom's own tools. Unlike the other three, the Client answers it, as it answers a Lead's tools (ADR 0021), so it can tell the agent why it refused an image. Every Session's Loom tools are now given the bridge's address and a token of their own, as `LOOM_BRIDGE_ADDRESS` and `LOOM_SESSION_TOKEN`; a Lead's also get `LOOM_LEAD=1`, which lists its Lead tools. This amends ADR 0021, whose token was `LOOM_LEAD_TOKEN` and only a Lead's.

Agents still gave the user an image's path rather than showing it (#475), so Loom tells them, three ways:

- **Every Session's Loom tools get instructions**, through `LOOM_MCP_INSTRUCTIONS`: the user can't open local paths and sees an image only when the agent shows it. A Lead's instructions follow these.
- **Claude Code loads `show_image` up front.** It defers MCP tools behind its tool search, so an agent saw only the tool's name. The tool's `_meta` sets `anthropic/alwaysLoad`, so its description is in the prompt from the first turn. Loom's other tools stay deferred.
- **The tool's name and description say when to use it**: `show_image`, not `attach_file`, and a description that starts with "whenever you would give the user an image's path" and has the words a search uses: screenshot, picture, diagram, chart.

An image the agent attaches, or sends as an ACP block, is filed when it does; the Markdown images in its messages are filed when its run ends. Those it attached or sent are listed under the last message of the run, the answer it ends its turn on, and each Markdown image with its own message.

## Considered options

- **Keep a copy in the Client**, as for the user's Attachments: the conversation shows its images forever, but every screenshot of every Session piles up in the Client's data.
- **Read the agent's own file, with no copy**: nothing is stored, but a screenshot the agent writes to the same path again shows the new image in older turns. A hash taken on attach would only replace the wrong image with a placeholder.
- **Ask the agent to save images under unique names**: nothing is copied, but an agent that doesn't follow the instruction overwrites them.

## Consequences

- A conversation's images can't be seen while its Environment isn't running, and are lost for good once the Session is deleted or the cache cleared.
- The Environment's cache grows with every image an agent shows, until its Session is deleted. Clearing Sessions archived for a long time is #450.
- A Delete while the Environment isn't running leaves the folder behind, as it does for the user's Attachments.
