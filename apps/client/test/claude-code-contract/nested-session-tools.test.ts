import { describeNestedSessionTools } from '../nested-session-tools';
import { claudeCode, enabled, sessionIn } from './local';

describeNestedSessionTools(
  'Claude Code',
  enabled,
  (dir, loomTools, onEvent) => claudeCode().open({ ...sessionIn(dir, onEvent), loomTools }),
  (events, tool) => events.some((e) => e.type === 'tool-started' && e.name === `mcp__loom__${tool}`),
);
