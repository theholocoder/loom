// A scripted stand-in for the user's `claude`, put on the Environment's PATH
// by the seam A harness. Usage: node claude.mjs <script.json> <args...>
// Every invocation is appended to <script.json>.log, one JSON argv per line.
//
// It fakes what Loom's Claude Code detection uses: `--version`, which prints
// the script's `version` as Claude Code does (`2.1.332 (Claude Code)`), and
// `auth status --json`, which prints whether it is `signedIn` and exits 1
// when it isn't, as Claude Code does.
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
