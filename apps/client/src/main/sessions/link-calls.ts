import type { ScriptCall } from '../agents/adapter';
import type { PerSession } from './per-session';
import type { ToolEvent, Transcripts } from './transcripts';

export type LinkTool = 'merge-request' | 'issue';

export class LinkCalls {
  private readonly calls: Map<number, Map<string, LinkTool>>;

  constructor(
    private readonly deps: {
      perSession: PerSession;
      transcripts: Pick<Transcripts, 'of'>;
      link: (id: number, tool: LinkTool, named: string) => void;
    },
  ) {
    this.calls = deps.perSession.map();
  }

  notice(id: number, { toolCallId, name, title, status, scriptCalls }: ToolEvent): void {
    if (scriptCalls && (status === 'completed' || status === 'failed')) this.noticeScriptLinks(id, scriptCalls);
    let calls = this.calls.get(id);
    const tool = linkToolOf(name ?? '') ?? linkToolOf(title ?? '');
    if (tool) {
      if (!calls) this.calls.set(id, (calls = new Map()));
      calls.set(toolCallId, tool);
    }
    const linking = calls?.get(toolCallId);
    if (!calls || !linking || (status !== 'completed' && status !== 'failed')) return;
    calls.delete(toolCallId);
    if (calls.size === 0) this.calls.delete(id);
    if (status === 'failed') return;
    const card = this.deps.transcripts.of(id).value.findLast((i) => i.kind === 'tool' && i.toolCallId === toolCallId);
    const named = card?.kind === 'tool' ? linkToolInput(card.input) : undefined;
    if (named) this.deps.link(id, linking, named);
  }

  endRun(id: number): void {
    this.calls.delete(id);
  }

  private noticeScriptLinks(id: number, scriptCalls: ScriptCall[]): void {
    for (const call of scriptCalls) {
      const tool = linkToolOf(call.name);
      const named = tool && call.status === 'completed' ? linkToolInput(call.input) : undefined;
      if (tool && named) this.deps.link(id, tool, named);
    }
  }
}

function linkToolOf(title: string): LinkTool | undefined {
  const tool = /^(?:mcp__)?loom(?:__|[_.:-])link_(merge_request|issue)$/i.exec(title.trim())?.[1]?.toLowerCase();
  return tool === 'merge_request' ? 'merge-request' : tool === 'issue' ? 'issue' : undefined;
}

function linkToolInput(input: string | undefined): string | undefined {
  try {
    const { number, url } = JSON.parse(input ?? '') as { number?: unknown; url?: unknown };
    if ((typeof number === 'number' || typeof number === 'string') && String(number).trim()) return String(number).trim();
    return typeof url === 'string' && url.trim() ? url.trim() : undefined;
  } catch {
    return undefined;
  }
}
