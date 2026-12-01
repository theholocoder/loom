import type { ApprovalPolicy } from '../../shared/api';
import { GLOBAL_FLAG_CLIS, SYSTEM_INSTALLS } from '../sessions/approvals';

const PUSHES = ['git push', 'git push *', 'git * push', 'git * push *'];

const FORGE_CLIS = ['gh *', 'glab *'];

const SYSTEM_COMMANDS = [
  'sudo *',
  'doas *',
  ...GLOBAL_FLAG_CLIS.flatMap((cli) => ['-g', '--global'].flatMap((flag) => [`${cli} ${flag} *`, `${cli} * ${flag}`, `${cli} * ${flag} *`])),
  'yarn global *',
  'uv tool install *',
  ...['pip', 'pip3'].flatMap((cli) => [`${cli} install *--user*`, `${cli} install *--break-system-packages*`]),
  ...Object.entries(SYSTEM_INSTALLS).flatMap(([cli, subs]) => subs.map((sub) => `${cli} ${sub.startsWith('-') ? `${sub}*` : sub} *`)),
];

export function askedCommands(policy: ApprovalPolicy): string[] {
  return [
    ...PUSHES,
    ...(policy.forge === 'ask' || policy.ownMergeRequest === 'ask' ? FORGE_CLIS : []),
    ...(policy.system === 'ask' ? SYSTEM_COMMANDS : []),
  ];
}
