import { describe, expect, it } from 'vitest';
import { cloneUrl, isTickedByDefault, repositoryNameOf } from '../../src/shared/clones';

describe('the address a Project is cloned from', () => {
  it.each([
    ['https://github.com/acme/app.git', 'https://github.com/acme/app.git'],
    ['https://someone:hunter2@github.com/acme/app.git', 'https://github.com/acme/app.git'],
    ['https://hunter2@github.com/acme/app', 'https://github.com/acme/app'],
    ['https://some@one:hunt@er2@github.com/acme/app', 'https://github.com/acme/app'],
    ['HTTPS://someone:hunter2@git.example.com:8443/app.git', 'https://git.example.com:8443/app.git'],
    ['https://git.example.com/app.git?token=hunter2#hunter2', 'https://git.example.com/app.git'],
    ['ssh://git@git.example.com:2222/acme/app.git', 'ssh://git@git.example.com:2222/acme/app.git'],
    ['ssh://git:hunter2@git.example.com/acme/app.git', 'ssh://git@git.example.com/acme/app.git'],
    ['ssh://git%3Ahunter2@git.example.com/app.git', 'ssh://git@git.example.com/app.git'],
    ['ssh://git@[::1]:2222/app.git', 'ssh://git@[::1]:2222/app.git'],
    ['git@github.com:acme/app.git\n', 'git@github.com:acme/app.git'],
    ['git:acme/app.git', 'git:acme/app.git'],
    ['github.com:acme/app.git', 'github.com:acme/app.git'],
  ])('%s leaves the machine as %s', (origin, sent) => {
    expect(cloneUrl(origin)).toBe(sent);
  });

  it.each([
    '',
    '/srv/git/app.git',
    '../app.git',
    'file:///srv/git/app.git',
    'http://git.example.com/app.git',
    'git://git.example.com/app.git',
    'ext::sh -c touch% /tmp/owned',
    'https:/someone:hunter2@git.example.com/app.git',
    'https::https://git.example.com/app.git',
    '--upload-pack=touch /tmp/owned',
    '-oProxyCommand=touch:app',
    'ssh://-oProxyCommand=touch/app.git',
    'ssh://-oProxyCommand=touch@git.example.com/app.git',
    'git@-oProxyCommand=touch:app.git',
    'git@git.example.com:-app.git',
    'git@git.example.com:app\n--config=x',
    'https://someone:hunt/er2@git.example.com/app.git',
    'someone:hunter2@git.example.com:app.git',
    'C:\\repos\\app',
    'C:/repos/app',
  ])('%j is refused, and never repeated in the error', (origin) => {
    expect(() => cloneUrl(origin)).toThrow(/^Loom clones over https or ssh only\.$/);
  });

  it.each([
    ['https://github.com/acme/app.git', 'app'],
    ['https://github.com/acme/app/', 'app'],
    ['git@github.com:app.git', 'app'],
    ['git@github.com:acme/..', 'project'],
    ['git@github.com:acme/.git.git', 'project'],
    ['https://github.com/acme/GIT~1', 'project'],
    ['git@github.com:acme/a|b?.git', 'a-b-'],
  ])('%s is cloned in a folder named %s', (url, name) => {
    expect(repositoryNameOf(url)).toBe(name);
  });
});

it.each([
  ['.env', true],
  ['apps/web/.env.local', true],
  ['.envrc', false],
  ['config.local.json', false],
])('the ignored file %s is ticked by default: %s', (path, ticked) => {
  expect(isTickedByDefault({ path })).toBe(ticked);
  expect(isTickedByDefault({ path, folder: true })).toBe(false);
});
