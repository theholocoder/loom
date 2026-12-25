import { describe, expect, it } from 'vitest';
import { session, waitFor, type AcpTurn, type Machine } from './harness';
import { DEFAULT_INSTRUCTIONS } from './nested-sessions';
import { GITHUB, GITLAB, pr, mr, type MergeRequests, machineOn, withSession, cards } from './merge-requests';

describe('Merge request linking after each turn', () => {
  it("links the open pull request of the Session's branch once the turn settles, with a timeline card", async () => {
    const { machine, checkout } = machineOn('gh', GITHUB, { turns: [{ chunks: ['Opened it.'] }], mergeRequests: [{ number: 12, url: pr(12), branch: 'loom/fix-login' }] });
    const { main, id } = await withSession(machine, checkout);

    const linked = await waitFor(main.api, 'sessions', session(id, (s) => !!s.mergeRequest));
    expect(linked.find((s) => s.id === id)!.mergeRequest).toEqual({ number: 12, url: pr(12) });
    const items = await waitFor(main.api, 'transcript', (list) => cards(list).length > 0, { sessionId: id });
    expect(cards(items)).toEqual([{ kind: 'merge-request', id: expect.any(Number), number: 12, url: pr(12) }]);
    const list = machine.forgeCliInvocations('gh').find((args) => args[0] === 'pr')!;
    expect(list).toEqual(expect.arrayContaining(['pr', 'list', '--repo', 'github.com/theholocoder/loom', '--head', 'loom/fix-login', '--state', 'open']));
  });
});

describe("the Merge request's state", () => {
  it('is open once linked, and what the Forge says once the Session is archived', async () => {
    const { machine, checkout, forge } = machineOn('gh', GITHUB, { turns: [{ chunks: ['Opened it.'] }], mergeRequests: [{ number: 12, url: pr(12), branch: 'loom/fix-login' }] });
    const { main, id } = await withSession(machine, checkout);
    const linked = await waitFor(main.api, 'sessions', session(id, (s) => !!s.mergeRequest && s.status === 'waiting'));
    expect(linked.find((s) => s.id === id)!.mergeRequestState).toBe('open');

    forge([{ number: 12, url: pr(12), branch: 'loom/fix-login', state: 'merged' }]);
    await main.api.invoke('sessions.archive', { id });
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequestState === 'merged'));
  });
});

describe('Merge request linking on GitLab', () => {
  it("links the open merge request of the Session's branch through glab, in its working copy", async () => {
    const { machine, checkout } = machineOn('glab', GITLAB, { mergeRequests: [{ number: 87, url: mr(87), branch: 'loom/fix-login' }] });
    const { main, id } = await withSession(machine, checkout);

    const linked = await waitFor(main.api, 'sessions', session(id, (s) => !!s.mergeRequest));
    expect(linked.find((s) => s.id === id)!.mergeRequest).toEqual({ number: 87, url: mr(87) });
    const at = machine.forgeCliInvocations('glab').findIndex((args) => args[0] === 'mr');
    expect(machine.forgeCliInvocations('glab')[at]).toEqual(expect.arrayContaining(['mr', 'list', '--source-branch', 'loom/fix-login']));
    expect(machine.forgeCliCwds('glab')[at]).toBe(checkout);
  });
});

describe('Link Merge request, by hand', () => {
  const others: MergeRequests = [
    { number: 40, url: pr(40), branch: 'someone/fork-branch' },
    { number: 41, url: pr(41), branch: 'old', state: 'closed' },
  ];

  it('links an open Merge request by number or URL, checked on the Forge, and keeps it after the next turn', async () => {
    const { machine, checkout } = machineOn('gh', GITHUB, { mergeRequests: others });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));

    await main.api.invoke('sessions.linkMergeRequest', { id, mergeRequest: `${pr(40)}/files` });
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.mergeRequest).toEqual({ number: 40, url: pr(40) });
    expect(machine.forgeCliInvocations('gh').find((args) => args[1] === 'view')).toEqual(expect.arrayContaining(['pr', 'view', '40', '--repo', 'github.com/theholocoder/loom']));

    await main.api.invoke('sessions.send', { id, prompt: 'Carry on' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    await main.elapse(0);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.mergeRequest).toEqual({ number: 40, url: pr(40) });
    expect(cards((await waitFor(main.api, 'transcript', () => true, { sessionId: id })))).toEqual([{ kind: 'merge-request', id: expect.any(Number), number: 40, url: pr(40) }]);
  });

  it('refuses a Merge request the Forge lacks, a closed one, and one of another repository', async () => {
    const { machine, checkout } = machineOn('gh', GITHUB, { mergeRequests: others });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));

    await expect(main.api.invoke('sessions.linkMergeRequest', { id, mergeRequest: '#99' })).rejects.toThrow(/^gh pr view failed: there's no such pull request\n\nDetails:\nGraphQL: Could not resolve to a PullRequest/);
    await expect(main.api.invoke('sessions.linkMergeRequest', { id, mergeRequest: '!41' })).rejects.toThrow('That Merge request is closed: only an open one can be linked.');
    await expect(main.api.invoke('sessions.linkMergeRequest', { id, mergeRequest: 'https://github.com/someone/else/pull/40' })).rejects.toThrow("isn't a Merge request of this Project's repository");
    await expect(main.api.invoke('sessions.linkMergeRequest', { id, mergeRequest: 'the one from yesterday' })).rejects.toThrow('Name a Merge request by its number');
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.mergeRequest).toBeUndefined();
  });
});

