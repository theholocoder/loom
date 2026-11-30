// The user's machine as the bridge sees it: a temporary folder with a
// stand-in login shell, stand-in tools and real git repositories. Shared by
// seam A and the Electron smoke tests, so it imports no test runner.
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** What the scripted `opencode` stand-in reports (see stand-ins/opencode.mjs). */
export interface OpencodeScript {
  /** What `opencode --version` prints. */
  version: string;
  /** What `GET /api/integration` lists. */
  integrations?: Array<{ id: string; name: string; connections: unknown[] }>;
  /**
   * The models the user's providers offer, in the order `GET /api/model`
   * lists them; `opencode acp`'s `model` and `effort` config options offer
   * them too, the first being the current one of a new session, and
   * `GET /api/model/default` answers it (404 with none).
   */
  models?: StandInModel[];
  /**
   * The commands `GET /api/command` lists; `opencode acp` announces them in
   * an `available_commands_update` after `session/new`, with its own
   * `compact`, as OpenCode does.
   */
  commands?: Array<{ name: string; description?: string }>;
  /**
   * The skills `GET /api/skill` lists, each with its `path` (by default under
   * `/home/dev/.agents/skills`) and a `content`, as OpenCode's do. Like OpenCode, it lists none before the process has
   * loaded the checkout: before `GET /api/model`.
   */
  skills?: Array<{ id: string; name: string; description?: string; path?: string }>;
  /** `GET /api/command` and `GET /api/skill` answer 404, as an OpenCode without them would. */
  noCatalog?: boolean;
  /**
   * `opencode api --standalone session.list` lists the sessions' usage, as
   * OpenCode 2.4.2 does; without it, the command fails, as an OpenCode
   * without it would.
   */
  sessionList?: boolean;
  /** What `opencode acp` does. */
  acp?: {
    /** Each process plays one turn per `session/prompt`, in order; past the end, a turn that says nothing. */
    turns: AcpTurn[];
    /** A file each process writes in its working copy as its stdin closes. */
    writeOnExit?: string;
    /** Each process answers `session/new` only once the test calls `machine.release(holdNew)`: an agent slow to start. */
    holdNew?: string;
    /** Each process answers `session/set_config_option` only once the test calls `machine.release(holdConfig)`. */
    holdConfig?: string;
    /** Each process says in `initialize` that it takes images in prompts (`promptCapabilities.image`). */
    images?: boolean;
    /** What a process that resumed or loaded a session plays instead of `turns`. */
    resumedTurns?: AcpTurn[];
    /**
     * What Session highlights' checks play, one per check across processes
     * (a process with every tool denied is one); past the end, an answer
     * with nothing to add.
     */
    highlightTurns?: AcpTurn[];
    /** The ways of taking up a session each process turns down, as OpenCode does one it doesn't know. */
    refuse?: Array<'session/resume' | 'session/load'>;
  };
}

export interface ClaudeScript {
  version: string;
  signedIn: boolean;
  acp?: {
    models?: Array<{ value: string; name: string; efforts?: string[] }>;
    commands?: Array<{ name: string; description?: string }>;
    turns?: AcpTurn[];
    resumedTurns?: AcpTurn[];
    refuse?: boolean;
  };
}

export interface ClaudeAcpMessage {
  pid: number;
  cwd: string;
  executable: string;
  message: { id?: number; method?: string; params?: Record<string, unknown> };
}

/** A session's usage as the `opencode` stand-in keeps it, in OpenCode's `GET /api/session` shape. */
interface StandInSession {
  id: string;
  parentID?: string;
  /** The folder it runs in (`location.directory`); `/home/dev` without one. */
  directory?: string;
  model?: { providerID: string; id: string };
  cost: number;
  tokens: StandInTokens;
  time: { created?: number; updated: number };
  /** Its steps are too big to list: `session.message.list` prints them cut off. */
  tooBig?: boolean;
  /** Its assistant messages, one per step, as `session.message.list` lists them. */
  steps: Array<{ id: string; type: 'assistant'; time: { created: number; completed: number }; finish?: string; model?: { providerID: string; id: string }; tokens: StandInTokens; cost: number }>;
}

type StandInTokens = { input: number; output: number; reasoning: number; cache: { read: number; write: number } };

