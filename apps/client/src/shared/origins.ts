export function parseRemote(url: string): { host: string; repository: string } | undefined {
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
const PASSWORD_IN_SCP_ORIGIN = /^[^@/]*:[^@/]*@(?=[^/]*:)/;

export function withoutCredentials(origin: string): string {
  const network = NETWORK_ORIGIN.exec(origin);
  if (!network) return origin.replace(PASSWORD_IN_SCP_ORIGIN, '');
  const [, scheme, credentials, place] = network as unknown as [string, string, string | undefined, string];
  const user = /^ssh:/i.test(scheme) ? credentials?.split(/:|%3a/i)[0] : undefined;
  const shown = `${scheme}${user ? `${user}@` : ''}${place}`;
  return parseRemote(shown) ? shown : `${scheme}${place.slice(place.lastIndexOf('@') + 1)}`;
}
