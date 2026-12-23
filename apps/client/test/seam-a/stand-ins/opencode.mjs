import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { nextToolLessTurn } from './tool-less-turns.mjs';

const [scriptPath, ...args] = process.argv.slice(2);
const script = JSON.parse(readFileSync(scriptPath, 'utf8'));
const primaryAgents = (script.subagents ?? []).filter((a) => !a.hidden && a.mode !== 'subagent').map(({ id, name, description }) => ({ value: id, name: name ?? id, description }));
appendFileSync(`${scriptPath}.log`, JSON.stringify(args) + '\n');

if (args[0] === '--version') {
  process.stdout.write(`${script.version}\n`);
} else if (args[0] === 'serve' && args.includes('--stdio') && script.serveCrash) {
  process.stderr.write(`${script.serveCrash}\n`);
  process.exit(1);
} else if (args[0] === 'serve' && args.includes('--stdio')) {
  serve();
} else if (args[0] === 'acp') {
  acp();
} else if (args[0] === 'api' && args.includes('session.list') && script.sessionList) {
  listSessions();
} else if (args[0] === 'api' && args.includes('session.message.list') && script.sessionList) {
  listMessages();
} else {
  process.stderr.write(`opencode stand-in: unscripted command ${JSON.stringify(args)}\n`);
  process.exit(1);
}

function readSessions() {
  const file = `${scriptPath}.sessions.json`;
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
}

function recordUsage(id, { parentID, model, tokens, cost, at }) {
  const sessions = readSessions();
  const was = sessions[id] ?? { id, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0, steps: [] };
  const step = {
    input: tokens?.inputTokens ?? 0,
    output: tokens?.outputTokens ?? 0,
    reasoning: tokens?.thoughtTokens ?? 0,
    cache: { read: tokens?.cachedReadTokens ?? 0, write: tokens?.cachedWriteTokens ?? 0 },
  };
  const t = was.tokens;
  const now = Math.max(Date.now(), (was.time?.updated ?? 0) + 1);
  const completed = at ?? now;
  const stepCost = cost !== undefined ? Math.max(0, cost - was.cost) : 0;
  sessions[id] = {
    ...was,
    ...(parentID ? { parentID } : {}),
    ...(model ? { model } : {}),
    tokens: { input: t.input + step.input, output: t.output + step.output, reasoning: t.reasoning + step.reasoning, cache: { read: t.cache.read + step.cache.read, write: t.cache.write + step.cache.write } },
    ...(cost !== undefined ? { cost } : {}),
    time: { updated: Math.max(now, completed) },
    steps: [...was.steps, { id: `msg_${String(completed).padStart(15, '0')}_${was.steps.length}`, type: 'assistant', time: { created: completed - 1, completed }, ...(model ? { model } : {}), tokens: step, cost: stepCost }],
  };
  const file = `${scriptPath}.sessions.json`;
  const written = `${file}.${process.pid}`;
  writeFileSync(written, JSON.stringify(sessions));
  replace(written, file);
}