/** A model as the stand-in reports it, in OpenCode's terms. */
export interface StandInModel {
  providerID: string;
  id: string;
  name: string;
  /** Its variants, which ACP offers as Effort levels (with `default`). */
  variants?: string[];
  /** Its context window, in tokens: `usage_update`'s `size`. */
  context?: number;
  /** False for a model the user turned off; listed all the same. */
  enabled?: boolean;
}

/** An HTTP request the `opencode serve` stand-in answered. */
export interface OpencodeRequest {
  method: string;
  path: string;
  /** Its `x-opencode-directory` header, written like `folder()` paths. */
  directory?: string;
}

/** One run of the `opencode acp` stand-in. */
export interface AcpTurn {
  /**
   * The agent's reply, sent as one `agent_message_chunk` each; a `{ hold }`
   * waits for `machine.release(hold)`, an `{ update }` is sent as a
   * `session/update` as is, and a `{ bigOutput }` completes a tool call with
   * an output of that many bytes, `HEAD>` x's `<TAIL`. An `{ elicit }` sends
   * `elicitation/create` (form mode, with these params) and waits for Loom's
   * response, which the ACP log records. A `{ notify }` sends that
   * notification as it is, `"$ROOT"` in its params standing for the
   * session's id (OpenCode's `opencode/session/child_update`).
   */
  chunks?: Array<
    | string
    | { hold: string }
    | { update: Record<string, unknown> }
    | { bigOutput: { toolCallId: string; bytes: number } }
    | { elicit: { message: string; requestedSchema: Record<string, unknown>; toolCallId?: string }; from?: string }
    | { permission: PermissionToolCall; from?: string; options?: Array<{ optionId: string; kind: string; name: string }> }
    | { notify: { method: string; params: Record<string, unknown> } }
  >;
  /**
   * What the agent sends once the run's `session/prompt` has been answered,
   * with no prompt open: text, `{ update }`s, `{ notify }`s, `{ hold }`s,
   * `{ permission }`s and `{ elicit }`s, as in `chunks`. A `from` asks as
   * that subagent, the way OpenCode 2.4.2 does.
   */
  after?: Array<
    | string
    | { hold: string }
    | { update: Record<string, unknown> }
    | { notify: { method: string; params: Record<string, unknown> } }
    | { permission: PermissionToolCall; from?: string }
    | { elicit: { message: string; requestedSchema: Record<string, unknown>; toolCallId?: string }; from?: string }
  >;
  /** After the chunks, the run holds until the test calls `machine.release(hold)`. */
  hold?: string;
  /** The run fails with this JSON-RPC error message, as a provider error does. */
  error?: string;
  /** The run ends with a `usage_update` of this many context tokens used, out of the current model's `context`. */
  used?: number;
  /** The session's cumulative cost after the run, in USD, which its `usage_update` carries. */
  cost?: number;
  /** The run's token usage, which the `session/prompt` response carries (cancelled or not). */
  tokens?: AcpTokens;
  /**
   * Usage the agent's records gain once the run has played, beyond its own
   * `tokens`, which ACP doesn't report: a Subagent's (`parentId`), or a
   * background run's (`id: "$ROOT"`, the session's own).
   */
  records?: Array<{ id: string; parentId?: string; tokens: AcpTokens; cost?: number; model?: { providerID: string; id: string } }>;
}

/** Token counts in ACP's `PromptResponse.usage` shape. */
export interface AcpTokens {
  inputTokens: number;
  outputTokens: number;
  thoughtTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
}

/**
 * The tool call of a `session/request_permission` the stand-in sends, as
 * OpenCode 2.2.5 does: `{ permission }` chunks wait for Loom's answer, and a
 * reject ends the turn as cancelled. Its options are OpenCode's (once,
 * always, reject) unless the chunk gives its own.
 */
export interface PermissionToolCall {
  toolCallId: string;
  name: string;
  title: string;
  kind: string;
  locations: Array<{ path: string }>;
  rawInput: Record<string, unknown>;
}

/** An ACP message the `opencode acp` stand-in received. */
export interface AcpMessage {
  pid: number;
  cwd: string;
  /** The process's OPENCODE_CONFIG_CONTENT. */
  config?: string;
  message: { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code: number; message: string } };
}

