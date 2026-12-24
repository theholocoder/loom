# Looms link over a private network, with a one-time code and their own encryption

Linked Looms (ADR 0026) connect straight to each other. The user turns on access on one machine, which shows an address and a one-time code. On the other machine, they type the address and the code. The address is a Tailscale name or address, or one on the local network, such as `192.168.1.20`: both work the same way. There is no Loom account, no relay and no public address.

Whoever holds a link can run commands as the user on that machine, through an agent or a Terminal. A link is therefore worth as much as a shell, and these rules follow:

- **Off by default.** Loom listens only once the user turns access on for the machine. It refuses connections from public addresses.
- **Encrypted by Loom.** Tailscale encrypts its traffic, but a local network doesn't. Loom encrypts every connection, so the user has nothing to judge.
- **Each machine has its own key.** The two Looms exchange their public keys when they link, and accept only those keys afterwards. The code must prove both keys, so that another machine on the network can't put itself in the middle.
- **The code works once** and expires after a few minutes. Loom limits the number of tries.
- **One direction.** A link gives the new machine access to the one that showed the code. Access the other way is a checkbox, off by default.
- **No half link left unseen.** When the connection drops at the last step, the machine that typed the code keeps the link: it works if the other one kept it too, and otherwise Settings says to link it again, which repairs it in place. The machine that showed the code says when the other one hasn't connected yet.
- **Removable.** Settings lists the linked machines. Removing one closes its connections at once.

## One person only

An agent's subscription belongs to one person. Anthropic and OpenAI forbid making an account available to anyone else (`docs/research/0618-agent-subscription-terms.md`). So Loom says when linking that it is for the user's own machines, and has no guest link and no read-only access for a colleague. Loom can't tell who is typing, so it can't fully prevent sharing.

The agents' credentials stay on the machine where the user signed in. Loom never reads them or sends them. Two machines signed in to different subscriptions can be linked: we found no term against it when both belong to the same person.

## Considered options

- **SSH:** no login of our own to build, and no port to open. But Windows and macOS don't accept SSH until the user turns it on, and a phone would need something else. Its main gain was installing Loom on the other machine, and Loom is already there.
- **`tailscale serve`, as T3 Code does:** HTTPS with no certificate to manage, but it works only with Tailscale, and T3 Code still needs its own login behind it.
- **Tailscale's identity as the login:** it works only with Tailscale.
- **Plain HTTP on the local network, as T3 Code allows:** anyone on that network could read the conversations and take the link.

## Consequences

- Loom listens on the network for the first time. This code needs a security review before it ships.
- The user may have to allow Loom in the machine's firewall.
- An address on a local network can change. Loom knows a machine by its key, so the user corrects the address without linking again.
- Loom doesn't forward web apps that run on another machine. The user reaches them over their own network.

## Not verified yet

- Anthropic's documentation doesn't settle whether an app built on the Claude Agent SDK, as `claude-agent-acp` is, may use the user's subscription without approval. The question applies to Loom today, with or without linked machines. The user decided on 2026-12-23 not to ask Anthropic.
