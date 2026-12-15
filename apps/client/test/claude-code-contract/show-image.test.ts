import { describeShowImage } from '../show-image';
import { claudeCode, enabled, sessionIn } from './local';

describeShowImage('Claude Code', enabled, (dir, loomTools, onEvent) => claudeCode().open({ ...sessionIn(dir, onEvent), loomTools }), {
  searchedForTools: (events) => events.some((e) => e.type === 'tool-started' && /ToolSearch/i.test(`${e.name ?? ''} ${e.title}`)),
});
