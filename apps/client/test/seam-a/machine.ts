import { execFileSync } from 'node:child_process';
import { accessSync, appendFileSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeProjects, writeClaudeStep, type ClaudeStep } from './stand-ins/claude-transcripts.mjs';

export interface OpencodeScript {
  version: string;
  integrations?: Array<{ id: string; name: string; connections: unknown[] }>;
  models?: StandInModel[];
  commands?: Array<{ name: string; description?: string }>;
  skills?: Array<{ id: string; name: string; description?: string; path?: string }>;
  subagents?: Array<{ id: string; name?: string; description?: string; mode: 'primary' | 'subagent' | 'all'; hidden?: boolean }>;
  noCatalog?: boolean;
  sessionList?: boolean;
  serveCrash?: string;
  acp?: {
    turns: AcpTurn[];
    writeOnExit?: string;
    holdNew?: string;
    holdConfig?: string;
    images?: boolean;
    resumedTurns?: AcpTurn[];
    promptTurns?: Record<string, AcpTurn[]>;
    toolLessTurns?: AcpTurn[];
    refuse?: Array<'session/resume' | 'session/load' | 'session/fork'>;
  };
}

export interface ClaudeScript {
  version: string;
  signedIn: boolean;
  billing?: { subscriptionType?: string; apiProvider?: string };
  agents?: Array<{ name: string; description?: string }>;
  settings?: { permissions?: { allow?: string[]; ask?: string[]; defaultMode?: string } };
  acp?: {
    models?: Array<{ value: string; name: string; efforts?: string[]; id?: string }>;
    commands?: Array<{ name: string; description?: string }>;
    agents?: Array<{ name: string; description?: string }>;
    turns?: AcpTurn[];
    resumedTurns?: AcpTurn[];
    steers?: Array<Pick<AcpTurn, 'chunks' | 'error'> & { holdAnswer?: string; holdReply?: string }>;
    toolLessTurns?: AcpTurn[];
    refuse?: boolean;
    failNew?: { data: unknown };
    holdConfig?: string;
    stderr?: string;
  };
}

export interface ClaudeAcpMessage {
  pid: number;
  cwd: string;
  executable: string;
  maxMcpDescriptionLength?: string;
  message: { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown> };
}

interface StandInSession {
  id: string;
  parentID?: string;
  directory?: string;
  model?: { providerID: string; id: string };
  cost: number;
  tokens: StandInTokens;
  time: { created?: number; updated: number };
  tooBig?: boolean;
  steps: Array<{ id: string; type: 'assistant'; content?: string; time: { created: number; completed: number }; finish?: string; model?: { providerID: string; id: string }; tokens: StandInTokens; cost: number }>;
}

type StandInTokens = { input: number; output: number; reasoning: number; cache: { read: number; write: number } };

export interface StandInModel {
  providerID: string;
  id: string;
  name: string;
  variants?: string[];
  context?: number;
  enabled?: boolean;
}

export interface OpencodeRequest {
  method: string;
  path: string;
  directory?: string;
}

export interface AcpTurn {
  chunks?: Array<
    | string
    | { hold: string }
    | { update: Record<string, unknown>; session?: string }
    | { switchMode: string }
    | { bigOutput: { toolCallId: string; bytes: number } }
    | { elicit: { message: string; requestedSchema: Record<string, unknown>; toolCallId?: string }; from?: string; unawaited?: boolean }
    | { permission: PermissionToolCall; from?: string; unawaited?: boolean; options?: Array<{ optionId: string; kind: string; name: string }> }
    | { notify: { method: string; params: Record<string, unknown> } }
    | { tool: ClaudeToolUse }
    | { together: NonNullable<AcpTurn['after']> }
    | { skill: { toolCallId: string; name: string; text: string } }
    | { loomTool: { name: string; arguments?: Record<string, unknown>; token?: string; unreported?: boolean; from?: string; unawaited?: boolean } }
  >;
  after?: Array<
    | { together: NonNullable<AcpTurn['after']> }
    | string
    | { hold: string }
    | { update: Record<string, unknown>; session?: string }
    | { notify: { method: string; params: Record<string, unknown> } }
    | { permission: PermissionToolCall; from?: string }
    | { elicit: { message: string; requestedSchema: Record<string, unknown>; toolCallId?: string }; from?: string }
    | { loomTool: { name: string; arguments?: Record<string, unknown>; token?: string; unreported?: boolean; from?: string; unawaited?: boolean } }
  >;
  hold?: string;
  settling?: string;
  error?: string;
  errorData?: unknown;
  used?: number;
  cost?: number;
  tokens?: AcpTokens;
  records?: Array<{ id: string; parentId?: string; tokens: AcpTokens; cost?: number; model?: { providerID: string; id: string } }>;
}

