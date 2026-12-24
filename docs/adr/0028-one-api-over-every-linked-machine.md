# One LoomApi covers every linked machine, with the machine in each id

A linked **Loom** shows **Sessions** and **Projects** of several machines (ADR 0026), and each database counts its ids from 1. We put the machine in the number: `machine × 2^32 + id`, where this machine is 0. So this machine's ids don't change, one number still names a Session in lists, drafts, tabs and shortcuts, and the renderer keeps one `LoomApi`. What is named by a text, an **Environment** or a file kept on its machine, gets a prefix instead: `machine:N:<its own name>`, and nothing for this machine.

The main process of the linked Loom does the rest. It merges the lists of every machine, sends each command and topic to the machine its id names, and translates ids both ways. Between two Looms, only the owning machine's own ids travel. A machine's number is the id of its link in this Loom's database, and is never used again, so an old draft can't reach another machine. It takes a list from another machine only when every item has its required fields. So a field added to a Session, a Project or another merged list must be optional, or the oldest link protocol Loom accepts must be raised with it: an older Loom's lists would be refused otherwise.

`shared/link-access.ts` sorts every command and topic into one group, and fails to compile when one is missing:

- `session-machine`: open to links, and sent to the machine that owns the Session or the Project. Those that name neither are lists, merged, or checks, which every connected machine runs; what is read with the user's own Forge accounts, or detects this machine's agents, stays here.
- `this-loom`: always answered by the Loom the user is looking at.
- `unavailable`: refused for another machine's Sessions.

A Loom serves its links from its own API, never from the merged one: a machine linked to it reaches its Sessions, and not those of the machines it is linked to. It refuses every command and topic outside `session-machine`.

## Versions

Each Loom says which features it has when it connects, and the interface asks `useMachineHas` before it offers one that came later. When an older Loom gets a command or a topic it has never heard of, it says so, apart from a refusal: the command fails with "Loom on desk is too old for this", the topic stays without a value, and Settings says to update that machine.

## Transport

The two Looms speak TLS 1.3, from Node, each with a self-signed certificate over a key it made once. They ignore names and authorities, and compare the public key with the one kept when they linked. The one-time code has 80 random bits. Each side proves that it knows the code with an HMAC over both public keys, so a machine in the middle can neither use its own key nor guess the code offline.

## Considered options

- **An object with a machine and an id, everywhere:** every component, key, setting and test that holds a Session id would change, for the same result.
- **One `LoomApi` per machine in the renderer:** each list, shortcut and search would merge the machines itself.
- **A short code with a password-authenticated key exchange:** easier to type, but Node has none, and we don't want to write one.
- **Our own encryption over TCP:** more code to get wrong than a certificate.
