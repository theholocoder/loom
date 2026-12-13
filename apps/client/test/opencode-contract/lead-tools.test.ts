import { sessionIn } from '../agent-contract';
import { describeLeadTools } from '../lead-tools';
import { enabled, openCode } from './local';

describeLeadTools(
  'OpenCode',
  enabled,
  (dir, loomTools, onEvent) => openCode().open({ ...sessionIn(dir, onEvent), loomTools }),
  (events, tool) =>
    events.some(
      (e) =>
        (e.type === 'tool-started' || e.type === 'tool-updated') &&
        ([`loom_${tool}`, `loom.${tool}`].includes(e.title ?? '') || (e.scriptCalls ?? []).some((c) => c.name === `loom.${tool}` && c.status === 'completed')),
    ),
);