export interface AcpTokens {
  inputTokens: number;
  outputTokens: number;
  thoughtTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
}

export interface ClaudeToolUse {
  toolCallId: string;
  name: string;
  input: Record<string, unknown>;
}

export interface PermissionToolCall {
  toolCallId: string;
  name: string;
  title: string;
  kind: string;
  locations: Array<{ path: string }>;
  rawInput: Record<string, unknown>;
}

export interface AcpMessage {
  pid: number;
  cwd: string;
  config?: string;
  message: { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code: number; message: string } };
}

export interface ForgeCliScript {
  signedInHosts: string[];
  version?: string;
  authStatus?: Record<string, { stdout?: string; stderr?: string; exitCode: number }>;
  repoView?: { stdout?: string | object; stderr?: string; exitCode?: number };
  issues?: ({ number: number; title: string; body: string; url: string; state?: 'open' | 'closed'; labels?: string[]; author?: string; createdAt?: string; comments?: { id: number; author: string | null; body: string; createdAt?: string; system?: boolean; hidden?: boolean; replies?: ScriptedReply[] }[]; pullRequest?: boolean; transferredFrom?: number } & ScriptedTimeline)[];
  mergeRequests?: ({ number: number; url: string; branch: string; state?: 'open' | 'merged' | 'closed' } & ScriptedActivity)[];
  viewer?: string;
  offline?: boolean;
  listFails?: string;
  mergeChecksUnsupported?: boolean;
  mine?: ScriptedMine[];
  expiredHosts?: string[];
  minePageSize?: number;
  mineFails?: string;
  mineIssues?: ScriptedMineIssue[];
  profileHost?: string;
}

export interface ScriptedMineIssue {
  host?: string;
  number: number;
  url: string;
  repository: string;
  title: string;
  author?: string;
  createdAt?: string;
  updatedAt?: string;
  labels?: string[];
  milestone?: string;
}

export interface ScriptedMine {
  host?: string;
  number: number;
  url: string;
  repository: string;
  title: string;
  roles: ('authored' | 'assigned' | 'review-requested')[];
  draft?: boolean;
  author?: string;
  createdAt?: string;
  updatedAt?: string;
  checks?: string;
  approved?: boolean;
  changesRequested?: boolean;
  conflicts?: boolean;
  branch?: string;
  fromFork?: boolean;
}

export interface ScriptedReply {
  id: number;
  author: string;
  body: string;
  createdAt?: string;
}

export interface ScriptedTimeline {
  timeline?: ({ __typename: string } & Record<string, unknown>)[];
  resourceEvents?: Partial<Record<'label' | 'milestone' | 'state', Record<string, unknown>[]>>;
  resourceEventsFail?: boolean;
  timelineFails?: 'all' | 'partly' | 'refused' | 'older' | 'threads';
}

