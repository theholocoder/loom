# Developing Loom

See [`CONTEXT.md`](../CONTEXT.md) for the domain language and [`docs/adr/`](adr/) for the decisions behind the design. The [README](../README.md) covers what Loom is and how to run it.

## Layout

- `apps/client`: the Electron Client (TypeScript, electron-vite, React).
  - `src/main`: main, which owns all state; `src/main/loom.ts` builds it with no Electron in it.
  - `src/preload`, `src/renderer`: the UI, which talks to main only through the typed API in `src/shared/api.ts`. ESLint holds each process to its own folder and `src/shared`, and keeps Node and Electron out of the renderer and `src/shared` (`lint/process-boundaries.mjs`).
  - `resources`: the app icon.
- `bridge`: `loom-bridge`, the Go helper main drives each Environment through (ADR 0008).
- `assets`: the logo (`logo.svg`, `logo-dark.svg` for dark backgrounds) and the app icon's source (`icon.svg`).

## Tasks

Common tasks are in the `justfile` (`just` lists them):

```bash
just install        # mise install, then pnpm install
just dev            # build the bridge and run the app (alias: just start)
just lint           # ESLint, Stylelint, typecheck, go vet, gofmt check
just test           # seams C, A and B, then the Electron smoke tests
just screenshots    # take the README's screenshots again
```

