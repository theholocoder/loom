import { describe, expect, it } from 'vitest';
import { originIdentity, withoutCredentials } from '../../src/shared/origins';

describe('the origin of a Project', () => {
  it.each([
    ['https://github.com/acme/app.git', 'https://github.com/acme/app.git'],
    ['https://someone:hunter2@github.com/acme/app.git', 'https://github.com/acme/app.git'],
    ['https://hunter2@github.com/acme/app', 'https://github.com/acme/app'],
    ['https://someone:hunt@er2@github.com/acme/app', 'https://github.com/acme/app'],
    ['https://someone:hunt/er2@github.com/acme/app', 'https://github.com/acme/app'],
    ['https://someone:hunter2#x@github.com/acme/app', 'https://github.com/acme/app'],
    ['https://someone:hunter2?@github.com/acme/app', 'https://github.com/acme/app'],
    ['https://someone:hunt/er2?x@github.com/acme/app', 'https://github.com/acme/app'],
    ['https://someone:hunter2@', 'https://'],
    ['gcrypt::https://someone:hunter2@github.com/acme/app', 'gcrypt::https://github.com/acme/app'],
    ["ext::sh -c 'connect someone:hunter2'", 'ext::'],
    ['someone:hunter2@github.com/acme/app', 'github.com/acme/app'],
    ['u:hunter2@git.example.com:app', 'git.example.com:app'],
    ['u:hunter2@github.com/acme/app', 'github.com/acme/app'],
    ['someone:hunt/er2@git.example.com:app', 'git.example.com:app'],
    ['someone:hunt@er2@git.example.com:app', 'git.example.com:app'],
    ['someone:hunter2@git.example.com:acme/app@2.git', 'git.example.com:acme/app@2.git'],
    ['C:\\repos\\a@b/app', 'C:\\repos\\a@b/app'],
    ['/srv/a:b@c/app.git', '/srv/a:b@c/app.git'],
    ['https://github.com/acme/app?token=hunter2#hunter2', 'https://github.com/acme/app'],
    ['https://git.example.com/@acme/app', 'https://git.example.com/@acme/app'],
    ['ssh://git:hunter2@git.example.com:2222/app.git', 'ssh://git@git.example.com:2222/app.git'],
    ['ssh://git%3Ahunter2@git.example.com/app.git', 'ssh://git@git.example.com/app.git'],
    ['someone:hunter2@git.example.com:app.git', 'git.example.com:app.git'],
    ['git@github.com:acme/app.git', 'git@github.com:acme/app.git'],
    ['github.com:acme/app@2.git', 'github.com:acme/app@2.git'],
    ['/srv/git/app.git', '/srv/git/app.git'],
    ['C:\\repos\\app', 'C:\\repos\\app'],
  ])('%s is kept as %s', (origin, kept) => {
    expect(withoutCredentials(origin)).toBe(kept);
  });

  it.each(['codecommit::us-east-1://someone@billing', 'gcrypt::git@git.example.com:acme/billing', 'gcrypt::https://github.com/acme/billing'])('has no identity behind a remote helper, as in %s', (origin) => {
    expect(originIdentity(origin)).toBeNull();
    expect(originIdentity(withoutCredentials(origin))).toBeNull();
  });

  it('has no identity when its address is malformed', () => {
    expect(originIdentity('https://git.example.com/%zz')).toBeNull();
  });
});