/** What a scripted `gh` or `glab` stand-in reports (see stand-ins/forge-cli.mjs). */
export interface ForgeCliScript {
  /** The hosts `auth status --hostname <host>` says it is signed in to. */
  signedInHosts: string[];
  /**
   * Exactly what `auth status --hostname <host>` prints and exits with, per
   * host, overriding `signedInHosts` (real CLIs vary: glab writes to stderr,
   * and some versions exit 0 when signed out or 1 on a mere warning).
   */
  authStatus?: Record<string, { stdout?: string; stderr?: string; exitCode: number }>;
  /** What `repo view --output json` prints and exits with (default: fails, not a repository). */
  repoView?: { stdout?: string | object; stderr?: string; exitCode?: number };
  /**
   * The issues on the Forge: `issue list` lists the open ones, and reading
   * one (`api repos/…/issues/<n>`, `api projects/…/issues/<n>`) gives any
   * of them, with its `state` (default open), labels, author, when it was
   * opened and how many comments it has; `pullRequest` makes it one of
   * GitHub's pull requests, which its issues API gives too.
   */
  issues?: { number: number; title: string; body: string; url: string; state?: 'open' | 'closed'; labels?: string[]; author?: string; createdAt?: string; comments?: number; pullRequest?: boolean }[];
  /** The Merge requests `pr`/`mr list` and `view` know of; `state` defaults to open, and `pr`/`mr merge` makes it merged. */
  mergeRequests?: ({ number: number; url: string; branch: string; state?: 'open' | 'merged' | 'closed' } & ScriptedActivity)[];
  /** The account signed in, whose comments are the user's own (default: `octocat`). */
  viewer?: string;
  /** Set when Babysit's polls should fail, as with an unreachable Forge. */
  offline?: boolean;
}

/** What Babysit's polls see of a Merge request, in terms common to both stand-ins. */
export interface ScriptedActivity {
  /** GitHub's issue comments, or GitLab's notes (`system` ones and `path`/`line` diff notes too). */
  comments?: { id: number; author: string | null; body: string; url?: string; path?: string; line?: number; system?: boolean; createdAt?: string }[];
  /** GitHub's reviews with their inline comments. */
  reviews?: { id: number; author: string | null; state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING'; body?: string; url: string; submittedAt?: string; comments?: { path: string; line?: number; originalLine?: number; body: string; url: string; createdAt?: string }[] }[];
  /**
   * Its review threads on the code: GitHub's, or GitLab's diff discussions.
   * `side` defaults to `new`; `outdated` is GitHub's, whose line is then lost.
   * Replying adds the viewer's comment, resolving sets `resolved`. `code` is
   * the line as GitHub's diff hunk ends with it.
   */
  threads?: { id: string; path: string; line?: number; side?: 'old' | 'new'; code?: string; outdated?: boolean; resolved?: boolean; canResolve?: boolean; changesRequested?: boolean; comments: { id?: number; author: string; body: string; url?: string; createdAt?: string }[] }[];
  /** GitHub's check runs (`id`) and commit statuses (`context`) on the head commit. */
  checks?: ({ id: number; name: string; status?: string; conclusion?: string; url?: string; context?: undefined } | { context: string; state: string; url?: string; createdAt?: string })[];
  /** What GitHub sums the checks up as, when it isn't what they say (a suite with no runs yet). */
  rollupState?: string;
  /** The head commit, which a new push changes. */
  oid?: string;
  /** Absent while the Forge hasn't worked it out. */
  conflicts?: boolean;
  /**
   * Whether the Forge won't merge it until it is brought up to date with its
   * target: GitHub's `BEHIND`, GitLab's `need_rebase`. `hidden` when the Forge
   * says only that something else blocks it: GitHub's `BLOCKED`, GitLab's
   * `not_approved`. Absent while it hasn't worked it out, as `conflicts`.
   */
  behind?: boolean | 'hidden';
  /** GitLab's head pipeline. */
  pipeline?: { id: number; status: string; failedJobs?: { id: number; name: string; url: string }[]; jobs?: { id: number; name: string; status: string; url: string }[] };
  /** Who approved it on GitLab. */
  approvedBy?: string[];
  /** What the Merge request Panel shows of it (default: `Merge request <n>`, by octocat, into main, one commit). */
  title?: string;
  draft?: boolean;
  author?: string;
  /** Its Markdown description (default: none). */
  description?: string;
  /** Who is asked to review it; on GitHub, those who haven't yet, a name with a slash being a team. */
  reviewers?: string[];
  /** The branch it merges into. */
  target?: string;
  commits?: number;
  /** GitHub's sums of its changes. */
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  /** GitLab's diffs of its files, without file headers. */
  diffs?: { old_path?: string; new_path: string; diff: string; new_file?: boolean; renamed_file?: boolean; deleted_file?: boolean; too_large?: boolean }[];
  /** GitHub's list of its files, each with its patch, without file headers. */
  files?: { filename: string; previous_filename?: string; status: string; additions: number; deletions: number; patch?: string }[];
  /** Those of its `reviewers` asking for changes, on GitLab. */
  requestedChanges?: string[];
  /** What `pr merge` / `mr merge` fails with, as a Forge refusing to merge it would. */
  mergeRefusal?: string;
  /** Set when a merge leaves it open, to be merged later (a merge queue, or once its pipeline passes). */
  mergeLater?: boolean;
}

export type ForgeCli = 'gh' | 'glab';

const opencodeStandIn = fileURLToPath(new URL('./stand-ins/opencode.mjs', import.meta.url));
const forgeCliStandIn = fileURLToPath(new URL('./stand-ins/forge-cli.mjs', import.meta.url));
const claudeStandIn = fileURLToPath(new URL('./stand-ins/claude.mjs', import.meta.url));
const editorStandIn = fileURLToPath(new URL('./stand-ins/editor.mjs', import.meta.url));

/** One run of a stub editor (see stand-ins/editor.mjs). */
export interface EditorInvocation {
  args: string[];
  /** The folder it ran in, written like `folder()` paths. */
  cwd: string;
}

/**
 * The user's machine as the native bridge sees it. The bridge is launched the
 * way a desktop launcher would, without the user's shell PATH additions, and
 * finds tools through a stand-in login shell whose PATH the test controls.
 * Native Windows has no login shell: there the bridge's own PATH is used.
 */
export class Machine {
  readonly dir = mkdtempSync(join(tmpdir(), 'loom-machine-'));
  private shellPath: string[] = [];
  /** The origins `gitOrigin` copied from a template, and their refs then. */
  private pristineOrigins = new Map<string, { key: string; refs: string }>();
  private scripts: string[] = [];
  private wsl: string | undefined;