/** Moves `from` over `to`, retrying while another process has `to` open, as Windows refuses then. */
function replace(from, to) {
  for (let attempt = 0; ; attempt++) {
    try {
      return renameSync(from, to);
    } catch (error) {
      if (attempt >= 50 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

function apiParams() {
  return Object.fromEntries(args.flatMap((arg, i) => (args[i - 1] === '--param' ? [arg.split('=')] : [])).map(([k, ...v]) => [k, v.join('=')]));
}

function printPage(items, params) {
  if (params.cursor !== undefined && params.order !== undefined) {
    process.stderr.write('{"_tag":"InvalidCursorError","message":"Cursor cannot be combined with order"}\nHTTP 400 Bad Request\n');
    process.exit(1);
  }
  const limit = Number(params.limit ?? 50);
  const offset = Number(params.cursor ?? 0);
  process.stdout.write(JSON.stringify({ data: items.slice(offset, offset + limit), cursor: { next: String(offset + limit), previous: String(offset) } }, null, 2) + '\n');
}

function listSessions() {
  const all = Object.values(readSessions()).sort((a, b) => b.time.updated - a.time.updated);
  printPage(
    all.map(({ steps: _steps, ...s }) => ({ projectID: 'global', title: '', location: { directory: s.directory ?? '/home/dev' }, ...s })),
    apiParams(),
  );
}

function listMessages() {
  const params = apiParams();
  const session = readSessions()[params.sessionID];
  // A step too big to pass on: what's printed is cut off, as the bridge cuts off what it passes on.
  if (session?.tooBig) {
    process.stdout.write('{"data":[{"id":"msg_cut');
    return;
  }
  const steps = [...(session?.steps ?? [])].sort((a, b) => b.time.created - a.time.created);
  printPage(params.order === 'asc' ? steps.reverse() : steps, params);
}

function serve() {
  let loaded = false;
  const expected = 'Basic ' + Buffer.from(`opencode:${process.env.OPENCODE_SERVER_PASSWORD}`).toString('base64');
  const server = createServer((req, res) => {
    if (req.headers.authorization !== expected) {
      res.writeHead(401).end();
      return;
    }
    const directory = req.headers['x-opencode-directory'];
    appendFileSync(`${scriptPath}.http.log`, JSON.stringify({ method: req.method, path: req.url, ...(directory ? { directory } : {}) }) + '\n');
    const location = { directory: directory ?? process.cwd() };
    if (req.method === 'GET' && req.url === '/api/integration') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: script.integrations ?? [], location }));
      return;
    }
    if (req.method === 'GET' && (req.url === '/api/command' || req.url === '/api/skill') && !script.noCatalog) {
      const data = req.url === '/api/command' ? (script.commands ?? []) : loaded ? (script.skills ?? []).map((skill) => ({ path: `/home/dev/.agents/skills/${skill.id}/SKILL.md`, ...skill, content: `# ${skill.name}\n` })) : [];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data, location }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/agent' && !script.noCatalog) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: (script.subagents ?? []).map((agent) => ({ hidden: false, ...agent, system: 'You are an agent.' })), location }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/model/default') {
      const first = script.models?.[0];
      if (!first) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: apiModel(first), location }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/model') {
      loaded = true;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: (script.models ?? []).map(apiModel), location }));
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1', () => {
    process.stdout.write(JSON.stringify({ url: `http://127.0.0.1:${server.address().port}` }) + '\n');
  });
  process.stdin.on('end', () => process.exit(0));
  process.stdin.resume();
}

function apiModel({ providerID, id, name, variants = [], context, enabled = true }) {
  return {
    id,
    modelID: id,
    providerID,
    type: 'chat',
    name,
    capabilities: { tools: true, input: ['text'], output: ['text'] },
    variants: variants.map((variant) => ({ id: variant, settings: { reasoningEffort: variant } })),
    status: 'active',
    enabled,
    ...(context ? { limit: { context, output: 32000 } } : {}),
  };
}

