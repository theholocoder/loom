<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo.svg" width="96" height="96" alt="Loom">
  </picture>
</p>

<h1 align="center">Loom</h1>

<p align="center">One window for all your coding agents, across all your projects.<br>Loom shows you the sessions that need you, and keeps the rest out of the way.</p>

<p align="center">
  <a href="docs/screenshots/session-light.png">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/session-dark.png">
      <img src="docs/screenshots/session-light.png" alt="A Session in Loom: the Inbox, the conversation and the Merge request Panel">
    </picture>
  </a>
</p>

## What it is

Loom is a desktop app that runs AI coding agents on your own machine. Each piece of work is a **Session**: one agent conversation, in its own git worktree of a **Project** (a git checkout you add, or a plain folder, where Sessions work in the folder itself). You can have many Sessions going at once, on as many Projects as you like.

A Session is either **Working** (the agent is busy) or **Waiting** (it needs you: it finished, asked a question, wants an approval, hit an error or got stuck). The **Inbox** lists only the Waiting ones, most recent first, each with its Project's avatar, so you go from one thing that needs you to the next instead of watching terminals.

Loom has no server and no account of its own. It drives the agents you already have installed, with your own logins, settings and MCP servers, and reaches GitHub and GitLab through your own `gh` and `glab` logins.

## Features

### Sessions and the Inbox

- **Inbox of Waiting Sessions**, with unread markers, Snooze, Archive and Undo. Move through it with `j` and `k`. A Session whose Merge request only waits on its reviewers moves to its own *Pending approval* section, and comes back when there is news. Pin a Session to keep it at the top of its section.
- **Claude Code and OpenCode**: each Session runs on the agent you pick when you start it, the Project's default unless you choose another, with its model, Effort and Primary agent (Build, Plan or your own) in one selector. Settings has an Agents page to turn each one on or off, see its version and whether it is signed in, and point Loom at another binary.
- **One worktree per Session**, on a new or an existing branch, or in the checkout itself, set up in one card with the prompt, along with the Project and an issue.
- **Across your machines**: link your Looms and run Sessions on another machine from the window in front of you. The same repository on several machines is one Project, a missing one can be cloned there, and Loom can update a linked machine for you. See [Use several machines](docs/linked-machines.md).
- **Worktree script**: each Project can have a script, such as `pnpm install`, that Loom runs in every worktree it creates, before the agent starts. If it fails, the agent starts anyway and is told why.
- **Nested sessions** (experimental, off by default): a Session can start other Sessions for separate pieces of work, follow them, and bring their decisions back to you.
- **Drafts**: a prompt you typed and didn't send stays with its Session, marked with a pencil in the sidebar, until you quit Loom. The New Session form keeps one too, and discarding it can be undone.
- **Smart names**: a model names each new Session, and the branch of its new worktree, from your first message. Off until you turn it on in Settings.
- **Cleanup**: Loom can delete a merged Session's branch, archive Sessions left Waiting for a number of days, and remove the worktrees a crash left behind. All of it is off until you turn it on in Settings.

### Working with the agent

- **Approvals and questions**: in Supervised mode the agent pauses before it acts outside its working copy, and you approve once, for the Session, or deny with a reason. Full access approves everything it asks. Its questions show as a form above the composer.
- **A readable conversation**: the agent's answer stays in view, and a finished turn's tool calls, thoughts and Subagents fold into one line, such as "Worked · 6 calls", that opens to all of them. Each message says when it was said, and a Compaction shows as a divider.
- **Browser Panel**: a web page you and the agent share, in each Session on this machine. The agent opens the app it works on, reads it and uses it while you watch, and you can take control at any time or pick an element to send it. It asks before it uses a site that isn't served on your machine. Turn it off in Settings.
- **Subagents and background runs** show in the Session, each with its prompt and the tokens it used. Type `@` to ask for one by type. On Claude Code, a message queued while the agent works can steer its current turn.
- **Pages**: the agent can show you a chart, a table or a small app as live HTML right in the conversation, sandboxed away from Loom and your files. It can also show images, such as a screenshot of its work, in its answers.
- **Attachments**: paste or drop images and files of up to 1 GiB into the prompt; images and text files show a preview, opened with a click.
- **Usage at a glance**: the context used and, on Claude Code, what is left of your 5-hour and weekly subscription limits, with when they reset. When Claude Code stops at a limit, Loom can continue the Session once the limit resets.
- **Your own commands**: type `!` in a Session's composer to run a shell command in its working copy. The result shows in the conversation and goes to the agent with your next message, unless you exclude it.

