import { createPrivateKey, createPublicKey, X509Certificate } from 'node:crypto';
import { chmodSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadIdentity, MACHINE_KEY_FILE } from '../../src/main/machines/identity';
import { tempDir } from './harness';

describe("this machine's identity", () => {
  it('is a P-256 key with a certificate it signed itself', async () => {
    const { pem, publicKey } = await loadIdentity(tempDir('loom-identity-'));

    const certificate = new X509Certificate(pem);
    expect(certificate.verify(certificate.publicKey)).toBe(true);
    expect(certificate.checkPrivateKey(createPrivateKey(pem))).toBe(true);
    expect(certificate.publicKey.asymmetricKeyDetails).toEqual({ namedCurve: 'prime256v1' });
    expect(certificate.subject).toBe('CN=Loom');
    expect(certificate.issuer).toBe('CN=Loom');
    expect(certificate.checkIssued(certificate)).toBe(true);
    expect(new Date(certificate.validFrom).getUTCFullYear()).toBe(2020);
    expect(new Date(certificate.validTo).getUTCFullYear()).toBe(9999);
    expect(publicKey).toBe(createPublicKey(pem).export({ type: 'spki', format: 'der' }).toString('base64'));
  });

  it('is made once, and only its user can read it', async () => {
    const folder = tempDir('loom-identity-');
    const made = await loadIdentity(folder);

    expect(await loadIdentity(folder)).toEqual(made);
    expect(readdirSync(folder)).toEqual([MACHINE_KEY_FILE]);
    if (process.platform !== 'win32') expect(statSync(join(folder, MACHINE_KEY_FILE)).mode & 0o777).toBe(0o600);
  });

  it.skipIf(process.platform === 'win32')('is closed to other users again when a copy left it open', async () => {
    const folder = tempDir('loom-identity-');
    await loadIdentity(folder);
    chmodSync(join(folder, MACHINE_KEY_FILE), 0o644);
    await loadIdentity(folder);
    expect(statSync(join(folder, MACHINE_KEY_FILE)).mode & 0o777).toBe(0o600);
  });

  it('is never replaced when its file is damaged, since every link would be lost with it', async () => {
    const folder = tempDir('loom-identity-');
    writeFileSync(join(folder, MACHINE_KEY_FILE), 'not a key');

    await expect(loadIdentity(folder)).rejects.toThrow(/can't read this machine's key/);
    expect(readFileSync(join(folder, MACHINE_KEY_FILE), 'utf8')).toBe('not a key');
  });

  it('gives each certificate a valid serial number', async () => {
    for (let made = 0; made < 20; made++) {
      const { pem } = await loadIdentity(tempDir('loom-identity-'));
      expect(new X509Certificate(pem).serialNumber).toMatch(/^[0-7][0-9A-F]{31}$/);
    }
  });
});
