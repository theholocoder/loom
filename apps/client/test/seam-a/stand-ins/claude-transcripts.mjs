// Writes Claude Code transcripts as claude 2.1.332 does: under its config
// folder's projects/<cwd with every other character than a letter or digit
// made a dash>/, <session id>.jsonl for a session and
// <session id>/subagents/agent-<agent id>.jsonl for its Subagents'. A step is
// the prompt (or a tool's result) followed by one line per content block of
// the API message, each with the message's id, model, stop reason and usage.
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export function claudeProjects(home = homedir(), configDir = process.env.CLAUDE_CONFIG_DIR) {
  return join(configDir || join(home, '.claude'), 'projects');
}

let written = 0;

export function writeClaudeStep({ projects = claudeProjects(), session, agent, cwd, model, tokens, stop = 'end_turn', at = Date.now(), took = 1 }) {
  const folder = join(projects, cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  const path = agent ? join(folder, session, 'subagents', `agent-${agent}.jsonl`) : join(folder, `${session}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  const id = `msg_${process.pid}_${Date.now()}_${written++}`;
  const thinking = tokens.thoughtTokens ?? 0;
  const usage = {
    input_tokens: tokens.inputTokens,
    output_tokens: tokens.outputTokens + thinking,
    cache_read_input_tokens: tokens.cachedReadTokens ?? 0,
    cache_creation_input_tokens: tokens.cachedWriteTokens ?? 0,
    output_tokens_details: { thinking_tokens: thinking },
  };
  const common = { sessionId: session, cwd, ...(agent ? { agentId: agent, isSidechain: true } : { isSidechain: false }), version: '2.1.332' };
  const time = (ms) => new Date(ms).toISOString();
  const lines = [
    { ...common, type: 'user', timestamp: time(at - took), message: { role: 'user', content: 'Go on' } },
    ...['thinking', 'text'].map((block, i) => ({ ...common, type: 'assistant', timestamp: time(at + i), message: { id, model, role: 'assistant', stop_reason: stop, usage, content: [{ type: block }] } })),
  ];
  appendFileSync(path, lines.map((line) => JSON.stringify(line) + '\n').join(''));
}