### Reviewing and shipping

- **Changes Panel**: the Session's diff against its base, with comments on the lines you pick that go out with your next message, and a full-size Review mode.
- **Merge requests** on GitHub and GitLab: create or link one, see what blocks the merge, read its checks and reviews, reply to and resolve review threads, squash and merge. With Auto-merge on, Loom merges it once everything is green.
- **Babysit**: Loom watches a Session's open Merge request and brings it back to the Inbox on new reviews, failed checks, conflicts, or a branch the Forge won't merge until it is brought up to date with its target. It can prompt the agent for you.
- **Issues**: start a Session from an issue and keep it open in a Panel beside the conversation.
- **My merge requests and My issues**: two screens, opened from the sidebar, list the open merge requests you opened, are assigned to or are asked to review, and the open issues assigned to you, across your GitHub and GitLab accounts.

### Around the conversation

- **Terminal** in the Session's working copy, "Open in editor" with your own editor, and the dev servers and containers the Session started, listed and stopped from its header.
- **Command palette** and search across every conversation.
- **Panels** (Changes, Merge request, Issue, Skills, Terminal) that you arrange in a Side area and a Dock.
- **Usage dashboard** per Project, counted from the agents' own records, so it includes Subagents, background runs and use outside Loom, priced where the agent reports no cost.
- **Updates itself**, desktop notifications, five themes, accent colours, and remappable keyboard shortcuts.

<table>
  <tr>
    <td align="center" width="50%">
      <a href="docs/screenshots/approval-light.png">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/approval-dark.png">
          <img src="docs/screenshots/approval-light.png" alt="An Approval request">
        </picture>
      </a>
      <br>The agent asks before it acts outside its working copy.
    </td>
    <td align="center" width="50%">
      <a href="docs/screenshots/changes-light.png">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/changes-dark.png">
          <img src="docs/screenshots/changes-light.png" alt="The Changes Panel">
        </picture>
      </a>
      <br>A Session's changes: comment on a line, and it goes out with your next message.
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <a href="docs/screenshots/page-light.png">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/page-dark.png">
          <img src="docs/screenshots/page-light.png" alt="A Page the agent rendered in the conversation">
        </picture>
      </a>
      <br>A chart the agent drew as a Page, live in the conversation.
    </td>
    <td align="center" width="50%">
      <a href="docs/screenshots/dashboard-light.png">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dashboard-dark.png">
          <img src="docs/screenshots/dashboard-light.png" alt="The usage dashboard">
        </picture>
      </a>
      <br>The usage dashboard, counted from the agents' own records.
    </td>
  </tr>
</table>

## Requirements

