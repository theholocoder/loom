<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo.svg" width="96" height="96" alt="Loom">
  </picture>
</p>

<h1 align="center">Loom</h1>

<p align="center">One window for all your coding agents, across all your projects.<br>Loom shows you the sessions that need you, and keeps the rest out of the way.</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/session-dark.png">
    <img src="docs/screenshots/session-light.png" alt="A Session in Loom: the Inbox, the conversation and the Changes Panel">
  </picture>
</p>

## What it is

Loom is a desktop app that runs AI coding agents on your own machine. Each piece of work is a **Session**: one agent conversation, in its own git worktree of a **Project** (a git checkout you add). You can have many Sessions going at once, on as many Projects as you like.

A Session is either **Working** (the agent is busy) or **Waiting** (it needs you: it finished, asked a question, wants an approval, hit an error or got stuck). The **Inbox** lists only the Waiting ones, grouped by Project, so you go from one thing that needs you to the next instead of watching terminals.

Loom has no server and no account of its own. It drives the agents you already have installed, with your own logins, settings and MCP servers, and reaches GitHub and GitLab through your own `gh` and `glab` logins.

## Features

- **Claude Code and OpenCode**: each Session runs on the agent you pick when you start it, the Project's default unless you choose another. Subagents and background runs show in the Session, and on Claude Code a message queued while the agent works can steer its current turn.
- **Inbox of Waiting Sessions**, with unread markers, Snooze, Archive and Undo. Move through it with `j` and `k`.
- **One worktree per Session**, on a new or an existing branch, or in the checkout itself.
- **Approvals and questions**: in Supervised mode the agent pauses before it acts outside its working copy, and you approve once, for the Session, or deny with a reason. Full access approves everything it asks.
- **Attachments**: paste or drop images and files of up to 1 GiB into the prompt; images and text files show a preview, opened with a click.
- **Changes Panel**: the Session's diff against its base, with comments on the lines you pick that go out with your next message, and a full-size Review mode.
- **Merge requests** on GitHub and GitLab: create or link one, read its checks and reviews, reply to and resolve review threads, squash and merge.
- **Babysit**: Loom watches a Session's open Merge request and brings it back to the Inbox on new reviews, failed checks, conflicts, or a branch the Forge won't merge until it is brought up to date with its target. It can prompt the agent for you.
- **Issues**: start a Session from an issue and keep it open in a Panel beside the conversation.
- **Terminal** in the Session's working copy, plus "Open in editor" with your own editor.
- **Panels** (Changes, Merge request, Issue, Highlights, Terminal) that you arrange in a Side area and a Dock.
- **Command palette** and search across every conversation.
- **Usage dashboard** per Project, counted from the agents' own records, so it includes Subagents, background runs and use outside Loom.
- **Updates itself**, desktop notifications, five themes, and remappable keyboard shortcuts.

<table>
  <tr>
    <td align="center" width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/approval-dark.png">
        <img src="docs/screenshots/approval-light.png" alt="An Approval request">
      </picture>
      <br>The agent asks before it acts outside its working copy.
    </td>
    <td align="center" width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/merge-request-dark.png">
        <img src="docs/screenshots/merge-request-light.png" alt="The Merge request Panel">
      </picture>
      <br>A Session's Merge request, with its checks and reviews.
    </td>
  </tr>
</table>

<p align="center"><sub>The screenshots show Loom's test sandbox, where a scripted agent stands in for a real one, in the Paper and Nord themes.</sub></p>

## Requirements

- **Linux** (x64, glibc 2.28 or newer: RHEL 8, Ubuntu 20.04, Debian 10 and later) or **Windows** (x64). On Windows, a Project can live on Windows itself or in a WSL distro, where Loom installs and updates its own bridge. macOS is not supported yet.
- **git**.
- At least one agent, installed and signed in:
  - **[Claude Code](https://claude.com/claude-code)** 2.1.332 or newer (`claude auth login`). Loom downloads the ACP wrapper it drives Claude Code through (about 107 MB, once per version), so there is nothing else to install.
  - **[OpenCode](https://opencode.ai)** 2.1.4 or newer.
- **`gh`** and/or **`glab`**, signed in, for the Merge request and issue features on GitHub and GitLab. Loom works without them, with those features off.

## Installation

Download the latest release from the [releases page](https://github.com/theholocoder/loom/releases): the AppImage for Linux (`chmod +x` it, then run it) or the installer for Windows. Loom updates itself from there.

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
2. Add a Project (`Ctrl O`): pick a git checkout on your machine.
3. Start a Session (`Ctrl N`): choose the Project, type what you want done, and send.
4. Carry on with something else. The Session shows up in the Inbox when it needs you.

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
| `d` | Toggle the diff |
| `Ctrl Shift M` | Show or create the Merge request |
| `` Ctrl ` `` | Toggle the terminal |
| `Ctrl ,` | Settings |

Most of them can be remapped in Settings.

## Privacy

Release builds report Loom's own errors and crashes to Sentry, scrubbed of anything you work on: no conversations, Projects, repositories, files, paths or people. Feedback you send from Loom goes there too. Set `LOOM_SENTRY=0` to turn reporting off.

## Development

To work on Loom itself, see [docs/development.md](docs/development.md): the repository layout, the common tasks and the test suites.
