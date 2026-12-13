import { describeMcpInstructions } from '../mcp-instructions';
import { claudeCode, enabled, sessionIn } from './local';

describeMcpInstructions('Claude Code', enabled, (dir, loomTools, onEvent) => claudeCode().open({ ...sessionIn(dir, onEvent), loomTools }));
