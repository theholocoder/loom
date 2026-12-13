import { describeMcpInstructions } from '../mcp-instructions';
import { enabled, openCode, sessionIn } from './local';

describeMcpInstructions('OpenCode', enabled, (dir, loomTools, onEvent) => openCode().open({ ...sessionIn(dir, onEvent), loomTools }));
