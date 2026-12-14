// What the prompt box shows as pills: the skills and commands, Subagents,
// files and folders, and attachments a prompt names.
import type { AgentCommand } from '../shared/api';
import { attachmentReference } from '../shared/api';

export type PromptTokenKind = 'skill' | 'command' | 'subagent' | 'file' | 'folder' | 'attachment';

/** A pill in the prompt: `text` from `from` to `to`, shown as `label`. */
export interface PromptToken {
  from: number;
  to: number;
  kind: PromptTokenKind;
  text: string;
  label: string;
}

/** What the prompt's pills are known from. */
export interface KnownTokens {
  commands: readonly Pick<AgentCommand, 'name' | 'kind'>[];
  /** The Subagents' mentions, such as `@explore` or `@"explore (agent)"`. */
  subagents: readonly string[];
  /** The working copy's files and folders, as last listed, a folder ending in `/`. */
  paths: readonly string[];
  /** The names of the files attached, referred to as `[name]`. */
  attachments: readonly string[];
  /** Where the word the menu completes starts, while it is open: still being typed, it is not made a pill (see `PromptEditor`). */
  completing?: number;
}

/** A word starting the prompt or following a space: a `/` name, an @-mention, quoted or not, or a bracketed name. */
const TOKEN = /(?<=^|\s)(?:\/[^\s/]+|@"[^"\n]+"|@[^\s@"]+|\[[^\]\n]+\])(?=\s|$)/g;

/**
 * The pills in `text`: a skill or command known, by its `/` name, at its
 * start, and a skill further on; a Subagent known by its mention; a file or
 * folder known by its @-mention; and a reference to a file attached.
 */
export function promptTokens(text: string, known: KnownTokens): PromptToken[] {
  const commands = new Map(known.commands.map((command) => [command.name, command.kind] as const));
  const subagents = new Set(known.subagents);
  const paths = new Set(known.paths);
  const attachments = new Set(known.attachments.map(attachmentReference));
  const tokens: PromptToken[] = [];
  for (const match of text.matchAll(TOKEN)) {
    const word = match[0];
    const from = match.index;
    const token = (kind: PromptTokenKind, label: string) => tokens.push({ from, to: from + word.length, kind, text: word, label });
    if (word.startsWith('/')) {
      const kind = commands.get(word.slice(1));
      if (kind && (from === 0 || kind === 'skill')) token(kind, word.slice(1));
    } else if (word.startsWith('@')) {
      if (subagents.has(word)) token('subagent', subagentName(word));
      else if (paths.has(word.slice(1))) token(word.endsWith('/') ? 'folder' : 'file', word.slice(1));
    } else if (attachments.has(word)) token('attachment', word.slice(1, -1));
  }
  return tokens;
}

/** The name in a Subagent's mention: `explore` in `@explore` or `@"explore (agent)"`. */
function subagentName(mention: string): string {
  return mention.startsWith('@"') ? mention.slice(2, -1).replace(/ \(\S+\)$/, '') : mention.slice(1);
}
