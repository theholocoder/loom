import { CLAUDE_CODE_NAME, OPENCODE_NAME, type AgentStatus } from './api';

function claudeCodeInstaller(os?: string): string {
  return os === 'windows' ? 'in PowerShell: irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash';
}

/** What to fix before the agent can run Sessions, if anything. */
export function agentWarning(agent: AgentStatus, os?: string): string | undefined {
  const openCode = agent.name === OPENCODE_NAME;
  const claudeCode = agent.name === CLAUDE_CODE_NAME;
  const install = `Install ${agent.name}${agent.minVersion ? ` ${agent.minVersion} or later` : ''}${claudeCode ? ` (${claudeCodeInstaller(os)})` : ''}, then Reload.`;
  switch (agent.state) {
    case 'missing':
      if (agent.binaryPath) return `Loom found no program to run at ${agent.binaryPath}. Fix the binary path in Settings, or empty it to use your shell's PATH.`;
      return `${agent.name} isn't installed in this Environment, or isn't on your shell's PATH. ${install}`;
    case 'unsupported':
      if (agent.error) return agent.error;
      return openCode && agent.version?.startsWith('1.')
        ? `${agent.name} ${agent.version} is V1 OpenCode (opencode-ai), which is not supported. ${install}`
        : claudeCode
          ? `${agent.name} ${agent.version} is too old. Run claude update to get ${agent.minVersion} or later, then Reload.`
          : `${agent.name} ${agent.version} is too old. ${install}`;
    case 'signed-out':
      if (claudeCode) return `${agent.name} isn't signed in. Run claude auth login in a terminal, then Reload.`;
      return `${agent.name} isn't signed in${openCode ? ' to any model provider' : ''}. Sign in from ${agent.name}; Loom checks again whenever Settings opens.`;
    case 'error':
      return `Loom couldn't check ${agent.name}: ${agent.error?.replace(/[^.!?]$/, '$&.')} Reload to try again.`;
    default:
      return undefined;
  }
}
