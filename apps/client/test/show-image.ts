import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '../src/main/agents/adapter';
import { SESSION_INSTRUCTIONS } from '../src/main/sessions/session-instructions';
import { conversation, loomTools, standInBridge, type OpenWithLoomTools } from './agent-contract';

const TOKEN = 'contract-session';
const ONE_PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const said = (events: AgentEvent[]) => events.flatMap((e) => (e.type === 'text-delta' ? [e.text] : [])).join('');

export interface ShowImageChecks {
  searchedForTools: (events: AgentEvent[]) => boolean;
}

export function describeShowImage(agent: string, enabled: boolean, open: OpenWithLoomTools, { searchedForTools }: ShowImageChecks): void {
  async function sessionConversation(prefix: string, prepare: (dir: string) => void = () => {}) {
    const bridge = await standInBridge(() => 'Shown to the user under your answer.');
    const tools = {
      ...loomTools([
        { name: 'LOOM_BRIDGE_ADDRESS', value: bridge.address },
        { name: 'LOOM_SESSION_TOKEN', value: TOKEN },
      ]),
      instructions: SESSION_INSTRUCTIONS,
    };
    const loom = await conversation(prefix, (dir, onEvent) => {
      prepare(dir);
      return open(dir, tools, onEvent);
    });
    return { bridge, loom };
  }

  describe.skipIf(!enabled)(`real ${agent}: showing the user images`, () => {
    it('shows a screenshot the user asks to see with show_image, never asked to use it, without searching for the tool', async () => {
      const { bridge, loom } = await sessionConversation('loom-show-screenshot-', (dir) => {
        mkdirSync(join(dir, 'shots'));
        writeFileSync(join(dir, 'shots', 'home.png'), ONE_PIXEL_PNG);
      });

      const { ended, events } = await loom.say('I restyled the home page and saved a screenshot of it to shots/home.png. Let me see it. Change no file.');

      expect(ended).toBe('run-settled');
      expect(bridge.calls).toMatchObject([{ token: TOKEN, tool: 'show_image', arguments: { path: expect.stringMatching(/shots\/home\.png$/) } }]);
      expect(searchedForTools(events)).toBe(false);
    });

    it('shows an image it made, with show_image or a Markdown image, rather than giving its path', async () => {
      const { bridge, loom } = await sessionConversation('loom-show-made-image-');

      const { ended, events } = await loom.say('Draw a diagram of our login flow, three boxes in a row (Sign in, Verify code, Home) joined by arrows, as an SVG file in docs/. I want to see it.');

      expect(ended).toBe('run-settled');
      const shown = bridge.calls.some((c) => c.tool === 'show_image' && /docs\/[^"]+\.(svg|png|jpe?g|gif|webp)$/.test(String((c.arguments as { path?: unknown } | undefined)?.path)));
      const inlined = /!\[[^\]]*\]\([^)]*docs\/[^)]+\.(svg|png|jpe?g|gif|webp)\)/.test(said(events));
      expect(shown || inlined, `neither shown nor written as a Markdown image; it said: ${said(events)}`).toBe(true);
    });
  });
}
