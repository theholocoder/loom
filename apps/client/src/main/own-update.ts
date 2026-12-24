import type { Session } from '../shared/api';
import { UserError } from '../shared/errors';
import type { CannotUpdate, MachineUpdate, UpdateState } from '../shared/machines';
import { workingCount } from './quit';
import { Topic } from './topic';
import type { Updates } from './updates';

const CANNOT_UPDATE: Record<CannotUpdate, string> = {
  development: 'It runs a development build of Loom.',
  package: 'Loom was installed there without its own updates.',
  macos: "Loom doesn't update itself on macOS.",
};

export class OwnUpdate {
  readonly topic: Topic<MachineUpdate>;
  private busy: UpdateState | undefined;
  private problem: string | undefined;
  private working = 0;

  constructor(
    private readonly updates: Updates,
    private readonly cannot: CannotUpdate,
  ) {
    this.topic = new Topic(this.value());
    updates.status.changes(() => {
      if (!this.busy) this.problem = undefined;
      this.publish();
    });
  }

  sessionsChanged(sessions: readonly Session[]): void {
    const working = workingCount(sessions);
    if (working === this.working) return;
    this.working = working;
    this.publish();
  }

  install(agreedTo: number, stillAllowed: () => boolean): void {
    const { state } = this.updates.status.value;
    if (state === 'off') throw new UserError(CANNOT_UPDATE[this.cannot]);
    if (this.busy?.state === 'checking') return;
    this.checkAgreed(agreedTo);
    this.problem = undefined;
    this.show(state === 'ready' ? { state: 'restarting' } : { state: 'checking' });
    void this.go(agreedTo, stillAllowed).catch((error: unknown) => {
      this.problem = error instanceof UserError ? error.message : 'Loom could not update itself there.';
      this.show(undefined);
    });
  }

  private async go(agreedTo: number, stillAllowed: () => boolean): Promise<void> {
    if (this.updates.status.value.state !== 'ready') {
      if (!(await this.updates.look())) throw new UserError('Loom found no newer version there. If there is one, check that machine\'s internet connection.');
      if (!stillAllowed()) throw new UserError('The machine that asked for this update no longer has access.');
      this.checkAgreed(agreedTo);
    }
    this.show({ state: 'restarting' });
    await this.updates.restart({ agreed: true });
  }

  private checkAgreed(agreedTo: number): void {
    if (this.working > agreedTo) throw new UserError(this.working === 1 ? '1 Session is working there now. Try again to stop it.' : `${this.working} Sessions are working there now. Try again to stop them.`);
  }

  private show(busy: UpdateState | undefined): void {
    this.busy = busy;
    this.publish();
  }

  private publish(): void {
    this.topic.set(this.value());
  }

  private value(): MachineUpdate {
    const { value } = this.updates.status;
    const state: UpdateState = this.busy ?? (value.state === 'off' ? { state: 'off', cannot: this.cannot } : value);
    return { ...state, working: this.working, ...(this.problem !== undefined && { problem: this.problem }) };
  }
}
