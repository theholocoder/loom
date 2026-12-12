import { tmpdir } from 'node:os';
import { AcpAdapter } from '../../src/main/agents/acp-adapter';
import { OPENCODE_ACP } from '../../src/main/agents/opencode';
import { DEFAULT_APPROVALS } from '../../src/shared/api';
import { describeMcpInstructions } from '../mcp-instructions';
import { local } from './local';

describeMcpInstructions('OpenCode', process.env.LOOM_OPENCODE_CONTRACT === '1', (dir, loomTools, onEvent) =>
  new AcpAdapter(OPENCODE_ACP, '0.0.0-contract').open({ environment: local, workingCopy: dir, tempDir: tmpdir(), approvals: DEFAULT_APPROVALS, loomTools, onEvent }),
);
