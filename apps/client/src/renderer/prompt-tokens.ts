import type { AgentCommand } from '../shared/api';
import { attachmentReference } from '../shared/api';

export type PromptTokenKind = 'skill' | 'command' | 'subagent' | 'file' | 'folder' | 'attachment';

export interface PromptToken {
  from: number;
  to: number;
  kind: PromptTokenKind;
  text: string;
  label: string;
}

export interface KnownTokens {
  commands: readonly Pick<AgentCommand, 'name' | 'kind'>[];
  subagents: readonly string[];
  paths: readonly string[];
  attachments: readonly string[];
  completing?: number;
}

const TOKEN = /(?<=^|\s)(?:\/[^\s/]+|@"[^"\n]+"|@[^\s@"]+|\[[^\]\n]+\])(?=\s|$)/g;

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
      if (kind) token(kind, word.slice(1));
    } else if (word.startsWith('@')) {
      if (subagents.has(word)) token('subagent', subagentName(word));
      else if (paths.has(word.slice(1))) token(word.endsWith('/') ? 'folder' : 'file', word.slice(1));
    } else if (attachments.has(word)) token('attachment', word.slice(1, -1));
  }
  return tokens;
}

function subagentName(mention: string): string {
  return mention.startsWith('@"') ? mention.slice(2, -1).replace(/ \(\S+\)$/, '') : mention.slice(1);
}
