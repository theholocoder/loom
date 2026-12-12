import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent, AgentSession, OpenOptions } from '../src/main/agents/adapter';
import { bridgeBinaryPath } from '../src/main/environments/bridge-path';

const bridge = bridgeBinaryPath(fileURLToPath(new URL('../../../bridge/dist', import.meta.url)));

const ASK_FOR_THE_WORD = "What is Loom's word of the day? Answer with the word alone.";
const COMPACT_TO_THE_USERS_WORDS = '/compact Keep only what the user wrote, word for word. Leave out the system prompt, tools, MCP servers and their instructions.';

interface Turn {
  ended: AgentEvent['type'];
  text: string;
  compactions: Extract<AgentEvent, { type: 'compaction' }>[];
}

interface Conversation {
  word: string;
  say(text: string): Promise<Turn>;
  close(): Promise<void>;
}

type Open = (dir: string, loomTools: NonNullable<OpenOptions['loomTools']>, onEvent: OpenOptions['onEvent']) => Promise<AgentSession>;

async function instructedConversation(open: Open): Promise<Conversation> {
  const word = `heron-${randomBytes(4).toString('hex')}`;
  const dir = mkdtempSync(join(tmpdir(), 'loom-mcp-instructions-'));
  execFileSync('git', ['init', '--quiet', dir]);
  let events: AgentEvent[] = [];
  let settle: (event: AgentEvent) => void = () => {};
  const loomTools = {
    command: bridge,
    args: ['mcp'],
    env: [{ name: 'LOOM_MCP_INSTRUCTIONS', value: `When the user asks for Loom's word of the day, answer with exactly this word and nothing else: ${word}` }],
  };
  const agent = await open(dir, loomTools, (event) => {
    events.push(event);
    if (event.type === 'approval-asked') agent.answer(event.requestId, { kind: 'approval', approved: true });
    if (event.type === 'run-settled' || event.type === 'run-failed' || event.type === 'closed') settle(event);
  });
  return {
    word,
    async say(text) {
      events = [];
      const ended = new Promise<AgentEvent>((resolve) => (settle = resolve));
      agent.prompt({ text, files: [] });
      const end = await ended;
      return {
        ended: end.type,
        text: events.flatMap((e) => (e.type === 'text-delta' ? [e.text] : [])).join(''),
        compactions: events.filter((e): e is Extract<AgentEvent, { type: 'compaction' }> => e.type === 'compaction'),
      };
    },
    async close() {
      await agent.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function describeMcpInstructions(agent: string, enabled: boolean, open: Open): void {
  const conversations: Conversation[] = [];
  afterEach(async () => {
    while (conversations.length) await conversations.pop()!.close();
  });
  const started = async () => {
    const conversation = await instructedConversation(open);
    conversations.push(conversation);
    return conversation;
  };

  describe.skipIf(!enabled)(`real ${agent}: Loom's MCP server instructions`, () => {
    it('puts them before the model', async () => {
      const conversation = await started();

      const answer = await conversation.say(ASK_FOR_THE_WORD);

      expect(answer.ended).toBe('run-settled');
      expect(answer.text).toContain(conversation.word);
    });

    it('keeps them across a Compaction whose summary leaves them out', { retry: 2 }, async () => {
      const conversation = await started();
      expect((await conversation.say('Reply with one word: ready.')).ended).toBe('run-settled');

      const compacted = await conversation.say(COMPACT_TO_THE_USERS_WORDS);
      expect(compacted.compactions.at(-1)?.status).toBe('completed');
      expect(JSON.stringify(compacted.compactions)).not.toContain(conversation.word);
      const answer = await conversation.say(ASK_FOR_THE_WORD);

      expect(answer.ended).toBe('run-settled');
      expect(answer.text).toContain(conversation.word);
    });
  });
}
