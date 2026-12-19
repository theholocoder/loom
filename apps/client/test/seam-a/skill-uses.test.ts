import { describe, expect, it } from 'vitest';
import type { Subagent, TranscriptItem } from '../../src/shared/api';
import { skillUses } from '../../src/renderer/skill-uses';

const skills = new Set(['code-review', 'tdd']);
const skillCall = (id: number, skill: string, extra: Partial<Extract<TranscriptItem, { kind: 'tool' }>> = {}): TranscriptItem => ({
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

describe('the skills a Session used', () => {
  it('lists none when no skill fired', () => {
    expect(skillUses([{ kind: 'user', id: 1, text: 'Fix the login /tmp/x', at: 1 }], { skills })).toEqual([]);
  });

  it('lists a slash-command skill the user sent and a skill the agent loaded, newest first', () => {
    const items: TranscriptItem[] = [
      { kind: 'user', id: 1, text: '/code-review the branch', at: 1_000 },
      { kind: 'agent', id: 2, text: 'Reviewing.', streaming: false, at: 2_000 },
      skillCall(3, 'tdd'),
    ];
    expect(skillUses(items, { skills })).toEqual([
      { name: 'tdd', trigger: 'agent', bySubagent: false, count: 1, lastAt: 2_000, itemId: 3 },
      { name: 'code-review', trigger: 'user', bySubagent: false, count: 1, lastAt: 1_000, itemId: 1 },
    ]);
  });

  it('counts repeated uses of one skill as one entry pointing at the latest', () => {
    const items: TranscriptItem[] = [
      { kind: 'user', id: 1, text: 'Go', at: 1_000 },
      skillCall(2, 'tdd'),
      { kind: 'user', id: 3, text: 'Again', at: 3_000 },
      skillCall(4, 'tdd', { name: 'skill', input: JSON.stringify({ name: 'tdd' }) }),
    ];
    expect(skillUses(items, { skills })).toEqual([{ name: 'tdd', trigger: 'agent', bySubagent: false, count: 2, lastAt: 3_000, itemId: 4 }]);
  });

  it("ignores a slash command that is not a skill and a word that only contains a slash", () => {
    const items: TranscriptItem[] = [{ kind: 'user', id: 1, text: '/compact then read src/tdd and/tdd', at: 1 }];
    expect(skillUses(items, { skills })).toEqual([]);
  });

  it("marks a skill a Subagent loaded and points at the call that started the Subagent", () => {
    const nested: Subagent = { ...explore, id: 'sub_2', parentId: 'sub_1', toolCallId: 'toolu_inner', depth: 2, startedAt: 6_000 };
    const items: TranscriptItem[] = [{ kind: 'user', id: 1, text: 'Go', at: 1_000 }, { kind: 'tool', id: 2, toolCallId: 'toolu_task', title: 'Task', name: 'Task', status: 'completed', subagentId: 'sub_1' }];
    const subagentItems = new Map<string, TranscriptItem[]>([
      ['sub_1', [skillCall(0, 'code-review')]],
      ['sub_2', [{ kind: 'agent', id: 0, text: 'On it.', streaming: false, at: 7_000 }, skillCall(1, 'code-review')]],
    ]);
    expect(skillUses(items, { skills, subagents: [explore, nested], subagentItems })).toEqual([{ name: 'code-review', trigger: 'agent', bySubagent: true, count: 2, lastAt: 7_000, itemId: 2 }]);
  });
});
