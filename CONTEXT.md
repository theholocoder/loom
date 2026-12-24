# Loom

A local desktop workspace for AI-assisted software development: coding agents do the work on the developer's machine, and Loom keeps everything there, with no server or account of its own.

## Language

**Project**:
A git checkout, or a folder without git, the user has added to Loom on their machine, either an existing folder or a fresh clone. It belongs to that machine only: a repository added on several **Linked machines** is one Project on each, with its own settings. Loom shows those as one, recognised by the host and repository of their `origin`, under this machine's name, colour and avatar for it when it is here too; one without an `origin` stays apart, and two Projects of one machine never merge: only the first one of each machine joins the others. Without git, its **Sessions** all work in the folder itself (its checkout), and nothing that needs git shows: branches, worktrees, Changes, issues and **Merge requests**. Loom offers to initialize git when the folder is added and in the Project's settings, and notices a repository made there, or removed, by other means. The user can rename it, and pick its colour (the same wherever it shows), its avatar (characters, or an image Loom keeps its own copy of), its **Default agent** and that agent's default model and **Effort** (what its new **Sessions** start on) and its default branch (over git's own, `origin`'s: what its new worktree **Sessions** branch from, and what a **Session**'s Changes compare with when where its branch started isn't known), the working copy its new **Sessions** start on (a new worktree, an existing one, or the checkout's branch), and whether the Dashboard shows it on its own or in "Other projects" (then leaving its **Sessions** out of the top Sessions). **Forge** features (starting a **Session** from an issue, **Merge requests**, **Babysit**) are available only when its remote is on a Forge the user is signed in to with that Forge's CLI.
_Avoid_: Repo, workspace, delete (a Project is **Removed**, never deleted)

