import { sessionIn } from '../agent-contract';
import { describeMcpInstructions } from '../mcp-instructions';
import { enabled, openCode } from './local';

describeMcpInstructions('OpenCode', enabled, (dir, loomTools, onEvent, resume) => openCode().open({ ...sessionIn(dir, onEvent), loomTools, ...(resume && { resume }) }));