function acp() {
  const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  let resumed = false;
  let prompted;
  const turns = () => (resumed && script.acp?.resumedTurns) || prompted || script.acp?.turns || [];
  let prompts = 0;
  const toolLess = (() => {
    try {
      return JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? '{}')?.permission?.['*'] === 'deny';
    } catch {
      return false;
    }
  })();
  let sessionId;
  let mcpServers = [];
  let loomToolCalls = 0;
  const models = (script.models ?? []).filter((m) => m.enabled !== false);
  let selection = { model: models[0], variant: undefined };
  let running;
  let cost = 0;
  let nextRequestId = 1000;
  const responses = new Map();
  const ask = (method, params) =>
    new Promise((resolve) => {
      const id = nextRequestId++;
      responses.set(id, resolve);
      send({ id, method, params });
    });
  const announceCommands = () => {
    const availableCommands = [...(script.commands ?? []).map(({ name, description }) => ({ name, description: description ?? '' })), { name: 'compact', description: 'Compact the session' }];
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'available_commands_update', availableCommands } } });
  };
  const children = new Map();
  const notifyOf = ({ method, params }) => {
    const filled = JSON.parse(JSON.stringify(params).replaceAll('"$ROOT"', JSON.stringify(sessionId)));
    if (method === 'opencode/session/child_update' && filled.childSessionId) children.set(filled.childSessionId, filled);
    send({ method, params: filled });
  };
  const useLoomTool = async (tool) => {
    const toolCallId = `call_loom_${++loomToolCalls}`;
    const report = (update) => tool.unreported || (tool.from ? notifyOf({ method: 'opencode/session/child_update', params: { ...children.get(tool.from), type: 'update', update: { toolCallId, ...update } } }) : send({ method: 'session/update', params: { sessionId, update: { toolCallId, ...update } } }));
    report({ sessionUpdate: 'tool_call', title: `loom_${tool.name}`, kind: 'other', status: 'pending', rawInput: tool.arguments ?? {} });
    const answer = await callLoomTool(mcpServers, tool);
    report({ sessionUpdate: 'tool_call_update', status: answer.isError ? 'failed' : 'completed', content: [{ type: 'content', content: { type: 'text', text: answer.text } }] });
  };
  const play = async (chunks, current) => {
    for (const chunk of chunks) {
      if (current?.cancelled) break;
      if (typeof chunk === 'string') {
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } } } });
        continue;
      }
      if (chunk.hold) await (current ? Promise.race([released(chunk.hold), current.stopped]) : released(chunk.hold));
      if (current?.cancelled) break;
      if (chunk.notify) notifyOf(chunk.notify);
      if (chunk.update) send({ method: 'session/update', params: { sessionId, update: chunk.update } });
      if (chunk.permission) await askPermission(chunk.permission, chunk.from);
      if (chunk.elicit) await elicit(chunk.elicit, chunk.from);
      if (chunk.loomTool) await useLoomTool(chunk.loomTool);
    }
  };
  /**
   * What a subagent `from` asks, as OpenCode 2.4.2 sends it: under the
   * session's own id, its tool call's id prefixed with the subagent's
   * (`<id>:`), its title with the subagent's (`<title>: `), and the subagent
   * named in its `_meta`.
   */
  const asChild = (toolCall, from) => {
    if (!from) return toolCall;
    const child = children.get(from);
    const prefixed = (title) => (child?.title && title ? `${child.title}: ${title}` : title);
    return {
      ...toolCall,
      ...(toolCall.toolCallId ? { toolCallId: `${from}:${toolCall.toolCallId}` } : {}),
      ...(toolCall.title ? { title: prefixed(toolCall.title) } : {}),
      _meta: { 'opencode/child-session': { id: from, parentID: child?.parentSessionId ?? sessionId, depth: child?.depth ?? 1, ...(child?.title ? { title: child.title } : {}) } },
    };
  };
  const elicit = (form, from) => {
    if (!from) return ask('elicitation/create', { sessionId, mode: 'form', ...form });
    const title = children.get(from)?.title;
    const { toolCallId, message, ...rest } = form;
    return ask('elicitation/create', { sessionId, mode: 'form', ...rest, ...(toolCallId ? { toolCallId: `${from}:${toolCallId}` } : {}), message: title ? `${title}: ${message}` : message });
  };
  const OPENCODE_OPTIONS = [
    { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
    { optionId: 'always', kind: 'allow_always', name: 'Always allow' },
    { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
  ];
  const askPermission = async (toolCall, from, options = OPENCODE_OPTIONS) => {
    const reply = await ask('session/request_permission', { sessionId, toolCall: { status: 'pending', ...asChild(toolCall, from) }, options });
    const picked = options.find((o) => o.optionId === reply.result?.outcome?.optionId);
    return picked?.kind.startsWith('allow') ?? false;
  };
  const lines = createInterface({ input: process.stdin });
  lines.on('line', async (line) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    appendFileSync(`${scriptPath}.acp.log`, JSON.stringify({ pid: process.pid, cwd: process.cwd(), config: process.env.OPENCODE_CONFIG_CONTENT, message }) + '\n');
    const { id, method, params } = message;
    if (params?.mcpServers) mcpServers = params.mcpServers;
    if (method === undefined && responses.has(id)) {
      const resolve = responses.get(id);
      responses.delete(id);
      resolve(message);
      return;
    }
    if (method === 'initialize') {
      send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {}, fork: {} }, ...(script.acp?.images ? { promptCapabilities: { image: true } } : {}) }, authMethods: [] } });
    } else if (method === 'session/new') {
      if (script.acp?.holdNew) await released(script.acp.holdNew);
      sessionId = `ses_standin${process.pid}`;
      send({ id, result: { sessionId, configOptions: configOptions(models, selection) } });
      announceCommands();
    } else if (method === 'session/fork') {
      if ((script.acp?.refuse ?? []).includes(method)) return send({ id, error: { code: -32602, message: `Invalid params: session not found: ${params.sessionId}` } });
      sessionId = `ses_fork${process.pid}`;
      send({ id, result: { sessionId, configOptions: configOptions(models, selection) } });
      announceCommands();
    } else if (method === 'session/load' && children.has(params.sessionId)) {
      send({ id, result: { configOptions: configOptions(models, selection) } });
    } else if (method === 'session/close') {
      const child = children.get(params.sessionId);
      if (!child) return send({ id, error: { code: -32602, message: `Invalid params: session not found: ${params.sessionId}` } });
      send({ id, result: {} });
      const { update: _update, error: _error, ...ids } = child;
      notifyOf({ method: 'opencode/session/child_update', params: { ...ids, type: 'status', status: 'interrupted' } });
    } else if (method === 'session/resume' || method === 'session/load') {
      if ((script.acp?.refuse ?? []).includes(method)) return send({ id, error: { code: -32602, message: `Invalid params: session not found: ${params.sessionId}` } });
      sessionId = params.sessionId;
      resumed = true;
      if (method === 'session/load') {
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Replayed prompt' } } } });
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Replayed reply' } } } });
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'replayed', title: 'Replayed tool', kind: 'read', status: 'completed' } } });
      }
      send({ id, result: { configOptions: configOptions(models, selection) } });
      announceCommands();
    } else if (method === 'session/set_config_option') {
      if (script.acp?.holdConfig) await released(script.acp.holdConfig);
      const { configId, value } = params;
      if (configId === 'model') {
        const model = models.find((m) => `${m.providerID}/${m.id}` === value);
        if (!model) return send({ id, error: { code: -32602, message: `Invalid model: ${value}` } });
        selection = { ...selection, model, variant: model === selection.model ? selection.variant : undefined };
      } else if (configId === 'effort') {
        if (value !== 'default' && !(selection.model?.variants ?? []).includes(value)) return send({ id, error: { code: -32602, message: `Invalid effort: ${value}` } });
        selection = { ...selection, variant: value };
      } else if (configId === 'mode') {
        if (!primaryAgents.some((a) => a.value === value)) return send({ id, error: { code: -32602, message: `Invalid mode: ${value}` } });
        selection = { ...selection, mode: value };
      } else {
        return send({ id, error: { code: -32602, message: `Invalid config option: ${configId}` } });
      }
      send({ id, result: { configOptions: configOptions(models, selection) } });
    } else if (method === 'session/cancel') {
      if (running) {
        running.cancelled = true;
        running.stop();
      }
    } else if (method === 'session/prompt') {
      if (running) return send({ id, error: { code: -32603, message: 'session is busy' } });
      if (prompts === 0) {
        const text = (params?.prompt ?? []).map((block) => block.text ?? '').join('');
        const endOf = (start) => (text.includes(start) ? text.lastIndexOf(start) + start.length : -1);
        prompted = Object.entries(script.acp?.promptTurns ?? {})
          .filter(([start]) => endOf(start) >= 0)
          .sort(([a], [b]) => endOf(b) - endOf(a))[0]?.[1];
      }
      const turn = toolLess ? nextToolLessTurn(scriptPath, script.acp?.toolLessTurns) : (turns()[prompts++] ?? { chunks: [] });
      const current = { cancelled: false };
      current.stopped = new Promise((resolve) => (current.stop = resolve));
      running = current;
      const hold = (name) => Promise.race([released(name), current.stopped]);
      let rejected = false;
      for (const text of turn.chunks ?? []) {
        if (rejected || current.cancelled) break;
        if (typeof text === 'object') {
          if (text.hold) await hold(text.hold);
          if (current.cancelled) break;
          if (text.elicit) await elicit(text.elicit, text.from);
          if (text.permission && !(await askPermission(text.permission, text.from, text.options))) rejected = true;
          if (text.update) send({ method: 'session/update', params: { sessionId, update: text.update } });
          if (text.loomTool) {
            const used = useLoomTool(text.loomTool);
            if (!text.loomTool.unawaited) await used;
          }
          if (text.notify) notifyOf(text.notify);
          if (text.switchMode) {
            selection = { ...selection, mode: text.switchMode };
            send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'config_option_update', configOptions: configOptions(models, selection) } } });
          }
          if (text.bigOutput) {
            const { toolCallId, bytes } = text.bigOutput;
            const output = 'HEAD>' + 'x'.repeat(bytes - 10) + '<TAIL';
            send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: output } }] } } });
          }
          continue;
        }
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
      }
      if (!rejected && !current.cancelled && turn.hold) await hold(turn.hold);
      running = undefined;
      if (turn.cost !== undefined) cost = turn.cost;
      const model = selection.model ? { providerID: selection.model.providerID, id: selection.model.id } : undefined;
      recordUsage(sessionId, { model, tokens: turn.tokens, ...(turn.cost !== undefined ? { cost } : {}) });
      if ((turn.used || turn.cost !== undefined) && selection.model?.context) {
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: turn.used ?? 0, size: selection.model.context, cost: { amount: cost, currency: 'USD' } } } });
      }
      const usage = turn.tokens ? { usage: { totalTokens: Object.values(turn.tokens).reduce((a, b) => a + b, 0), ...turn.tokens } } : {};
      if (rejected || current.cancelled) return send({ id, result: { stopReason: 'cancelled', ...usage } });
      if (turn.error) send({ id, error: { code: -32603, message: turn.error } });
      else send({ id, result: { stopReason: 'end_turn', ...usage } });
      if (turn.after) await play(turn.after);
      for (const record of turn.records ?? []) {
        const id = record.id === '$ROOT' ? sessionId : record.id;
        const parentID = record.parentId === '$ROOT' ? sessionId : record.parentId;
        recordUsage(id, { parentID, model: record.model ?? model, tokens: record.tokens, cost: record.cost });
      }
    } else if (id !== undefined) {
      send({ id, error: { code: -32601, message: `opencode stand-in: unscripted method ${method}` } });
    }
  });
  lines.on('close', () => {
    if (script.acp?.writeOnExit) writeFileSync(join(process.cwd(), script.acp.writeOnExit), 'written on the way out\n');
    process.exit(0);
  });
}

