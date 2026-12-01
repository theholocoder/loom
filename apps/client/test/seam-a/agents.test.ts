import { describe, expect, it } from 'vitest';
import type { AgentAdapter, AgentSession, OpenOptions } from '../../src/main/agents/adapter';
import type { Session, TranscriptItem } from '../../src/shared/api';
import { startMain, tempDir, tempMachine, waitFor } from './harness';

class NamedAgent implements AgentAdapter {
  readonly opened: string[] = [];

  constructor(readonly name: string) {}

  async open({ workingCopy, onEvent }: OpenOptions): Promise<AgentSession> {
    this.opened.push(workingCopy);
    return {
      id: `ses_${this.name}${this.opened.length}`,
      configure: async () => {},
      prompt: () => {
        onEvent({ type: 'run-started' });
        onEvent({ type: 'text-delta', text: `${this.name} here.` });
        onEvent({ type: 'run-settled' });
      },
      answer: () => {},
      cancel: () => {},
      close: async () => {},
    };
  }
}

const finished = (id: number) => (sessions: Session[]) => sessions.some((s) => s.id === id && s.status === 'waiting' && s.waitingReason === 'finished');
const replies = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === 'agent' ? [i.text] : []));

describe('several agents', () => {
  it("runs new Sessions on the Project's default agent, and each Session on the agent it was started on", async () => {
    const machine = tempMachine();
    const userDataDir = tempDir('loom-agents-');
    const before = await startMain({ machine, userDataDir, adapters: [new NamedAgent('Alpha')] });
    await waitFor(before.api, 'environments', (envs) => envs.some((e) => e.state === 'connected'));
    const project = await before.api.invoke('projects.edit', { id: (await before.api.invoke('projects.link', { path: machine.gitRepo('billing-api') })).id, defaultAgent: 'Alpha' });
    const { id: older } = await before.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'First' });
    await waitFor(before.api, 'sessions', finished(older));
    await before.close();

    const alpha = new NamedAgent('Alpha');
    const beta = new NamedAgent('Beta');
    const main = await startMain({ machine, userDataDir, adapters: [beta, alpha] });
    await waitFor(main.api, 'environments', (envs) => envs.some((e) => e.state === 'connected'));
    await main.api.invoke('projects.edit', { id: project.id, defaultAgent: 'Beta' });
    const { id: newer } = await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Second' });
    await waitFor(main.api, 'sessions', finished(newer));
    await main.api.invoke('sessions.send', { id: older, prompt: 'Again' });

    const sessions = await main.api.invoke('sessions.list');
    expect(sessions.find((s) => s.id === newer)?.agent).toBe('Beta');
    expect(sessions.find((s) => s.id === older)?.agent).toBe('Alpha');
    expect(replies(await waitFor(main.api, 'transcript', (items) => replies(items).length === 1, { sessionId: newer }))).toEqual(['Beta here.']);
    expect(replies(await waitFor(main.api, 'transcript', (items) => replies(items).length === 2, { sessionId: older }))).toEqual(['Alpha here.', 'Alpha here.']);
    expect([alpha.opened.length, beta.opened.length]).toEqual([1, 1]);
    await main.close();
  });
});
