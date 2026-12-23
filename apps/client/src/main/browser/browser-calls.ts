import type { Attachment } from '../../shared/api';
import type { PerSession } from '../sessions/per-session';
import { wordsOf } from './browser-words';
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
    return { ...event, name: 'Browser', ...((first || input !== undefined) && { subject: wordsOf(tool, argumentsIn(input), (ref) => this.deps.whatOf(id, ref)).did }), ...shown };
  }

  endRun(id: number): void {
    this.calls.delete(id);
    this.deps.takeScreenshots(id);
  }
}

function browserToolOf(name: string | undefined): string | undefined {
  return BROWSER_TOOL.exec(name?.trim() ?? '')?.[1]?.toLowerCase();
}

function argumentsIn(input: string | undefined): Record<string, unknown> {
  try {
    const args: unknown = JSON.parse(input ?? '');
    return typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