export interface ScriptedActivity extends ScriptedTimeline {
  comments?: { id: number; author: string | null; body: string; url?: string; path?: string; line?: number; system?: boolean; createdAt?: string; replies?: ScriptedReply[] }[];
  reviews?: { id: number; author: string | null; state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING'; body?: string; url: string; submittedAt?: string; comments?: { path: string; line?: number; originalLine?: number; body: string; url: string; createdAt?: string; replyTo?: string }[] }[];
  threads?: { id: string; path: string; line?: number; side?: 'old' | 'new'; code?: string; outdated?: boolean; resolved?: boolean; canResolve?: boolean; changesRequested?: boolean; comments: { id?: number; author: string; body: string; url?: string; createdAt?: string }[]; general?: boolean }[];
  checks?: ({ id: number; name: string; status?: string; conclusion?: string; url?: string; context?: undefined } | { context: string; state: string; url?: string; createdAt?: string })[];
  rollupState?: string;
  oid?: string;
  conflicts?: boolean;
  behind?: boolean | 'hidden';
  pipeline?: { id: number; projectId?: number; status: string; sha?: string; ref?: string; parents?: string[]; jobsUnreadable?: boolean; failedJobs?: { id: number; name: string; url: string }[]; jobs?: { id: number; name: string; status: string; url: string }[] };
  approvedBy?: string[];
  approvalsLeft?: number;
  conflictCheck?: 'CHECKING' | 'FAILED';
  updatedAt?: string;
  reviewDecision?: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED';
  title?: string;
  draft?: boolean;
  author?: string;
  description?: string;
  reviewers?: string[];
  target?: string;
  commits?: number;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  diffs?: { old_path?: string; new_path: string; diff: string; new_file?: boolean; renamed_file?: boolean; deleted_file?: boolean; too_large?: boolean }[];
  files?: { filename: string; previous_filename?: string; status: string; additions: number; deletions: number; patch?: string }[];
  requestedChanges?: string[];
  mergeRefusal?: string;
  offlineAfterRefusal?: boolean;
  mergeLater?: boolean;
  autoMergeAllowed?: boolean;
  autoMerge?: boolean;
  queued?: boolean;
  cancelRefusal?: string;
  mergeDelayMs?: number;
  reviewersUnreadable?: boolean;
}

export type ForgeCli = 'gh' | 'glab';

const opencodeStandIn = fileURLToPath(new URL('./stand-ins/opencode.mjs', import.meta.url));
const forgeCliStandIn = fileURLToPath(new URL('./stand-ins/forge-cli.mjs', import.meta.url));
const claudeStandIn = fileURLToPath(new URL('./stand-ins/claude.mjs', import.meta.url));
const dockerStandIn = fileURLToPath(new URL('./stand-ins/docker.mjs', import.meta.url));
const editorStandIn = fileURLToPath(new URL('./stand-ins/editor.mjs', import.meta.url));

export interface EditorInvocation {
  args: string[];
  cwd: string;
}

export interface DockerContainer {
  Id: string;
  Name: string;
  Config: { Image: string; Labels: Record<string, string> };
  State: { Running: boolean; StartedAt: string };
  Mounts: Array<{ Type: string; Source: string; Destination: string }>;
  NetworkSettings: { Ports: Record<string, Array<{ HostIp: string; HostPort: string }> | null> };
  GoneBeforeInspect?: boolean;
}

const OFFLINE_GIT = { GIT_ALLOW_PROTOCOL: 'file' };

export class Machine {
  readonly dir = mkdtempSync(join(tmpdir(), 'loom-machine-'));
  private shellPath: string[] = [];
  private pristineOrigins = new Map<string, { key: string; refs: string }>();
  private scripts: string[] = [];
  private wsl: string | undefined;
  private claudeUsageUrl: string | undefined;

  constructor() {
    this.addToShellPath(this.binDir());
  }

  get home(): string {
    const dir = join(this.dir, 'home');
    mkdirSync(dir, { recursive: true });
    const real = realpathSync.native(dir);
    return process.platform === 'win32' ? real.replaceAll('\\', '/') : real;
  }

  bridgeEnv(): NodeJS.ProcessEnv {
    const home = { HOME: this.home, USERPROFILE: this.home };
    if (process.platform === 'win32') {
      const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
      return { ...process.env, ...home, ...OFFLINE_GIT, ...this.claudeUsageEnv(), PATH: [...this.shellPath, dirname(onHostPath('git')), join(systemRoot, 'System32'), systemRoot].join(delimiter) };
    }
    const shell = join(this.dir, 'login-shell');
    if (!existsSync(shell)) writeFileSync(
      shell,
      `#!/bin/sh
# Stands in for the user's login shell: the bridge runs it as \`-ilc <command>\`,
# with no arguments for a terminal in Loom, and as \`-c <command>\` for a script
# or a User command, whose PATH is already the shell's.
[ $# -eq 0 ] && exec /bin/sh
[ "$1" = -c ] && exec /bin/sh -c "$2"
PATH="$(cat '${join(this.dir, 'shell-path')}')" exec /bin/sh -c "$2"
`,
      { mode: 0o755 },
    );
    this.writeShellPath();
    return { ...process.env, ...home, ...OFFLINE_GIT, SHELL: shell, ...(this.wsl && { LOOM_TEST_WSL: this.wsl }), ...this.claudeUsageEnv() };
  }

