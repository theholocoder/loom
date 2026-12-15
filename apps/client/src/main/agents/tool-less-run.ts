import { DEFAULT_APPROVALS, type TokenCounts } from '../../shared/api';
import type { Clock, TimerHandle } from '../clock';
import type { AgentAdapter, AgentEnvironment, AgentEvent, AgentSession } from './adapter';

export interface ToolLessRun {
  adapter: AgentAdapter;
  environment: AgentEnvironment;
  folder: string;
  tempDir: string;
  prompt: string;
  pick: { model?: string; effort?: string };
  clock: Clock;
  timeoutMs: number;
  timeoutError: string;
  onOpened?: (conversationId: string) => Promise<void>;
  onClosed?: (spent: { tokens?: TokenCounts; cost: number }) => Promise<void> | void;
}

export async function askToolLess({ adapter, environment, folder, tempDir, prompt, pick, clock, timeoutMs, timeoutError, onOpened, onClosed }: ToolLessRun): Promise<string> {
  let reply = '';
  let settle: (outcome: { error?: string }) => void = () => {};
  const done = new Promise<{ error?: string }>((resolve) => (settle = resolve));
  let tokens: TokenCounts | undefined;
  let cost = 0;
  let agent: AgentSession | undefined;
  const onEvent = (event: AgentEvent) => {
    switch (event.type) {
      case 'text-delta':
        reply += event.text;
        return;
      case 'turn-usage':
        tokens = event.tokens;
        return;
      case 'usage':
        if (event.cost !== undefined) cost = event.cost;
        return;
      case 'approval-asked':
        return agent?.answer(event.requestId, { kind: 'approval', approved: false });
      case 'question-asked':
        return agent?.answer(event.requestId, { kind: 'question', answer: null });
      case 'trust-asked':
        return agent?.answer(event.requestId, { kind: 'trust', trusted: false });
      case 'run-settled':
        return settle({});
      case 'run-failed':
        return settle({ error: event.error });
      case 'closed':
        return settle({ error: event.error ?? `${adapter.name} stopped` });
    }
  };
  // `toolsOff` stands in for any approval policy; the adapter still takes one.
  agent = await adapter.open({ environment, workingCopy: folder, tempDir, approvals: DEFAULT_APPROVALS, toolsOff: true, onEvent });
  let timer: TimerHandle | undefined;
  try {
    await onOpened?.(agent.id);
    await agent.configure(pick);
    timer = clock.setTimeout(() => {
      agent!.cancel();
      settle({ error: timeoutError });
    }, timeoutMs);
    agent.prompt({ text: prompt, files: [] });
    const outcome = await done;
    if (outcome.error) throw new Error(outcome.error);
    return reply;
  } finally {
    if (timer !== undefined) clock.clearTimeout(timer);
    await agent.close().catch(() => {});
    await onClosed?.({ tokens, cost });
  }
}
