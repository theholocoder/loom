import { describe, expect, it } from 'vitest';
import { originIdentity, withoutCredentials } from '../../src/shared/origins';

describe('the origin of a Project', () => {
  it.each([
    ['https://github.com/acme/app.git', 'https://github.com/acme/app.git'],
    ['https://someone:hunter2@github.com/acme/app.git', 'https://github.com/acme/app.git'],
    ['https://hunter2@github.com/acme/app', 'https://github.com/acme/app'],
    ['https://someone:hunt@er2@github.com/acme/app', 'https://github.com/acme/app'],
    ['https://someone:hunt/er2@github.com/acme/app', 'https://github.com/acme/app'],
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

  it('has no identity when its address is malformed', () => {
    expect(originIdentity('https://git.example.com/%zz')).toBeNull();
  });
});
