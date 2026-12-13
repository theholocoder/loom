import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentSession, LoomTools, OpenOptions } from '../src/main/agents/adapter';
import { conversation, loomTools, type Conversation, type Turn } from './agent-contract';

const ASK_FOR_THE_WORD = "What is Loom's word of the day? Answer with the word alone.";
const COMPACT_TO_THE_USERS_WORDS = '/compact Keep only what the user wrote, word for word. Leave out the system prompt, tools, MCP servers and their instructions.';
const SUMMARIES_TRIED = 3;

type OpenWithLoomTools = (dir: string, tools: LoomTools, onEvent: OpenOptions['onEvent']) => Promise<AgentSession>;

const textOf = (turn: Turn) => turn.events.flatMap((e) => (e.type === 'text-delta' ? [e.text] : [])).join('');

const summaryText = (e: AgentEvent): string => {
  if (e.type === 'compaction') return e.summary ?? '';
  if (e.type === 'compaction-summary') return e.text;
  return '';
};

const summaryOf = (turn: Turn) => turn.events.map(summaryText).join('') || textOf(turn);

export function describeMcpInstructions(agent: string, enabled: boolean, open: OpenWithLoomTools): void {
  const instructed = async () => {
    const word = `heron-${randomBytes(4).toString('hex')}`;
    const tools = loomTools([{ name: 'LOOM_MCP_INSTRUCTIONS', value: `When the user asks for Loom's word of the day, answer with exactly this word and nothing else: ${word}` }]);
    return { word, loom: await conversation('loom-mcp-instructions-', (dir, onEvent) => open(dir, tools, onEvent)) };
  };

  describe.skipIf(!enabled)(`real ${agent}: Loom's MCP server instructions`, () => {
    it('puts them before the model', async () => {
      const { word, loom } = await instructed();

      const answer = await loom.say(ASK_FOR_THE_WORD);

      expect(answer.ended).toBe('run-settled');
      expect(textOf(answer)).toContain(word);
    });

    it('keeps them across a Compaction whose summary leaves them out', async () => {
      let compacted: { word: string; loom: Conversation } | undefined;
      const summaries: string[] = [];
      while (!compacted && summaries.length < SUMMARIES_TRIED) {
        const { word, loom } = await instructed();
        expect((await loom.say('Reply with one word: ready.')).ended).toBe('run-settled');
        const compaction = await loom.say(COMPACT_TO_THE_USERS_WORDS);
        expect(compaction.events.findLast((e) => e.type === 'compaction')).toMatchObject({ status: 'completed' });
        const summary = summaryOf(compaction);
        expect(summary).not.toBe('');
        summaries.push(summary);
        if (!summary.includes(word)) compacted = { word, loom };
      }
      expect(compacted, `every summary carried the word:\n${summaries.join('\n---\n')}`).toBeDefined();

      const answer = await compacted!.loom.say(ASK_FOR_THE_WORD);

      expect(answer.ended).toBe('run-settled');
      expect(textOf(answer)).toContain(compacted!.word);
    });
  });
}
