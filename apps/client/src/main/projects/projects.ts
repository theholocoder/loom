// The Projects service: the git checkouts the user has added to Loom, kept in
// the database, and what each one's Environment reports about them.
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { DEFAULT_BRANCH_PREFIX, WORKING_COPY_CHOICES, type AvatarImage, type ForgeStatus, type Issue, type ModelPick, type Project, type ProjectEdit, type RemovedProject, type RestorableProject, type WorkingCopyChoice } from '../../shared/api';
import { branchPrefixError, branchPrefixOf, defaultBranchError, defaultBranchOf } from '../../shared/branches';
import { checkLeadInstructions } from '../../shared/leads';
import { AVATAR_IMAGE_MAX_BYTES, AVATAR_IMAGE_TYPES, avatarError, isProjectColor, nextProjectColor, projectColorOf, projectNameError } from '../../shared/projects';
import { NATIVE_ENVIRONMENT_ID } from '../../shared/environment-ids';
import { pathInEnvironment } from '../../shared/environment-paths';
import { splitDetails, UserError, withDetails } from '../../shared/errors';
import type { Agents } from '../agents/registry';
import type { Clock } from '../clock';
import { exec, isNotFound, type BridgeCall, type ExecResult } from '../environments/exec';
import { commandFailure, describeFailure, NOT_A_REPOSITORY } from '../environments/failures';
import type { LoomDatabase } from '../storage/database';
import { detectForge, GIT_TIMEOUT_MS } from './forge';
import { originOf } from './git-repositories';
import { issueNamedOrRefused, pickable, readNamedIssue, searchIssues } from './issues';

/** What the Projects service needs from an Environment. */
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

/** The columns a Project is read from. */
const PROJECT_COLUMNS = ['id', 'name', 'color', 'avatar', 'avatar_image_at', 'default_working_copy', 'on_dashboard', 'default_agent', 'default_model', 'default_effort', 'default_branch', 'lead_instructions', 'branch_prefix', 'trusted'] as const;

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
  lead_instructions: string | null;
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
    ...(row.lead_instructions !== null && { leadInstructions: row.lead_instructions }),
    checkout,
    forge,
  };
}

function isWorkingCopyChoice(value: unknown): value is WorkingCopyChoice {
  return WORKING_COPY_CHOICES.includes(value as WorkingCopyChoice);
}

/** The image at `path` as an avatar takes it, or why it can't be one. */
async function avatarImageAt(path: string): Promise<AvatarImage> {
  const type = AVATAR_IMAGE_TYPES[extname(path).slice(1).toLowerCase()];
  if (!type) throw new UserError('An avatar is a PNG, JPEG, GIF, WebP or SVG image.');
  if ((await stat(path)).size > AVATAR_IMAGE_MAX_BYTES) throw new UserError('An avatar image takes at most 1 MB.');
  return { type, data: new Uint8Array(await readFile(path)) };
}

export class Projects {
  private projects = new Map<number, Project>();
  private removed = new Map<number, RemovedProject>();
  /** Whether each Project's local files are trusted, once the user has said. */
  private trust = new Map<number, boolean>();
  /** Forge checks running, by Project id. */
  private checking = new Map<number, Promise<void>>();

  private constructor(private readonly options: ProjectsOptions) {}

  /** The Projects service, with the Projects already in the database. */
  static async load(options: ProjectsOptions): Promise<Projects> {
    const projects = new Projects(options);
    const rows = await options.db
      .selectFrom('projects')
      .innerJoin('checkouts', 'checkouts.project_id', 'projects.id')
      .select([...PROJECT_COLUMNS, 'environment_id', 'path'])
      .execute();
    for (const row of rows) {
      if (row.trusted !== null) projects.trust.set(row.id, row.trusted !== 0);
      projects.projects.set(row.id, projectOf(row, { environmentId: row.environment_id, path: row.path }, UNCHECKED));
    }
    const removed = await options.db.selectFrom('projects').select(['id', 'name', 'color']).where('removed_at', 'is not', null).execute();
    for (const { id, name, color } of removed) projects.removed.set(id, { id, name, color: projectColorOf(color) });
    return projects;
  }