- **Linux** (x64, glibc 2.28 or newer: RHEL 8, Ubuntu 20.04, Debian 10 and later) or **Windows** (x64). On Windows, a Project can live on Windows itself or in a WSL distro, where Loom installs and updates its own bridge. Builds for **macOS** (Apple Silicon and Intel) are experimental: see [macOS](#macos-experimental).
- **git**.
- At least one agent, installed and signed in:
  - **[Claude Code](https://claude.com/claude-code)** 2.1.332 or newer (`claude auth login`). Loom downloads the ACP wrapper it drives Claude Code through (about 107 MB, once per version), so there is nothing else to install.
  - **[OpenCode](https://opencode.ai)** 2.1.4 or newer.
- **`gh`** and/or **`glab`**, signed in, for the Merge request and issue features on GitHub and GitLab. Loom works without them, with those features off. `glab` must be 1.37.0 or newer. Some distribution packages are older: Debian bookworm-backports ships 1.33 and Ubuntu 24.04 ships 1.36. Install `glab` from [its releases](https://gitlab.com/gitlab-org/cli/-/releases) instead.

## Installation

Download the latest release from the [releases page](https://github.com/theholocoder/loom/releases). On Linux and Windows, Loom checks for a new version every hour and downloads it in the background; it installs when Loom quits, or at once from "Restart to update" in the sidebar.

### Linux

Loom ships as an AppImage: a single file that runs on its own, with nothing to install. It needs to be made executable first:

```bash
chmod +x Loom-*-x86_64.AppImage
./Loom-*-x86_64.AppImage
```

It runs from wherever you downloaded it, but as Loom updates that file in place, it is better kept somewhere it will stay. For instance, to run it as `loom` from your terminal (`~/.local/bin` is on the `PATH` of most distributions):

```bash
mkdir -p ~/.local/bin
mv Loom-*-x86_64.AppImage ~/.local/bin/loom
loom
```

If it refuses to start with an error about FUSE, install FUSE 2: `libfuse2` on Debian and Ubuntu (`libfuse2t64` from Ubuntu 24.04), `fuse-libs` on Fedora and RHEL.

### Windows

Run the installer: it installs Loom for your user only, without admin rights, and starts it.

### macOS (experimental)

The macOS builds are new and barely tested, and Apple has not checked them: Loom has no Apple Developer certificate yet. They need macOS 13 or newer.

1. Download the `dmg` for your Mac: `Loom-<version>-arm64.dmg` for Apple Silicon (M1 and later), `Loom-<version>-x64.dmg` for Intel.
2. Open it and drag Loom to Applications.
3. Open Loom. macOS blocks it the first time.
4. In System Settings > Privacy & Security, click **Open Anyway** next to the message about Loom.

If macOS says instead that Loom is damaged, remove the mark it puts on downloads, then open Loom again:

```bash
xattr -dr com.apple.quarantine /Applications/Loom.app
```

Loom does not update itself on macOS. To install a new version, download its `dmg`, replace Loom in Applications, and allow it again the same way.

### From source

Tool versions (Node 24, pnpm 10, Go 1.27, just) are pinned in `mise.toml`, so with [mise](https://mise.jdx.dev) installed:

```bash
git clone https://github.com/theholocoder/loom.git
cd loom
mise install        # the pinned tools, just among them
just install        # the dependencies
just dev            # build the bridge and start Loom
```

## Getting started

1. Start Loom. The welcome screen says which agents it found and whether each is ready.
2. Add a Project (`Ctrl O`): pick a git checkout, or any folder, on your machine.
3. Start a Session (`Ctrl N`): choose the Project, type what you want done, and send.
4. Carry on with something else. The Session shows up in the Inbox when it needs you.

### Several machines

To run Sessions on another of your machines, see [Use several machines](docs/linked-machines.md).

### Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl K` | Command palette |
| `Ctrl ?` | List every shortcut |
| `Ctrl N` | New Session |
| `Ctrl Shift N` | New Session from an issue |
| `Ctrl O` | Add a Project |
| `j` / `k` | Next / previous Waiting Session |
| `Ctrl 1…9` | Open the nth Session of the Inbox |
| `r` | Reply |
| `e` | Archive |
| `u` | Mark unread |
| `Ctrl Z` | Undo the last action |
| `d` | Toggle the diff |
| `Ctrl Shift D` | Review mode for the Changes |
| `Ctrl Shift M` | Show or create the Merge request |
| `` Ctrl ` `` | Toggle the terminal |
| `Ctrl B` / `Ctrl Shift B` | Toggle the Side area / the Inbox |
| `Ctrl Shift O` | The conversation's Outline |
| `Ctrl I` | Session details |
| `Ctrl Shift E` | Open in editor |
| `Ctrl Shift Enter` | Retry the last prompt |
| `Ctrl ,` | Settings |

Most of them can be remapped in Settings, where the single-key ones can also be turned off.

## Privacy

Release builds report Loom's own errors and crashes to Sentry, scrubbed of anything you work on: no conversations, Projects, repositories, files, paths or people. Feedback you send from Loom goes there too. Set `LOOM_SENTRY=0` to turn reporting off.

## Development

To work on Loom itself, see [docs/development.md](docs/development.md): the repository layout, the common tasks and the test suites.
