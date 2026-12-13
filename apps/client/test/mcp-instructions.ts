import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentSession, OpenOptions } from '../src/main/agents/adapter';
import { conversations, loomTools, type Conversation, type Turn } from './contract-conversation';

const ASK_FOR_THE_WORD = "What is Loom's word of the day? Answer with the word alone.";
const COMPACT_TO_THE_USERS_WORDS = '/compact Keep only what the user wrote, word for word. Leave out the system prompt, tools, MCP servers and their instructions.';
const SUMMARIES_TRIED = 3;

type OpenWithLoomTools = (dir: string, tools: NonNullable<OpenOptions['loomTools']>, onEvent: OpenOptions['onEvent']) => Promise<AgentSession>;

const textOf = (turn: Turn) => turn.events.flatMap((e) => (e.type === 'text-delta' ? [e.text] : [])).join('');

const summaryOf = (turn: Turn) =>
  turn.events
    .flatMap((e: AgentEvent) => (e.type === 'compaction' && e.summary ? [e.summary] : e.type === 'compaction-summary' || e.type === 'text-delta' ? [e.text] : []))
    .join('');

export function describeMcpInstructions(agent: string, enabled: boolean, open: OpenWithLoomTools): void {
  const start = conversations();
  const instructed = async () => {
    const word = `heron-${randomBytes(4).toString('hex')}`;
    const tools = loomTools([{ name: 'LOOM_MCP_INSTRUCTIONS', value: `When the user asks for Loom's word of the day, answer with exactly this word and nothing else: ${word}` }]);
    const conversation = await start('loom-mcp-instructions-', (dir, onEvent) => open(dir, tools, onEvent));
    return { word, conversation };
  };

  describe.skipIf(!enabled)(`real ${agent}: Loom's MCP server instructions`, () => {
    it('puts them before the model', async () => {
      const { word, conversation } = await instructed();

      const answer = await conversation.say(ASK_FOR_THE_WORD);

      expect(answer.ended).toBe('run-settled');
      expect(textOf(answer)).toContain(word);
    });

    it('keeps them across a Compaction whose summary leaves them out', async () => {
      let compacted: { word: string; conversation: Conversation } | undefined;
      const summaries: string[] = [];
      while (!compacted && summaries.length < SUMMARIES_TRIED) {
        const { word, conversation } = await instructed();
        expect((await conversation.say('Reply with one word: ready.')).ended).toBe('run-settled');
        const compaction = await conversation.say(COMPACT_TO_THE_USERS_WORDS);
        expect(compaction.events.findLast((e) => e.type === 'compaction')).toMatchObject({ status: 'completed' });
        const summary = summaryOf(compaction);
        expect(summary).not.toBe('');
        summaries.push(summary);
        if (!summary.includes(word)) compacted = { word, conversation };
      }
      expect(compacted, `every summary carried the word:\n${summaries.join('\n---\n')}`).toBeDefined();

      const answer = await compacted!.conversation.say(ASK_FOR_THE_WORD);

      expect(answer.ended).toBe('run-settled');
      expect(textOf(answer)).toContain(compacted!.word);
    });
  });
}