`pnpm lint` runs ESLint and Stylelint on the Client (`eslint.config.mjs`, `stylelint.config.mjs`; Loom's own ESLint rules are in `lint/`). `pnpm install` installs Lefthook's git hooks (`lefthook.yml`): pre-commit lints the staged files, pre-push typechecks when the push changes TypeScript. CI's Lint job runs `pnpm lint` on every pull request. In seams A and B, ESLint rejects a test that waits on real time (a `setTimeout` sleep, or a loop against a `Date.now()` deadline): it fails on a loaded machine and passes on a broken one, so wait for the event (`waitFor`) or advance the `ManualClock` instead. The harness's `until`, `eventually`, `processEnded` and `launched` poll what has no event to wait on (a process, a file a stand-in writes); a wait nothing can replace takes an `eslint-disable-next-line no-restricted-syntax` with the reason, as `terminals.test.ts` does. ESLint parses with typescript-eslint, which doesn't support TypeScript 7 yet: the workspace root pins TypeScript 6 for it, while the Client typechecks with its own TypeScript 7.

Outside CI, Vitest runs a quarter of the machine's cores as workers (`maxWorkers` in `apps/client/vitest.config.ts`), so several Sessions can test at once. To use more on an idle machine, pass `--maxWorkers=100%`.

With no display, run the smoke tests headless: `LOOM_SMOKE_HEADLESS=1 just test`.

`just screenshots` (Linux only) builds the app and runs `apps/client/e2e/screenshots.ts`: it starts the app headless in the drive-loom sandbox at 1920×1080, sets up the same Sessions every time, and writes each shot in the Paper and Nord themes to `docs/screenshots`. The sandbox runs Claude Code's stand-in through the local wrapper `LOOM_CLAUDE_AGENT_ACP` names, so nothing is downloaded and no model is called. Change the scene there, not by hand, so the next run still gives the same pictures.

## Test seams

- **Seam A** (`apps/client/test/seam-a`): main driven in-process through the typed API, with a temporary `userData`, the real bridge and a manual clock.
- **Seam B** (`apps/client/test/seam-b`, `apps/client/e2e`): the renderer against a fake main, plus Electron smoke tests of the whole app.
- **Seam C** (`bridge/protocol`): Go tests at the bridge protocol boundary.

Seam A never runs the real `gh`, `glab` or `docker`: it puts scripted stand-ins on the Environment's PATH (`apps/client/test/seam-a/stand-ins`). On Unix it also stands in for WSL (`Machine.installWsl`): a `wsl.exe` script, which the native bridge is pointed at with `LOOM_TEST_WSL`, runs each distro's commands on the test machine under a home of its own. It points the bridge's `claude.limits` at a local stand-in for Claude Code's usage endpoint with `LOOM_TEST_CLAUDE_USAGE_URL` (`Machine.signInClaudeAi`).

### Forge contract suite

An opt-in suite (`apps/client/test/forge-contract`) checks those stand-ins against the real CLIs. It runs your own signed-in `gh` and `glab` against sandbox repositories (read-only, each with at least one open issue and one Merge request in any state), checks Loom reads their output (the issue picker's list, the Issue Panel's read of an issue and its comments, and the Merge request Panel's read), records it under `apps/client/test/forge-contract/recordings/`, and checks the stand-in prints the same shape. It is skipped unless `LOOM_FORGE_CONTRACT=1`; each Forge also needs its sandbox as `host/owner/repo`:

```sh
LOOM_FORGE_CONTRACT=1 \
LOOM_FORGE_CONTRACT_GITHUB=github.com/you/loom-sandbox \
LOOM_FORGE_CONTRACT_GITLAB=gitlab.com/you/loom-sandbox \
pnpm --filter @loom/client exec vitest run --project forge-contract
```

### Real OpenCode contract suite

Another opt-in suite (`apps/client/test/opencode-contract`) runs Loom's ACP adapter against your own installed, signed-in `opencode`, with your own OpenCode config. It checks that the approval rules Loom passes in `OPENCODE_CONFIG_CONTENT` ask what seam A's `opencode acp` stand-in assumes: a shell command under the `shell` rule, a write outside the working copy, and nothing for work inside it. Everything it asks is rejected. It also checks the `model`, `effort` and `mode` (primary agent) config options Loom reads and switches, without a prompt, and that calls of Loom's `link_merge_request` and `render_html` tools reach Loom, made directly or from a Code Mode script, a page's HTML whole, and that a Session's `list_sessions`, `start_session` and `send_message` are called by their names, `start_session` and `send_message` with the arguments their schemas name (a Session's id as a number), and their answers, from a stand-in for the bridge's socket, reach the model (it needs the bridge built: `pnpm bridge:build`), and that the instructions of Loom's MCP server reach the model: a Session's whole, with the Delegation instructions, the conversation's after its agent is restarted on it, and after a Compaction, and that, told only by those of a Session, it shows the user a screenshot they ask to see with `show_image`, and an image it made with `show_image` or a Markdown image. It spends a few prompts of your default model, and is skipped unless `LOOM_OPENCODE_CONTRACT=1`:

```sh
LOOM_OPENCODE_CONTRACT=1 pnpm --filter @loom/client exec vitest run --project opencode-contract
```

### Real Claude Code contract suite

`apps/client/test/claude-code-contract` runs Loom's ACP adapter with its Claude Code profile against the real `claude-agent-acp` Loom pins and your own installed, signed-in `claude`, with your own Claude Code settings. It checks what seam A's `claude-agent-acp` stand-in assumes: the model and Effort config options, that a session starts and resumes on a custom primary agent, commands with the Project's own, the Subagent types `claude` lists with the Project's own, resuming a conversation and turning down one it doesn't know, that Loom's tools are named `mcp__loom__link_merge_request` and `mcp__loom__render_html`, a page's HTML whole, and a Session's `mcp__loom__list_sessions`, `mcp__loom__start_session` and `mcp__loom__send_message`, the latter two with the arguments their schemas name, all called without an approval request, their answers from a stand-in for the bridge's socket reaching the model (it needs the bridge built: `pnpm bridge:build`), that the instructions of Loom's MCP server reach the model (a Session's whole with the Delegation instructions, past Claude Code's cap on an MCP server's, the conversation's after its agent is restarted on it, and after a Compaction), that, told only by a Session's instructions, it shows the user a screenshot they ask to see with `mcp__loom__show_image` without searching for the tool, and an image it made with it or a Markdown image, that Loom's approval rules hold with a Project's own settings pulling the other way (`defaultMode` `bypassPermissions` or `plan`, an allow rule for pushes): a push and a write outside the working copy ask, a write in it doesn't, that Subagents are reported as ACP subagent sessions (`subagent_update`) and one is stopped alone with `session/cancel` of its own session, that a command run in the background is followed until its terminal exits (`_meta.terminal_output`), that a message is steered into the run going with `_session/steering`, or turned down when no run is going, and that a session with tools off (Smart names' runs: `tools: []` and `strictMcpConfig`) runs no tool, neither its own nor a Project MCP server's, and that a run's steps are in its session's transcript with what the run used, as the bridge's `claude.conversations` and `claude.steps` read them (it needs the bridge built too). Point `LOOM_CLAUDE_AGENT_ACP` at the pinned wrapper binary, such as the one Loom installed in `~/.local/share/loom/claude-agent-acp/<version>/`. It spends thirteen prompts of your default model and five of Haiku, and is skipped unless `LOOM_CLAUDE_CODE_CONTRACT=1`. A run starts at most 30 real Claude Code sessions, and the tests past the cap fail saying so; set `LOOM_CLAUDE_CODE_CONTRACT_MAX_SESSIONS` to raise or lower it:

```sh
LOOM_CLAUDE_CODE_CONTRACT=1 LOOM_CLAUDE_AGENT_ACP=~/.local/share/loom/claude-agent-acp/0.113.0/claude-agent-acp pnpm --filter @loom/client exec vitest run --project claude-code-contract
```

## Packaging and releasing

`just package` builds the installer for this machine into `apps/client/dist`: a Linux x64 AppImage, a Windows x64 per-user NSIS installer (no admin rights), or an experimental macOS `dmg` for the machine's own architecture (arm64 or x64). All are unsigned, the macOS app only ad hoc because Apple Silicon runs nothing without a signature, and carry the `loom-bridge` binary in their resources (`resources/bridge`); the Windows installer carries the Linux one too, which Loom installs into each WSL distro it works in. electron-builder's config is `apps/client/electron-builder.yml`. Vite bundles every package in `devDependencies` that main, the preload or the renderer uses, so Loom starts without reading hundreds of files. Only packages that main must load from `node_modules` are `dependencies` in `apps/client/package.json`: `better-sqlite3`, for its native binary, and `electron-updater`.

`node scripts/self-test-package.mjs <AppImage, installer or dmg>` launches a build once in self-test mode (`LOOM_SELF_TEST=1`, `apps/client/src/main/self-test.ts`): Loom starts, opens its database, connects its bridge, prints the result and quits, exiting 1 if any of it failed. From a `dmg`, the script copies the app out, checks its signature and the bridge's with `codesign`, and also fails if better-sqlite3 did not load. CI's Package job (`.github/workflows/package.yml`) runs it on every change, for each installer.

### SQLite on older Linux

better-sqlite3's Linux prebuild needs glibc 2.34 (Ubuntu 22.04, Debian 12, RHEL 9), while Electron runs on older Linux. Where it can't load, Loom opens its database with Node's built-in `node:sqlite` instead (`apps/client/src/main/storage/sqlite.ts`); both open the same file the same way. The oldest Linux Loom supports is RHEL 8 and its rebuilds (glibc 2.28): CI runs the AppImage's self-test in a Rocky Linux 8 container (`scripts/self-test-old-linux.sh`) to check the fallback takes over there. `LOOM_SQLITE_DRIVER=node:sqlite` forces the fallback anywhere, and seam A tests it (`sqlite-driver.test.ts`).

### Updates

Packaged builds update themselves with electron-updater from this repository's GitHub Releases (`apps/client/src/main/updates.ts`): normal releases only, unless the user turns on **Get pre-releases** in Settings, which then looks for one at once. Turning it off never downgrades Loom: it stays on its beta until a newer normal release is out, and an update already downloaded still installs. Loom looks for an update at startup and every hour, and downloads it in the background. It installs on the next quit, or when the user clicks the **Restart to update** icon in the sidebar footer, there only while an update waits, which asks first if Sessions are Working. Loom never restarts on its own. The first time a new version runs, a toast says Loom was updated to it, once, with a link to its release notes (`apps/client/src/main/about.ts`); the version is always at the foot of Settings' section list. There are no updates in development, in the self-test, with `LOOM_NO_UPDATES=1`, on Linux outside the AppImage, or on macOS, which only installs an update signed with a Developer ID; Settings then says to install new versions by hand.

### Error reporting

Release builds report errors, native crashes, warnings and the user's feedback to Sentry (ADR 0011): main, the preload and the renderer to the `loom` project (`apps/client/src/main/telemetry.ts`, `src/renderer/telemetry.ts`), the bridge to `loom-bridge` (`bridge/report`), which main turns on through the bridge's environment. Everything is scrubbed first (`src/shared/scrub.ts`, `bridge/report/scrub.go`): change those, and their tests, before sending anything new. Development, the tests and the self-test report nothing; `LOOM_SENTRY=1` turns reporting on, to see what a change sends (`just dev-report` runs the app with it, and the drive-loom driver passes it on); such reports are in the `development` environment, a packaged build's in `production`, and `LOOM_SENTRY=0` turns a release build's off.

The Release workflow uploads the source maps of each build to Sentry and leaves them out of the installer. It needs a `SENTRY_AUTH_TOKEN` repository secret: an organization token of TheHolocoder's Sentry organization. Without it, releases still build, with no source maps.

### Agent logs

Each agent adapter process Loom starts (`claude-agent-acp`, `opencode acp`) writes its stderr to its own file, which also names the agent, the Environment, the command, the working copy, the agent's session id and how the process ended (`apps/client/src/main/agents/agent-logs.ts`). The bridge sends the stderr as it comes, in `channel.stderr` events, so the files are on the machine running Loom, whichever Environment the agent runs in. On Linux they are in `$XDG_STATE_HOME/loom/logs/agents/` (`~/.local/state/loom/logs/agents/` by default), elsewhere in an `agents` folder of Electron's logs path. When Loom starts, it deletes the ones older than 14 days and all but the newest 200; it keeps at most 5 MiB of stderr in each. When an agent can't start a session, the error names its log, if the file could be created.

### Third-party licenses

`THIRD_PARTY_LICENSES.txt` holds the license texts and notices of what the app ships: the npm packages bundled into the Client (read from a build's source maps), its production dependencies, the fonts, and the bridge's Go modules. `pnpm licenses:generate` writes it again: run it, on Linux, after you add, remove or update a dependency, and commit the result. Nothing checks yet that it is up to date.

### Releasing

Run the Release workflow (`.github/workflows/release.yml`) on `main`: in GitHub, Actions → Release → Run workflow, or `gh workflow run release.yml`. By default (`bump=auto`) it picks the version from the Conventional Commits since the last `vX.Y.Z` tag: a breaking change (`type!:` or a `BREAKING CHANGE:` footer) is major, otherwise a `feat` is minor, otherwise patch; before 1.0.0 a breaking change is only minor. `-f bump=patch` (`minor`, `major`) or `-f version=X.Y.Z` overrides it, and the run's summary lists the commits it read. It sets the version in `apps/client/package.json` (the bridge and the app are both stamped with it), commits that to `main` as `chore(release): vX.Y.Z` and tags it, then builds and self-tests every installer and publishes them with the update metadata of the Linux and Windows ones (`latest.yml`, `latest-linux.yml`) as the latest GitHub Release. A normal release's version is a plain `X.Y.Z`; a pre-release's is `X.Y.Z-beta.N` (see below). If the build fails after the tag is pushed, fix what failed and re-run the failed jobs: the tag stays. If GitHub has no runner for a build, which happens with macOS, `.github/workflows/retry-release.yml` re-runs that job, 8 times at most. The CI workflow doesn't build for macOS: only a release does. `-f dry_run=true` runs everything but the push and the release, from any branch (`--ref <branch>`), and builds that branch at its current version: use it to check a change to the workflow before merging it.

**Pre-releases.** To test a version before everyone gets it:

1. `gh workflow run release.yml -f prerelease=true` publishes the next version as a GitHub pre-release, `0.25.0-beta.1` for example. Only Looms with **Get pre-releases** on get it.
2. Merge the fixes and run the same command: it publishes `0.25.0-beta.2`, and those Looms update to it.
3. `gh workflow run release.yml` publishes `0.25.0`. Everyone gets it, the Looms on a beta included. The run's summary lists the commits on `main` that were not in the last beta of that version.

`bump` and `version` (still a plain `X.Y.Z`) work the same with `prerelease`, and N is one more than that version's highest beta tag. Only a pre-release's tag is pushed, not its version commit, so `apps/client/package.json` on `main` keeps the last normal version. The notes of every release, a beta's too, start from the last normal release. The final release is always a new build: never promote a pre-release by unticking "Set as a pre-release" on GitHub, or users get a version called `0.25.0-beta.2`. A Loom older than the first version with the setting must install its first beta by hand.

GitHub's releases feed, where electron-updater looks for pre-releases, also lists tags with no published release. So from the moment a release's tag is pushed until it is published, while it builds or stays a draft, the update checks of Looms that get pre-releases fail and are tried again an hour later. Don't leave a draft unpublished for long.

**Manual check: update from the previous release.** Run the workflow with `draft` ticked, so the release is a draft electron-updater can't install. Install the previous release and point it at the draft's build, or build the new one locally (`just package`) and serve it as an update. Check that the update downloads, that **Restart to update** shows, that it installs on quit and on the button, that the button starts the new version again (on Linux too: Loom starts the new AppImage itself, since Electron's `app.relaunch` can't, `apps/client/src/main/appimage-restart.ts`; 0.1.0, from before that, only installs and closes), that Loom doesn't restart on its own, and that the Projects and Sessions are still there. Then publish the draft.
