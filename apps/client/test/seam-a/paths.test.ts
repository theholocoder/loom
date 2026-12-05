import { describe, expect, it } from 'vitest';
import { within } from '../../src/shared/paths';

describe('within', () => {
  it('treats a Windows drive path as the same place in either case and with either slash', () => {
    expect(within('C:\\Users\\Dev\\proj\\app', 'c:/users/dev/proj')).toBe(true);
    expect(within('c:/users/dev/proj', 'C:\\Users\\Dev\\proj')).toBe(true);
    expect(within('C:\\Users\\Dev\\proj', 'c:/users/dev/proj')).toBe(true);
    expect(within('D:\\Users\\Dev\\proj\\app', 'c:/users/dev/proj')).toBe(false);
  });

  it('does not match a directory that only shares a prefix, and holds an empty root to contain nothing', () => {
    expect(within('/work/project/app', '/work/project')).toBe(true);
    expect(within('/work/project-2/app', '/work/project')).toBe(false);
    expect(within('/Work/Project/app', '/work/project')).toBe(false);
    expect(within('/work/project/app', '')).toBe(false);
    expect(within('', '')).toBe(false);
  });
});
