import { describe, expect, it } from 'vitest';
import { isPrivateAddress, networkOf, plainAddress, privateAddressesOf } from '../../src/main/machines/private-addresses';
import { DEFAULT_LINK_PORT, machineAddressText, parseMachineAddress } from '../../src/shared/machine-address';

describe('the addresses Loom links over', () => {
  it.each(['10.0.0.1', '100.64.0.1', '100.127.255.254', '127.0.0.1', '169.254.1.1', '172.16.0.1', '172.31.255.254', '192.168.1.20', '::1', 'fd7a:115c:a1e0::1', 'fe80::1', 'fe80::1%eth0', '::ffff:192.168.1.20', '::FFFF:127.0.0.1'])('accepts %s', (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(['8.8.8.8', '100.63.255.255', '100.128.0.1', '172.15.0.1', '172.32.0.1', '192.167.1.1', '192.0.0.1', '198.18.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::', '2a01:cb00::1', 'ff02::1', '64:ff9b::a00:1', '::ffff:8.8.8.8', '::ffff:0808:0808', '::10.0.0.1', '2002:a00:1::', 'localhost', 'nas.local', '', undefined])(
    'refuses %s',
    (address) => {
      expect(isPrivateAddress(address)).toBe(false);
    },
  );

  it('shows an IPv4 address without its IPv6 form', () => {
    expect(plainAddress('::ffff:192.168.1.20')).toBe('192.168.1.20');
    expect(plainAddress('fd00::1')).toBe('fd00::1');
  });

  it('takes the addresses one machine can give itself as one', () => {
    expect(networkOf('192.168.1.20')).toBe('192.168.1.20');
    expect(networkOf('fd00:1:2:3::1')).toBe(networkOf('fd00:1:2:3:ffff::9'));
    expect(networkOf('fd00:1:2:3::1')).not.toBe(networkOf('fd00:1:2:4::1'));
    expect(networkOf('fe80::1%eth0')).toBe('fe80:0:0:0');
    expect(networkOf('::1')).toBe('0:0:0:0');
  });

  it('looks a name up and checks what it finds', async () => {
    const found = await privateAddressesOf('localhost');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every(isPrivateAddress)).toBe(true);
    await expect(privateAddressesOf('8.8.8.8')).rejects.toThrow("8.8.8.8 isn't on a private network");
  });
});

describe('a typed machine address', () => {
  it.each([
    ['192.168.1.20', '192.168.1.20', DEFAULT_LINK_PORT],
    [' workstation.tail1234.ts.net ', 'workstation.tail1234.ts.net', DEFAULT_LINK_PORT],
    ['workstation:4000', 'workstation', 4000],
    ['fd7a:115c:a1e0::1', 'fd7a:115c:a1e0::1', DEFAULT_LINK_PORT],
    ['[fd7a:115c:a1e0::1]:4000', 'fd7a:115c:a1e0::1', 4000],
    ['::1', '::1', DEFAULT_LINK_PORT],
  ])('reads %s', (text, host, port) => {
    expect(parseMachineAddress(text)).toEqual({ host, port });
    expect(parseMachineAddress(machineAddressText({ host, port }))).toEqual({ host, port });
  });

  it.each(['', 'https://workstation', 'work station', 'workstation:0', 'workstation:70000', 'workstation/path', 'user@workstation', `${'a'.repeat(254)}`])('refuses "%s"', (text) => {
    expect(parseMachineAddress(text)).toBeUndefined();
  });
});
