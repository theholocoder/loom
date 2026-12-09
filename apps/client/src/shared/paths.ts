export function slashed(path: string): string {
  return path.replaceAll('\\', '/').replace(/\/+$/, '');
}

export function separatorOf(path: string): '/' | '\\' {
  return path.includes('\\') && !path.includes('/') ? '\\' : '/';
}

export function samePath(a: string, b: string): boolean {
  return within(a, b) && within(b, a);
}

/** Whether `path` is `root` or under it. Either slash; a Windows drive path ignores case. An empty root contains nothing. */
export function within(path: string, root: string): boolean {
  const child = slashed(path);
  const base = slashed(root);
  if (!base) return false;
  const windows = /^[a-z]:\//i.test(base) || /^[a-z]:\//i.test(child);
  const [p, r] = windows ? [child.toLowerCase(), base.toLowerCase()] : [child, base];
  return p === r || p.startsWith(`${r}/`);
}

export function baseName(path: string): string {
  return slashed(path).split('/').at(-1) || path;
}
