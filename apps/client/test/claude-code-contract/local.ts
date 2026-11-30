import { execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import type { AgentEnvironment } from '../../src/main/agents/adapter';
import { AcpAdapter } from '../../src/main/agents/acp-adapter';
import { claudeCodeAcp } from '../../src/main/agents/claude-code';
import type { OpenOptions } from '../../src/main/agents/adapter';
import { CLAUDE_CODE_NAME, DEFAULT_APPROVALS } from '../../src/shared/api';
import { local as native } from '../opencode-contract/local';

export const enabled = process.env.LOOM_CLAUDE_CODE_CONTRACT === '1';

const wrapper = process.env.LOOM_CLAUDE_AGENT_ACP ?? '';

export const local: AgentEnvironment = {
  ...native,
  bridge: () => ({ protocolVersion: 1, version: '0.0.0-contract', os: process.platform === 'win32' ? 'windows' : 'linux', arch: 'amd64', home: homedir() }),
  agentStatus: () => ({ name: CLAUDE_CODE_NAME, state: 'ready', checking: false, path: execFileSync(process.platform === 'win32' ? 'where' : 'which', ['claude'], { encoding: 'utf8' }).split(/\r?\n/)[0]!.trim() }),
};

export const claudeCode = () => new AcpAdapter(claudeCodeAcp(() => wrapper), '0.0.0-contract');

export const sessionIn = (workingCopy: string, onEvent: OpenOptions['onEvent']): OpenOptions => ({ environment: local, workingCopy, tempDir: tmpdir(), approvals: DEFAULT_APPROVALS, onEvent });
