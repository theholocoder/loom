import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '../src/main/agents/adapter';
import { approvalAsked, conversation, loomTools, standInBridge, type OpenWithLoomTools } from './agent-contract';

const TOKEN = 'contract-session';
const SESSIONS = [{ id: 7, title: 'Spec the checkout steps', status: 'working' }];
const STARTED = { id: 8, title: 'Checkout spec', status: 'working', branch: 'loom/checkout-spec' };
const ANSWERS: Record<string, unknown> = { start_session: STARTED, send_message: { ...SESSIONS[0], message: 'queued' } };

async function delegatingConversation(prefix: string, open: OpenWithLoomTools) {
  const bridge = await standInBridge((call) => JSON.stringify(ANSWERS[call.tool] ?? SESSIONS));
  const tools = loomTools([
    { name: 'LOOM_BRIDGE_ADDRESS', value: bridge.address },
    { name: 'LOOM_SESSION_TOKEN', value: TOKEN },
    { name: 'LOOM_NESTED_SESSIONS', value: '1' },
  ]);
  const loom = await conversation(prefix, (dir, onEvent) => open(dir, tools, onEvent));
  return { bridge, loom };
}

const said = (events: AgentEvent[]) => events.flatMap((e) => (e.type === 'text-delta' ? [e.text] : [])).join('');

export function describeNestedSessionTools(agent: string, enabled: boolean, open: OpenWithLoomTools, called: (events: AgentEvent[], tool: string) => boolean): void {
  describe.skipIf(!enabled)(`real ${agent}: a Session's Nested session tools`, () => {
    it('names its call of list_sessions, and gives the model what the Client answered', async () => {
      const { bridge, loom } = await delegatingConversation('loom-nested-tools-', open);

      const { ended, events } = await loom.say("Call Loom's list_sessions tool once. Do nothing else, then reply with the title of the Session it lists, alone.");

      expect(ended).toBe('run-settled');
      expect(called(events, 'list_sessions')).toBe(true);
      expect(bridge.calls).toMatchObject([{ token: TOKEN, tool: 'list_sessions' }]);
      expect(said(events)).toContain('Spec the checkout steps');
      expect(approvalAsked(events)).toBe(false);
    });

    it('passes start_session the arguments its schema names, and gives the model what the Client answered', async () => {
      const { bridge, loom } = await delegatingConversation('loom-nested-start-', open);

      const { ended, events } = await loom.say(
        "Call Loom's start_session tool once, with the prompt \"Write the checkout spec.\", the title \"Checkout spec\", and its branch here. Do nothing else, then reply with the branch of the Session it started, alone.",
      );

      expect(ended).toBe('run-settled');
      expect(called(events, 'start_session')).toBe(true);
      expect(bridge.calls).toMatchObject([{ token: TOKEN, tool: 'start_session', arguments: { prompt: 'Write the checkout spec.', title: 'Checkout spec', branch: 'here' } }]);
      expect(said(events)).toContain('loom/checkout-spec');
      expect(approvalAsked(events)).toBe(false);
    });

    it("passes send_message a Session's id as a number and the message, and gives the model what the Client answered", async () => {
      const { bridge, loom } = await delegatingConversation('loom-nested-send-', open);

      const { ended, events } = await loom.say(
        "Call Loom's send_message tool once, for the Session 7, with the message \"Add the totals too.\". Do nothing else, then reply with whether the message was sent or queued, in one word.",
      );

      expect(ended).toBe('run-settled');
      expect(called(events, 'send_message')).toBe(true);
      expect(bridge.calls).toMatchObject([{ token: TOKEN, tool: 'send_message', arguments: { session: 7, message: 'Add the totals too.' } }]);
      expect(said(events).toLowerCase()).toContain('queued');
      expect(approvalAsked(events)).toBe(false);
    });
  });
}
