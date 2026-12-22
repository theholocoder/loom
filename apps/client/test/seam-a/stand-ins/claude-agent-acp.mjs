import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { nextToolLessTurn } from './tool-less-turns.mjs';
import { writeClaudeSkill, writeClaudeStep } from './claude-transcripts.mjs';

const executable = process.env.CLAUDE_CODE_EXECUTABLE;
if (!executable) {
  process.stderr.write('Claude Code native binary not found. Set CLAUDE_CODE_EXECUTABLE to a Claude CLI binary.\n');
  process.exit(1);
}
const scriptPath = `${executable}.json`;
const installed = existsSync(executable) && existsSync(scriptPath);
const { acp: script = {}, settings: userSettings = {} } = installed ? JSON.parse(readFileSync(scriptPath, 'utf8')) : {};
const cliMissing = { code: -32603, message: 'Internal error', data: { details: `Claude Code native binary not found at ${executable}. Please ensure Claude Code is installed via native installer or specify a valid path with options.pathToClaudeCodeExecutable.` } };

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const models = script.models ?? [];
let selection = { model: models[0], effort: 'default' };
let sessionId;
let mode = 'default';
let rules = { allow: [], ask: [] };
let directories = [];
const granted = [];
let resumed = false;
let prompts = 0;
let steers = 0;
let running;
const children = new Map();

const CLAUDE_OPTIONS = [
  { optionId: 'allow', kind: 'allow_once', name: 'Yes' },
  { optionId: 'allow_always', kind: 'allow_always', name: 'Yes, and always allow' },
  { optionId: 'reject', kind: 'reject_once', name: 'No' },
];

function update(chunk) {
  const { session: on = sessionId, update: sent } = inWorkingCopy({ session: chunk.session, update: withToolName(chunk.update) });
  if (sent.sessionUpdate === 'subagent_update') {
    if (sent.state?.state === 'idle') children.delete(sent.sessionId);
    else children.set(sent.sessionId, on);
  }
  send({ method: 'session/update', params: { sessionId: on, update: sent } });
}

async function play(chunks, current) {
  for (const chunk of chunks) {
    if (current?.cancelled) break;
    if (typeof chunk === 'string') {
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } } } });
      continue;
    }
    if (chunk.hold) await (current ? Promise.race([released(chunk.hold), current.stopped]) : released(chunk.hold));
    if (current?.cancelled) break;
    if (chunk.update) update(chunk);
    const permission = chunk.permission && ask('session/request_permission', { sessionId: chunk.from ?? sessionId, toolCall: { status: 'pending', ...chunk.permission }, options: chunk.options ?? CLAUDE_OPTIONS });
    if (!chunk.unawaited) await permission;
    const elicited = chunk.elicit && ask('elicitation/create', { sessionId: chunk.from ?? sessionId, mode: 'form', ...chunk.elicit });
    if (!chunk.unawaited) await elicited;
    if (chunk.tool && !(await useTool(inWorkingCopy(chunk.tool)))) break;
    if (chunk.skill) loadSkill(chunk.skill);
    if (chunk.together) await Promise.all(chunk.together.map((one) => play([one], current)));
  }
}

// Like Claude Code's Skill tool: the call says only that the skill launched;
// its text goes in the transcript, naming the call.
function loadSkill({ toolCallId, name, text }) {
  writeClaudeSkill({ session: sessionId, cwd: directories[0], toolUseId: toolCallId, skill: name, text });
  update({ update: { sessionUpdate: 'tool_call', toolCallId, name: 'Skill', title: `Load skill: ${name}`, kind: 'other', status: 'completed', rawInput: { skill: name }, content: [{ type: 'content', content: { type: 'text', text: `Launching skill: ${name}` } }] } });
}

let toolLess = false;
let toolLessTurn;
const turns = () => (resumed && script.resumedTurns) || script.turns || [];

const MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];