  constructor() {
    this.addToShellPath(this.binDir());
  }

  /** The user's home folder, empty to start with. */
  get home(): string {
    const dir = join(this.dir, 'home');
    mkdirSync(dir, { recursive: true });
    const real = realpathSync.native(dir);
    return process.platform === 'win32' ? real.replaceAll('\\', '/') : real;
  }

  /** The bridge's environment, as a desktop launcher gives it. */
  bridgeEnv(): NodeJS.ProcessEnv {
    const home = { HOME: this.home, USERPROFILE: this.home };
    if (process.platform === 'win32') {
      const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
      return { ...process.env, ...home, PATH: [...this.shellPath, dirname(onHostPath('git')), join(systemRoot, 'System32'), systemRoot].join(delimiter) };
    }
    const shell = join(this.dir, 'login-shell');
    writeFileSync(
      shell,
      `#!/bin/sh
# Stands in for the user's login shell: the bridge runs it as \`-ilc <command>\`,
# and with no arguments for a terminal in Loom, whose PATH is already the shell's.
[ $# -eq 0 ] && exec /bin/sh
PATH="$(cat '${join(this.dir, 'shell-path')}')" exec /bin/sh -c "$2"
`,
      { mode: 0o755 },
    );
    this.writeShellPath();
    return { ...process.env, ...home, SHELL: shell, ...(this.wsl && { LOOM_TEST_WSL: this.wsl }) };
  }

  installWsl(distros: string[]): void {
    const dir = this.binDir('wsl');
    const listing = join(dir, 'listing');
    writeFileSync(listing, Buffer.from(distros.map((d) => `${d}\r\n`).join(''), 'utf16le'));
    const cases = distros.map((d) => `  '${d}') HOME='${this.distroHome(d)}' ;;`).join('\n');
    this.wsl = join(dir, 'wsl.exe');
    writeFileSync(
      this.wsl,
      `#!/bin/sh
if [ "$1" = -l ] && [ "$2" = -q ]; then exec cat '${listing}'; fi
[ "$1" = -d ] && [ "$3" = --exec ] || { echo "wsl: bad command line: $*" >&2; exit 1; }
case "$2" in
${cases}
  *) echo "There is no distribution with the supplied name." >&2; exit 1 ;;
esac
export HOME
shift 3
exec "$@"
`,
      { mode: 0o755 },
    );
  }