  list(): Project[] {
    return [...this.projects.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  }

  get(id: number): Project | undefined {
    return this.projects.get(id);
  }

  /** The Projects the user removed, by name. */
  listRemoved(): RemovedProject[] {
    return [...this.removed.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  }

  async link({ path, environmentId = NATIVE_ENVIRONMENT_ID, restore }: { path: string; environmentId?: string; restore?: number }): Promise<Project> {
    const environment = this.environment(environmentId);
    const topLevel = await topLevelOf(environment, pathInEnvironment(environmentId, path));
    const name = topLevel.split('/').filter(Boolean).pop() ?? topLevel;
    // Asked before and after inserting: a link of the same checkout running
    // alongside this one may get there first.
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
        // Ordered by id, so the newest Project's colour is the last.
        const color = nextProjectColor(
          this.list()
            .sort((a, b) => a.id - b.id)
            .map((p) => p.color),
          this.listRemoved().map((p) => p.color),
        );
        project = await trx
          .insertInto('projects')
          .values({ name, color, default_agent: this.options.defaultAgent() ?? null, branch_prefix: DEFAULT_BRANCH_PREFIX, created_at: this.options.clock.now() })
          .returning(PROJECT_COLUMNS)
          .executeTakeFirstOrThrow();
      } else {
        // Only still removed, in case a restore of it alongside got there first.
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
      await trx.insertInto('checkouts').values({ project_id: project.id, environment_id: environmentId, path: topLevel }).execute();
      return project;
    }).catch((error: unknown) => {
      if ((error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') throw alreadyLinked();
      throw error;
    });
    const { id } = row;
    if (row.trusted !== null) this.trust.set(id, row.trusted !== 0);
    this.removed.delete(id);
    this.projects.set(id, projectOf(row, { environmentId, path: topLevel }, UNCHECKED));
    this.publish();
    if (restore !== undefined) this.publishRemoved();
    await this.checkForge(id);
    return this.projects.get(id)!;
  }

  /** The removed Project a link of the checkout containing `path` would restore, if any. */
  async restorable({ path, environmentId = NATIVE_ENVIRONMENT_ID }: { path: string; environmentId?: string }): Promise<RestorableProject | null> {
    // Nothing removed, nothing to ask git.
    if (this.removed.size === 0) return null;
    const environment = this.environment(environmentId);
    return this.restorableAt(environment, environmentId, await topLevelOf(environment, pathInEnvironment(environmentId, path)));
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

  /**
   * Hides a Project whose Sessions are all archived: drops its checkout and
   * records its identity, to restore it by. Its Sessions and usage stay.
   */
  async remove(id: number): Promise<void> {
    const project = this.projects.get(id);
    if (!project) throw new Error(`unknown Project ${id}`);
    const { environmentId, path } = project.checkout;
    const environment = this.options.environment(environmentId);
    // Offline, origin can't be read: the checkout's place stands in.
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

  /** Makes the image at `path` Project `id`'s avatar, as Loom's own copy. */
  async setAvatarImage(id: number, path: string): Promise<Project> {
    const project = this.projects.get(id);
    if (!project) throw new Error(`unknown Project ${id}`);
    const { type, data } = await avatarImageAt(path);
    // After the one it replaces, so the renderer tells them apart.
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

  async edit({ id, name, color, avatar, avatarImage, defaultAgent, defaultModel, defaultWorkingCopy, offDashboard, defaultBranch, leadInstructions }: ProjectEdit): Promise<Project> {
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
      // An empty avatar is the initials again.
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
      // An empty default branch is git's own again.
      change.default_branch = branch || null;
    }
    if (leadInstructions !== undefined) change.lead_instructions = checkLeadInstructions(leadInstructions ?? '') || null;
    if (Object.keys(change).length > 0 || removesImage) {
      await this.options.db
        .updateTable('projects')
        .set({ ...change, ...(removesImage && { avatar_image: null, avatar_image_type: null, avatar_image_at: null }) })
        .where('id', '=', id)
        .execute();
    }
    return this.reread(id);
  }

  /** Project `id` as the database has it now, published. */
  private async reread(id: number): Promise<Project> {
    const row = await this.options.db.selectFrom('projects').select(PROJECT_COLUMNS).where('id', '=', id).executeTakeFirstOrThrow();
    // Read again for the Forge, which a check may have changed meanwhile.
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

  /**
   * Rejects a default branch the Project's checkout has neither on `origin`
   * nor locally, which would be passed over for git's own unnoticed. Offline,
   * it can't be told, so it is taken.
   */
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

  /** Whether the agent may trust the Project's local files, as the user said; undefined until asked. */
  trusted(id: number): boolean | undefined {
    return this.trust.get(id);
  }

  /** Records whether the agent may trust the Project's local files, for all its Sessions: at once, then in the database. */
  async setTrusted(id: number, trusted: boolean): Promise<void> {
    if (!this.projects.has(id)) throw new Error(`unknown Project ${id}`);
    this.trust.set(id, trusted);
    await this.options.db.updateTable('projects').set({ trusted: trusted ? 1 : 0 }).where('id', '=', id).execute();
  }

  /**
   * Checks a Project's Forge again, unless its Environment is unknown or not
   * connected (it is checked when it connects). A check already running is
   * joined rather than repeated.
   */
  checkForge(id: number): Promise<void> {
    const running = this.checking.get(id);
    if (running) return running;
    const check = (async () => {
      const project = this.projects.get(id);
      const environment = project && this.options.environment(project.checkout.environmentId);
      if (!project || !environment?.connected()) return;
      this.update(id, { forge: { ...project.forge, checking: true } });
      const forge = await detectForge(environment.request, project.checkout.path);
      this.update(id, { forge: { ...forge, checking: false } });
    })().finally(() => this.checking.delete(id));
    this.checking.set(id, check);
    return check;
  }

  /** The open issues on the Project's Forge, matching `search` if given, or the issue it names (searchIssues). */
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

  /** Checks the Forge of every Project, or of those in the Environment `environmentId`. */
  async checkForges(environmentId?: string): Promise<void> {
    const ids = this.list()
      .filter((p) => environmentId === undefined || p.checkout.environmentId === environmentId)
      .map((p) => p.id);
    await Promise.all(ids.map((id) => this.checkForge(id)));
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

/**
 * What tells a checkout's Project apart, to restore it by: `<host>/<repository>`
 * of its origin, when origin is a network remote, or else where it is.
 */
async function identityOf(environment: ProjectEnvironment, environmentId: string, checkout: string): Promise<string> {
  return (await originOf(environment.request, checkout))?.origin ?? placeIdentity(environmentId, checkout);
}

function placeIdentity(environmentId: string, checkout: string): string {
  return `${environmentId}:${checkout}`;
}

/** The top-level folder of the git checkout containing `path`, as git reports it. */
async function topLevelOf(environment: ProjectEnvironment, path: string): Promise<string> {
  let result: ExecResult;
  try {
    result = await exec(environment.request, 'git', ['-C', path, 'rev-parse', '--show-toplevel'], GIT_TIMEOUT_MS);
  } catch (error) {
    if (isNotFound(error)) {
      throw new UserError(`git isn't installed in ${environment.label}, or isn't on your shell's PATH`);
    }
    throw error;
  }
  if (result.exitCode !== 0) {
    const { message, details } = splitDetails(describeFailure('git', result));
    throw message === NOT_A_REPOSITORY ? new UserError(withDetails(`${path} isn't in a git repository`, details)) : commandFailure(`git can't open "${path}"`, 'git', result);
  }
  return result.stdout.trim();
}
