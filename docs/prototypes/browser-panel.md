# Browser Panel: `WebContentsView` or `<webview>`?

Prototype for [#611](https://github.com/theholocoder/loom/issues/611), run on Electron 45.1.0 (Chromium 156), Linux, 2026-12-23. The code is throwaway: don't merge it.

## Recommendation

**Use `WebContentsView`**, controlled from main through `webContents.debugger`. Show a still image of the page while a Loom menu, dialog or tab drag is over it.

Three results decide it:

1. **The agent takes the user's keyboard with `<webview>`.** While the agent typed in the page, the user typed `ABCD` in the composer. With `WebContentsView` the composer got `ABCD`. With `<webview>` it got `AB`, and `CD` went into the page. The reverse happens too: text the agent inserted without clicking first landed in Loom's composer, and its Ctrl+K opened Loom's own search.
2. **Hidden pages can't be captured with `<webview>`.** Behind another tab, with the Side area closed, in another Session or on a hidden workspace, a screenshot never came back. With `WebContentsView` each took 55 to 100 ms and was up to date.
3. **A page that logs errors in a loop freezes Loom with `<webview>`**, even with CDP console events off: Electron forwards each message to the window that holds the tag. Main went past 1.5 GB. The only fix found is to remove a listener internal to Electron.

**Main risk:** Loom has to notice everything it draws over the page. `WebContentsView` is always on top, so a menu Loom forgets is cut off, with no error. The real Panel needs one shared place where popovers, dialogs, toasts and drags say they are open, rather than this prototype's list of CSS selectors read on each frame.

![A dialog and a tab drag over each embedding](browser-panel/layout.png)

![The same keys typed with each embedding, with the page behind another tab](browser-panel/focus.png)

## Decisions (2026-12-23)

The user settled these after the comparison:

- The agent has control by default. A **Take control** button gives it to the user, and the agent's tools are refused until the user gives it back.
- Each Session keeps its page running while hidden, and its cookies in memory, for now.
- Loom's shortcuts needn't work in the page while the user has control. While the agent has control the page never takes the keyboard, so they work.
- The user never sees the console. The agent's console tool says when errors were dropped, and an action blocked by an alert says so.
- The Panel shows the page, perhaps an address bar, and the control button. Tools such as picking appear when the pointer is over the page.
- The user can scroll the page while the agent has control.
- Sending a prompt while the user has control doesn't give it back, until trying the feature shows whether it should.
- Of two proposed designs, the user leaned towards Fable's, which the branch now has. Opus's is at commit `f05dbb0`.
- Still open: where sign-in popups open.

The branch now has only `WebContentsView`, with this trimmed Panel. The comparison below was made at commit `7145af0`, which still has both embeddings.

Building it showed three more things:

- **Loom can draw over the page.** A second, transparent `WebContentsView` holds a window Loom opens on `about:blank`, and React renders into it with a portal. It carries the hover tools, and covers the page while the agent has control, so the user's clicks never reach the page.
- **Main can't simply refuse the user's mouse:** `before-mouse-event` also stops the agent's own CDP clicks.
- **An alert's native window can stay open** after CDP has answered it. The real Panel needs its own answer to alerts.

## Findings

**T** is tested here, **D** is read in the docs or types, **G** is a guess.

| Question | `WebContentsView` | `<webview>` |
|---|---|---|
| **1. Layout** | | |
| Menus and dialogs | Cut off behind the page. Hiding the page works, but the Panel goes blank. A still image looks right. **T** | Right with no workaround. **T** |
| Tooltips (`title`) | Right: the system draws them in their own surface. **T** | Not captured: the pointer missed the button. Right, by the same mechanism. **G** |
| Dragging a tab | The drop zone is hidden. With the still image, the drop zone shows and a drop on the page splits the area. **T** | Right, once the tag ignores the pointer during a drag. **T** |
| Resizing | Works. The page's edge was 8 px behind in 2 of 14 frames. The page also covers the inner half of Loom's 6 px resize handle, so it needs a 3 px inset. **T** | Works. No lag in 14 frames. **T** |
| Drawer, split area, Dock | Right. **T** | Right. **T** |
| App zoom | The page keeps its own zoom, so it is laid out at its real width. **T** | The page takes Loom's zoom. **T** |
| Cost of the still image | 12 to 43 ms to capture a 558 × 713 page. The page looks frozen while covered. **T** | None needed. |
| Moving the Panel in the interface | Main moves the view. The page stays. **T** | Moving the tag in the DOM destroys the page and loads it again. Tags must stay mounted in a layer of their own. **T** |
| **2. Picking** | | |
| Hover, pick, selector, HTML, cropped screenshot | Works, through CDP's `Overlay.setInspectMode`. The page doesn't get the click. **T** | Same. **T** |
| Kept out of the page's reach | Chromium draws the highlight. The selector is computed in an isolated world, on the element itself. No preload. **T** | Same. **T** |
| Elements in a frame from another site | Needs a CDP session for each frame. Not tried. **G** | Same. **G** |
| **3. Agent control** | | |
| Click, type, accessibility tree, console errors, screenshot | Work through CDP. Click and type take about 10 ms, the tree 3 ms. **T** | Work while the page is shown. **T** |
| The user's focus stays in the composer | Yes, with the page shown or behind a tab. **T** | No. `inert` and focus emulation don't help. Giving focus back after each action worked in one test, but can still lose keys typed in between. **T** |
| DevTools open on the page | CDP stays attached and control works, though the docs say it detaches. **T** Handle `detach` anyway. | Same. **T** |
| Playwright | Not worth it at first: see below. | Same. |
| **4. Hidden** | | |
| Behind a tab, Side area closed, another Session | Control and screenshots work. **T** | Control works. Screenshots never come back. **T** |
| Window on a hidden workspace (Sway) | Control and screenshots work, also after 25 s. **T** | Control works. Screenshots never come back, with background throttling off too. **T** |
| Window minimized | Works. **T**, but Sway has no real minimize. | Not tried. |
| Window hidden with `win.hide()` | Screenshots never come back. Loom doesn't do this today. **T** | Same. **T** |
| Page never shown | Works once the view is added to the window with a size. **T** | Not tried. |
| Workarounds | None needed. | Keeping the tag painted at almost no opacity fixes tabs. Nothing fixed the hidden workspace. **T** |
| **5. Isolation** | | |
| Session and cookies | A partition for each Session, apart from Loom's. **T** | Same. **T** |
| Node, preload, Loom's API | None in the page. **T** | Same. Needs `webviewTag: true` on Loom's own window, which weakens it: main must check each tag in `will-attach-webview`. It overrode `nodeintegration`, `preload` and `disablewebsecurity`, and refused other partitions and `file:`. **T** |
| Permissions, downloads, navigation | Refused by main. **T** | Same. **T** |
| Popups | Refused by main, which is told the address. **T** | Refused, but main isn't told unless the tag has `allowpopups`, which Electron advises against. That makes sign-in windows harder. **T**, **D** |
| **6. Robustness** | | |
| The page crashes | Loom is told in about 0.1 s. CDP stays attached, and a reload recovers. **T** | Same. **T** |
| The page never yields (`while (true)`) | Loom stays responsive. CDP calls never answer. **T** | Same. **T** |
| Errors in a loop, CDP console events on, no limit | About 27,000 a second. Main freezes and grew 560 MB in 17 s. **T** | Same: main freezes. **T** |
| Errors in a loop, with a limit | Main's delay stays under 40 ms and memory flat. **T** | Main still freezes, unless Electron's internal listener is removed too. **T** |

### Breakout attempts

From the test page, with both embeddings: reading `require`, `process`, `window.loom`, `opener`, `parent` and `top`; `window.open` to a page and to `file:`; navigating to `file:`, `data:`, `mailto:` and `loom-html:`; a redirect to `file:`; a `file:` frame; fetching `loom-html:`; a nested `<webview>`; a download; and asking for location, notifications, camera, clipboard, fullscreen and USB. None got through.

One thing did: **`window.close()` destroys the page** with both embeddings. The Panel must expect its page to disappear.

## What the real Panel must do

- Use CDP's `Page.captureScreenshot`. `capturePage()` often returned the previous frame, for shown pages too.
- Put a time limit on every CDP call. They never answer when a page crashes, hangs or shows an `alert()`. CDP can dismiss the alert, which otherwise opens as a separate window.
- Limit console events. The prototype turns CDP's `Runtime` domain off for 2 s after 500 events in a second. Errors logged meanwhile are lost, so tell the agent.
- Expect animations and `requestAnimationFrame` to stop while the page is hidden.
- Forward Loom's shortcuts from the page. Ctrl+K does nothing while the page has the focus, with both embeddings.

## Playwright

Playwright 1.64's `connectOverCDP` accepts a custom transport (**D**), so it wouldn't need a debugging port open to every local process. It would bring locators and automatic waiting. But it is 14 MB, expects a whole browser rather than one page, and would need an adapter over `webContents.debugger`. The clicks, typing, tree and screenshots here took about 60 lines of CDP. Reconsider it if agents struggle with waiting or complex locators.

## How it was tested

Playwright's screenshots don't show a native view over the window, and it makes pages believe they have the focus. So the app ran without it, in a private headless Sway, with real pointer and keyboard events and screenshots of the composited screen. `apps/client/e2e/browser-prototype/evidence/` has the scripts at commit `7145af0`.

Not covered: Hyprland, a real GPU's feel, fractional scaling, macOS, Windows and WSL.

- **WSL (G):** the page loads from Windows, so a WSL server's `localhost` depends on WSL's port forwarding.
- **Windows (G):** both embeddings should behave the same. Detecting local Servers is the missing part.

## Trying it

From the worktree's root:

```bash
pnpm install && pnpm bridge:build && pnpm --filter @loom/client build
node apps/client/e2e/browser-prototype/launch.ts
```

Press Enter in that terminal to have the agent use the page 3 seconds later. The profile and home folder are temporary.

Still to check on Hyprland: keep typing in the composer while the agent acts, act with Loom on another workspace, drag the Side area's edge quickly, open a menu over the page, and move the window to a monitor with fractional scaling.