  distroHome(distro: string): string {
    const dir = join(this.dir, 'distros', distro, 'home');
    mkdirSync(dir, { recursive: true });
    return realpathSync.native(dir);
  }

  /** Adds `dir` to the PATH the login shell reports from now on. */
  addToShellPath(dir: string): void {
    this.shellPath.unshift(dir);
    this.writeShellPath();
  }

  /** A directory for stand-in executables; `name` makes a separate one. */
  binDir(name = 'bin'): string {
    const dir = join(this.dir, name);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** Installs the scripted `opencode` stand-in into `binDir`. */
  installOpencode(script: OpencodeScript, binDir = this.binDir()): void {
    this.installStandIn('opencode', opencodeStandIn, script, binDir);
  }

  installClaude(script: ClaudeScript, binDir = this.binDir()): void {
    this.installStandIn('claude', claudeStandIn, script, binDir);
  }

  claudeInvocations(): string[][] {
    return this.invocations('claude');
  }

  claudeAcpMessages(): ClaudeAcpMessage[] {
    return this.scripts.filter((script) => basename(script) === 'claude.json').flatMap((script) => readLines(`${script}.acp.log`).map((line) => JSON.parse(line) as ClaudeAcpMessage));
  }

  /**
   * The user runs OpenCode outside Loom: session `id` takes a step that uses
   * `tokens` with `model`, completed now or `at`, as OpenCode's own records
   * count it; `cost` is the session's cumulative cost after it, and `title`
   * what OpenCode used naming the session, counted in its total but in no step.
   * With `tooBig`, its steps can't be listed whole. The step takes `took` ms
   * (1 by default) and, with `finish: 'tool-calls'`, the run goes on after it.
   */
  useOpencodeOutsideLoom(
    id: string,
    tokens: AcpTokens,
    model: { providerID: string; id: string },
    options: { at?: number; cost?: number; title?: AcpTokens; directory?: string; tooBig?: boolean; took?: number; finish?: 'tool-calls' | 'stop' } = {},
  ): void {
    const script = this.scripts.find((s) => basename(s) === 'opencode.json');
    if (!script) throw new Error('no opencode stand-in installed');
    const file = `${script}.sessions.json`;
    const sessions = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, StandInSession>) : {};
    const was = sessions[id] ?? { id, cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { updated: 0 }, steps: [] };
    const step = { input: tokens.inputTokens, output: tokens.outputTokens, reasoning: tokens.thoughtTokens ?? 0, cache: { read: tokens.cachedReadTokens ?? 0, write: tokens.cachedWriteTokens ?? 0 } };
    const title = options.title ? { input: options.title.inputTokens, output: options.title.outputTokens, reasoning: 0, cache: { read: 0, write: 0 } } : { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
    const now = Math.max(Date.now(), was.time.updated + 1);
    const completed = options.at ?? now;
    const cost = options.cost ?? was.cost;
    const t = was.tokens;
    sessions[id] = {
      ...was,
      model,
      cost,
      ...(options.directory ? { directory: options.directory } : {}),
      ...(options.tooBig ? { tooBig: true } : {}),
      tokens: {
        input: t.input + step.input + title.input,
        output: t.output + step.output + title.output,
        reasoning: t.reasoning + step.reasoning,
        cache: { read: t.cache.read + step.cache.read, write: t.cache.write + step.cache.write },
      },
      time: { created: was.time.created ?? completed - (options.took ?? 1), updated: Math.max(now, completed) },
      steps: [
        ...was.steps,
        { id: `msg_${String(completed).padStart(15, '0')}_${was.steps.length}`, type: 'assistant', time: { created: completed - (options.took ?? 1), completed }, finish: options.finish ?? 'stop', model, tokens: step, cost: Math.max(0, cost - was.cost) },
      ],
    };
    writeFileSync(file, JSON.stringify(sessions));
  }

  /**
   * The user forks OpenCode session `parentId` as `id`: the fork starts with
   * copies of its steps (new ids, the same completion, model and usage),
   * counted in its total too.
   */
  forkOpencodeSession(parentId: string, id: string): void {
    const script = this.scripts.find((s) => basename(s) === 'opencode.json');
    if (!script) throw new Error('no opencode stand-in installed');
    const file = `${script}.sessions.json`;
    const sessions = JSON.parse(readFileSync(file, 'utf8')) as Record<string, StandInSession>;
    const parent = sessions[parentId]!;
    sessions[id] = { ...parent, id, time: { updated: Date.now() }, steps: parent.steps.map((step, i) => ({ ...step, id: `msg_fork_${String(i).padStart(4, '0')}` })) };
    writeFileSync(file, JSON.stringify(sessions));
  }

  /** Every argv the installed `opencode` stand-ins were run with. */
  opencodeInvocations(): string[][] {
    return this.invocations('opencode');
  }

  /** Every ACP message the `opencode acp` stand-ins received, in order. */
  /** What the `opencode acp` stand-ins received, with `cwd` written like `folder()` paths. */
  acpMessages(): AcpMessage[] {
    return this.scripts
      .filter((script) => basename(script) === 'opencode.json')
      .flatMap((script) => readLines(`${script}.acp.log`).map((line) => JSON.parse(line) as AcpMessage))
      .map((m) => (process.platform === 'win32' ? { ...m, cwd: m.cwd.replaceAll('\\', '/') } : m));
  }

  /** The HTTP requests the `opencode serve` stand-ins answered, in order. */
  opencodeRequests(): OpencodeRequest[] {
    return this.scripts
      .filter((script) => basename(script) === 'opencode.json')
      .flatMap((script) => readLines(`${script}.http.log`).map((line) => JSON.parse(line) as OpencodeRequest))
      .map((r) => (process.platform === 'win32' && r.directory ? { ...r, directory: r.directory.replaceAll('\\', '/') } : r));
  }

  /** Lets an `opencode acp` stand-in run holding on `name` finish. */
  release(name: string): void {
    for (const script of this.scripts) writeFileSync(join(dirname(script), `release-${name}`), '');
  }

  /** The file whose existence releases the hold `name` of the `opencode` stand-in, for a process other than the test to write. */
  releaseFile(name: string): string {
    const script = this.scripts.find((s) => basename(s) === 'opencode.json');
    if (!script) throw new Error('no opencode stand-in installed');
    return join(dirname(script), `release-${name}`);
  }

  /** Installs a scripted `gh` or `glab` stand-in into `binDir`. */
  installForgeCli(cli: ForgeCli, script: ForgeCliScript, binDir = this.binDir()): void {
    this.installStandIn(cli, forgeCliStandIn, script, binDir);
  }

  /** Every argv the installed `gh` or `glab` stand-ins were run with. */
  forgeCliInvocations(cli: ForgeCli): string[][] {
    return this.invocations(cli);
  }

  /** The working directory of every run of the `gh` or `glab` stand-in, in order, written like `folder()` paths. */
  forgeCliCwds(cli: ForgeCli): string[] {
    const cwds = readLines(join(this.binDir(), `${cli}.json.cwd`));
    return process.platform === 'win32' ? cwds.map((cwd) => cwd.replaceAll('\\', '/')) : cwds;
  }

  /**
   * Installs a stub editor (or terminal) named `name` into `binDir`, which
   * records how it was run and exits.
   */
  installEditor(name: string, binDir = this.binDir()): void {
    this.installStandIn(name, editorStandIn, null, binDir);
  }

  /** Every run of the stub editor `name` so far, in order. */
  editorInvocations(name: string): EditorInvocation[] {
    return readLines(join(this.binDir(), `${name}.json.log`)).map((line) => JSON.parse(line) as EditorInvocation);
  }

  /**
   * A real git repository in a new folder, with `origin` set to `origin` if
   * given. Returns its path as git reports it.
   */
  gitRepo(name: string, options: { origin?: string } = {}): string {
    const dir = this.folder(name);
    cpSync(template('repo', (t) => execFileSync('git', ['init', '--quiet', t])), dir, { recursive: true });
    if (options.origin) {
      const url = options.origin.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
      appendFileSync(join(dir, '.git', 'config'), `[remote "origin"]\n\turl = "${url}"\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`);
    }
    return dir;
  }

  /**
   * A bare repository standing in for a Forge's, whose default branch
   * `defaultBranch` has one commit adding `README.md`. Returns its path.
   */
  gitOrigin(name: string, defaultBranch = 'main'): string {
    const key = `origin:${name}:${defaultBranch}`;
    const dir = this.folder(`${name}.git`);
    cpSync(
      template(key, (t) => {
        execFileSync('git', ['init', '--quiet', '--bare', `--initial-branch=${defaultBranch}`, t]);
        const seed = `${t}-seed`;
        execFileSync('git', ['clone', '--quiet', t, seed], { stdio: 'ignore' });
        writeFileSync(join(seed, 'README.md'), `# ${name}\n`);
        git(seed, 'add', 'README.md');
        git(seed, 'commit', '--quiet', '-m', 'Change README.md');
        git(seed, 'push', '--quiet', 'origin', `HEAD:${defaultBranch}`);
        rmSync(seed, { recursive: true, force: true });
      }),
      dir,
      { recursive: true },
    );
    this.pristineOrigins.set(dir, { key, refs: refsOf(dir) });
    return dir;
  }

  /** A clone of `origin`, as a user's checkout. Returns its path as git reports it. */
  gitClone(origin: string, name: string): string {
    const dir = this.folder(name);
    const pristine = this.pristineOrigins.get(origin);
    if (pristine && refsOf(origin) === pristine.refs) {
      // Nothing was pushed to `origin` since it was made: its template's clone is this clone.
      const from = templates.get(pristine.key)!;
      cpSync(
        template(`clone:${pristine.key}`, (t) => execFileSync('git', ['clone', '--quiet', from, t], { stdio: 'ignore' })),
        dir,
        { recursive: true },
      );
      const config = join(dir, '.git', 'config');
      writeFileSync(config, readFileSync(config, 'utf8').replace(`url = ${from}\n`, () => `url = ${origin}\n`));
      return dir;
    }
    execFileSync('git', ['clone', '--quiet', origin, dir], { stdio: 'ignore' });
    return dir;
  }

  /**
   * The repositories `build` makes in a Machine's `code/` folder, made once
   * per test file and copied into this Machine for each test after that.
   * Returns what `build` returned, its paths moved to this Machine. `key`
   * names the set-up: two calls with the same key must build the same thing.
   */
  setUp<T extends Record<string, string>>(key: string, build: (machine: Machine) => T): T {
    let made = setUps.get(key);
    if (!made) {
      const machine = new Machine();
      made = { machine, result: build(machine) };
      setUps.set(key, made);
    }
    const from = made.machine.folder('');
    const to = this.folder('');
    cpSync(from, to, { recursive: true });
    // Repositories name each other (remotes, worktrees) by path, in these files.
    const relink = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'objects') relink(path);
        } else if (['config', 'gitdir', '.git'].includes(entry.name)) {
          const text = readFileSync(path, 'utf8');
          if (text.includes(from)) writeFileSync(path, text.replaceAll(from, to));
        }
      }
    };
    relink(to);
    return Object.fromEntries(Object.entries(made.result).map(([name, value]) => [name, value.replaceAll(from, to)])) as T;
  }

  /** Writes `file` in the checkout `repo` and commits it. Returns the new commit. */
  commit(repo: string, file: string, content: string): string {
    writeFileSync(join(repo, file), content);
    git(repo, 'add', file);
    git(repo, 'commit', '--quiet', '-m', `Change ${file}`);
    return git(repo, 'rev-parse', 'HEAD');
  }

  /** A new empty folder, with its real path (git reports real paths). */
  folder(name: string): string {
    const dir = join(this.dir, 'code', name);
    mkdirSync(dir, { recursive: true });
    const real = realpathSync.native(dir);
    return process.platform === 'win32' ? real.replaceAll('\\', '/') : real;
  }

  private installStandIn(name: string, standIn: string, script: unknown, binDir: string): void {
    const scriptPath = join(binDir, `${name}.json`);
    // Main may be running the stand-in right now (Babysit polls in the background):
    // it reads a whole script, the old or the new, and its launcher is left alone.
    writeFileSync(`${scriptPath}.tmp`, JSON.stringify(script));
    renameSync(`${scriptPath}.tmp`, scriptPath);
    // Installed again, it is the same script: its logs must be read once.
    if (!this.scripts.includes(scriptPath)) this.scripts.push(scriptPath);
    if (process.platform === 'win32') {
      const launcher = join(binDir, `${name}.cmd`);
      if (!existsSync(launcher)) writeFileSync(launcher, `@"${process.execPath}" "${standIn}" "${scriptPath}" %*\r\n`);
    } else {
      const launcher = join(binDir, name);
      if (!existsSync(launcher)) writeFileSync(launcher, `#!/bin/sh\nexec '${process.execPath}' '${standIn}' '${scriptPath}' "$@"\n`, { mode: 0o755 });
    }
  }

  private invocations(name: string): string[][] {
    return this.scripts
      .filter((script) => basename(script) === `${name}.json`)
      .flatMap((script) => readLines(`${script}.log`).map((line) => JSON.parse(line) as string[]));
  }

  private writeShellPath(): void {
    writeFileSync(join(this.dir, 'shell-path'), [...this.shellPath, this.systemBin()].join(':'));
  }

  /**
   * The rest of the login shell's PATH: links to the few system tools the
   * bridge and the stand-ins need, and nothing else, so the host's own `gh`,
   * `glab` or `opencode` are never found.
   */
  private systemBin(): string {
    const dir = join(this.dir, 'system-bin');
    if (!existsSync(dir)) {
      mkdirSync(dir);
      for (const tool of ['env', 'git', 'sh']) symlinkSync(onHostPath(tool), join(dir, tool));
    }
    return dir;
  }

  remove(): void {
    // Retries: on Windows, a stub editor that has just exited may still hold its folder.
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 10 });
  }
}

