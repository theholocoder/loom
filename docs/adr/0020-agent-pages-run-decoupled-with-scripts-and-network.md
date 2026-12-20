# Pages an agent renders run scripts and reach the network, decoupled from Loom

Loom's MCP server gets a `render_html` tool (#349), which shows a page the agent wrote in the **Session**'s conversation. The page may run JavaScript and load from public HTTPS addresses, such as a chart library from a CDN: charts and things to play with are much of its use. Safety rests on keeping the page apart from Loom, not on what the page may contain:

- **An origin of its own.** Main serves it at a private `loom-html://` address, in an iframe with `sandbox="allow-scripts"`. Never with `allow-same-origin` too: together they would let the page reach into Loom. It can't reach Loom's UI, API, database or files, and it shares no cookies with the user's browser.
- **A policy of its own.** Its response carries a CSP that lets it load over HTTPS only. Main refuses its requests to localhost and private addresses, and every permission it asks for (camera, microphone, location), which Electron grants by default.
- **No way out of its frame.** Loom's own CSP lets its frames load nothing but `loom-html://` addresses, which hold a random key, so a page can't navigate its frame to the web or to another page; it can only blank itself. (Cancelling the navigation in Electron's `will-frame-navigate` as well crashes Loom, as of Electron 45, when a page starts several at once.) A link asks the user, showing its URL, before it opens in their browser, since a script can fake a click. Nor can it take the keyboard unasked: Blink lets it take focus only within seconds of the user acting in it, and Loom heeds its links and shortcuts only right after the user acted.
- **Local images go in as data.** The page can't read files: Loom embeds the images it names, from the working copy or the temp directory only.

Like **Approval requests**, this guards against mistakes. An agent can already use the network without asking, so a page that does gives it little it didn't have.

This amends ADR 0006: `render_html` is the third of Loom's own tools. Given the page's HTML, it does nothing itself, like the others: Loom sees the agent call it. It also amends ADR 0007: like attachments, pages are kept as files, not in the database, since the whole conversation goes to the window on every change.

The agent can give the path of an HTML file in place of the HTML (#528). The **Client** then answers the call, as it does `show_image`'s (ADR 0022), so it can tell the agent why it refused a file. This amends ADR 0022, where `show_image` is the only one of these tools the Client answers. The bridge reads the file once, at the call, only from the working copy or the temp directory, up to the same 1 MB. Loom shows the page when it sees the call end, as it does for HTML, and keeps its own copy: later changes to the file don't change the page. A relative image path in the file is still resolved from the working copy's root, not from the file's folder.

## Considered options

- **Static HTML** (no scripts, no network, sanitized by DOMPurify): the safest, but no charts or interaction beyond what the agent draws in SVG or CSS.
- **Scripts without network:** Loom would have to bundle a chart library, and agents could use no other.
- **`srcdoc`:** it inherits Loom's own CSP, which would have to be loosened for the whole window.
- **Shadow DOM:** no boundary for scripts, and a page's CSS could cover Loom.
- **Electron's `<webview>`:** Electron recommends against it.

## Consequences

- A page can send what it holds anywhere, embedded images included.
- A public hostname that resolves to a private address may get past main's check.
- WebRTC over TCP gets past it too: a page can open a connection to a private address and send WebRTC's own handshake, though not read or write anything else. Electron can't turn WebRTC off for a frame; a proxy for all of Loom's traffic could.
- Opening a Session again runs its pages again: they contact their servers each time, and those that load from a CDN don't work offline.
- A page from OpenCode is at most 16,000 characters: that is how much of a Code Mode script's tool input it reports, and Loom takes the page from there. The tool refuses a bigger one, so the agent can make it smaller or give it as a file, which has no such limit.
