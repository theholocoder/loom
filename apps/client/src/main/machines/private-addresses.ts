import { lookup } from 'node:dns/promises';
import { BlockList, isIP, isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { UserError } from '../../shared/errors';

const PRIVATE_IPV4 = new BlockList();
for (const [network, prefix] of [
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const)
  PRIVATE_IPV4.addSubnet(network, prefix, 'ipv4');

const PRIVATE_IPV6 = new BlockList();
PRIVATE_IPV6.addAddress('::1', 'ipv6');
PRIVATE_IPV6.addSubnet('fc00::', 7, 'ipv6');
PRIVATE_IPV6.addSubnet('fe80::', 10, 'ipv6');

const IPV4_MAPPED = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i;

export function plainAddress(address: string): string {
  const mapped = IPV4_MAPPED.exec(address)?.[1];
  return mapped && isIPv4(mapped) ? mapped : address;
}

export function isPrivateAddress(address: string | undefined): boolean {
  if (!address) return false;
  const plain = plainAddress(address);
  const [unzoned = ''] = plain.split('%');
  const version = isIP(unzoned);
  if (version === 4) return PRIVATE_IPV4.check(unzoned, 'ipv4');
  return version === 6 && PRIVATE_IPV6.check(unzoned, 'ipv6');
}

export function networkOf(address: string): string {
  const [unzoned = ''] = address.split('%');
  if (isIP(unzoned) !== 6) return address;
  const groups = new URL(`http://[${unzoned}]`).hostname.slice(1, -1).split('::');
  const [start = '', end] = groups;
  const before = start ? start.split(':') : [];
  const after = end ? end.split(':') : [];
  const all = [...before, ...Array.from({ length: end === undefined ? 0 : 8 - before.length - after.length }, () => '0'), ...after];
  return all.slice(0, 4).join(':');
}

export async function privateAddressesOf(host: string): Promise<string[]> {
  const found = isIP(host)
    ? [host]
    : await lookup(host, { all: true }).then(
        (answers) => answers.map(({ address }) => address),
        () => {
          throw new UserError(`Loom can't find a machine named ${host}.`);
        },
      );
  const reachable = found.filter(isPrivateAddress);
  if (reachable.length === 0) throw new UserError(`${host} isn't on a private network. Loom links machines over a local network or Tailscale only.`);
  return reachable;
}

const VIRTUAL_INTERFACE = /^(docker|br-|veth|virbr|vmnet|vboxnet|vEthernet)/i;

export function ownPrivateAddresses(): string[] {
  const found = Object.entries(networkInterfaces())
    .filter(([name]) => !VIRTUAL_INTERFACE.test(name))
    .flatMap(([, addresses]) => addresses ?? [])
    .filter(({ internal, address }) => !internal && isPrivateAddress(address) && !/^fe80:/i.test(address));
  const ipv4First = [...found.filter(({ family }) => family === 'IPv4'), ...found.filter(({ family }) => family !== 'IPv4')];
  return [...new Set(ipv4First.map(({ address }) => address))];
}
