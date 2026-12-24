import { createPrivateKey, generateKeyPairSync, X509Certificate, type KeyObject } from 'node:crypto';
import { chmod, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { UserError } from '../../shared/errors';
import { selfSignedCertificate } from './certificate';

export const MACHINE_KEY_FILE = 'machine-key.pem';

const OWNER_ONLY = 0o600;

export type PublicKey = string & { readonly __brand: 'PublicKey' };

export interface Identity {
  pem: string;
  publicKey: PublicKey;
}

export function publicKeyText(key: KeyObject): PublicKey {
  return key.export({ type: 'spki', format: 'der' }).toString('base64') as PublicKey;
}

export async function loadIdentity(userDataDir: string): Promise<Identity> {
  const path = join(userDataDir, MACHINE_KEY_FILE);
  let pem: string;
  try {
    if (process.platform !== 'win32') await chmod(path, OWNER_ONLY);
    pem = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw unreadable(error);
    pem = await makeIdentity(path);
  }
  try {
    const certificate = new X509Certificate(pem);
    if (!certificate.checkPrivateKey(createPrivateKey(pem))) throw new Error('the key and its certificate differ');
    return { pem, publicKey: publicKeyText(certificate.publicKey) };
  } catch (error) {
    throw unreadable(error);
  }
}

async function makeIdentity(path: string): Promise<string> {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = `${privateKey.export({ type: 'pkcs8', format: 'pem' }) as string}${selfSignedCertificate(privateKey, publicKey)}`;
  const partial = `${path}.partial`;
  await rm(partial, { force: true });
  const file = await open(partial, 'wx', OWNER_ONLY);
  try {
    await file.writeFile(pem);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(partial, path);
  return pem;
}

function unreadable(cause: unknown): UserError {
  return new UserError(`Loom can't read this machine's key, ${MACHINE_KEY_FILE} in its data folder. If you delete that file, Loom makes a new key, and you link your machines again.`, { cause });
}
