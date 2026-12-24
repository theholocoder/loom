import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { DEFAULT_BRANCH_PREFIX, WORKING_COPY_CHOICES, type AvatarImage, type Checkout, type ForgeStatus, type Issue, type ModelPick, type Project, type ProjectEdit, type RemovedProject, type RestorableProject, type WorkingCopyChoice } from '../../shared/api';
import { branchPrefixError, branchPrefixOf, defaultBranchError, defaultBranchOf } from '../../shared/branches';
import type { ClonedProject } from '../../shared/clones';
import { checkDelegationInstructions } from '../../shared/nested-sessions';
import { checkWorktreeScript } from '../../shared/worktree-script';
import { AVATAR_IMAGE_MAX_BYTES, AVATAR_IMAGE_TYPES, avatarError, byProjectName, isProjectColor, nextProjectColor, projectColorOf, projectNameError } from '../../shared/projects';
import { NATIVE_ENVIRONMENT_ID } from '../../shared/environment-ids';
import { pathInEnvironment } from '../../shared/environment-paths';
import { UserError } from '../../shared/errors';
import type { Agents } from '../agents/registry';
import type { Clock } from '../clock';
import { exec, isNotFound, type BridgeCall, type ExecResult } from '../environments/exec';
import { commandFailure } from '../environments/failures';
import type { LoomDatabase } from '../storage/database';
import { detectForge, GIT_TIMEOUT_MS } from './forge';
import { originOf, repositoryAt, saysNoRepository } from './git-repositories';
import { issueNamedOrRefused, pickable, readNamedIssue, searchIssues } from './issues';

export interface ProjectEnvironment {
  label: string;
  connected(): boolean;
  request: BridgeCall;
}

export interface ProjectsOptions {
  db: LoomDatabase;
  clock: Clock;
  environment: (id: string) => ProjectEnvironment | undefined;
  onChange: (projects: Project[]) => void;
  onRemovedChange: (removed: RemovedProject[]) => void;
  agents: Pick<Agents, 'get'>;
  defaultAgent: () => string | undefined;
}

const UNCHECKED: ForgeStatus = { state: 'unknown', checking: false };
const NO_REMOTE = { state: 'no-remote' } as const;

const PROJECT_COLUMNS = ['id', 'name', 'color', 'avatar', 'avatar_image_at', 'default_working_copy', 'on_dashboard', 'default_agent', 'default_model', 'default_effort', 'default_branch', 'delegation_instructions', 'worktree_script', 'branch_prefix', 'trusted'] as const;

interface ProjectRow {
  id: number;
  name: string;
  color: string;
  avatar: string | null;
  avatar_image_at: number | null;
  default_working_copy: string;
  on_dashboard: number;
  default_agent: string | null;
  default_model: string | null;
  default_effort: string | null;
  default_branch: string | null;
  delegation_instructions: string | null;
  worktree_script: string | null;
  branch_prefix: string;
}

function projectOf(row: ProjectRow, checkout: Project['checkout'], forge: ForgeStatus): Project {
  const defaultModel: ModelPick | undefined = row.default_model === null ? undefined : { model: row.default_model, ...(row.default_effort !== null && { effort: row.default_effort }) };
  return {
    id: row.id,
    name: row.name,
    color: projectColorOf(row.color),
    ...(row.avatar !== null && { avatar: row.avatar }),
    ...(row.avatar_image_at !== null && { avatarImage: String(row.avatar_image_at) }),
    ...(row.default_agent !== null && { defaultAgent: row.default_agent }),
    ...(defaultModel && { defaultModel }),
    ...(isWorkingCopyChoice(row.default_working_copy) && row.default_working_copy !== 'worktree' && { defaultWorkingCopy: row.default_working_copy }),
    ...(row.on_dashboard === 0 && { offDashboard: true as const }),
    branchPrefix: row.branch_prefix,
    ...(row.default_branch !== null && { defaultBranch: row.default_branch }),
    ...(row.delegation_instructions !== null && { delegationInstructions: row.delegation_instructions }),
    ...(row.worktree_script !== null && { worktreeScript: row.worktree_script }),
    checkout,
    forge,
  };
}

function isWorkingCopyChoice(value: unknown): value is WorkingCopyChoice {
  return WORKING_COPY_CHOICES.includes(value as WorkingCopyChoice);
}

async function avatarImageAt(path: string): Promise<AvatarImage> {
  const type = AVATAR_IMAGE_TYPES[extname(path).slice(1).toLowerCase()];
  if (!type) throw new UserError('An avatar is a PNG, JPEG, GIF, WebP or SVG image.');
  if ((await stat(path)).size > AVATAR_IMAGE_MAX_BYTES) throw new UserError('An avatar image takes at most 1 MB.');
  return { type, data: new Uint8Array(await readFile(path)) };
}

