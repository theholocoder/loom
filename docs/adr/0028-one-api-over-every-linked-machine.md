# One LoomApi covers every linked machine, with the machine in each id

A linked **Loom** shows **Sessions** and **Projects** of several machines (ADR 0026), and each database counts its ids from 1. We put the machine in the number: `machine × 2^32 + id`, where this machine is 0. So this machine's ids don't change, one number still names a Session in lists, drafts, tabs and shortcuts, and the renderer keeps one `LoomApi`. What is named by a text, an **Environment** or a file kept on its machine, gets a prefix instead: `machine:N:<its own name>`, and nothing for this machine.

The main process of the linked Loom does the rest. It merges the lists of every machine, sends each command and topic to the machine its id names, and translates ids both ways. Between two Looms, only the owning machine's own ids travel. A machine's number is the id of its link in this Loom's database, and is never used again, so an old draft can't reach another machine. It takes a list from another machine only when every item has its required fields. So a field added to a Session, a Project or another merged list must be optional, or the oldest link protocol Loom accepts must be raised with it: an older Loom's lists would be refused otherwise.

`shared/link-access.ts` sorts every command and topic into one group, and fails to compile when one is missing:

- `session-machine`: open to links, and sent to the machine that owns the Session or the Project. Those that name neither are lists, merged, or checks, which every connected machine runs; what is read with the user's own Forge accounts, or detects this machine's agents, stays here.
- `this-loom`: always answered by the Loom the user is looking at.
- `unavailable`: refused for another machine's Sessions.

A Loom serves its links from its own API, never from the merged one: a machine linked to it reaches its Sessions, and not those of the machines it is linked to. It refuses every command and topic outside `session-machine`.

## Versions

Each Loom says which features it has when it connects, and the interface asks `machineHas` before it offers one that came later. When an older Loom gets a command or a topic it has never heard of, it says so, apart from a refusal: the command fails with "Loom on desk is too old for this", the topic stays without a value, and Settings says to update that machine.

## Transport

The two Looms speak TLS 1.3, from Node, each with a self-signed certificate over a key it made once. They ignore names and authorities, and compare the public key with the one kept when they linked. The one-time code has 80 random bits. Each side proves that it knows the code with an HMAC over both public keys, so a machine in the middle can neither use its own key nor guess the code offline.

## What stays the same across versions

Two Looms whose link protocols are too far apart use nothing of each other, but the newer one must still be able to update the older one. So this part never changes, whatever the protocol version:

- the framing, and the messages that link two machines;
- `hello`, which says which protocol versions a Loom speaks, and `refused`;
- `update`, which the owning Loom sends right after its `hello`: what it can install, how many **Sessions** are working, and why it can't update itself if so;
- `install`, which asks for the update, with an id and the number of working Sessions the user agreed to stop;
- `installing`, the answer, with the reason when it is refused.

Fields may be added to these messages, never removed or given another meaning. An unknown update state reads as "no update". When the protocols are too far apart, the owning Loom sends `update`, waits for one `install`, and serves nothing else on that connection.

The owning Loom decides. It refuses when more Sessions are working than the user agreed to stop, counts them again once a download is over, checks then that the machine that asked still has access, and asks nobody there: no one may be in front of its screen. The other machine names no version and no address: Loom installs only what its own updater found.

## Cloning on another machine

The Loom that owns the new clone runs it, and the Loom the user is looking at leads: it reads the source's `origin`, asks for the clone, sends the ignored files, then starts the Session.

- **The clone doesn't need the link.** It has an id the leading Loom makes, so asking twice after a drop starts one clone. It lands in a hidden folder beside its place, `.loom-clone-*`, and is renamed into place at the end. A failed or cancelled clone is removed with the folders made for it. If the bridge is killed, its hidden folder stays, and the next clone beside it removes it after a week. One that waits for files is removed after 24 hours without any.
- **No credentials travel.** The user and password of an https address, its query and its fragment, and the password of an ssh one, are cut before the address leaves the machine, again on the machine that clones, and from what git prints. The form shows the address, and nothing is cloned if the origin is another one by then.
- **Only https and ssh.** Plain http is refused, since the sign-in of the other machine's git would travel in the clear. So are paths, `file:`, `ext::` and anything that starts with `-`. git is told the same through `GIT_ALLOW_PROTOCOL`.
- **git never asks.** No terminal, no password helper window, and ssh in batch mode: git fails and the user reads its error.
- **Ignored files** are read only when git ignores them and the user ticked them, and go through the leading Loom's memory in chunks of 1 MiB. The bridge refuses to write outside the clone, through a link, or in `.git`, and leaves out a file the repository has. A copied file is readable by its owner only. One that the clone wouldn't ignore is added to its `.git/info/exclude`, so that no Session commits it; the clone fails if a `.gitignore` there asks git to track it.
- **The first prompt is kept in memory** by the leading Loom. If it quits, a clone without files to send still finishes, and its Session doesn't start. Once the Project is added there, the clone is over: dismissing it no longer removes it.

A Loom that can clone lists the feature `clone` in its `hello`, and one that can be updated from here lists `update`. The new Session form doesn't offer to clone on, or from, a machine without the first.

## Considered options

- **An object with a machine and an id, everywhere:** every component, key, setting and test that holds a Session id would change, for the same result.
- **One `LoomApi` per machine in the renderer:** each list, shortcut and search would merge the machines itself.
- **A short code with a password-authenticated key exchange:** easier to type, but Node has none, and we don't want to write one.
- **Our own encryption over TCP:** more code to get wrong than a certificate.
