import type { Attachment } from '../../shared/api';
import { loomToolOf } from '../sessions/loom-tool-name';
import type { PerSession } from '../sessions/per-session';
import type { ScreenshotTaker } from './browser-tools';
import { wordsOf } from './browser-words';
import type { RecordedCall, ToolEvent } from '../sessions/transcripts';

export interface BrowserCallsDeps {
  perSession: PerSession;
  browser: { whatOf(sessionId: number, ref: string): string | undefined; takeScreenshots(sessionId: number, by: ScreenshotTaker): Attachment[] };
  subagentRuns: (sessionId: number) => boolean;
}

export class BrowserCalls {
  private readonly calls: Map<number, Map<string, string>>;

  constructor(private readonly deps: BrowserCallsDeps) {
    this.calls = deps.perSession.map();
  }

  told(id: number, event: ToolEvent, subagentId?: string): RecordedCall {
    const { name, title, input, output, status, scriptCalls } = event;
    const call = `${subagentId ?? ''}:${event.toolCallId}`;
    const calls = this.calls.get(id) ?? new Map<string, string>();
    const tool = browserToolOf(name) ?? browserToolOf(title) ?? calls.get(call);
    if (!tool && !scriptCalls?.some((made) => browserToolOf(made.name))) return event;
    const images = status === 'completed' || status === 'failed' ? this.deps.browser.takeScreenshots(id, { output, subagent: subagentId !== undefined }) : [];
    const shown = images.length ? { images } : {};
    if (!tool) return { ...event, ...shown };
    const first = !calls.has(call);
    calls.set(call, tool);
    this.calls.set(id, calls);
    return { ...event, name: 'Browser', ...((first || input !== undefined) && { subject: wordsOf(tool, argumentsIn(input), (ref) => this.deps.browser.whatOf(id, ref)).did }), ...shown };
  }

  endRun(id: number): void {
    if (!this.deps.subagentRuns(id)) this.calls.delete(id);
    this.deps.browser.takeScreenshots(id, { subagent: false });
  }
}

function browserToolOf(name: string | undefined): string | undefined {
  const tool = loomToolOf(name);
  return tool?.startsWith('browser_') ? tool : undefined;
}

function argumentsIn(input: string | undefined): Record<string, unknown> {
  try {
    const args: unknown = JSON.parse(input ?? '');
    return typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