export class Projects {
  private projects = new Map<number, Project>();
  private removed = new Map<number, RemovedProject>();
  private trust = new Map<number, boolean>();
  private checking = new Map<number, Promise<void>>();

  private constructor(private readonly options: ProjectsOptions) {}

  static async load(options: ProjectsOptions): Promise<Projects> {
    const projects = new Projects(options);
    const rows = await options.db
      .selectFrom('projects')
      .innerJoin('checkouts', 'checkouts.project_id', 'projects.id')
      .select([...PROJECT_COLUMNS, 'environment_id', 'path', 'no_git'])
      .execute();
    for (const row of rows) {
      if (row.trusted !== null) projects.trust.set(row.id, row.trusted !== 0);
      projects.projects.set(row.id, projectOf(row, checkoutOf(row.environment_id, row.path, row.no_git !== 0), UNCHECKED));
    }
    const removed = await options.db.selectFrom('projects').select(['id', 'name', 'color']).where('removed_at', 'is not', null).execute();
    for (const { id, name, color } of removed) projects.removed.set(id, { id, name, color: projectColorOf(color) });
    return projects;
  }

  list(): Project[] {
    return [...this.projects.values()].sort(byProjectName);
  }

  get(id: number): Project | undefined {
    return this.projects.get(id);
  }

  listRemoved(): RemovedProject[] {
    return [...this.removed.values()].sort(byProjectName);
  }

  async link({ path, environmentId = NATIVE_ENVIRONMENT_ID, restore }: { path: string; environmentId?: string; restore?: number }, given?: ClonedProject): Promise<Project> {
    const environment = this.environment(environmentId);
    const checkout = await checkoutAt(environment, environmentId, pathInEnvironment(environmentId, path));
    const topLevel = checkout.path;
    const name = topLevel.split('/').filter(Boolean).pop() ?? topLevel;
    const linked = () => this.list().find((p) => p.checkout.environmentId === environmentId && p.checkout.path === topLevel);
    const alreadyLinked = () => new UserError(`${topLevel} is already the Project "${linked()?.name ?? name}"`);
    if (linked()) throw alreadyLinked();
    if (restore !== undefined) {
      const match = await this.restorableAt(environment, environmentId, topLevel);
      if (match?.id !== restore) throw new UserError(`${topLevel} can't restore that Project: it isn't a checkout of the same repository`);
    }
    const db = this.options.db;
    const row = await db.transaction().execute(async (trx) => {
      let project: ProjectRow & { trusted: number | null };
      if (restore === undefined) {
        const color = nextProjectColor(
          this.list()
            .sort((a, b) => a.id - b.id)
            .map((p) => p.color),
          this.listRemoved().map((p) => p.color),
        );
        project = await trx
          .insertInto('projects')
          .values({ name: given?.name.trim() ?? name, color: given?.color ?? color, default_agent: this.options.defaultAgent() ?? null, branch_prefix: given ? branchPrefixOf(given.branchPrefix) : DEFAULT_BRANCH_PREFIX, created_at: this.options.clock.now() })
          .returning(PROJECT_COLUMNS)
          .executeTakeFirstOrThrow();
      } else {
        const restored = await trx
          .updateTable('projects')
          .set({ removed_at: null, identity: null })
          .where('id', '=', restore)
          .where('removed_at', 'is not', null)
          .returning(PROJECT_COLUMNS)
          .executeTakeFirst();
        if (!restored) throw new UserError('That Project is no longer removed.');
        project = restored;
      }
      await trx.insertInto('checkouts').values({ project_id: project.id, environment_id: environmentId, path: topLevel, no_git: checkout.noGit ? 1 : 0 }).execute();
      return project;
    }).catch((error: unknown) => {
      if ((error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') throw alreadyLinked();
      throw error;
    });
    const { id } = row;
    if (row.trusted !== null) this.trust.set(id, row.trusted !== 0);
    this.removed.delete(id);
    this.projects.set(id, projectOf(row, checkout, UNCHECKED));
    this.publish();
    if (restore !== undefined) this.publishRemoved();
    await this.checkCheckout(id);
    return this.projects.get(id)!;
  }

  async restorable({ path, environmentId = NATIVE_ENVIRONMENT_ID }: { path: string; environmentId?: string }): Promise<RestorableProject | null> {
    if (this.removed.size === 0) return null;
    const environment = this.environment(environmentId);
    return this.restorableAt(environment, environmentId, (await checkoutAt(environment, environmentId, pathInEnvironment(environmentId, path))).path);
  }

  private async restorableAt(environment: ProjectEnvironment, environmentId: string, checkout: string): Promise<RestorableProject | null> {
    if (this.removed.size === 0) return null;
    const identity = await identityOf(environment, environmentId, checkout);
    const match = await this.options.db
      .selectFrom('projects')
      .select(['id', 'name'])
      .select((eb) => eb.selectFrom('sessions').select((s) => s.fn.countAll<number>().as('n')).whereRef('sessions.project_id', '=', 'projects.id').as('sessions'))
      .where('removed_at', 'is not', null)
      .where('identity', '=', identity)
      .orderBy('removed_at', 'desc')
      .orderBy('id', 'desc')
      .executeTakeFirst();
    return match ? { id: match.id, name: match.name, sessions: Number(match.sessions ?? 0) } : null;
  }

  async remove(id: number): Promise<void> {
    const project = this.projects.get(id);
    if (!project) throw new Error(`unknown Project ${id}`);
    const { environmentId, path } = project.checkout;
    const environment = this.options.environment(environmentId);
    const identity = environment?.connected() ? await identityOf(environment, environmentId, path).catch(() => placeIdentity(environmentId, path)) : placeIdentity(environmentId, path);
    await this.options.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('checkouts').where('project_id', '=', id).execute();
      await trx.updateTable('projects').set({ removed_at: this.options.clock.now(), identity }).where('id', '=', id).execute();
    });
    this.projects.delete(id);
    this.removed.set(id, { id, name: project.name, color: project.color });
    this.publish();
    this.publishRemoved();
  }