function configOptions() {
  const efforts = selection.model?.efforts ?? [];
  const modes = MODES.filter((m) => m !== 'bypassPermissions' || bypassAllowed);
  return [
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode, options: modes.map((value) => ({ value, name: value })) },
    { id: 'model', name: 'Model', description: 'AI model to use', category: 'model', type: 'select', currentValue: selection.model?.value ?? 'default', options: models.map(({ value, name }) => ({ value, name })) },
    ...(efforts.length
      ? [{ id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: selection.effort, options: [{ value: 'default', name: 'Default' }, ...efforts.map((value) => ({ value, name: value }))] }]
      : []),
    ...(script.agents?.length ? [{ id: 'agent', name: 'Agent', description: 'Main-thread agent persona', type: 'select', currentValue: agent, options: [{ value: 'default', name: 'Default' }, ...script.agents.map(({ name, description }) => ({ value: name, name, description }))] }] : []),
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

let agent = 'default';
let bypassAllowed = true;
let nextRequestId = 1000;
const responses = new Map();
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextRequestId++;
    responses.set(id, resolve);
    send({ id, method, params });
  });

function start(params) {
  const options = params._meta?.claudeCode?.options ?? {};
  const user = userSettings.permissions ?? {};
  const loom = options.settings?.permissions ?? {};
  agent = script.agents?.some((a) => a.name === options.agent) ? options.agent : 'default';
  bypassAllowed = options.allowDangerouslySkipPermissions !== false;
  rules = { allow: [...(user.allow ?? []), ...(loom.allow ?? [])], ask: [...(user.ask ?? []), ...(loom.ask ?? [])] };
  directories = [params.cwd, ...(params.additionalDirectories ?? [])];
  toolLess = Array.isArray(options.tools) && options.tools.length === 0;
  const wanted = user.defaultMode ?? 'default';
  mode = wanted === 'bypassPermissions' && !bypassAllowed ? 'default' : wanted;
}

function glob(rule, value) {
  const pattern = rule.replace(/:\*$/, ' *');
  const source = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*');
  return new RegExp(`^${source}$`, 's').test(value) || (pattern.endsWith(' *') && value === pattern.slice(0, -2));
}

function matches(rule, name, input) {
  const [, tool, content] = /^([^(]+)(?:\((.*)\))?$/s.exec(rule) ?? [];
  if (tool === undefined) return false;
  if (tool.startsWith('mcp__')) {
    if (!name.startsWith('mcp__')) return false;
    const [, server] = name.split('__');
    return tool === 'mcp__*' || tool === `mcp__${server}` || tool === `mcp__${server}__*` || tool === name;
  }
  if (tool !== name) return false;
  if (content === undefined) return true;
  if (name === 'Bash') return String(input.command).split(/\s*(?:&&|\|\||;|\|)\s*/).some((part) => glob(content, part.trim()));
  return glob(content, String(input.file_path ?? input.path ?? ''));
}

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const READS = new Set(['Read', 'Glob', 'Grep']);
const within = (path) => directories.some((dir) => path === dir || path.startsWith(`${dir}/`));

function decideAssumingTheWorstOfOtherModes(name, input) {
  if (mode === 'bypassPermissions') return { ask: false };
  if (mode === 'plan' && EDITS.has(name)) return { refused: true };
  const asked = rules.ask.find((rule) => matches(rule, name, input));
  if (asked) return { ask: true, rule: asked };
  if ([...rules.allow, ...granted].some((rule) => matches(rule, name, input))) return { ask: false };
  const path = input.file_path ?? input.path;
  if (READS.has(name)) return { ask: typeof path === 'string' && !within(path) };
  if (EDITS.has(name)) return { ask: !(mode === 'acceptEdits' && typeof path === 'string' && within(path)) };
  return { ask: true };
}

const KINDS = { Bash: 'execute', Edit: 'edit', Write: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit', Read: 'read', Glob: 'search', Grep: 'search', WebFetch: 'fetch' };

async function useTool({ toolCallId, name, input }) {
  const path = input.file_path ?? input.path;
  const toolCall = {
    toolCallId,
    name,
    title: name === 'Bash' ? input.command : `${name} ${path ?? ''}`.trim(),
    kind: KINDS[name] ?? 'other',
    rawInput: input,
    ...(typeof path === 'string' ? { locations: [{ path }] } : {}),
    ...(name.startsWith('mcp__') ? { _meta: { claudeCode: { toolName: name } } } : {}),
  };
  send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', ...toolCall, status: 'pending' } } });
  const decision = decideAssumingTheWorstOfOtherModes(name, input);
  let ran = !decision.refused;
  if (decision.ask) {
    const options = [{ optionId: 'allow-once', kind: 'allow_once', name: 'Yes' }, ...(decision.rule ? [] : [{ optionId: 'allow-with-updates', kind: 'allow_always', name: `Yes, and don't ask again for ${name} commands` }]), { optionId: 'reject', kind: 'reject_once', name: 'No' }];
    const reply = await ask('session/request_permission', { sessionId, toolCall: { ...toolCall, status: 'pending' }, options });
    const picked = reply.result?.outcome?.optionId;
    if (picked === 'allow-with-updates') granted.push(name === 'Bash' ? `Bash(${input.command})` : name);
    ran = picked === 'allow-once' || picked === 'allow-with-updates';
  }
  send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId, status: ran ? 'completed' : 'failed' } } });
  return ran;
}

