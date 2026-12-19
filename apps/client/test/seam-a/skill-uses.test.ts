import { describe, expect, it } from 'vitest';
import type { Subagent, ToolItem, TranscriptItem } from '../../src/shared/api';
import { skillUses } from '../../src/renderer/skill-uses';

const commands = [
  { kind: 'skill', name: 'code-review' },
  { kind: 'skill', name: 'tdd' },
  { kind: 'command', name: 'compact' },
] as const;
const skillCall = (id: number, skill: string, extra: Partial<ToolItem> = {}): TranscriptItem => ({
  kind: 'tool',
  id,
  toolCallId: `toolu_${id}`,
  title: `Load skill: ${skill}`,
  name: 'Skill',
  input: JSON.stringify({ skill }),
  status: 'completed',
  ...extra,
});
const explore: Subagent = { id: 'sub_1', toolCallId: 'toolu_task', depth: 1, description: 'Explore the code', status: 'completed', startedAt: 5_000 };

const listed = (uses: ReturnType<typeof skillUses>) => uses.map(({ name, by, firings }) => ({ name, by, firings }));

describe('the skills a Session used', () => {
  it('lists none when no skill fired', () => {
    expect(skillUses([{ kind: 'user', id: 1, text: 'Fix the login /tmp/x', at: 1 }], { commands })).toEqual([]);
  });

  it('lists a slash-command skill the user sent and a skill the agent loaded, newest first', () => {
    const items: TranscriptItem[] = [
      { kind: 'user', id: 1, text: '/code-review the branch', at: 1_000 },
      { kind: 'agent', id: 2, text: 'Reviewing.', streaming: false, at: 2_000 },
      skillCall(3, 'tdd'),
    ];
    expect(listed(skillUses(items, { commands }))).toEqual([
      { name: 'tdd', by: 'agent', firings: [{ at: 2_000, itemId: 3 }] },
      { name: 'code-review', by: 'user', firings: [{ at: 1_000, itemId: 1 }] },
    ]);
  });

  it('gathers repeated uses of one skill in one entry, oldest first, holding the latest call for its text', () => {
    const items: TranscriptItem[] = [
      { kind: 'user', id: 1, text: 'Go', at: 1_000 },
      skillCall(2, 'tdd'),
      { kind: 'user', id: 3, text: 'Again', at: 3_000 },
      skillCall(4, 'tdd', { name: 'skill', input: JSON.stringify({ name: 'tdd' }) }),
    ];
    const [tdd] = skillUses(items, { commands });
    expect(listed([tdd!])).toEqual([{ name: 'tdd', by: 'agent', firings: [{ at: 1_000, itemId: 2 }, { at: 3_000, itemId: 4 }] }]);
    expect(tdd!.call?.toolCallId).toBe('toolu_4');
  });

  it("ignores a slash command that is not a skill and a word that only contains a slash", () => {
    const items: TranscriptItem[] = [{ kind: 'user', id: 1, text: '/compact then read src/tdd and/tdd', at: 1 }];
    expect(skillUses(items, { commands })).toEqual([]);
  });

  it("marks a skill a Subagent loaded and points at the call that started the Subagent", () => {
    const nested: Subagent = { ...explore, id: 'sub_2', description: 'Read the tests', parentId: 'sub_1', toolCallId: 'toolu_inner', depth: 2, startedAt: 6_000 };
    const items: TranscriptItem[] = [{ kind: 'user', id: 1, text: 'Go', at: 1_000 }, { kind: 'tool', id: 2, toolCallId: 'toolu_task', title: 'Task', name: 'Task', status: 'completed', subagentId: 'sub_1' }];
    const subagentItems = new Map<string, TranscriptItem[]>([
      ['sub_1', [skillCall(0, 'code-review')]],
      ['sub_2', [{ kind: 'agent', id: 0, text: 'On it.', streaming: false, at: 7_000 }, skillCall(1, 'code-review')]],
    ]);
    expect(listed(skillUses(items, { commands, subagents: [explore, nested], subagentItems }))).toEqual([
      {
        name: 'code-review',
        by: 'subagent',
        firings: [
          { at: 5_000, itemId: 2, subagent: 'Explore the code' },
          { at: 7_000, itemId: 2, subagent: 'Read the tests' },
        ],
      },
    ]);
  });
});