  async setBranchPrefix(id: number, branchPrefix: string): Promise<Project> {
    if (!this.projects.has(id)) throw new Error(`unknown Project ${id}`);
    const error = branchPrefixError(branchPrefix);
    if (error) throw new UserError(error);
    const prefix = branchPrefixOf(branchPrefix);
    await this.options.db.updateTable('projects').set({ branch_prefix: prefix }).where('id', '=', id).execute();
    this.update(id, { branchPrefix: prefix });
    return this.projects.get(id)!;
  }

  async setAvatarImage(id: number, path: string): Promise<Project> {
    const project = this.projects.get(id);
    if (!project) throw new Error(`unknown Project ${id}`);
    const { type, data } = await avatarImageAt(path);
    const at = Math.max(this.options.clock.now(), Number(project.avatarImage ?? 0) + 1);
    await this.options.db.updateTable('projects').set({ avatar_image: data, avatar_image_type: type, avatar_image_at: at }).where('id', '=', id).execute();
    return this.reread(id);
  }

  async avatarImage(id: number): Promise<AvatarImage | null> {
    if (!this.projects.has(id)) throw new Error(`unknown Project ${id}`);
    const row = await this.options.db.selectFrom('projects').select(['avatar_image', 'avatar_image_type']).where('id', '=', id).executeTakeFirst();
    if (!row?.avatar_image || !row.avatar_image_type) return null;
    return { type: row.avatar_image_type, data: new Uint8Array(row.avatar_image) };
  }

  async edit({ id, name, color, avatar, avatarImage, defaultAgent, defaultModel, defaultWorkingCopy, offDashboard, defaultBranch, delegationInstructions, worktreeScript }: ProjectEdit): Promise<Project> {
    const project = this.projects.get(id);
    if (!project) throw new Error(`unknown Project ${id}`);
    const change: Partial<ProjectRow> = {};
    if (name !== undefined) {
      const error = projectNameError(name);
      if (error) throw new UserError(error);
      change.name = name.trim();
    }
    if (color !== undefined) {
      if (!isProjectColor(color)) throw new Error(`unknown Project colour "${String(color)}"`);
      change.color = color;
    }
    if (avatar !== undefined) {
      const text = avatar?.trim();
      const error = text && avatarError(text);
      if (error) throw new UserError(error);
      change.avatar = text || null;
    }
    const removesImage = avatarImage === null;
    if (defaultWorkingCopy !== undefined) {
      if (!isWorkingCopyChoice(defaultWorkingCopy)) throw new Error(`unknown working copy "${String(defaultWorkingCopy)}"`);
      change.default_working_copy = defaultWorkingCopy;
    }
    if (offDashboard !== undefined) change.on_dashboard = offDashboard ? 0 : 1;
    if (defaultAgent !== undefined) {
      this.options.agents.get(defaultAgent);
      change.default_agent = defaultAgent;
      if (defaultAgent !== project.defaultAgent) {
        change.default_model = null;
        change.default_effort = null;
      }
    }
    if (defaultModel !== undefined) {
      const model = defaultModel?.model?.trim() || undefined;
      const effort = defaultModel?.effort?.trim() || undefined;
      if (effort && !model) throw new UserError('An Effort level is a model\'s: pick the model too.');
      if (model && !(change.default_agent ?? project.defaultAgent)) throw new UserError("A default model is its default agent's: pick the agent first.");
      change.default_model = model ?? null;
      change.default_effort = model ? (effort ?? null) : null;
    }
    if (defaultBranch !== undefined) {
      const error = defaultBranchError(defaultBranch ?? '');
      if (error) throw new UserError(error);
      const branch = defaultBranchOf(defaultBranch ?? '');
      if (branch) await this.checkHasBranch(id, branch);
      change.default_branch = branch || null;
    }
    if (delegationInstructions !== undefined) change.delegation_instructions = checkDelegationInstructions(delegationInstructions ?? '') || null;
    if (worktreeScript !== undefined) change.worktree_script = checkWorktreeScript(worktreeScript ?? '') || null;
    if (Object.keys(change).length > 0 || removesImage) {
      await this.options.db
        .updateTable('projects')
        .set({ ...change, ...(removesImage && { avatar_image: null, avatar_image_type: null, avatar_image_at: null }) })
        .where('id', '=', id)
        .execute();
    }
    return this.reread(id);
  }