const lines = createInterface({ input: process.stdin });
lines.on('line', async (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  appendFileSync(`${scriptPath}.acp.log`, JSON.stringify({ pid: process.pid, cwd: process.cwd(), executable, maxMcpDescriptionLength: process.env.CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH, message }) + '\n');
  const { id, method, params } = message;
  if (method === undefined && responses.has(id)) {
    const resolve = responses.get(id);
    responses.delete(id);
    return resolve(message);
  }
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true, embeddedContext: true }, loadSession: true, sessionCapabilities: { additionalDirectories: {}, close: {}, fork: {}, resume: {} } }, agentInfo: { name: '@agentclientprotocol/claude-agent-acp', version: '0.113.0' }, authMethods: [] } });
  } else if (method === 'session/new') {
    if (script.stderr) process.stderr.write(script.stderr);
    if (!installed) return send({ id, error: cliMissing });
    if (script.failNew) return send({ id, error: { code: -32603, message: 'Internal error', data: script.failNew.data } });
    start(params);
    sessionId = `0b9d6c1e-0000-4000-8000-${String(process.pid).padStart(12, '0')}`;
    send({ id, result: { sessionId, configOptions: configOptions() } });
    announceCommands();
  } else if (method === 'session/fork') {
    if (!installed) return send({ id, error: cliMissing });
    const { messageId } = params._meta?.jetbrains?.air?.fork ?? {};
    if (script.refuse) return send({ id, error: { code: -32602, message: `Fork point message ${messageId} was not found in session ${params.sessionId}` } });
    start(params);
    sessionId = `0b9d6c1e-0000-4000-9000-${String(process.pid).padStart(12, '0')}`;
    send({ id, result: { sessionId, configOptions: configOptions() } });
    announceCommands();
  } else if (method === 'session/resume' || method === 'session/load') {
    if (!installed) return send({ id, error: cliMissing });
    if (script.refuse) return send({ id, error: { code: -32002, message: `Resource not found: ${params.sessionId}` } });
    start(params);
    sessionId = params.sessionId;
    resumed = true;
    send({ id, result: { configOptions: configOptions() } });
    announceCommands();
  } else if (method === 'session/set_config_option') {
    if (script.holdConfig && params.configId !== 'mode') await released(script.holdConfig);
    const { configId, value } = params;
    if (configId === 'model') {
      const model = models.find((m) => m.value === value);
      if (!model) return send({ id, error: { code: -32602, message: `Invalid value for config option model: ${value}` } });
      selection = { model, effort: 'default' };
    } else if (configId === 'effort') {
      if (value !== 'default' && !(selection.model?.efforts ?? []).includes(value)) return send({ id, error: { code: -32602, message: `Invalid value for config option effort: ${value}` } });
      selection = { ...selection, effort: value };
    } else if (configId === 'mode') {
      if (!MODES.includes(value) || (value === 'bypassPermissions' && !bypassAllowed)) return send({ id, error: { code: -32602, message: `Invalid value for config option mode: ${value}` } });
      mode = value;
    } else if (configId === 'agent') {
      agent = value;
    } else {
      return send({ id, error: { code: -32602, message: `Unknown config option: ${configId}` } });
    }
    send({ id, result: { configOptions: configOptions() } });
  } else if (method === 'session/cancel' && params.sessionId !== sessionId) {
    const parent = children.get(params.sessionId);
    if (parent !== undefined) update({ session: parent, update: { sessionUpdate: 'subagent_update', sessionId: params.sessionId, state: { state: 'idle', stopReason: 'cancelled' } } });
  } else if (method === 'session/cancel') {
    if (running) {
      running.cancelled = true;
      running.stop();
    }
  } else if (method === 'session/prompt') {
    const turn = toolLess ? (toolLessTurn ??= nextToolLessTurn(scriptPath, script.toolLessTurns)) : (turns()[prompts++] ?? { chunks: [] });
    const current = { cancelled: false };
    current.stopped = new Promise((resolve) => (current.stop = resolve));
    running = current;
    await play(turn.chunks ?? [], current);
    if (!current.cancelled && turn.hold) await Promise.race([released(turn.hold), current.stopped]);
    await current.steered;
    running = undefined;
    if (!current.cancelled && turn.settling) await released(turn.settling);
    if (current.cancelled) return send({ id, result: { stopReason: 'cancelled' } });
    if (turn.tokens) record({ tokens: turn.tokens });
    if (turn.error) send({ id, error: { code: -32603, message: turn.error, ...(turn.errorData ? { data: turn.errorData } : {}) } });
    else send({ id, result: { stopReason: 'end_turn' } });
    if (turn.after) await play(turn.after);
    for (const { id: agent, tokens, model } of turn.records ?? []) record({ ...(agent === '$ROOT' ? {} : { agent }), tokens, model: model?.id });
  } else if (method === '_session/steering') {
    const steer = script.steers?.[steers++] ?? { chunks: [] };
    if (steer.holdAnswer) await released(steer.holdAnswer);
    if (steer.error) return send({ id, error: { code: -32603, message: steer.error } });
    const current = running;
    if (!current && params._meta?.steering?.idleBehavior !== 'promptRequired') return send({ id, error: { code: -32603, message: 'claude-agent-acp stand-in: unscripted detached turn' } });
    if (current) current.steered = Promise.all([current.steered, play(steer.chunks ?? [], current)]);
    if (steer.holdReply) await released(steer.holdReply);
    send({ id, result: current ? { outcome: 'injected' } : { outcome: 'promptRequired', reason: 'noRunningTurn' } });
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: `claude-agent-acp stand-in: unscripted method ${method}` } });
  }
});
lines.on('close', () => process.exit(0));

// Like Claude Code, it keeps a transcript of each session: a turn's `tokens`
// are a step of the session's, written before it answers, and its `records`
// (a Subagent's, or a background run's, `"$ROOT"` standing for the session)
// once it has played, each under the model the session runs, or its own.
function record({ agent, tokens, model }) {
  writeClaudeStep({ session: sessionId, ...(agent ? { agent } : {}), cwd: directories[0], model: model ?? selection.model?.id ?? selection.model?.value ?? 'claude-sonnet-5-5', tokens });
}

function inWorkingCopy(update) {
  return JSON.parse(JSON.stringify(update).replaceAll('$CWD', process.cwd()).replaceAll('"$ROOT"', JSON.stringify(sessionId)));
}

function withToolName(update) {
  if (update.sessionUpdate !== 'tool_call' || typeof update.name !== 'string') return update;
  return { ...update, _meta: { ...update._meta, claudeCode: { ...update._meta?.claudeCode, toolName: update.name } } };
}