**Removed** (Project):
A **Project** the user took out of Loom: hidden everywhere but the history, its **Sessions** all **Archived** and kept read-only (they can't be reopened), its usage kept. Its checkout folder stays on disk. Adding a checkout of it again offers to restore it, with its Sessions and settings. Loom recognises it by its *identity*: the host and repository of its `origin`, or else its **Environment** and path. Two Projects in use may share an identity.

**Session**:
A unit of work on a **Project**: one agent conversation in a working copy, either a git worktree of the **Project**'s checkout (a *worktree Session*: a new one Loom makes, or one that already exists) or the **Project**'s checkout itself (a *checkout Session*), optionally linked to an issue and a merge request. The Session's branch is whatever its working copy has checked out at the moment; it may change during the Session. Several checkout Sessions may share the checkout, and several worktree Sessions one worktree: archiving or deleting one of them leaves a shared worktree to the others, and only the last one removes it. A Session is private to its user and lives only on the machine where it was created: its agent, files and history stay there. The user's **Linked machines** show it and act on it too, under its machine's name.
_Avoid_: Discussion, chat, thread

**Nested session**:
A **Session** that another Session of its **Project**, its **Parent session**, started and follows for the user, so the user talks to one conversation about any number of pieces of work. It works on a new branch from its Parent session's branch, merged back into it, in its Parent session's working copy, or in the checkout (unrelated issues side by side). It is a Session like any other: in the **Inbox** and its sections by the same rules, counted there once like any other, and able to start Nested sessions of its own, which join the same **Session tree**. A Session acts only on its own Nested sessions (it starts, messages, stops and archives them) and hears only of them, through **Nested session notifications**, but never decides for the user: what to build, and every choice its instructions and the user's messages don't settle, comes back to the user. A Nested session's questions and **Approval requests** also show in the conversation of the first Session of its Session tree, for the user alone to answer, and it sends no desktop **Notification**. Archiving or deleting a Session archives or deletes its Nested sessions, and theirs, once the user confirms: all of them, or none. Experimental: off until turned on in Settings; then every Session can start them, on Loom's instructions followed by the user's **Delegation instructions**.
_Avoid_: Lead, child session, sub-session, Subagent (an agent's own, inside one Session)

**Parent session**:
The **Session** that started a **Nested session**: the one Loom tells about it, the only one that can act on it, and the one whose archiving or deleting takes it along. The first Session of a **Session tree** has none. Each message it sends its Nested session (the first one too) reaches the agent with a note naming it, not the user, slash commands aside, and the conversation labels it with its name; it may guide the work, but only the user decides.
_Avoid_: Lead, spawner, owner

**Session tree**:
The first **Session** that started **Nested sessions**, with them and theirs. In a sidebar section that holds several of its Sessions, the first one included, they sit under a header named after its first Session, which expands and collapses; a section holding one shows it like any Session, and Archived shows them like any Session. It is no status and has no settings of its own.
_Avoid_: Group, Session group, swarm, family

**Delegation instructions**:
What the user tells every **Session** of a **Project** about how to steer the work it gives **Nested sessions** in their workflow (write the spec first, then the tasks, implement each, review…): the Project's own, or else the default set in Settings.
_Avoid_: Lead instructions

**Nested session notification**:
What Loom tells a **Parent session** about its **Nested sessions** (one finished, failed, asked a question or for an **Approval request**, had news from **Babysit**, was written to by the user, had its **Merge request** merged or closed without merging, or was archived by the user or by Loom after being left **Waiting**), as if it had noticed on its own: not a message, not in the queue, and not in the conversation beyond a small label on the turn it started. Those arriving while the Parent session is **Working** wait for its run to end and go together; it never interrupts a run. A merge that archives the Nested session is one notification, not two; one the Parent session archives itself, or that is archived or deleted along with it, gives none; and undoing an archive takes back what is still held about it, though a merge is still told. While the experiment is off, they wait until it is on again. After 10 turns in a row started by them without a message from the user, the Parent session goes **Waiting** instead.
_Avoid_: Lead notification, system message, event, auto-prompt (that is **Babysit**'s, and a message)

**Delegation report**:
What a **Parent session** tells Loom, before it ends a turn, about how much that turn needs the user: nothing to tell, an update, or needs the user (to decide, answer or act), with a one-line note. Loom shows a turn that needs the user in full, marked as needing them until they write. It folds the other turns **Nested session notifications** started into a quiet log of their notes, each turn in full a click away; such a turn ended without a report is an update, and one with news of a failed **Session** needs the user whatever it said. A turn that answers the user's own message is always shown in full, and needs the user only when its report says so. The conversation can be narrowed to what needs the user, with the open questions and **Approval requests** of **Nested sessions** shown in it.
_Avoid_: Lead report, triage, priority, importance

**Client**:
The desktop application on a developer's machine, where Sessions, codebases and agents live. It is all of Loom: there is no server. Clients of the same user can link to each other directly (**Linked machine**).

**Linked machine**:
Another of the user's machines, whose **Client** this one is linked to over a private network. A link starts with a one-time code shown on one machine and typed on the other, gives access one way unless the user asks for both, and is managed in Settings. Its **Sessions** and **Projects** show beside this machine's own, wearing its name, and the user does there almost all they do here; the sidebar can be filtered to one machine. A new Session starts on the machine picked beside its working copy, among those that have the Project and those Loom can clone it on (**Clone elsewhere**): Loom offers the last one used for it from this Client, and when that one is away, no longer has the Project or can't read the issue asked for, another one, saying so. A fork stays on its Session's machine. When two versions of Loom are too far apart, each place where the machine's Sessions would show says which machine to update. Its own Loom still runs them: this one shows them and passes on what the user does. A **Project** missing there can be **cloned elsewhere**, and its Loom updated from here. Not offered from here: adding a folder it already has, the Browser Panel, opening its servers' ports, opening in an editor or a terminal app, picking a Project's avatar image, its **Schedules**, and its usage in the Dashboard. Desktop notifications are about this machine's own Sessions only; the question asked before quitting also counts the clones this Loom hasn't finished on other machines. When it drops, its open Session says "Reconnecting" and holds sending, the **Draft** kept; after about a minute offline its Sessions and Projects are hidden until it is back.
_Avoid_: Remote, host, server, peer, node, paired device

**Clone elsewhere**:
A clone of a **Project** on another **Linked machine**, or from one of them on this machine, so that a **Session** can start there. The machine it goes to runs `git clone` itself, from the Project's `origin`, with its own git sign-in: Loom sends no credentials. It goes in the *Projects folder* of that machine's settings unless the user picks another. The new Project takes the name, colour and branch prefix of the first. The user ticks which files git ignores go along, `.env` files being ticked to start with. It starts from the New Session form, which until then shows only what is known of that machine, its agents, and starts from the default branch with the agent's default model. The first prompt waits for the clone, then starts on its own; when it fails, the prompt is kept and the user can try again or go back to the form.
_Avoid_: Sync, mirror, copy (of a Project)

**Environment**:
Where a **Project** checkout's development work runs on a **Client** machine: the machine's native OS, or one WSL distro on Windows. Each **Linked machine** has its own; Settings lists only this machine's. The agent, git and the **Forge** CLIs of that checkout's **Sessions** all run inside it.
_Avoid_: Host, runtime, target

**Agent**:
The coding agent a **Session** runs on (OpenCode, or Claude Code beside it), installed on the developer's machine and signed in to their own model providers. Loom drives it with the user's own setup (skills, extensions, MCP servers), but never configures its providers or holds its credentials. Settings can turn one off (no new **Session** starts on it; the Sessions already on it carry on) and, per **Environment**, say which binary to run in place of the one on the PATH.

**Default agent**:
The **Agent** a **Project**'s new **Sessions** start on. A new Project takes the one Settings picks, which is the first Agent found ready until the user picks another. A Project added before any Agent is ready has none: its new Sessions start on the first Agent ready, and its first Session's Agent becomes its Default agent. While it is turned off, new Sessions start on the first Agent ready, and a new Project has none.

**Primary agent**:
The named instructions and tools a **Session**'s main conversation runs with, one the **Agent** comes with (OpenCode's Build and Plan) or one the user or the **Project** defines. Picked with the model and **Effort** when the Session starts, or left to the Agent. On OpenCode it changes between runs, as they do, and OpenCode may change it itself; on Claude Code it is kept for good.
_Avoid_: Agent (on its own), mode, persona

**Effort**:
How much reasoning the agent's model puts into each prompt, at one of the levels the **Agent** offers for that model (`default` among them; some models have none). Picked with the model (shown by the name the **Agent** gives it, its id in its tooltip: `provider/model` for OpenCode) for a **Session**: both change only between runs, from the next prompt.
_Avoid_: Thought level, variant, reasoning effort

**Subagent**:
A conversation the agent of a **Session** starts on its own to do part of the work, possibly starting Subagents of its own. It belongs to that Session: no status, **Inbox** entry, archive or composer of its own, and it isn't listed as a Session. It runs, completes, fails or is stopped; it can be stopped on its own, apart from the Session's run. Its conversation is kept with the Session, opens with the prompt its parent started it with, and can be read but not replied to. While it is shown, a breadcrumb takes the place of the **Glance strip**: the Session, each Subagent above it, then the Subagent itself with its state; each level above goes there on a click, and Esc goes up one. Once it ends, its card shows the tokens it used.
_Avoid_: Child session, task, sub-session

**Subagent type**:
A kind of **Subagent** an **Agent** offers by name, with instructions of its own: one the Agent comes with, or one the user or the Project defines. Typing `@` in a message lists them, to ask the agent to start one.
_Avoid_: Agent, custom agent, persona

**Fork**:
A **Session** started from a message of another one, to take the conversation another way: another prompt, **Agent** or model. Forking the user's message carries the conversation before it and puts the message, with its **Attachments**, in the New Session form; forking the agent's reply carries the conversation up to it. Nothing runs until the user sends; above the form, Loom shows the last three turns carried over. A message of a turn still running can't be forked. The Fork shows a copy of the earlier conversation, then a divider naming the Session it comes from, and keeps it when that one is deleted. It stays in the same **Project**, and in the checkout if its source works there; from a worktree, it works in the same one or in a copy: a new worktree and branch from the source's commit, with its uncommitted changes but not its ignored files, as they are now and not as they were at the message. It is an ordinary Session, even from a **Nested session**, and doesn't take over the source's **Merge request**.
_Avoid_: Branch (that is git's), duplicate, clone

**Compaction**:
The agent of a **Session** replacing the conversation so far with a summary of it, to free its context: on the user's `/compact`, or on its own when the context runs short. Loom keeps the whole conversation, and shows a divider where it happened: how many tokens of context it went from and to, and the summary the agent kept. A run that ends before the agent says how it went stops it.
_Avoid_: Summarize, clear, condense

**Background command**:
A shell command the agent of a **Session**, or one of its **Subagents**, left running on its own while it went on, such as a long build or a dev server. It runs until it ends, or until the agent's process does: **Stop**, while only Background commands run, stops that process to end them all, and the next message takes the conversation up again. Loom can stop one of them alone only when it is also a **Server**.
_Avoid_: Background task, async task, job

**User command**:
A shell command the user runs from an open **Session**'s composer, by typing `!` first, unless the agent is waiting there for an answer. It runs once in the Session's **Environment** and working copy, with the user's `$SHELL` (PowerShell on native Windows) and without input, beside the agent if it is running, and several can run at once. It ends on its own, with Stop on its card, after 10 minutes, or when the Session is archived or deleted or Loom quits, each time with all it started. Its card in the conversation shows the command, its output (the start and the end of a long one) and how it ended. The result is held, whatever the outcome, and goes to the agent with the next message the user sends, slash commands aside; a message already queued, **Babysit**'s and a **Parent session**'s never carry it. Until then the user can exclude it, or send the held results on their own. Removing the **Queued message** that carries results holds them again. A **Fork** copies the cards, but its agent gets only the results that went with a message it carries over.
_Avoid_: Shell command, bang command, Background command (the agent's own)

**Server**:
Something running for a **Session**'s working copy and serving: a **Container**, or a local process listening on a TCP port with its working directory there (not on native Windows). Loom lists them in the **Glance strip**, and stops them on demand, or with the Session on **Archive** or **Delete** when its worktree goes with it and the user leaves "Stop them too" ticked. It never starts, restarts or configures them. A Server in a worktree belongs to that worktree's Sessions, not to a checkout Session whose checkout holds the worktree.
_Avoid_: Service, Background command (a Background command is the agent's own; one may also be a Server)

**Container**:
A running Docker container that is one of a **Session**'s **Servers**: its compose project's folder is in the working copy, or it bind-mounts a folder of it. Stopping one is `docker stop`, never `down`: the container, its volumes and networks stay.

**Working** (Session status):
The agent is currently running, or any of the **Session**'s **Subagents** or **Background commands** is; the Session does not need the user's attention. While only Subagents or Background commands run, a message to the Session goes to its agent at once rather than being queued, and **Stop** has no run to interrupt: it ends the Background commands when no Subagent runs. A running **User command** makes a Session that is Waiting because its agent finished or was stopped Working too, by the same rules, and Stop then ends it; a Session Waiting for any other reason stays Waiting. While the agent itself runs, a line ends the conversation: for how long it has worked since its run started or the user last answered it and, once 60 seconds pass without anything from the agent, for how long nothing came.

**Setup** (of a Session):
What Loom does for a new **Session** before its agent runs, shown step by step in its conversation: fetching `origin` (while **Smart names** names its branch), creating its worktree on its branch, running the **Project**'s **Worktree script** there if it has one, starting its agent. A Session started from the New Session form opens at once, **Working**, its prompt its first message, while setup goes on. Setup isn't a status. A failed setup leaves the Session **Waiting** in the **Inbox**, until the user goes back to the form with the draft, or discards it; either way the Session is gone. One whose setup was cut short by a quit, or never discarded, is gone when Loom starts again; a worktree git had already made for it by then is a **Leftover worktree**. Starting the agent can't fail setup: an agent that doesn't start leaves a real Session **Waiting** on the error, as before.

**Worktree script**:
A **Project** setting: a script Loom runs in each worktree it creates for a **Session**, as a step of **Setup**, before the agent starts, for example `pnpm install`. Loom keeps it, not the repository, so cloning a repository never makes Loom run anything. It runs with the user's `$SHELL` (PowerShell on native Windows), in the worktree, with `LOOM_CHECKOUT` set to the checkout's folder, outside the Project's git queue. It also runs when reopening a Session makes its worktree again; never for an existing worktree the user picked, a checkout Session, or a **Nested session** in its **Parent session**'s working copy. A script that fails, runs past 10 minutes or is stopped with **Stop** (each time with all it started) doesn't fail setup: its step and the conversation show the error and the end of its output, the worktree stays, and the agent starts, told what failed with its next message. Messages sent meanwhile, a **Parent session**'s included, are queued for the agent. Archiving or deleting the Session, or quitting Loom, stops it, and the agent never starts.

**Waiting** (Session status):
The agent has finished, was stopped or interrupted, hit an error, is stuck, has asked a question, is held on an **Approval request**, its **Merge request** has new feedback from **Babysit**, or was merged or closed while its worktree has uncommitted changes or unpushed commits; the **Session** needs the user's attention. A run that fails while a **Subagent** works leaves the Session Waiting on the error; if the user then settles what that Subagent asked, the Session is **Working** until its Subagents and **Background commands** end, then Waiting on the error again, unless the agent takes up the result or has a message to answer.

**Page**:
HTML an agent shows the user in a **Session**'s conversation, with Loom's `render_html` tool, as part of the agent's message, running live. The agent gives the HTML itself, or a file in the working copy or the temp directory that Loom copies at the call. It may use JavaScript and the web, but is decoupled from Loom: it can't reach Loom, the user's files or the local network. Loom keeps it, and the local images it shows, with the **Session**'s history.
_Avoid_: Artifact, widget, HTML file (a Page is Loom's own copy, even of a file in the working copy)

**Queued message**:
A message the user, or **Babysit**'s auto-prompt, sent a **Working** Session, waiting in the Session's queue to be sent to the agent once the runs before it settle. The user can edit its text, remove it, or send it now: interrupt the run and send it. On an agent that takes a message mid-run (Claude Code), the user can steer it instead: give it to the run going without interrupting it. A steered message joins the conversation only once the agent takes it; one it can't take goes back to its place in the queue, or is sent next if the run has ended. **Stop** interrupts the run and keeps the queue; so does **Archive**, for when the Session reopens. "The queue" always means a Session's queued messages, never the **Inbox**.

**Attachment**:
A file or image the user sends with a message, or an image the agent shows in its answer. The user's is up to 1 GiB (32 MiB for one pasted, which has no path). Loom keeps it with the **Session**'s history on the **Client** machine. With that message, Loom puts a copy into the **Environment**'s cache folder for the agent to read, unless that copy is there already. The copy is removed when the **Session** is deleted.
An agent's Attachment is an image it shows the user in its answer, with Loom's `show_image` tool or as an image in its text, from the working copy or the temp directory. Loom copies it into the same cache folder, so the agent can't overwrite it, and the conversation reads it from there each time it shows it; the **Client** keeps no copy, except of an image the agent sent as data, or one in the conversation a **Fork** copied. One no longer there shows as unavailable.
One pasted gets a name no other Attachment of the message has (`image.png`, then `image-2.png`), and a **Reference** to it goes into the prompt where it was pasted.
_Avoid_: Upload

**Reference**:
An **Attachment**'s name in brackets in a message's text, `[image.png]`, saying which Attachment a sentence means. The agent gets the Attachment right after its first Reference; an Attachment with none comes after the whole text. Removing an Attachment from the composer removes its References too.

**Approval request**:
The agent paused before an action that reaches beyond its **Session**'s own branch and working copy, until the user approves or denies it. A guardrail against mistakes, not a security boundary. Only the agent's actions ask: one the user starts in Loom themselves, such as squashing and merging the **Merge request** from its **Panel**, is confirmed in its own dialog instead, and turning **Auto-merge** on is the confirmation of the merge it leads to. It shows the folder a command runs in when that isn't the working copy. For a site the agent wants to use in the **Browser Panel**, it can also be approved always, for every Session, until removed in Settings. Approving one for the Session approves every later request of its category in that Session, except a push to the default branch, which always asks; the request says which category.
_Avoid_: Permission prompt, confirmation

**Approval mode**:
How a **Session** handles its agent's **Approval requests**, picked when it starts and kept for good: _Supervised_ asks the user what the approval settings don't allow; _Full access_ approves every request, a push to the default branch included. Settings picks which one new Sessions start in. A Full access Session is marked in its composer and on its sidebar row; a Supervised one isn't.
_Avoid_: Authorization mode, permission mode, yolo

**Archived** (Session status):
The **Session** is closed and kept for history, its queue with it. A new message or Reopen reopens it (a worktree Session gets a worktree again, on the branch archiving kept, or `origin`'s once that branch was deleted; with neither, the user picks between starting fresh on a new branch of the same name from the default branch and leaving it archived), unless its **Project** was **Removed**: then it is read-only. A worktree's unsaved work holds archiving back until the user discards it or keeps it as a WIP commit on the branch. While archiving runs, its card and header show the step it is on, of those that apply (checking for unsaved work, archiving its Nested sessions, stopping the agent, committing the work, removing the worktree, deleting the merged branch); a step that fails stays shown, with Retry, until the Session works again.

**Auto-archive**:
Loom archiving a **Waiting** Session left that way for the number of days the user set, counted from its last status change, once turned on in Settings (off until then). One **Snoozed**, asking the user something, with an open **Merge request**, or whose worktree has unsaved work, stays. Its conversation says why it was archived.
_Avoid_: Cleanup, expiry

**Leftover worktree**:
A worktree of a **Project**'s checkout under the worktree root that no **Session** works in, as a crash or a failed removal can leave behind. Loom looks for them once an **Environment** connects and says so once; it removes one only when the user says so, keeping its branch, its unsaved work held back until the user discards it.
_Avoid_: Orphan, stray worktree

**Deleted** (Session):
A **Session** the user did away with for good, whatever its status: its agent stopped, its worktree removed as **Archive** does (its local branch kept, unsaved work held back until the user discards it or keeps it as a WIP commit), then its conversation, queue and **Attachments** gone. Only its usage stays, still counted on the dashboard. A checkout Session's checkout is left as it is. It can't be undone; **Archive** is the way to close a Session and keep it.
_Avoid_: Remove (a **Project** is Removed)

**Inbox**:
The Client's list of a user's **Waiting** Sessions, one list whatever their **Project**, each showing its Project's avatar: what needs the user's attention now. Under its title, each says why it waits, then what about: the command, the question, the error or the changes; its branch shows there only when it says more than the title. **Pinned** Sessions come first, then the blocked ones (asking a question, held on an **Approval request**, stopped by an error or stuck), then the rest, each by latest; a **Session tree** goes where its first Session in that order goes. The Inbox counts the blocked ones apart. A setting, off by default, groups it by Project, under each Project's name, as it does **My merge requests** and **My issues**; the user can fold a group, which stays folded until they unfold it, select one of its Sessions in the Inbox or restart the **Client**. A Session leaves the Inbox when the user replies (it becomes **Working**), archives it, deletes it or **Snoozes** it, or once it is **Pending approval**. When the user archives, deletes or Snoozes the Session shown, the one that took its place in its section is shown next, else the one before it, else none; undoing the archive shows it again. The Inbox counts its entries, **Nested sessions** included. From the keyboard, it is one Tab stop, as is each other sidebar section: Up and Down go through its Sessions and the headers of its Projects and **Session trees** as shown, Enter opens or folds, Right goes into a Session's actions and Left out of them. The shortcuts that archive a Session and mark it unread act on the focused one, not on the one shown, and do nothing when it can't be; with the focus anywhere else, a header or the New Session draft included, they act on the one shown. When the focused Session leaves its section, the focus goes to the one that took its place, else the one before it, else, with none left, the Inbox.
_Avoid_: Queue, notifications

**Draft**:
A prompt the user typed, or **Attachments** they added, in a composer and hasn't sent. Each **Session** keeps its own, and so does the New Session form: one at a time, with its picks: Project, working copy, branch, Issue, Agent, model, **Effort** and **Approval mode**. The + button and `Ctrl N` open that form as the user left it, or, without a Draft, on the **Project** of the Session shown, else the last one used. Loom asks before anything else replaces a Draft there: forking a message (**Fork**), or starting a Session from an issue, in another Project or in a given working copy. Going back to the form after a failed **Setup** joins the two prompts instead, on the failed Session's picks. A Session left with a Draft shows a pencil in the sidebar, as does a folded **Session tree** holding one. The New Session form's Draft is listed at the top of the sidebar, above the **Inbox**, and a click opens the form as the user left it; its Discard button, or Discard draft on the form, throws it away, with an Undo that brings back the text, the files and the picks. Without a Draft, the form's button is Cancel. Emptying the composer or sending its message ends a Draft. A Draft lives only while the **Client** runs, and never counts in the Inbox: it isn't **Waiting**. The answers given so far to an agent's question are kept the same way, with the step reached, until it is answered, dismissed or no longer asked; they show no pencil, nor does an answer half typed.
_Avoid_: Unsent message

**Notification**:
A desktop notification that a **Session** went **Waiting**: its run finished or failed, its agent asked a question or for an **Approval request**, **Babysit** brought news of its **Merge request**, or it got stuck. A **User command** whose end takes the Session back to Waiting notifies as a finished run. Each kind is turned on in Settings (all are off until then); none comes while the window has the focus on that Session, nor for what the user did themselves (Stop, reopening). **Nested sessions** send none: their **Parent session** hears of them through **Nested session notifications**, and their questions and Approval requests show in the first Session of their **Session tree**. A click opens the Session.
_Avoid_: Alert, Inbox (the Inbox is the list, not the notification)

**Pending approval**:
A **Waiting** Session with nothing left for the user to do but wait on its **Merge request**'s reviewers, read or not: its agent finished or stopped (not interrupted, nor failed), its worktree still there, its open Merge request watched by **Babysit**. It is listed in its own sidebar section, out of the **Inbox**; new feedback, a question or anything else that needs the user brings it back. It is still **Waiting**: it is not a status.
_Avoid_: In review, awaiting merge

**Snoozed**:
A **Waiting** Session the user set aside until a time they picked: out of the **Inbox** until then, when it comes back unread. Anything that changes its status (a reply, new feedback, archiving) ends the snooze early, as does waking it by hand. It is still **Waiting**: a snooze is not a status.
_Avoid_: Muted, deferred

**Pinned**:
A **Session** the user keeps at the top of whichever sidebar section holds it (the **Inbox**, **Pending approval**, **Snoozed** or Working), ahead of the others in that section's own order, until they unpin it. In an Inbox grouped by **Project**, where blocked Sessions come first in each group, it is ahead of them, at the top of its Project's group. A **Nested session** that is Pinned brings its **Session tree** up with it. Archiving unpins it, and reopening doesn't pin it again: Archived has no Pinned Sessions. It is not a status.
_Avoid_: Starred, favourite

**Forge**:
The service hosting a **Project**'s repository, issues and merge requests (GitHub or GitLab).

**Merge request**:
A request to merge a branch on the **Forge**, a **Session**'s or anyone's, whatever the **Forge** calls it (MR on GitLab, PR on GitHub).
_Avoid_: PR (except when talking about GitHub specifically)

**My merge requests**:
The screen, opened from the sidebar, that lists the open **Merge requests**, drafts included, that the user opened, is assigned to, or is asked to review, on every **Forge** account signed in to in any **Environment**, each account counted once. It is one list, those of a **Project**'s repository showing its avatar and the others their owner's initials, each with its most pressing state: conflicts, failed checks, changes requested by a reviewer, running checks, approved, draft, passed checks. A filter above it keeps those to review, the user's own or those assigned to them. While the **Inbox** is grouped by Project, so is the list, the others under "Other repositories", and its groups fold the same way. Selecting one shows its detail beside the list. From there the user starts a **Session** on its own branch, wherever that branch is: in a worktree, in the Project's checkout, or in a new worktree, with a prompt to edit. When a Session that isn't archived already links it, opening that one comes first. Loom says why when it can't start one: the repository isn't a Project, or the branch is in a fork. The list is fetched when the screen opens and when the user refreshes it.
_Avoid_: Merge request page (a **Page** is an agent's card)

**My issues**:
The screen, opened from the sidebar, that lists the open issues assigned to the user on every **Forge** account signed in to in any **Environment**, each account counted once. It is one list, those of a **Project**'s repository showing its avatar and the others their owner's initials. While the **Inbox** is grouped by Project, so is the list, the others under "Other repositories", and its groups fold the same way. Selecting one shows its detail beside the list. The list is fetched when the screen opens and when the user refreshes it.
_Avoid_: Issue page (a **Page** is an agent's card)

**Babysit**:
Loom watching a **Session**'s open **Merge request** on the **Forge**: new feedback (review comments from others, failed checks, merge conflicts, a branch the Forge won't merge until it is brought up to date with its target) puts the Session in **Waiting**, or is sent straight to the agent when auto-prompt is on (at most 3 times in a row without a message from the user, then it pauses and the Session goes **Waiting**); a merged or closed Merge request archives the Session, once its run has ended, unless its worktree has unsaved work (the Session goes **Waiting** instead); once merged, the worktree Session it archives has its local branch deleted too if the user asked for that in Settings (a Session archived before, or held back by unsaved work, keeps its branch, as does one whose branch a worktree still has checked out); one closed without merging is left unread. The user can stop and restart the watch per **Session**, and its agent can start it with Loom's `babysit_merge_request` tool, which leaves auto-prompt as the user set it; a newly linked Merge request is always watched. On its own it reports only what is new since the link, plus the checks that had already failed, and conflicts or a needed rebase that were already there: a review older than the link stays unsent until the user sends it from the Merge request's **Panel**, which says so while the watch is on. The Panel also sends the agent the failed checks, the unresolved reviews and what needs a rebase whenever the user asks, whatever their age and with the watch on or off; Babysit doesn't report again what was sent that way.
A merged Session's conversation offers what is left to clean up: Archive, while unsaved work holds it back, then deleting the branch it kept, unless a worktree has it checked out or it has commits neither on a remote branch nor in what was merged (a squash merge's source branch, deleted on the Forge, counts as merged).
_Avoid_: Watch, monitor

**Auto-merge**:
Loom squashing and merging a **Session**'s **Merge request** without the user once everything is green, under its title and description. The user turns it on per Session; it is off until then. Green means: not a draft, no conflicts, not behind its target when the **Forge** requires that, whatever else the Forge requires (approvals) given, no changes requested, no open review thread from others, every check passed, and the agent neither running nor with a message queued. A Merge request that never had a check is green 2 minutes after Loom first saw its latest commit; once it had one, a commit without checks waits for them. **Babysit** does the merge, of the commit it checked, unless the Forge can merge later by itself: then Loom turns on the Forge's own auto-merge (GitHub: allowed on the repository and a requirement blocks the merge; GitLab: a pipeline is running), which ignores checks that aren't required, and turns it off again while a draft, a review or the agent's run holds the merge. Auto-merge stays on across new commits. It turns off with Babysit, when another Merge request is linked, when the Session is archived, and when the Forge refuses the merge, which leaves the Session **Waiting** with the error. The Forge's auto-merge turned on outside Loom is shown and left alone.
_Avoid_: Merge when green, merge when pipeline succeeds

**Panel**:
One tool shown in a tab beside an open **Session**'s conversation: a Session's **Nested sessions**, Changes, the **Merge request**, the issue, the skills its agent used, a **Terminal**, the **Browser Panel**. Each kind has its own size, wherever it sits, and every Terminal shares one.
_Avoid_: Applet, widget, view, tab (the tab is only its handle)

**Browser Panel**:
The **Panel** showing a web page that the user and the agent share, one page per **Session**. The agent opens, reads and uses it with Loom's tools while the user watches, and either has **control** of it. It reaches pages served on this machine freely; the agent's use of any other site, by its exact host name, is an **Approval request**. All Sessions share one browser profile, apart from the user's own browser. The page fills the Panel, or has a size the user or the agent chose, such as a phone's. The user can pick an element of the page, on any site, to send it with their prompt: that gives the agent this element and not the site. The page keeps running while the Panel is hidden, and ends when the Panel closes. An experiment, off until turned on in Settings.
_Avoid_: Preview, webview, browser tab

**Control** (Browser Panel):
Who may use the page in a **Browser Panel**: the agent, which has it at first, or the user. The user takes it with **Take control**, even in the middle of an action, and returns it with **Give back**; sending a prompt doesn't return it. While the agent has control the user can still scroll the page; while the user has control the agent can only read it. Whoever has control, the user can pick an element, change the page's size and answer its alerts.
_Avoid_: Ownership, lock, focus

**Panel area**:
A place an open **Session**'s **Panels** sit, as tabs. There are two: the **Side area** and the **Dock**. A Panel can be moved, or its tab dragged, from one to the other. Either can be split into two **Panel stacks**.

**Panel stack**:
One row of tabs in a **Panel area**, one Panel shown at a time. An area has one, or two once split: the **Side area**'s one above the other, the **Dock**'s side by side. The second takes the size of the Panel it shows along the area. A stack left with no Panel goes, and its area is one again.
_Avoid_: Pane, group, split (the act, not the thing)

**Rail**:
The sidebar folded to a 48px strip of icons. Between its buttons it lists the **Inbox**'s Sessions in the Inbox's order, one Project avatar each, a **Session tree**'s one by one, with their status icon and unread dot; the open Session shows after them, set apart by a line, when it isn't in the Inbox. Hovering an avatar, or focusing it with the keyboard, shows its hover card: what the Session's row shows in the full sidebar, plus its Project and its branch, to read only. The user folds it, or a window under 1100px does while it is under 860px or a **Panel** shows in the **Side area** or in **Review mode**; it comes back when that ends. A width or a fold the user chose wins at every size, a sidebar they unfolded in such a window included, and only their choices are kept.
_Avoid_: Collapsed Inbox, mini sidebar

**Outline**:
The conversation of an open **Session** zoomed out: one row for each message the user sent, with the first line of its answer, by day. The user drags, clicks or double-clicks the handle beside a turn to move between turns, open it, or go to the start of the conversation. Turns that **Nested session** notifications started have no row.
_Avoid_: Minimap, table of contents, history

**Side area**:
The **Panel area** to the right of the conversation, running from the **Glance strip** to the bottom. In a window under 1100px, showing a Panel in it folds the sidebar to its rail, unless the user keeps the sidebar open. It slides over the conversation only when the sidebar, the conversation and a Panel can't fit side by side.
_Avoid_: Sidebar, right panel, right area

**Dock**:
The **Panel area** under an open **Session**'s conversation and composer. **Terminals** open here, until moved to the **Side area**.
_Avoid_: Bottom bar, bottom area

**Layout**:
Which kind of **Panel** sits in which **Panel area** and **Panel stack**, and each kind's size. One for the whole app, kept when Loom quits. Which Panels are open, which one is shown and whether each Panel area is shown belong to each **Session**.

**Glance strip**:
The chips under an open **Session**'s header showing what is changing right now (its **Merge request**, checks and reviews, its changes, its usage, its issue, its **Subagents**, its **Nested sessions**), each opening its detail, and how many **Background commands** run. The usage chip shows the context used and, on a Claude Code Session, what is left of a **Subscription limit**: the one closest to running out, or the one the user picks from its right-click menu; its detail adds up the tokens the Session's Subagents used, which are no part of its context, but none of its **Nested sessions**'. They stay on one row: when the header is narrow, the changes and the reviews are shortened, then the chips that don't fit go behind a "+N" chip, which lists them. The Merge request's chip, which also shows its CI and its reviews, is the last to go.
_Avoid_: Status bar, Session info

**Subscription limit**:
A share of an **Agent**'s subscription that refills when its window resets: Claude Code's 5-hour, weekly and Fable weekly limits, as last reported for its account in an **Environment**: by a run's usage update, or by Loom asking once it connects to the Environment and then every ten minutes (less often while Claude Code's usage endpoint refuses with a 429), while a Claude Code Session there is not archived and Claude Code is billed through a subscription. Loom shows what is left of each against the time left in its window, and when, at the pace so far, it runs out before it resets.
_Avoid_: Quota, rate limit, plan usage

**Continue at reset**:
A **Session** set to go on by itself once the **Subscription limit** that refused its run resets. Claude Code says when, with the error the run ends on; the user picks it on that error, and the Session's Continue (or Retry, for a run refused before any work) is sent 30 seconds after that time, once its **Environment** is running: at the next start if the **Client** was closed then. It is per Session: a **Parent session** and each of its **Nested sessions** are set apart. Anything that changes its status (a message from the user, archiving) cancels it, as does cancelling it by hand.
_Avoid_: Auto-continue, scheduled prompt

**Schedule**:
What starts a new **Session** with the same prompt each time it comes due: every day, every working day or on chosen weekdays, at one time of day in the machine's current time zone. The user gives it a name and a prompt, and picks its **Project**, working copy (a new worktree or the checkout), **Agent**, model, **Effort**, **Primary agent** and **Approval mode**, which it keeps when the Project's defaults change; a model that no longer exists gives way to the Project's default, and the run says so. Each start is a *run* of the Schedule: a Session like any other, named after the Schedule and the date rather than by **Smart names**, with a mark that opens the Schedule. Runs start only while the **Client** is open and the **Environment** is running: any number missed make one late run once both are. A run is skipped while the Schedule's previous one is **Working**, and held until the reset when a **Subscription limit** that applies to it is used up. While paused, a Schedule drops the runs that come due; _Run now_ starts one more, paused or not, without moving the next. Only the user makes and changes Schedules. Deleting one keeps its Sessions; removing its Project deletes it.
_Avoid_: Planned Session, scheduled prompt, routine, recurring task, cron job

**Session details**:
What rarely changes about a **Session** (its **Project**, **Environment**, working copy, branch, agent and model), shown on demand rather than kept on screen.
_Avoid_: Session info

**Review mode**:
A **Panel** with a large work surface (Changes, the **Merge request**'s diff) taking the main area of the **Session**, the conversation narrowed beside it, until the user leaves it. The **Side area** is hidden meanwhile.
_Avoid_: Fullscreen, zen mode

**Smart names**:
The setting that has a model of the user's picking name each new **Session** from its first message, as a conversation of its own with every tool refused: a title, and, for a new worktree, a branch made of a semantic prefix and a short slug (`feat/smart-branch-names`) in place of the **Project**'s branch prefix. Naming the branch is a step of **Setup**, run while `origin` is fetched; the title comes while the agent already runs. A branch the user typed, an issue's branch and the **Nested sessions** a Session starts keep the names it gives them, and so does a title the user changed meanwhile. A model that doesn't answer in time, or answers something else, leaves the names Loom makes from the prompt. Off until turned on with its agent and a model.
_Avoid_: Auto-title, AI names

**Use outside Loom**:
The user's own conversations with an **Agent** that Loom didn't start, as the agent's records keep them, such as its TUI or scripts. Not **Sessions**: the dashboard counts them with Loom's, under the **Project** whose checkout or Session working copy they ran in, or whose repository they ran in a worktree or clone of, else under their git repository or folder, and the ones started in its range alongside Sessions started.
_Avoid_: Session (for one Loom didn't start), external usage

**Model price**:
What a model costs per million tokens of each kind (input, output, cache read, cache write; reasoning as output), in USD: Loom's own for the most used models, or the user's, set in Settings over Loom's. The Dashboard prices the usage an agent reported no cost for with it, the past included. A cost an agent reported is never priced; a $0 isn't one, as OpenCode records it for a model it has no price for as for a free one: such usage is of unknown cost.
_Avoid_: Rate, tariff

**Billing period**:
How an **Agent** was billed in an **Environment** from a time on: on a subscription's plan (Claude Code signed in to claude.ai with Pro or Max), or by the API. Loom notes each change when it reads the agent's records; usage from before the first is billed as the first.
_Avoid_: Plan (the subscription itself), account

**Estimated cost**:
The cost Loom worked out at **Model prices** for usage billed by the API that its agent reported no cost for. It counts in the Dashboard's Cost, marked ≈.

**API-equivalent**:
What usage a subscription's plan included would cost at **Model prices**. It counts in the Dashboard's Cost, marked ≈, which says how much of it the plan covered: most users run on a subscription, and want what their use is worth.
_Avoid_: Savings, value

**Terminal**:
A shell in a **Panel**, run by the **Session**'s **Environment** in its working copy. A Session can have several. They keep running when another Session is shown, and end when closed, when their shell exits, when the Session is archived or when Loom quits. None outlives Loom. "Open in terminal" is different: it opens the working copy in the user's own terminal app.
_Avoid_: Console, shell (for the Panel's tab)

**Keybindings**:
The user's keyboard shortcuts, set in Settings: Loom's own until remapped, each action's shortcut changed or taken off, and the single-key ones (`j k r d u e`, and any shortcut without Ctrl) turned off at once. A shortcut given to one action is taken from any other that had it. The palette, the menus and the Ctrl+? list show the user's; a menu shows an action's on any Session, though its key acts on the one shown. The composer's Enter and Shift+Enter, Ctrl+1…9, and the digits that select a question's choices are fixed.
_Avoid_: Hotkeys, key map

**Essentials**:
The page Settings opens on, with the settings most people pick first (the default Agent, the Approval mode new Sessions start in, **Smart names**, the Agents, deleting merged branches, the single-key shortcuts), each still in its own section too. The user can hide it, and bring it back from Appearance; Settings then opens on Sessions.
_Avoid_: Getting started, recommended settings

**Regional format**:
How Loom writes dates and times: the order of the day, month and year and the clock (12-hour or 24-hour), the system's until picked in Settings, where the clock can be picked apart from it. The words ("Tomorrow", "3 h ago", month and weekday names) stay in the UI's language, English, whatever the format.
_Avoid_: Locale (for the setting), date language

## Relationships

- A **Project** has many **Sessions**; a **Session** belongs to exactly one **Project**
- A **Project** checkout on a **Client** machine runs in exactly one **Environment**; its **Sessions** run there too
- A **Session** is on one branch at a time and has at most one linked issue, which the user or the agent links, and one **Merge request**: its current branch's, found after each turn under the branch's own name or else the name it was pushed under (its upstream on `origin`, unless that is a branch it may have started from), or one the user or the agent linked by hand for an edge case (a source branch Loom can't tell from the current one), which stays linked while the branch does
- A **Session** runs on exactly one agent, chosen when the Session is created; it cannot change afterwards
- A **Session** is in exactly one status: **Working**, **Waiting** or **Archived**; only a **Waiting** one can be **Snoozed**
- A **Removed** Project's Sessions are all **Archived**, and stay its Sessions
- A **Schedule** belongs to exactly one **Project** and starts many **Sessions**; a **Session** comes from at most one **Schedule**

## Flagged ambiguities

- "Discussion" was used for what is now **Session**; a Session is 1:1 with the agent's own conversation.
- A Loom "Server", "Team", "Artifact" and Loom's own memory were dropped (ADR 0006): team knowledge, if any, reaches agents through the user's own MCP servers. A **Server** now means only one of a Session's own, never a server of Loom's.
- "Sidebar" and "Session info" were the right-hand area and its first tab before the **Panel** model (ADR 0009): the area is now the **Side area**, and Session info is split between the **Glance strip** and **Session details**.
- "In progress" / "working" in the original brief: resolved as **Waiting** (needs attention, shown in the **Inbox**) vs **Working** (agent busy, collapsed).
