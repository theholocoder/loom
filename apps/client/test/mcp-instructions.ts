import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '../src/main/agents/adapter';
import { delegationInstructions } from '../src/main/sessions/delegation-instructions';
import { conversation, conversationIn, gitRepository, loomTools, type Conversation, type OpenWithLoomTools, type Turn } from './agent-contract';

const ASK_FOR_THE_WORD = "What is Loom's word of the day? Answer with the word alone.";
const COMPACT_TO_THE_USERS_WORDS = '/compact Keep only what the user wrote, word for word. Leave out the system prompt, tools, MCP servers and their instructions.';
const SUMMARIES_TRIED = 3;

const textOf = (turn: Turn) => turn.events.flatMap((e) => (e.type === 'text-delta' ? [e.text] : [])).join('');

const summaryText = (e: AgentEvent): string => {
  if (e.type === 'compaction') return e.summary ?? '';
  if (e.type === 'compaction-summary') return e.text;
  return '';
};

const summaryOf = (turn: Turn) => turn.events.map(summaryText).join('') || textOf(turn);

export function describeMcpInstructions(agent: string, enabled: boolean, open: OpenWithLoomTools): void {
  const wordOfTheDay = () => {
    const word = `heron-${randomBytes(4).toString('hex')}`;
    return { word, instructions: `Loom's word of the day is ${word}. Give it to the user when they ask for it.` };
  };
  const instructedWith = (instructions: string) => ({ ...loomTools(), instructions });
  const instructed = async () => {
    const { word, instructions } = wordOfTheDay();
    const tools = instructedWith(instructions);
    return { word, loom: await conversation('loom-mcp-instructions-', (dir, onEvent) => open(dir, tools, onEvent)) };
  };

  describe.skipIf(!enabled)(`real ${agent}: Loom's MCP server instructions`, () => {
    it('puts them before the model', async () => {
      const { word, loom } = await instructed();

      const answer = await loom.say(ASK_FOR_THE_WORD);

      expect(answer.ended).toBe('run-settled');
      expect(textOf(answer)).toContain(word);
    });

    it("puts the Delegation instructions before the model: Loom's own, then the user's", async () => {
      const { word, instructions } = wordOfTheDay();
      const tools = instructedWith(delegationInstructions(instructions));
      const loom = await conversation('loom-delegation-instructions-', (dir, onEvent) => open(dir, tools, onEvent));

      const answer = await loom.say("Reply on one line with Loom's word of the day, then the name, without any prefix, of the Loom tool that starts a Session. Call no tool.");

      expect(answer.ended).toBe('run-settled');
      expect(textOf(answer)).toContain(word);
      expect(textOf(answer)).toContain('start_session');
    });

    it('puts them before the model of a conversation its agent is restarted on, given only then', async () => {
      const dir = gitRepository('loom-mcp-instructions-');
      const before = await conversationIn(dir, (d, onEvent) => open(d, loomTools(), onEvent));
      expect((await before.say('Reply with one word: ready.')).ended).toBe('run-settled');
      await before.close();
      const { word, instructions } = wordOfTheDay();
      const tools = instructedWith(instructions);

      const after = await conversationIn(dir, (d, onEvent) => open(d, tools, onEvent, before.id));
      const answer = await after.say(ASK_FOR_THE_WORD);

      expect(after.id).toBe(before.id);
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
