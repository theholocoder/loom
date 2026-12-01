import type { AcpTokens } from '../machine';

export interface ClaudeStep {
  projects?: string;
  session: string;
  agent?: string;
  cwd: string;
  model: string;
  tokens: AcpTokens;
  stop?: 'end_turn' | 'tool_use';
  at?: number;
  took?: number;
}

export function claudeProjects(home?: string, configDir?: string): string;

export function writeClaudeStep(step: ClaudeStep): void;
