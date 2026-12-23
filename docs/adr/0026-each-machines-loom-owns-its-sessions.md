# Each machine's Loom owns its Sessions, and linked Looms connect to it

A developer wants to run **Sessions** on another of their machines, and to find the same Sessions from each of their Looms (#618). We link Looms to each other. The Loom on each machine keeps owning its **Projects**, its Sessions, its agents and its database. A Loom linked to it is a client of it: it shows those Sessions and sends commands, and the owning Loom does the work.

Nothing is synced between databases. A Session is written by one Loom only, the one on the machine where it started, as before.

## How it fits the code

The renderer already reaches main only through `LoomApi`: commands, and topics that push live state. A linked Loom uses the same commands and topics over the network, so the interface has one way to act on a Session, wherever it runs. Few files of the main process import Electron, which keeps a Loom without a window possible later.

Session and Project ids are numbers counted by each database, so two machines use the same ones. Outside its own machine, a Session is named by its machine and its id.

## Considered options

- **A remote Environment:** this machine's Loom drives a bridge on the other one, as ADR 0008 foresaw with `ssh host loom-bridge`. Only one Loom would see each Session, and closing the laptop would stop **Babysit**, the message queue and Loom's own tools, which the Client runs. The bridge, which holds no state, would have to keep the agent's output and requests until the Client came back. We would then replace most of that to share Sessions between Looms.
- **One central Loom server that holds every Session:** each machine would depend on it, even for its own work.
- **Syncing the databases:** two Looms could then change one Session at once, and we would have to settle the conflicts.

T3 Code made the same choice: a server on each machine owns its sessions, and every app is a client of it (`docs/research/0618-t3code-remote-access.md`).

## Consequences

- When a linked Loom disconnects, the work goes on. When it reconnects, it reads the current state again.
- Quitting Loom on a machine stops the Sessions there, after the warning Loom already gives. No other machine can keep them running.
- Two linked Looms can run different versions, so the connection has a protocol version and says which features each side has.
- Two Looms can answer the same question or **Approval request**. The owning Loom takes the first answer and refuses the second.
- A linked Loom keeps no copy of another machine's Sessions on disk. When that machine is offline, its Sessions are hidden.
- A phone can become another client of the same commands and topics.

This amends ADR 0006 and ADR 0007. It leaves ADR 0008 as it is: each Loom still drives the bridges of its own machine only.
