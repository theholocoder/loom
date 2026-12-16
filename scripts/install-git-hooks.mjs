import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const lefthook = createRequire(import.meta.url).resolve('lefthook/bin/index.js');
const install = spawnSync(process.execPath, [lefthook, 'install'], { stdio: 'inherit' });

if (install.status !== 0) {
  console.warn('\nThe git hooks were not installed, so commits and pushes are not linted or typechecked here. See lefthook.yml, then run `pnpm exec lefthook install`.\n');
}
