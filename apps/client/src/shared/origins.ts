const REMOTE_HELPER = /^([a-z0-9][a-z0-9+.-]*::)(.*)$/is;

export function parseRemote(url: string): { host: string; repository: string } | undefined {
  if (REMOTE_HELPER.test(url)) return undefined;
  let host: string;
  let path: string;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'file:' || !parsed.hostname) return undefined;
      host = parsed.hostname;
      path = decodeURIComponent(parsed.pathname);
    } catch {
      return undefined;
    }
  } else {
    // scp-like syntax; a one-letter "host" is a Windows drive (C:\code\repo).
    const scp = /^(?:[^@/]+@)?([^/:]{2,}):(.+)$/.exec(url);
    if (!scp) return undefined;
    host = scp[1]!;
    path = scp[2]!;
  }
  const repository = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  return repository ? { host: host.toLowerCase(), repository } : undefined;
}

export function originIdentity(remoteUrl: string): string | null {
  const remote = parseRemote(remoteUrl);
  return remote ? `${remote.host}/${remote.repository.toLowerCase()}` : null;
}

const NETWORK_ORIGIN = /^([a-z][a-z0-9+.-]*:\/\/)(?:([^/?#]*)@)?([^?#]*)/i;
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const WINDOWS_DRIVE = /^[a-z]:(?![^/\\]*@)/i;
const PASSWORD_BEFORE_A_PLACE = /^[^/]*:.*@(?=[^/:@]+[:/].)/s;

export function withoutCredentials(origin: string): string {
  const helped = REMOTE_HELPER.exec(origin);
  if (helped) return `${helped[1]}${ANY_SCHEME.test(helped[2]!) ? withoutCredentials(helped[2]!) : ''}`;
  const network = NETWORK_ORIGIN.exec(origin);
  if (!network) return WINDOWS_DRIVE.test(origin) ? origin : origin.replace(PASSWORD_BEFORE_A_PLACE, '');
  const [, scheme, credentials, place] = network as unknown as [string, string, string | undefined, string];
  const user = /^ssh:/i.test(scheme) ? credentials?.split(/:|%3a/i)[0] : undefined;
  const shown = `${scheme}${user ? `${user}@` : ''}${place}`;
  if (parseRemote(shown) || !origin.includes('@')) return shown;
  const afterCredentials = `${scheme}${origin.slice(origin.lastIndexOf('@') + 1).replace(/[?#].*/s, '')}`;
  return parseRemote(afterCredentials) ? afterCredentials : scheme;
}
