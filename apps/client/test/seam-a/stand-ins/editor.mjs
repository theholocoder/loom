import { appendFileSync } from 'node:fs';

const [scriptPath, ...args] = process.argv.slice(2);
const cwd = process.platform === 'win32' ? process.cwd().replaceAll('\\', '/') : process.cwd();
appendFileSync(`${scriptPath}.log`, JSON.stringify({ args, cwd }) + '\n');