  private claudeUsageEnv(): NodeJS.ProcessEnv {
    return this.claudeUsageUrl ? { LOOM_TEST_CLAUDE_USAGE_URL: this.claudeUsageUrl } : {};
  }

  signInClaudeAi(token: string, url: string): void {
    const dir = join(this.home, '.claude');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: token } }));
    this.claudeUsageUrl = url;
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

  addToShellPath(dir: string): void {
    this.shellPath.unshift(dir);
    this.writeShellPath();
  }

  binDir(name = 'bin'): string {
    const dir = join(this.dir, name);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  installOpencode(script: OpencodeScript, binDir = this.binDir()): void {
    this.installStandIn('opencode', opencodeStandIn, script, binDir);
  }

  installClaude(script: ClaudeScript, binDir = this.binDir()): void {
    this.installStandIn('claude', claudeStandIn, script, binDir);
  }

  breakClaude(binDir = this.binDir()): void {
    rmSync(join(binDir, 'claude.json'), { force: true });
  }

  uninstallClaude(binDir = this.binDir()): void {
    this.breakClaude(binDir);
    rmSync(join(binDir, process.platform === 'win32' ? 'claude.cmd' : 'claude'), { force: true });
  }

  removeClaudeWrapper(): void {
    const data = process.platform === 'darwin' ? join(this.home, 'Library', 'Application Support', 'loom') : join(this.home, '.local', 'share', 'loom');
    rmSync(join(data, 'claude-agent-acp'), { recursive: true, force: true });
  }

  linkClaudeToNothing(binDir = this.binDir()): void {
    const launcher = join(binDir, 'claude');
    rmSync(launcher, { force: true });
    symlinkSync(join(binDir, 'claude-gone'), launcher);
  }

  claudeInvocations(): string[][] {
    return this.invocations('claude');
  }

  claudeAcpMessages(): ClaudeAcpMessage[] {
    return this.acpLog<ClaudeAcpMessage>('claude.json');
  }

  useOpencodeOutsideLoom(
    id: string,
    tokens: AcpTokens,
    model: { providerID: string; id: string },
    options: { at?: number; cost?: number; title?: AcpTokens; directory?: string; tooBig?: boolean; content?: string; took?: number; finish?: 'tool-calls' | 'stop' } = {},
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
        { id: `msg_${String(completed).padStart(15, '0')}_${was.steps.length}`, type: 'assistant', time: { created: completed - (options.took ?? 1), completed }, finish: options.finish ?? 'stop', ...(options.content ? { content: options.content } : {}), model, tokens: step, cost: Math.max(0, cost - was.cost) },
      ],
    };
    writeFileSync(file, JSON.stringify(sessions));
  }

  useClaudeCodeOutsideLoom(session: string, tokens: AcpTokens, model: string, { directory, ...step }: Partial<Pick<ClaudeStep, 'at' | 'agent' | 'stop' | 'took'>> & { directory?: string } = {}): void {
    writeClaudeStep({ projects: claudeProjects(this.home), session, cwd: directory ?? this.home, model, tokens, ...step });
  }

  forkOpencodeSession(parentId: string, id: string): void {
    const script = this.scripts.find((s) => basename(s) === 'opencode.json');
    if (!script) throw new Error('no opencode stand-in installed');
    const file = `${script}.sessions.json`;
    const sessions = JSON.parse(readFileSync(file, 'utf8')) as Record<string, StandInSession>;
    const parent = sessions[parentId]!;
    sessions[id] = { ...parent, id, time: { updated: Date.now() }, steps: parent.steps.map((step, i) => ({ ...step, id: `msg_fork_${String(i).padStart(4, '0')}` })) };
    writeFileSync(file, JSON.stringify(sessions));
  }

  opencodeInvocations(): string[][] {
    return this.invocations('opencode');
  }

  acpMessages(): AcpMessage[] {
    return this.acpLog<AcpMessage>('opencode.json');
  }

  private acpLog<M extends { cwd: string }>(scriptName: string): M[] {
    return this.scripts
      .filter((script) => basename(script) === scriptName)
      .flatMap((script) => readLines(`${script}.acp.log`).map((line) => JSON.parse(line) as M))
      .map((m) => (process.platform === 'win32' ? { ...m, cwd: m.cwd.replaceAll('\\', '/') } : m));
  }

  opencodeRequests(): OpencodeRequest[] {
    return this.scripts
      .filter((script) => basename(script) === 'opencode.json')
      .flatMap((script) => readLines(`${script}.http.log`).map((line) => JSON.parse(line) as OpencodeRequest))
      .map((r) => (process.platform === 'win32' && r.directory ? { ...r, directory: r.directory.replaceAll('\\', '/') } : r));
  }

  release(name: string): void {
    for (const script of this.scripts) writeFileSync(join(dirname(script), `release-${name}`), '');
  }

  releaseFile(name: string): string {
    const script = this.scripts.find((s) => basename(s) === 'opencode.json');
    if (!script) throw new Error('no opencode stand-in installed');
    return join(dirname(script), `release-${name}`);
  }

  installForgeCli(cli: ForgeCli, script: ForgeCliScript, binDir = this.binDir()): void {
    this.installStandIn(cli, forgeCliStandIn, script, binDir);
  }

  forgeCliInvocations(cli: ForgeCli): string[][] {
    return this.invocations(cli);
  }

  forgeCliBodies(cli: ForgeCli): string[] {
    return readLines(join(this.binDir(), `${cli}.json.bodies`)).map((line) => JSON.parse(line) as string);
  }

  forgeCliCwds(cli: ForgeCli): string[] {
    const cwds = readLines(join(this.binDir(), `${cli}.json.cwd`));
    return process.platform === 'win32' ? cwds.map((cwd) => cwd.replaceAll('\\', '/')) : cwds;
  }

  installDocker(containers: DockerContainer[], options: { daemonDown?: boolean } = {}): void {
    this.installStandIn('docker', dockerStandIn, { containers, ...options }, this.binDir());
  }

  dockerInvocations(): string[][] {
    return this.invocations('docker');
  }

  dockerStops(): Array<{ id: string; workingDirThere: boolean | null }> {
    return readLines(join(this.binDir(), 'docker.json.stops')).map((line) => JSON.parse(line) as { id: string; workingDirThere: boolean | null });
  }

  installEditor(name: string, binDir = this.binDir()): void {
    this.installStandIn(name, editorStandIn, null, binDir);
  }

  editorInvocations(name: string): EditorInvocation[] {
    return readLines(join(this.binDir(), `${name}.json.log`)).map((line) => JSON.parse(line) as EditorInvocation);
  }

  /** Holds `command` run with `args` until released, through a launcher ahead of it on the PATH: its stand-in's, or one of its own. Unix only. */
  holdCommand(command: string, args: string): { held: () => boolean; release: () => void } {
    const dir = mkdtempSync(join(this.dir, `hold-${command}-`));
    const [heldAt, releaseAt] = [join(dir, 'held'), join(dir, 'release')];
    const launcher = join(this.binDir(), command);
    const run = existsSync(launcher) ? readFileSync(launcher, 'utf8').replace('#!/bin/sh\n', '') : `exec '${onHostPath(command)}' "$@"\n`;
    const written = join(dir, command);
    writeFileSync(
      written,
      `#!/bin/sh
case " $* " in
  *" ${args} "*)
    : > '${heldAt}'
    i=0
    while [ ! -e '${releaseAt}' ] && [ $i -lt 400 ]; do '${onHostPath('sleep')}' 0.05; i=$((i + 1)); done ;;
esac
${run}`,
      { mode: 0o755 },
    );
    // Linux refuses to open a file a process is executing for writing (ETXTBSY), but lets a rename replace it.
    renameSync(written, launcher);
    return { held: () => existsSync(heldAt), release: () => writeFileSync(releaseAt, '') };
  }

  gitRepo(name: string, options: { origin?: string } = {}): string {
    const dir = this.folder(name);
    cpSync(template('repo', (t) => execFileSync('git', ['init', '--quiet', t])), dir, { recursive: true });
    if (options.origin) {
      const url = options.origin.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
      appendFileSync(join(dir, '.git', 'config'), `[remote "origin"]\n\turl = "${url}"\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`);
    }
    return dir;
  }

  serveOverSsh(repositories: string): { url(name: string): string; hold(): void; release(): void; connections(): string[] } {
    const [script, log, held] = ['ssh.sh', 'ssh.log', 'ssh.hold'].map((name) => join(this.dir, name).replaceAll('\\', '/')) as [string, string, string];
    writeFileSync(
      script,
      `#!/bin/sh
for arg in "$@"; do [ "$arg" = -G ] && exit 0; done
printf '%s\\n' "$*" >> '${log}'
for last; do :; done
while [ -e '${held}' ]; do ${process.platform === 'win32' ? 'sleep' : `'${onHostPath('sleep')}'`} 0.05; done
cd '${repositories.replaceAll('\\', '/')}' && eval "git \${last#git-}"
`,
    );
    appendFileSync(join(this.home, '.gitconfig'), `[core]\n\tsshCommand = "sh '${script}'"\n\tautocrlf = false\n`);
    return { url: (name) => `git@fixture.test:${name}`, hold: () => writeFileSync(held, ''), release: () => rmSync(held, { force: true }), connections: () => readLines(log) };
  }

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

  gitClone(origin: string, name: string): string {
    const dir = this.folder(name);
    const pristine = this.pristineOrigins.get(origin);
    if (pristine && refsOf(origin) === pristine.refs) {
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

  commit(repo: string, file: string, content: string): string {
    writeFileSync(join(repo, file), content);
    git(repo, 'add', file);
    git(repo, 'commit', '--quiet', '-m', `Change ${file}`);
    return git(repo, 'rev-parse', 'HEAD');
  }

  folder(name: string): string {
    const dir = join(this.dir, 'code', name);
    mkdirSync(dir, { recursive: true });
    const real = realpathSync.native(dir);
    return process.platform === 'win32' ? real.replaceAll('\\', '/') : real;
  }

  private installStandIn(name: string, standIn: string, script: unknown, binDir: string): void {
    const scriptPath = join(binDir, `${name}.json`);
    writeFileSync(`${scriptPath}.tmp`, JSON.stringify(script));
    renameSync(`${scriptPath}.tmp`, scriptPath);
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
    const shellPath = join(this.dir, 'shell-path');
    writeFileSync(`${shellPath}.next`, [...this.shellPath, this.systemBin()].join(':'));
    renameSync(`${shellPath}.next`, shellPath);
  }

  private systemBin(): string {
    const dir = join(this.dir, 'system-bin');
    if (!existsSync(dir)) {
      mkdirSync(dir);
      for (const tool of ['env', 'git', 'sh']) symlinkSync(onHostPath(tool), join(dir, tool));
    }
    return dir;
  }

  remove(): void {
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 10 });
  }
}

