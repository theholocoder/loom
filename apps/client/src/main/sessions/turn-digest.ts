import { toolLine, userCommandOutcomeText, type TranscriptItem } from '../../shared/api';
import { withElementsFolded } from '../../shared/picked-elements';

export interface TurnDigest {
  itemId: number;
  lines: string[];
}

interface DigestLimits {
  text: number;
  tools: number;
}

const DIGEST_LIMITS: DigestLimits = { text: 4_000, tools: 40 };

export function turnsOf(items: TranscriptItem[], after: number, limits = DIGEST_LIMITS): TurnDigest[] {
  const turns: TurnDigest[] = [];
  let turn: TurnDigest | undefined;
  let tools: string[] = [];
  const close = () => {
    if (!turn) return;
    if (tools.length > limits.tools) turn.lines.push(`Tools: ${tools.length - limits.tools} earlier calls left out`);
    for (const tool of tools.slice(-limits.tools)) turn.lines.push(`Tool: ${tool}`);
    turns.push(turn);
    tools = [];
  };
  for (const item of items) {
    if (item.id <= after) continue;
    if (item.kind === 'user' || !turn) {
      close();
      turn = { itemId: item.id, lines: [] };
    }
    const line = lineOf(item, limits.text);
    if (item.kind === 'tool') tools.push(line!);
    else if (line) turn.lines.push(line);
  }
  close();
  return turns;
}

function lineOf(item: TranscriptItem, maxText: number): string | undefined {
  const capped = (text: string) => cappedAt(maxText, text);
  switch (item.kind) {
    case 'user': {
      const files = item.attachments?.length ? ` [${item.attachments.length} attached]` : '';
      const told = item.notifications ? [`Loom told the agent what happened to its Sessions: ${[...new Set(item.notifications.map(({ title }) => `“${oneLine(title)}”`))].join(', ')}`] : [];
      const wrote = item.text || files || (told.length === 0 && !item.userCommands) ? [`User: ${capped(withElementsFolded(item.text)) || '(no text)'}${files}`] : [];
      return [...told, ...wrote].join('\n');
    }
    case 'agent':
      return item.text.trim() ? `Agent: ${capped(item.text)}` : undefined;
    case 'tool': {
      const { tool, what } = toolLine(item);
      return `${tool}${what ? ` ${oneLine(what)}` : ''}${item.status === 'failed' ? ' (failed)' : ''}`;
    }
    case 'question':
      return `Agent asked the user: ${capped(item.message)} (${item.state})`;
    case 'approval':
      return `Approval request: ${oneLine(item.title)}${item.detail ? ` (${oneLine(item.detail)})` : ''}: ${item.state}${item.message ? `, saying "${capped(item.message)}"` : ''}`;
    case 'user-command':
      return item.ended?.delivery === 'sent' ? `The user ran a command themselves: ${capped(item.command)} (${userCommandOutcomeText(item.ended.outcome)})\n${capped(item.output) || '(no output)'}` : undefined;
    case 'error':
      return `The run failed: ${capped(item.message)}`;
    case 'interruption':
      return item.by === 'quit' ? 'Loom quit during the run' : 'The user stopped the run';
    case 'html':
      return `Agent showed the user a page: ${oneLine(item.title)}`;
    case 'merge-request':
      return `Merge request linked: ${item.url}`;
    case 'feedback':
      return `Merge request feedback: ${item.items.length} new ${item.items.length === 1 ? 'item' : 'items'}`;
    default:
      return undefined;
  }
}

function cappedAt(max: number, text: string): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)} […]` : trimmed;
}

function oneLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}
