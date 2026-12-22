import type { Session } from '../shared/api';

export function quitQuestion(sessions: readonly Pick<Session, 'status' | 'runningUserCommands'>[]): string | null {
  const working = sessions.filter((s) => s.status === 'working' || s.runningUserCommands).length;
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
    if (asking) {
      event.preventDefault();
      return;
    }
    const message = options.question();
    if (message === null) return;
    event.preventDefault();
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