/** Runs git in `repo` on this test's machine, as a set-up step; returns what it prints, trimmed. */
export function git(repo: string, ...args: string[]): string {
  return execFileSync('git', ['-C', repo, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

// Set-up repositories are made once per test file (vitest runs each in a
// fresh module scope) and copied for each test that asks for one: a copy
// costs no git process, and starting git is slow on Windows.
let templateRoot: string | undefined;
const templates = new Map<string, string>();
const setUps = new Map<string, { machine: Machine; result: Record<string, string> }>();

// Seam A's harness removes them after each file; this is for the smoke tests.
process.once('exit', removeTemplates);

/** The template folder for `key`, made by `build` the first time it is asked for. */
function template(key: string, build: (dir: string) => void): string {
  let dir = templates.get(key);
  if (dir) return dir;
  if (!templateRoot) {
    const root = mkdtempSync(join(tmpdir(), 'loom-templates-'));
    templateRoot = process.platform === 'win32' ? realpathSync.native(root).replaceAll('\\', '/') : realpathSync.native(root);
  }
  dir = `${templateRoot}/${templates.size}`;
  build(dir);
  templates.set(key, dir);
  return dir;
}

/** Removes the set-up templates this test file made; seam A's harness does this after each file. */
export function removeTemplates(): void {
  if (templateRoot) rmSync(templateRoot, { recursive: true, force: true, maxRetries: 10 });
  templateRoot = undefined;
  templates.clear();
  for (const { machine } of setUps.values()) machine.remove();
  setUps.clear();
}

/** Every ref of the bare repository `dir` and where it points, as one string. */
function refsOf(dir: string): string {
  const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '');
  const walk = (path: string): string[] =>
    readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
      const child = join(path, entry.name);
      return entry.isDirectory() ? walk(child) : [`${child} ${read(child)}`];
    });
  return [read(join(dir, 'HEAD')), read(join(dir, 'packed-refs')), ...walk(join(dir, 'refs'))].join('\n');
}

/** The non-empty lines of a log file, none if it doesn't exist yet. */
function readLines(file: string): string[] {
  let log: string;
  try {
    log = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  // A stand-in may be writing a line as it is read: one with no newline yet isn't there.
  const lines = log.split('\n');
  lines.pop();
  return lines.filter(Boolean);
}

/** Where `tool` is on the PATH this test process was started with. */
function onHostPath(tool: string): string {
  const names = process.platform === 'win32' ? [`${tool}.exe`, `${tool}.cmd`] : [tool];
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (dir && existsSync(candidate)) return candidate;
    }
  }
  throw new Error(`${tool} is not on this machine's PATH`);
}
