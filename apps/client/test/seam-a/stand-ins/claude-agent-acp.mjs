import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

const executable = process.env.CLAUDE_CODE_EXECUTABLE;
if (!executable) {
  process.stderr.write('Claude Code native binary not found. Set CLAUDE_CODE_EXECUTABLE to a Claude CLI binary.\n');
  process.exit(1);
}
const scriptPath = `${executable}.json`;
const script = JSON.parse(readFileSync(scriptPath, 'utf8')).acp ?? {};

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const models = script.models ?? [];
let selection = { model: models[0], effort: 'default' };
let sessionId;
let resumed = false;
let prompts = 0;
let running;

const turns = () => (resumed && script.resumedTurns) || script.turns || [];

function configOptions() {
  const efforts = selection.model?.efforts ?? [];
  return [
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'acceptEdits', name: 'Accept Edits' }, { value: 'plan', name: 'Plan Mode' }] },
    { id: 'model', name: 'Model', description: 'AI model to use', category: 'model', type: 'select', currentValue: selection.model?.value ?? 'default', options: models.map(({ value, name }) => ({ value, name })) },
    ...(efforts.length
      ? [{ id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: selection.effort, options: [{ value: 'default', name: 'Default' }, ...efforts.map((value) => ({ value, name: value }))] }]
      : []),
  ];
}

function announceCommands() {
  const availableCommands = (script.commands ?? []).map(({ name, description }) => ({ name, description: description ?? '' }));
  send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'available_commands_update', availableCommands } } });
}

function released(name) {
  const file = join(dirname(scriptPath), `release-${name}`);
  return new Promise((resolve) => {
    const check = () => (existsSync(file) ? resolve() : setTimeout(check, 20));
    check();
  });
}

const lines = createInterface({ input: process.stdin });
lines.on('line', async (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  appendFileSync(`${scriptPath}.acp.log`, JSON.stringify({ pid: process.pid, cwd: process.cwd(), executable, message }) + '\n');
  const { id, method, params } = message;
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true, embeddedContext: true }, loadSession: true, sessionCapabilities: { additionalDirectories: {}, close: {}, resume: {} } }, agentInfo: { name: '@agentclientprotocol/claude-agent-acp', version: '0.113.0' }, authMethods: [] } });
  } else if (method === 'session/new') {
    sessionId = `0b9d6c1e-0000-4000-8000-${String(process.pid).padStart(12, '0')}`;
    send({ id, result: { sessionId, configOptions: configOptions() } });
    announceCommands();
  } else if (method === 'session/resume' || method === 'session/load') {
    if (script.refuse) return send({ id, error: { code: -32002, message: `Resource not found: ${params.sessionId}` } });
    sessionId = params.sessionId;
    resumed = true;
    send({ id, result: { configOptions: configOptions() } });
    announceCommands();
  } else if (method === 'session/set_config_option') {
    const { configId, value } = params;
    if (configId === 'model') {
      const model = models.find((m) => m.value === value);
      if (!model) return send({ id, error: { code: -32602, message: `Invalid value for config option model: ${value}` } });
      selection = { model, effort: 'default' };
    } else if (configId === 'effort') {
      if (value !== 'default' && !(selection.model?.efforts ?? []).includes(value)) return send({ id, error: { code: -32602, message: `Invalid value for config option effort: ${value}` } });
      selection = { ...selection, effort: value };
    } else if (configId !== 'mode') {
      return send({ id, error: { code: -32602, message: `Unknown config option: ${configId}` } });
    }
    send({ id, result: { configOptions: configOptions() } });
  } else if (method === 'session/cancel') {
    if (running) {
      running.cancelled = true;
      running.stop();
    }
  } else if (method === 'session/prompt') {
    const turn = turns()[prompts++] ?? { chunks: [] };
    const current = { cancelled: false };
    current.stopped = new Promise((resolve) => (current.stop = resolve));
    running = current;
    for (const chunk of turn.chunks ?? []) {
      if (current.cancelled) break;
      if (typeof chunk === 'string') {
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } } } });
        continue;
      }
      if (chunk.hold) await Promise.race([released(chunk.hold), current.stopped]);
      if (current.cancelled) break;
      if (chunk.update) send({ method: 'session/update', params: { sessionId, update: withToolName(inWorkingCopy(chunk.update)) } });
    }
    if (!current.cancelled && turn.hold) await Promise.race([released(turn.hold), current.stopped]);
    running = undefined;
    if (current.cancelled) return send({ id, result: { stopReason: 'cancelled' } });
    if (turn.error) return send({ id, error: { code: -32603, message: turn.error } });
    send({ id, result: { stopReason: 'end_turn' } });
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: `claude-agent-acp stand-in: unscripted method ${method}` } });
  }
});
lines.on('close', () => process.exit(0));

function inWorkingCopy(update) {
  return JSON.parse(JSON.stringify(update).replaceAll('$CWD', process.cwd()));
}

function withToolName(update) {
  if (update.sessionUpdate !== 'tool_call' || typeof update.name !== 'string') return update;
  return { ...update, _meta: { claudeCode: { toolName: update.name } } };
}