  private async reread(id: number): Promise<Project> {
    const row = await this.options.db.selectFrom('projects').select(PROJECT_COLUMNS).where('id', '=', id).executeTakeFirstOrThrow();
    const current = this.projects.get(id);
    if (!current) throw new Error(`unknown Project ${id}`);
    this.projects.set(id, projectOf(row, current.checkout, current.forge));
    this.publish();
    return this.projects.get(id)!;
  }

  async adoptDefaultAgent(id: number, agent: string): Promise<void> {
    const hasNone = () => this.projects.has(id) && this.projects.get(id)!.defaultAgent === undefined;
    if (!hasNone()) return;
    await this.options.db.updateTable('projects').set({ default_agent: agent }).where('id', '=', id).where('default_agent', 'is', null).execute();
    if (hasNone()) this.update(id, { defaultAgent: agent });
  }

  private async checkHasBranch(id: number, branch: string): Promise<void> {
    const { environmentId, path } = this.projects.get(id)!.checkout;
    const environment = this.options.environment(environmentId);
    if (!environment?.connected()) return;
    for (const ref of [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]) {
      const found = await exec(environment.request, 'git', ['-C', path, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`], GIT_TIMEOUT_MS);
      if (found.exitCode === 0) return;
    }
    throw new UserError(`The checkout has no branch "${branch}", on origin or local: fetch origin if it is new.`);
  }

  trusted(id: number): boolean | undefined {
    return this.trust.get(id);
  }

  async setTrusted(id: number, trusted: boolean): Promise<void> {
    if (!this.projects.has(id)) throw new Error(`unknown Project ${id}`);
    this.trust.set(id, trusted);
    await this.options.db.updateTable('projects').set({ trusted: trusted ? 1 : 0 }).where('id', '=', id).execute();
  }

  checkCheckout(id: number): Promise<void> {
    const running = this.checking.get(id);
    if (running) return running;
    const check = (async () => {
      const project = this.projects.get(id);
      const environment = project && this.options.environment(project.checkout.environmentId);
      if (!project || !environment?.connected()) return;
      this.update(id, { forge: { ...project.forge, checking: true } });
      const noGit = await this.looksWithoutGit(environment, project.checkout);
      const forge = noGit ? NO_REMOTE : await detectForge(environment.request, project.checkout.path);
      await this.saveNoGit(id, noGit);
      this.update(id, { checkout: checkoutOf(project.checkout.environmentId, project.checkout.path, noGit), forge: { ...forge, checking: false } });
    })().finally(() => this.checking.delete(id));
    this.checking.set(id, check);
    return check;
  }

  private async looksWithoutGit(environment: ProjectEnvironment, { path, noGit }: Checkout): Promise<boolean> {
    const repository = await repositoryAt(environment.request, path);
    if (repository === 'unreadable') return !!noGit;
    return repository !== 'top';
  }

  private async saveNoGit(id: number, noGit: boolean): Promise<void> {
    const project = this.projects.get(id);
    if (!project || !!project.checkout.noGit === noGit) return;
    await this.options.db.updateTable('checkouts').set({ no_git: noGit ? 1 : 0 }).where('project_id', '=', id).execute();
  }

  async findsGit(id: number): Promise<boolean> {
    const checkout = this.projects.get(id)?.checkout;
    if (!checkout) return false;
    const environment = this.options.environment(checkout.environmentId);
    if (!environment?.connected()) return !checkout.noGit;
    if ((await this.looksWithoutGit(environment, checkout)) !== !!checkout.noGit) await this.checkAfresh(id);
    return !this.projects.get(id)?.checkout.noGit;
  }

  async lookForGit(environmentId: string): Promise<void> {
    await Promise.all(this.idsIn(environmentId).map((id) => this.findsGit(id)));
  }

  private async checkAfresh(id: number): Promise<void> {
    await this.checking.get(id);
    await this.checkCheckout(id);
  }

  async initGit(id: number): Promise<Project> {
    const project = this.projects.get(id);
    if (!project) throw new Error(`unknown Project ${id}`);
    const environment = this.environment(project.checkout.environmentId);
    if (!environment.connected()) throw new UserError(`${environment.label} isn't connected.`);
    if (await this.findsGit(id)) return this.projects.get(id) ?? project;
    const result = await runGit(environment, ['-C', project.checkout.path, 'init', '--quiet']);
    if (result.exitCode !== 0) throw commandFailure(`Couldn't initialize git in ${project.checkout.path}`, 'git', result);
    await this.checkAfresh(id);
    return this.projects.get(id) ?? project;
  }

  async issues(id: number, search?: string): Promise<Issue[]> {
    const project = this.projects.get(id);
    if (!project) throw new Error(`unknown Project ${id}`);
    const environment = this.environment(project.checkout.environmentId);
    if (!environment.connected()) throw new UserError(`${environment.label} isn't connected.`);
    return searchIssues(environment.request, project.forge, project.checkout.path, search);
  }

  async namedIssue(id: number, issue: string): Promise<Issue> {
    const named = issueNamedOrRefused(issue);
    const project = this.projects.get(id);
    if (!project) throw new Error(`unknown Project ${id}`);
    const environment = this.environment(project.checkout.environmentId);
    if (!environment.connected()) throw new UserError(`${environment.label} isn't connected.`);
    return pickable(await readNamedIssue(environment.request, project.forge, project.checkout.path, named));
  }

  async checkCheckouts(environmentId?: string): Promise<void> {
    await Promise.all(this.idsIn(environmentId).map((id) => this.checkCheckout(id)));
  }

  private idsIn(environmentId?: string): number[] {
    return this.list()
      .filter((p) => environmentId === undefined || p.checkout.environmentId === environmentId)
      .map((p) => p.id);
  }

  private update(id: number, change: Partial<Project>): void {
    const project = this.projects.get(id);
    if (!project) return;
    this.projects.set(id, { ...project, ...change });
    this.publish();
  }

  private environment(id: string): ProjectEnvironment {
    const environment = this.options.environment(id);
    if (!environment) throw new Error(`unknown Environment "${id}"`);
    return environment;
  }

  private publish(): void {
    this.options.onChange(this.list());
  }

  private publishRemoved(): void {
    this.options.onRemovedChange(this.listRemoved());
  }
}

async function identityOf(environment: ProjectEnvironment, environmentId: string, checkout: string): Promise<string> {
  return (await originOf(environment.request, checkout))?.origin ?? placeIdentity(environmentId, checkout);
}

function placeIdentity(environmentId: string, checkout: string): string {
  return `${environmentId}:${checkout}`;
}

function checkoutOf(environmentId: string, path: string, noGit: boolean): Checkout {
  return { environmentId, path, ...(noGit && { noGit: true as const }) };
}

async function checkoutAt(environment: ProjectEnvironment, environmentId: string, path: string): Promise<Checkout> {
  const result = await runGit(environment, ['-C', path, 'rev-parse', '--show-toplevel']);
  if (result.exitCode === 0) return checkoutOf(environmentId, result.stdout.trim(), false);
  if (saysNoRepository(result)) return checkoutOf(environmentId, folderPath(path), true);
  throw commandFailure(`git can't open "${path}"`, 'git', result);
}

async function runGit(environment: ProjectEnvironment, args: string[]): Promise<ExecResult> {
  try {
    return await exec(environment.request, 'git', args, GIT_TIMEOUT_MS);
  } catch (error) {
    if (isNotFound(error)) {
      throw new UserError(`git isn't installed in ${environment.label}, or isn't on your shell's PATH`);
    }
    throw error;
  }
}

function folderPath(path: string): string {
  const slashed = /^([A-Za-z]:|\\\\)/.test(path) ? path.replaceAll('\\', '/') : path;
  return /^([A-Za-z]:)?\/+$/.test(slashed) ? slashed : slashed.replace(/\/+$/, '');
}
