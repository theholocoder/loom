import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

const [scriptPath, ...args] = process.argv.slice(2);
appendFileSync(`${scriptPath}.log`, JSON.stringify(args) + '\n');
const script = JSON.parse(readFileSync(scriptPath, 'utf8'));
const save = () => {
  writeFileSync(`${scriptPath}.tmp`, JSON.stringify(script));
  renameSync(`${scriptPath}.tmp`, scriptPath);
};
const running = () => script.containers.filter((c) => c.State.Running);
const inspectable = (id) => {
  const container = byId(id);
  return container && !container.GoneBeforeInspect ? container : undefined;
};
const byId = (id) => script.containers.find((c) => c.Id === id || c.Id.startsWith(id) || c.Name === `/${id}`);

if (script.daemonDown) {
  process.stderr.write('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n');
  process.exit(1);
}
const [command, ...rest] = args;
if (command === 'ps' && rest.includes('-q')) {
  process.stdout.write(running().map((c) => `${c.Id}\n`).join(''));
} else if (command === 'inspect') {
  const ids = rest.filter((a) => !a.startsWith('-'));
  const found = ids.map(inspectable);
  process.stdout.write(JSON.stringify(found.filter(Boolean)));
  for (const [at, id] of ids.entries()) if (!found[at]) process.stderr.write(`Error: No such object: ${id}\n`);
  if (found.some((c) => !c)) process.exit(1);
} else if (command === 'stop') {
  for (const id of rest.filter((a) => !a.startsWith('-'))) {
    const container = byId(id);
    if (!container) {
      process.stderr.write(`Error response from daemon: No such container: ${id}\n`);
      process.exit(1);
    }
    container.State.Running = false;
    const workingDir = container.Config.Labels['com.docker.compose.project.working_dir'];
    appendFileSync(`${scriptPath}.stops`, JSON.stringify({ id: container.Id, workingDirThere: workingDir ? existsSync(workingDir) : null }) + '\n');
    process.stdout.write(`${id}\n`);
  }
  save();
} else {
  process.stderr.write(`docker stand-in: unexpected ${args.join(' ')}\n`);
  process.exit(2);
}
