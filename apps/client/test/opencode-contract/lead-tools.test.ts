import { sessionIn } from '../agent-contract';
import { describeLeadTools } from '../lead-tools';
import { enabled, openCode } from './local';

describeLeadTools(
  'OpenCode',
  enabled,
  (dir, loomTools, onEvent) => openCode().open({ ...sessionIn(dir, onEvent), loomTools }),
  (events) =>
    events.some(
      (e) =>
        (e.type === 'tool-started' || e.type === 'tool-updated') &&
        (/^loom[_.]list_sessions$/.test(e.title ?? '') || (e.scriptCalls ?? []).some((c) => c.name === 'loom.list_sessions' && c.status === 'completed')),
    ),
);
