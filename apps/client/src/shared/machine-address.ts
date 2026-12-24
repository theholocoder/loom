export const DEFAULT_LINK_PORT = 24618;

export const PORT_RULE = 'A port is a whole number from 1 to 65535.';

export const ADDRESS_RULE = 'Type an address such as 192.168.1.20, or the name of the machine.';

export interface MachineAddress {
  host: string;
  port: number;
}

export function isPort(port: unknown): port is number {
  return Number.isInteger(port) && (port as number) > 0 && (port as number) < 65536;
}

export function parseMachineAddress(text: string): MachineAddress | undefined {
  const typed = text.trim();
  const [, bracketed, name, portText] = /^(?:\[([0-9a-fA-F:.%\w-]+)\]|([\w.-]+))(?::(\d{1,5}))?$/.exec(typed) ?? [];
  const bareIpv6 = /^[0-9a-fA-F]*:[0-9a-fA-F:.]*:[0-9a-fA-F:.]*(%[\w.-]+)?$/.test(typed) ? typed : undefined;
  const host = bareIpv6 ?? bracketed ?? name;
  if (!host || host.length > 253) return undefined;
  const port = bareIpv6 || portText === undefined ? DEFAULT_LINK_PORT : Number(portText);
  return isPort(port) ? { host, port } : undefined;
}

export function machineAddressText({ host, port }: MachineAddress): string {
  if (port === DEFAULT_LINK_PORT) return host;
  return host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
}
