import { describe, expect, it } from 'vitest';
import { addressOf, isLocalSite, siteOf } from '../../src/shared/browser';

describe('an address typed in the Browser Panel', () => {
  it.each([
    ['3000', 'http://localhost:3000/'],
    [':3000', 'http://localhost:3000/'],
    ['localhost:3000/cart?a=1', 'http://localhost:3000/cart?a=1'],
    ['app.localhost', 'http://app.localhost/'],
    ['127.0.0.1:80', 'http://127.0.0.1/'],
    ['devbox', 'http://devbox/'],
    ['devbox.tail1234.ts.net:8080', 'http://devbox.tail1234.ts.net:8080/'],
    ['example.com/docs', 'https://example.com/docs'],
    [' HTTPS://Example.com ', 'https://example.com/'],
  ])('reads %j as %s', (typed, address) => expect(addressOf(typed)).toBe(address));

  it.each(['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'about:blank', 'chrome://gpu', 'loom-html://1/2', 'mailto:a@b.c', 'view-source:http://localhost', '', 'http://', '99999999'])('refuses %j', (typed) =>
    expect(() => addressOf(typed)).toThrow(),
  );
});

describe('a site', () => {
  it('is an exact host name, whatever the scheme, port, account or closing dot', () => {
    expect(siteOf('https://Example.com.:8443/a')).toBe('example.com');
    expect(siteOf('https://localhost@example.com/')).toBe('example.com');
    expect(siteOf('about:blank')).toBeUndefined();
  });

  it.each(['http://localhost:1', 'http://a.localhost', 'http://127.0.0.1', 'http://127.9.9.9', 'http://2130706433', 'http://[::1]:3000', 'http://localhost.'])('%s is local', (address) => expect(isLocalSite(siteOf(address)!)).toBe(true));

  it.each(['http://localhost.example.com', 'http://127.example.com', 'http://127.0.0.1.nip.io', 'http://notlocalhost', 'http://0.0.0.0', 'http://10.0.0.1', 'http://devbox.ts.net'])('%s is not', (address) => expect(isLocalSite(siteOf(address)!)).toBe(false));
});