describe("the agent's Link merge request tool", () => {
  it("is Loom's MCP server, the bridge run as `mcp`, given to the agent's session", async () => {
    const { machine, checkout } = machineOn('gh', GITHUB);
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));

    const created = machine.acpMessages().find((m) => m.message.method === 'session/new')!;
    expect(created.message.params!.mcpServers).toEqual([{ name: 'loom', command: expect.stringMatching(/loom-bridge/), args: ['mcp'], env: [{ name: 'LOOM_BRIDGE_ADDRESS', value: expect.any(String) }, { name: 'LOOM_SESSION_TOKEN', value: expect.any(String) }, { name: 'LOOM_CALL_TIMEOUT_MS', value: expect.any(String) }, { name: 'LOOM_BROWSER', value: '1' }, { name: 'LOOM_MCP_INSTRUCTIONS', value: DEFAULT_INSTRUCTIONS }] }]);
  });

  it('links the Merge request the agent names when it calls the tool', async () => {
    const call = { toolCallId: 'call_link', title: 'loom_link_merge_request', kind: 'other' };
    const { machine, checkout } = machineOn('gh', GITHUB, {
      mergeRequests: [{ number: 40, url: pr(40), branch: 'someone/fork-branch' }],
      turns: [
        {
          chunks: [
            { update: { sessionUpdate: 'tool_call', ...call, status: 'pending', rawInput: { number: 40 } } },
            { update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_link', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Loom links Merge request 40…' } }] } },
            'Linked it.',
          ],
        },
      ],
    });
    const { main, id } = await withSession(machine, checkout);

    const linked = await waitFor(main.api, 'sessions', session(id, (s) => !!s.mergeRequest));
    expect(linked.find((s) => s.id === id)!.mergeRequest).toEqual({ number: 40, url: pr(40) });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    await main.elapse(0);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.mergeRequest).toEqual({ number: 40, url: pr(40) });
  });

  it('links the Merge request a script the agent ran named with the tool, as OpenCode reports Code Mode calls', async () => {
    const script = { toolCallId: 'call_script', name: 'execute', title: 'execute', kind: 'other' };
    const { machine, checkout } = machineOn('gh', GITHUB, {
      mergeRequests: [{ number: 40, url: pr(40), branch: 'someone/fork-branch' }],
      turns: [
        {
          chunks: [
            { update: { sessionUpdate: 'tool_call', ...script, status: 'pending', rawInput: {} } },
            { update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_script', status: 'in_progress', rawInput: { code: 'await tools.loom.link_merge_request({ number: 40 })' } } },
            {
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: 'call_script',
                status: 'completed',
                content: [{ type: 'content', content: { type: 'text', text: 'null' } }],
                rawOutput: { metadata: { toolCalls: [{ tool: 'loom.link_merge_request', status: 'completed', input: { number: 40 } }], truncated: false } },
              },
            },
            'Linked it.',
          ],
        },
      ],
    });
    const { main, id } = await withSession(machine, checkout);

    const linked = await waitFor(main.api, 'sessions', session(id, (s) => !!s.mergeRequest));
    expect(linked.find((s) => s.id === id)!.mergeRequest).toEqual({ number: 40, url: pr(40) });
  });
});

