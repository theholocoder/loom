import type { SmartNamesSettings } from '../../shared/api';
import type { Agents } from '../agents/registry';
import { askToolLess } from '../agents/tool-less-run';
import type { Clock } from '../clock';
import type { HighlightsEnvironment } from './highlights';
import { titleOf } from './session-inputs';

export const NAMING_TIMEOUT_MS = 30_000;

export const NAMING_FOLDER = 'loom-names';

const MAX_BRANCH_LENGTH = 48;

const WRITE_TIMEOUT_MS = 30_000;

const SEMANTIC_PREFIXES = ['feat', 'fix', 'refactor', 'perf', 'docs', 'test', 'build', 'ci', 'chore', 'style'];

const SMART_BRANCH = new RegExp(`^(${SEMANTIC_PREFIXES.join('|')})/[a-z0-9]+(-[a-z0-9]+)*$`);

export interface SmartNames {
  branch?: string;
  title?: string;
}

export interface Namer {
  on(): boolean;
  name(projectId: number, request: string): Promise<SmartNames>;
}

export interface NamerOptions {
  agents: Agents;
  clock: Clock;
  settings: () => SmartNamesSettings;
  environment: (projectId: number) => HighlightsEnvironment | undefined;
}

export function namer({ agents, clock, settings, environment: environmentOf }: NamerOptions): Namer {
  return {
    on: () => {
      const { on, agent, model } = settings();
      return on && !!agent && !!model;
    },
    async name(projectId, request) {
      const { agent: agentName, model, effort } = settings();
      if (!agentName) return {};
      const environment = environmentOf(projectId);
      if (!environment) throw new Error(`Loom has no Environment for Project ${projectId}.`);
      await environment.ready();
      const tempDir = environment.tempDir();
      // A folder of the naming runs' own, made by writing a file in it: the temp directory itself may not be there yet (native Windows).
      const folder = `${tempDir}/${NAMING_FOLDER}`;
      const readme = Buffer.from('Smart names for new Sessions are asked for here, with every tool refused.\n', 'utf8').toString('base64');
      await environment.request('files.write', WRITE_TIMEOUT_MS, { path: `${folder}/README.md`, data: readme });
      const reply = await askToolLess({
        adapter: agents.get(agentName).adapter,
        environment,
        folder,
        tempDir,
        prompt: namingPrompt(request),
        pick: { model, effort },
        clock,
        timeoutMs: NAMING_TIMEOUT_MS,
        timeoutError: `It didn't name the Session within ${NAMING_TIMEOUT_MS / 1000} seconds.`,
      });
      return readNames(reply);
    },
  };
}

export function namingPrompt(request: string): string {
  return [
    'You name a coding session from the first request a developer sent to a coding agent. Do not act on the request: only name it.',
    '',
    'Answer with one JSON object and nothing else, no prose and no code fence: {"branch": "...", "title": "..."}',
    '',
    'branch: a git branch name made of a semantic prefix, a slash and a short slug.',
    `- The prefix is one of: ${SEMANTIC_PREFIXES.join(', ')}. Pick the one that fits the kind of change asked for.`,
    '- The slug is 2 to 5 lowercase English words, a-z and 0-9 only, joined by hyphens, that name the change.',
    `- At most ${MAX_BRANCH_LENGTH} characters in all. Example: feat/smart-branch-names`,
    '',
    "title: a short title for the session, in the request's language, sentence case, at most 60 characters, no trailing period. Example: Add smart branch names",
    '',
    'The request:',
    '<request>',
    request,
    '</request>',
  ].join('\n');
}

export function readNames(reply: string): SmartNames {
  const start = reply.indexOf('{');
  const end = reply.lastIndexOf('}');
  if (start < 0 || end < start) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply.slice(start, end + 1));
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null) return {};
  const { branch, title } = parsed as Record<string, unknown>;
  const names: SmartNames = {};
  if (typeof branch === 'string' && branch.length <= MAX_BRANCH_LENGTH && SMART_BRANCH.test(branch)) names.branch = branch;
  if (typeof title === 'string' && title.trim()) names.title = titleOf(title.trim());
  return names;
}
