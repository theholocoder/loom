import { toolLine, type TranscriptItem } from '../../shared/api';

export interface TurnDigest {
  itemId: number;
  lines: string[];
}

const MAX_TEXT = 4_000;
const MAX_TOOLS = 40;

export function turnsOf(items: TranscriptItem[], after: number): TurnDigest[] {
  const turns: TurnDigest[] = [];
  let turn: TurnDigest | undefined;
  let tools: string[] = [];
  const close = () => {
    if (!turn) return;
    if (tools.length > MAX_TOOLS) turn.lines.push(`Tools: ${tools.length - MAX_TOOLS} earlier calls left out`);
    for (const tool of tools.slice(-MAX_TOOLS)) turn.lines.push(`Tool: ${tool}`);
    turns.push(turn);
    tools = [];
  };
  for (const item of items) {
    if (item.id <= after) continue;
    if (item.kind === 'user' || !turn) {
      close();
      turn = { itemId: item.id, lines: [] };
    }
    const line = lineOf(item);
    if (item.kind === 'tool') tools.push(line!);
    else if (line) turn.lines.push(line);
  }
  close();
  return turns;
}

function lineOf(item: TranscriptItem): string | undefined {
  switch (item.kind) {
    case 'user': {
      const files = item.attachments?.length ? ` [${item.attachments.length} attached]` : '';
      const told = item.notifications ? [`Loom told the agent what happened to its Sessions: ${[...new Set(item.notifications.map(({ title }) => `“${oneLine(title)}”`))].join(', ')}`] : [];
      const wrote = item.text || files || told.length === 0 ? [`User: ${capped(item.text) || '(no text)'}${files}`] : [];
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

function capped(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > MAX_TEXT ? `${trimmed.slice(0, MAX_TEXT)} […]` : trimmed;
}

function oneLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}