describe('the Merge request action', () => {
  const prompts = (machine: Machine) =>
    machine
      .acpMessages()
      .filter((m) => m.message.method === 'session/prompt')
      .map((m) => (m.message.params?.prompt as Array<{ text: string }>)[0]!.text);

  it('asks the agent to open or update the Merge request with gh, queued while the Session is Working', async () => {
    const { machine, checkout } = machineOn('gh', GITHUB, { turns: [{ chunks: ['Working.'], hold: 'first' }, { chunks: ['Opened.'] }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent'), { sessionId: id });

    await main.api.invoke('sessions.requestMergeRequest', { id });
    const canned = 'Open a Merge request for this branch with gh, or update it if one is already open: push the branch, then write its title and description from our conversation.';
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.queue?.map((m) => m.text)).toEqual([canned]);

    machine.release('first');
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent' && i.text === 'Opened.'), { sessionId: id });
    expect(prompts(machine)).toEqual(['Fix the login bug', canned]);
  });
});

describe('review follow-ups', () => {
  const toolCall = (title: string, rawInput: Record<string, unknown>): AcpTurn['chunks'] => [
    { update: { sessionUpdate: 'tool_call', toolCallId: 'call_link', title, kind: 'other', status: 'pending', rawInput } },
    { update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_link', status: 'completed' } },
    'Done.',
  ];

  it("shows why Loom couldn't link what the agent's tool named", async () => {
    const { machine, checkout } = machineOn('gh', GITHUB, { mergeRequests: [{ number: 41, url: pr(41), branch: 'old', state: 'closed' }], turns: [{ chunks: toolCall('loom_link_merge_request', { number: 41 }) }] });
    const { main, id } = await withSession(machine, checkout);

    const items = await waitFor(main.api, 'transcript', (list) => list.some((i) => i.kind === 'merge-request-refused'), { sessionId: id });
    expect(items.find((i) => i.kind === 'merge-request-refused')).toEqual({
      kind: 'merge-request-refused',
      id: expect.any(Number),
      mergeRequest: '41',
      reason: 'That Merge request is closed: only an open one can be linked.',
    });
  });

  it('keeps a Merge request the agent linked over the one found on the branch, and knows the mcp__loom__ name', async () => {
    const { machine, checkout } = machineOn('gh', GITHUB, {
      mergeRequests: [
        { number: 12, url: pr(12), branch: 'loom/fix-login' },
        { number: 40, url: pr(40), branch: 'someone/fork-branch' },
      ],
      turns: [{ chunks: toolCall('mcp__loom__link_merge_request', { url: pr(40) }) }, { chunks: ['Again.'] }],
    });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 40));

    await main.api.invoke('sessions.send', { id, prompt: 'Carry on' });
    await waitFor(main.api, 'transcript', (list) => list.some((i) => i.kind === 'agent' && i.text === 'Again.'), { sessionId: id });
    await waitFor(main.api, 'sessions', session(id, (s) => s.status === 'waiting'));
    await main.elapse(0);
    expect((await main.api.invoke('sessions.list')).find((s) => s.id === id)!.mergeRequest).toEqual({ number: 40, url: pr(40) });
  });

  it('looks up the Merge request after a turn the user stopped', async () => {
    const { machine, checkout } = machineOn('gh', GITHUB, { mergeRequests: [{ number: 12, url: pr(12), branch: 'loom/fix-login' }], turns: [{ chunks: ['Pushing…'], hold: 'never' }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'transcript', (items) => items.some((i) => i.kind === 'agent'), { sessionId: id });

    await main.api.invoke('sessions.stop', { id });
    const linked = await waitFor(main.api, 'sessions', session(id, (s) => !!s.mergeRequest));
    expect(linked.find((s) => s.id === id)).toMatchObject({ waitingReason: 'stopped', mergeRequest: { number: 12, url: pr(12) } });
  });
});

describe('a found link on the same branch', () => {
  it('gives way to the next open Merge request found there, once the first is merged', async () => {
    const { machine, checkout, forge } = machineOn('gh', GITHUB, { mergeRequests: [{ number: 5, url: pr(5), branch: 'loom/fix-login' }] });
    const { main, id } = await withSession(machine, checkout);
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 5));

    forge([
      { number: 5, url: pr(5), branch: 'loom/fix-login', state: 'merged' },
      { number: 9, url: pr(9), branch: 'loom/fix-login' },
    ]);
    await main.api.invoke('sessions.send', { id, prompt: 'Open a follow-up' });
    await waitFor(main.api, 'sessions', session(id, (s) => s.mergeRequest?.number === 9));
    const items = await waitFor(main.api, 'transcript', (list) => cards(list).length === 2, { sessionId: id });
    expect(cards(items).map((c) => c.kind === 'merge-request' && c.number)).toEqual([5, 9]);
  });
});
