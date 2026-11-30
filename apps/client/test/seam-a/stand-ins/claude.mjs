import { appendFileSync, readFileSync } from 'node:fs';

const [scriptPath, ...args] = process.argv.slice(2);
const script = JSON.parse(readFileSync(scriptPath, 'utf8'));
appendFileSync(`${scriptPath}.log`, JSON.stringify(args) + '\n');

if (args[0] === '--version') {
  process.stdout.write(`${script.version} (Claude Code)\n`);
} else if (args[0] === 'auth' && args[1] === 'status' && args[2] === '--json') {
  process.stdout.write(JSON.stringify({ loggedIn: script.signedIn, authMethod: script.signedIn ? 'claude.ai' : 'none', apiProvider: 'firstParty' }, null, 2) + '\n');
  process.exitCode = script.signedIn ? 0 : 1;
} else {
  process.stderr.write(`claude stand-in: unexpected arguments ${JSON.stringify(args)}\n`);
  process.exitCode = 2;
}
