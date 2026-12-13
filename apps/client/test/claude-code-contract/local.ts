import { execFileSync } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { inject } from 'vitest';
import { AcpAdapter } from '../../src/main/agents/acp-adapter';
import { claudeCodeAcp } from '../../src/main/agents/claude-code';
import type { AgentEnvironment, AgentSession, OpenOptions } from '../../src/main/agents/adapter';
import { CLAUDE_CODE_NAME } from '../../src/shared/api';
import { local as native, sessionIn as nativeSessionIn } from '../agent-contract';

export const enabled = process.env.LOOM_CLAUDE_CODE_CONTRACT === '1';

const wrapper = process.env.LOOM_CLAUDE_AGENT_ACP ?? '';

export const local: AgentEnvironment = {
  ...native,
  bridge: () => ({ protocolVersion: 1, version: '0.0.0-contract', os: process.platform === 'win32' ? 'windows' : 'linux', arch: 'amd64', home: homedir() }),
  agentStatus: () => ({ name: CLAUDE_CODE_NAME, state: 'ready', checking: false, path: execFileSync(process.platform === 'win32' ? 'where' : 'which', ['claude'], { encoding: 'utf8' }).split(/\r?\n/)[0]!.trim() }),
};

const DEFAULT_MAX_SESSIONS = 30;

const maxSessions = sessionCap(process.env.LOOM_CLAUDE_CODE_CONTRACT_MAX_SESSIONS);

class CappedClaudeCode extends AcpAdapter {
  override open(options: OpenOptions): Promise<AgentSession> {
    claimSession();
    return super.open(options);
  }
}

export const claudeCode = () => new CappedClaudeCode(claudeCodeAcp(() => wrapper), '0.0.0-contract');

export const sessionIn = (workingCopy: string, onEvent: OpenOptions['onEvent']): OpenOptions => ({ ...nativeSessionIn(workingCopy, onEvent), environment: local });

function sessionCap(value: string | undefined): number {
  if (value === undefined || value === '') return DEFAULT_MAX_SESSIONS;
  const cap = Number(value);
  if (!Number.isInteger(cap) || cap < 0) throw new Error(`LOOM_CLAUDE_CODE_CONTRACT_MAX_SESSIONS must be a whole number, not "${value}".`);
  return cap;
}

function claimSession(): void {
  const slots = inject('claudeCodeSessionSlots');
  for (let slot = 1; slot <= maxSessions; slot++) {
    try {
      closeSync(openSync(join(slots, String(slot)), 'wx'));
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`This run already started ${maxSessions} real Claude Code sessions, its cap, so it starts no more. Set LOOM_CLAUDE_CODE_CONTRACT_MAX_SESSIONS to raise the cap.`);
}
