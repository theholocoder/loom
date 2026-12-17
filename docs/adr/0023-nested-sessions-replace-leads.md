# Nested sessions replace Leads

A **Lead** was a kind of Session: only a Lead could start Sessions, none of its Sessions could, and a Session became a Lead for good. We drop the kind. While the experiment is on, every Session gets Loom's tools to start and follow **Nested sessions**, a Nested session included, and the Sessions it starts are its own. So that the sidebar stays one level deep however deep the delegation goes, a Session keeps two relations apart: its **Parent session**, the one that started it, and its **Session tree**, named after the first Session of the chain.

The Parent session is the one Loom tells about it (**Nested session notifications**), the only one whose tools list and act on it, and the one whose branch it merges back into; archiving or deleting a Session takes its Nested sessions, and theirs, along, all or none once the user confirms. The Session tree is only where the sidebar shows it, and the first Session of the tree is where the questions and **Approval requests** of all its Nested sessions show, so the user answers them in one conversation. Otherwise a Nested session is a Session like any other: in the **Inbox** and its sections by the same rules, counted once, its usage its own; it sends no desktop **Notification**, its Parent session hearing of it instead.

This supersedes the Lead model of ADR 0021 and ADR 0022, whose bridge, token and tools stay: `LOOM_LEAD` no longer marks a Lead, the tools are listed for every Session while the experiment is on, and `show_image` reads the working copies of a Session's own Nested sessions.

## Considered options

- **Keep Leads, and let a Lead's Sessions start Sessions of their own:** a tree as deep as the delegation, in the sidebar and in the user's head.
- **One relation, the tree's first Session:** a Session started by a Nested session would be followed by a Session that didn't ask for it and has no context on it, while the one that did never hears back.
- **A Nested session asks its Parent session to start a Session for it:** one owner, but a Nested session could no longer split its own work.

## Consequences

- No limit on how many Sessions run at once, in a tree or overall, for now: the experiment first shows whether delegation is worth it. The cap of 10 turns in a row started by Nested session notifications without a message from the user stays, the only thing that stops a tree running by itself.
- Every Session pays for the delegation tools and instructions in its prompt while the experiment is on, and may start Nested sessions unasked: the instructions say when to start one and when a **Subagent** does.
- An existing Lead becomes the first Session of its Session tree, and its Sessions its Nested sessions, each with that Lead as both Parent session and tree. Nothing is lost.
