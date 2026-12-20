import type { Session } from '../../shared/api';
import { BridgeRequestError } from '../environments/bridge-connection';
import type { SessionEnvironment } from './sessions';

export const READ_FILE_TIMEOUT_MS = 30_000;

export function rootsOf(session: Session, environment: SessionEnvironment): string[] {
  return [session.workingCopy.path, environment.tempDir()];
}

export function localFileRefusal(what: 'images' | 'pages', path: string, error: unknown, otherFolders: string[] = []): string {
  if (!(error instanceof BridgeRequestError)) return (error as Error).message;
  if (error.code === 'outside') return `${path} is outside the folders Loom shows ${what} from: ${['the working copy and the temp directory', ...otherFolders].join(', and ')}`;
  if (error.code === 'read_failed') return `${path} can't be read (${error.message})`;
  return error.message;
}
