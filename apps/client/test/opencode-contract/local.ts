import { AcpAdapter } from '../../src/main/agents/acp-adapter';
import { OPENCODE_ACP } from '../../src/main/agents/opencode';

export const enabled = process.env.LOOM_OPENCODE_CONTRACT === '1';

export const openCode = () => new AcpAdapter(OPENCODE_ACP, '0.0.0-contract');
