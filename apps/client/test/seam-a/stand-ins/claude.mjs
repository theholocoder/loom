import { appendFileSync, readFileSync } from 'node:fs';

const [scriptPath, ...args] = process.argv.slice(2);
const script = JSON.parse(readFileSync(scriptPath, 'utf8'));
appendFileSync(`${scriptPath}.log`, JSON.stringify(args) + '\n');

if (args[0] === '--version') {
  process.stdout.write(`${script.version} (Claude Code)\n`);
} else if (args[0] === 'auth' && args[1] === 'status' && args[2] === '--json') {
  const billing = script.billing ?? {};
  const subscribed = script.signedIn && billing.subscriptionType !== undefined;
  const status = { loggedIn: script.signedIn, authMethod: subscribed ? 'claude.ai' : script.signedIn ? 'api_key' : 'none', apiProvider: billing.apiProvider ?? 'firstParty' };
  process.stdout.write(JSON.stringify(subscribed ? { ...status, subscriptionType: billing.subscriptionType } : status, null, 2) + '\n');
  process.exitCode = script.signedIn ? 0 : 1;
} else if (args[0] === '-p' && args.includes('stream-json')) {
  const { type, request_id, request } = JSON.parse(readFileSync(0, 'utf8'));
  if (type !== 'control_request' || request.subtype !== 'initialize') process.exit(2);
  const agents = JSON.parse(JSON.stringify(script.agents ?? []).replaceAll('{cwd}', process.cwd()));
  const models = (script.acp?.models ?? []).map(({ value, name, efforts }) => ({ value, displayName: name, ...(efforts?.length ? { supportsEffort: true, supportedEffortLevels: efforts } : {}) }));
  process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: { agents, models } } }) + '\n');
} else {
  process.stderr.write(`claude stand-in: unexpected arguments ${JSON.stringify(args)}\n`);
  process.exitCode = 2;
}