export function git(repo: string, ...args: string[]): string {
  return execFileSync('git', ['-C', repo, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

let templateRoot: string | undefined;
const templates = new Map<string, string>();
const setUps = new Map<string, { machine: Machine; result: Record<string, string> }>();

process.once('exit', removeTemplates);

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

export function removeTemplates(): void {
  if (templateRoot) rmSync(templateRoot, { recursive: true, force: true, maxRetries: 10 });
  templateRoot = undefined;
  templates.clear();
  for (const { machine } of setUps.values()) machine.remove();
  setUps.clear();
}

function refsOf(dir: string): string {
  const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '');
  const walk = (path: string): string[] =>
    readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
      const child = join(path, entry.name);
      return entry.isDirectory() ? walk(child) : [`${child} ${read(child)}`];
    });
  return [read(join(dir, 'HEAD')), read(join(dir, 'packed-refs')), ...walk(join(dir, 'refs'))].join('\n');
}

function readLines(file: string): string[] {
  let log: string;
  try {
    log = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const lines = log.split('\n');
  lines.pop();
  return lines.filter(Boolean);
}

function onHostPath(tool: string): string {
  const names = process.platform === 'win32' ? [`${tool}.exe`, `${tool}.cmd`] : [tool];
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (dir && isExecutable(candidate)) return candidate;
    }
  }
  throw new Error(`${tool} is not on this machine's PATH`);
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
