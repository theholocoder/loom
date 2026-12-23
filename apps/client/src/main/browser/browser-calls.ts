import type { Attachment } from '../../shared/api';
import type { PerSession } from '../sessions/per-session';
import type { RecordedCall, ToolEvent } from '../sessions/transcripts';

const BROWSER_TOOL = /^(?:mcp__)?loom(?:__|[_.:-])(browser_[a-z_]+)$/i;

export interface BrowserCallsDeps {
  perSession: PerSession;
  whatOf: (sessionId: number, ref: string) => string | undefined;
  takeScreenshots: (sessionId: number) => Attachment[];
}

export class BrowserCalls {
  private readonly calls: Map<number, Map<string, string>>;

  constructor(private readonly deps: BrowserCallsDeps) {
    this.calls = deps.perSession.map();
  }

  told(id: number, event: ToolEvent): RecordedCall {
    const { toolCallId, name, title, input, status, scriptCalls } = event;
    const calls = this.calls.get(id) ?? new Map<string, string>();
    const tool = browserToolOf(name) ?? browserToolOf(title) ?? calls.get(toolCallId);
    if (!tool && !scriptCalls?.some((call) => browserToolOf(call.name))) return event;
    const images = status === 'completed' || status === 'failed' ? this.deps.takeScreenshots(id) : [];
    const shown = images.length ? { images } : {};
    if (!tool) return { ...event, ...shown };
    const first = !calls.has(toolCallId);
    calls.set(toolCallId, tool);
    this.calls.set(id, calls);
    return { ...event, name: 'Browser', ...((first || input !== undefined) && { subject: subjectOf(tool, input, (ref) => this.deps.whatOf(id, ref)) }), ...shown };
  }

  endRun(id: number): void {
    this.calls.delete(id);
    this.deps.takeScreenshots(id);
  }
}

function browserToolOf(name: string | undefined): string | undefined {
  return BROWSER_TOOL.exec(name?.trim() ?? '')?.[1]?.toLowerCase();
}

function subjectOf(tool: string, input: string | undefined, whatOf: (ref: string) => string | undefined): string {
  const args = argumentsIn(input);
  const text = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : undefined);
  switch (tool) {
    case 'browser_status':
      return 'Check the page';
    case 'browser_open':
      return `Open ${text(args.address) ?? 'a page'}`;
    case 'browser_snapshot':
      return args.image === true ? 'Read the page and take a screenshot' : 'Read the page';
    default:
      return whatOf(text(args.ref) ?? '') ?? tool.replace(/^browser_/, '').replaceAll('_', ' ');
  }
}

function argumentsIn(input: string | undefined): Record<string, unknown> {
  try {
    const args: unknown = JSON.parse(input ?? '');
    return typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
