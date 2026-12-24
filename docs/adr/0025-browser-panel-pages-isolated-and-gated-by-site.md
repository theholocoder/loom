# The Browser Panel shows pages in their own isolated view, and gates the agent by site

Each **Session** gets a **Browser Panel** (#625): one web page that the user sees and the agent drives. The page is an Electron `WebContentsView` laid over the window, and the agent uses it through eight of Loom's MCP tools: `browser_status`, `browser_open`, `browser_snapshot`, `browser_act`, `browser_wait_for`, `browser_evaluate`, `browser_resize` and `browser_dialog`. The Client answers them, as it does `show_image` (ADR 0022), through Electron's own debugger (the Chrome DevTools Protocol). No debugging port is opened.

It is on by default, and Settings turns it off. While it is on, every Session's agent gets the browser tools and the instructions for them, whether or not it uses a page.

## The page is kept apart from Loom

- **Its own process and profile.** The page has no preload and no Node, and runs sandboxed. Its cookies and storage sit in one partition on disk, `persist:loom-browser`, shared by every Session and separate from Loom's own and from the user's browser.
- **HTTP and HTTPS only.** Loom stops a page that goes to `file:`, `loom-html:` or `chrome:`.
- **Permissions and downloads are refused**, and the agent is told.
- **Alerts show in the Panel**, not in Electron's native box, so that the user or the agent can answer them. Electron offers no public way to do this: Loom replaces the listener of its private `-run-dialog` event. Electron also makes `prompt()` throw in a page's main frame. Loom puts it back with a small script in the page, which calls the `prompt()` of a hidden frame.
- **Popups** are refused while the agent has control. While the user has it, one opens at a time, in a small window with the same isolation. Loom shows its address in a strip the page can't draw on.

## The agent needs the user's go-ahead for each site

Pages on `localhost`, names under it and loopback addresses are free. Any other site, by its exact host name, is an **Approval request**, unless the Session has **Full access**. Two checks enforce it:

- **Before the page leaves.** While the agent has control, Loom cancels a navigation or a redirect to such a site. If a tool call is running, Loom asks the user, and loads the address once they allow it; otherwise the page stays where it is. The site gets nothing before the answer. `webRequest` checks again for what Electron's navigation events miss. It can't be the only gate: a service worker answers a navigation without a request.
- **At each read and action.** The page may already be on a site the user opened, or come back from the browser's cache, which makes no request. So every tool checks the site the page is on, before and after.

A frame of a site not allowed is closed to the agent too: its content is left out of the page's tree and painted over in screenshots, and Loom refuses a click, a scroll or a key that would land in it. A page could move such a frame between the check and the act, so when one is present Loom also hides every frame during a screenshot, and puts every frame out of the pointer's reach during a click or a drag. For the same reason it refuses a click inside any other frame of such a page: the agent opens that frame's own address instead. When Loom can't be sure that such a frame is hidden, it withholds the screenshot and tells the agent why. Frames never ask on their own, because pages embed many. To use such a site, the agent opens its address, which asks.

"Once" lasts until the page leaves the site, fails to load or closes. "Always" is kept in Settings, for every Session.

Like the other **Approval requests**, this guards against mistakes: an agent that can run commands can reach the network without the browser. What it protects is the user's sign-ins in this profile.

## Scripts run as the page, not as Loom

`browser_evaluate` runs in the page's own world, so the browser holds it to what the page itself may do: it can't read a frame from another origin, and permissions, downloads and popups are refused as above. It runs with no user gesture. Loom ties each script to the document it checked, so the script never runs in a page that took its place, and checks the site again before it gives the value to the agent. A script that a busy page holds up for more than a second doesn't start, so that none starts long after the user took control.

## The user picks one element, not a site

The user can pick an element whoever has control, on any site. Loom's own view covers the page meanwhile, so the page sees neither the pointer nor the click. Loom finds the element from an isolated world, which the page's scripts can't change.

- The agent gets that element only: its selector, up to 5,000 characters of its HTML, and its picture. Scripts, comments, templates, and the values of hidden and password fields are left out.
- Picking doesn't allow the site. On one the agent may not use, it gets the site's origin rather than the page's full address, and is told that this element is all it has.
- A frame of the page's own origin is picked into. Any other frame is picked as a whole, without its content, and its picture is painted over unless its site is allowed.
- Nothing leaves until the user sends the prompt.

## A page's words aren't the user's

The agent can't press the keys that paste, copy or cut: the clipboard is the user's.

What a tool returns from a page, and an element the user picked, sits between two marks that hold a random id the page can't know, followed by a line saying it is data. Where a conversation is summed up for another agent, a picked element is given by its tag only. This lowers the risk that a page steers the agent. It doesn't remove it.

This amends ADR 0006: these are more of Loom's own tools.

## Considered options

- **Electron's `<webview>`:** Electron recommends against it, and it can't be told apart from Loom's own page as firmly.
- **An iframe in Loom's window:** many sites refuse to be framed, and Loom's CSP would have to be loosened.
- **Driving the user's own browser:** their real sign-ins would be in reach, and Loom couldn't show the page beside the conversation.
- **A browser profile per Session:** the user would sign in again in each one.

## Consequences

- The view covers Loom's own interface, so Loom hides it, behind a still image, whenever a menu or a dialog overlaps it.
- A form that posts to a site not allowed yet is loaded as a plain address once the user allows it: the agent has to send it again.
- A page can still slip a frame of a site not allowed under the agent's scroll or key press, between Loom's check and the act. A page that keeps its main thread busy can stretch that moment.
- Going back in the page's history to a site with a service worker can load it before the user is asked. The agent still can't read or use it.
- A button the agent clicks in a page can replace what is on the clipboard, as it can in any browser. So can a script it runs in the few seconds after a click.
- A script the agent runs can send requests to any site, as the page's own scripts can. It can read an answer only when that site lets the page read it.
- When the user takes control, a script already running goes on in the page. The agent doesn't get its value. A page can make Loom believe that a script it held up is on time, by changing its own clock.
- Loom cuts a script's value to 64 KB only once it has it. A page that returns hundreds of megabytes can freeze Loom for a few seconds.
- Loom never sends a TLS client certificate.
- Two Sessions on `localhost` share cookies, even on different ports, as in any browser.
- Any page served on this machine is free for the agent, whoever serves it.
- A frame from another origin, even one the user allowed, runs in another process, and Loom doesn't read it yet.
- Some sign-in pages, Google's among them, may refuse an embedded browser.
- A page can still learn that it runs in Electron, from its user agent.

## Not verified yet

- The fixes of the last security review have tests, but were not reviewed again.
- A real Claude Code session has used the browser tools on Linux (#632). No real OpenCode session has.
- On Windows, only the automated tests have run: nobody has tried it by hand.

If a closed frame still leaks to the agent, the next step isn't another patch. It is a simpler rule, for the user to choose: while the agent has control, Loom doesn't load frames of sites that aren't allowed. Embedded payment, video or sign-in frames would then stay blank until the user allows their site.
