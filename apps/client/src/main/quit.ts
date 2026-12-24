import type { Session } from '../shared/api';

type Busy = Pick<Session, 'status' | 'runningUserCommands'>;

export function workingCount(sessions: readonly Busy[]): number {
  return sessions.filter((s) => s.status === 'working' || s.runningUserCommands).length;
}

export function quitQuestion(sessions: readonly Busy[]): string | null {
  const working = workingCount(sessions);
  if (working === 0) return null;
  return working === 1 ? '1 Session is working: quit and stop it?' : `${working} Sessions are working: quit and stop them?`;
}

export interface QuitGuardOptions {
  question(): string | null;
  confirm(message: string): Promise<boolean>;
  quit(): void;
}

export function guardQuit(options: QuitGuardOptions): (event: { preventDefault(): void }) => void {
  let asking = false;
  let confirmed = false;
  return (event) => {
    if (confirmed) return;
    const message = options.question();
    if (message === null) return;
    event.preventDefault();
    if (asking) return;
    asking = true;
    void options.confirm(message).then(
      (quit) => {
        asking = false;
        if (!quit) return;
        confirmed = true;
        options.quit();
      },
      () => (asking = false),
    );
  };
}