function callLoomTool(servers, { name, arguments: args = {}, token }) {
  const server = servers.find((s) => s.name === 'loom');
  if (!server) return Promise.resolve({ text: 'no Loom MCP server', isError: true });
  const env = { ...process.env, ...Object.fromEntries((server.env ?? []).map((v) => [v.name, v.value])), ...(token ? { LOOM_SESSION_TOKEN: token } : {}) };
  const child = spawn(server.command, server.args, { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const write = (message) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  return new Promise((resolve) => {
    createInterface({ input: child.stdout }).on('line', (line) => {
      const reply = JSON.parse(line);
      if (reply.id !== 2) return;
      child.stdin.end();
      resolve(reply.error ? { text: reply.error.message, isError: true } : { text: reply.result.content.map((c) => c.text ?? `[${c.mimeType} ${Buffer.from(c.data, 'base64')}]`).join(''), isError: reply.result.isError === true });
    });
    write({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'opencode' } } });
    write({ method: 'notifications/initialized' });
    write({ id: 2, method: 'tools/call', params: { name, arguments: args } });
  });
}

function configOptions(models, { model, variant, mode }) {
  const variants = model?.variants ?? [];
  const title = (id) => id.split(/[_-]/).map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part)).join(' ');
  return [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: model ? `${model.providerID}/${model.id}` : '',
      options: models.map((m) => ({ value: `${m.providerID}/${m.id}`, name: `${m.providerID}/${m.name}` })),
    },
    ...(variants.length
      ? [
          {
            id: 'effort',
            name: 'Effort',
            description: 'Available effort levels for this model',
            category: 'thought_level',
            type: 'select',
            currentValue: variant && variants.includes(variant) ? variant : 'default',
            options: [...new Set([...variants, 'default'])].map((value) => ({ value, name: title(value) })),
          },
        ]
      : []),
    ...(primaryAgents.length ? [{ id: 'mode', name: 'Session Mode', category: 'mode', type: 'select', currentValue: mode ?? primaryAgents[0].value, options: primaryAgents }] : []),
  ];
}

function released(name) {
  const file = join(dirname(scriptPath), `release-${name}`);
  return new Promise((resolve) => {
    const check = () => (existsSync(file) ? resolve() : setTimeout(check, 20));
    check();
  });
}
