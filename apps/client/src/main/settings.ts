// Loom's own settings, kept as JSON values in the database's settings table.
import type { Commands, Settings as SettingsValues } from '../shared/api';
import { readSettings, SETTINGS_COMMANDS, type SettingsContext } from '../shared/settings';
import type { Agents } from './agents/registry';
import type { LoomDatabase } from './storage/database';

export interface SettingsOptions {
  /** Rejects, saying why, a worktree root no worktree could go under. */
  checkWorktreeRootFolder?: (root: string) => Promise<void>;
  agents: Pick<Agents, 'get'>;
  onSet?: { [K in keyof SettingsValues]?: () => void };
}

type SettingsCommandName = keyof typeof SETTINGS_COMMANDS;

export class Settings {
  private adopting: Promise<void> | undefined;
  private changes: Promise<unknown> = Promise.resolve();
  private readonly context: SettingsContext;
  readonly commands: { [C in SettingsCommandName]: (params: Commands[C]['params']) => Promise<SettingsValues> };

  private constructor(
    private readonly db: LoomDatabase,
    private current: SettingsValues,
    private readonly onChange: (settings: SettingsValues) => void,
    private readonly options: SettingsOptions,
  ) {
    this.context = contextOf(options);
    this.commands = Object.fromEntries(Object.keys(SETTINGS_COMMANDS).map((command) => [command, (params: never) => this.run(command as SettingsCommandName, params)])) as Settings['commands'];
  }

  /** The settings in the database, defaults for those never set. */
  static async load(db: LoomDatabase, onChange: (settings: SettingsValues) => void, options: SettingsOptions): Promise<Settings> {
    const rows = await db.selectFrom('settings').selectAll().execute();
    const stored = Object.fromEntries(rows.map((row) => [row.key, JSON.parse(row.value) as unknown]));
    return new Settings(db, readSettings(stored, contextOf(options)), onChange, options);
  }

  get value(): SettingsValues {
    return this.current;
  }

  run<C extends SettingsCommandName>(command: C, params: Commands[C]['params']): Promise<SettingsValues> {
    const changing = this.changes.then(async () => {
      const values = SETTINGS_COMMANDS[command](params as never, this.current, this.context);
      if (values.worktreeRoot !== undefined) await this.options.checkWorktreeRootFolder?.(values.worktreeRoot);
      const settings = await this.setAll(values);
      for (const key of Object.keys(values) as (keyof SettingsValues)[]) this.options.onSet?.[key]?.();
      return settings;
    });
    this.changes = changing.catch(() => {});
    return changing;
  }

  kept(): Promise<void> {
    return this.changes.then(() => {});
  }

  adoptDefaultAgent(agent: string): Promise<void> | undefined {
    if (this.current.defaultAgent !== undefined || this.adopting) return this.adopting;
    this.adopting = this.run('settings.set', { defaultAgent: agent })
      .then(
        () => {},
        (error: unknown) => console.error('could not keep the default agent:', error),
      )
      .finally(() => (this.adopting = undefined));
    return this.adopting;
  }

  /** Keeps every setting given, then tells of the change once, so no one sees only some of them. */
  private async setAll(values: Partial<SettingsValues>): Promise<SettingsValues> {
    const rows = Object.entries(values).map(([key, value]) => ({ key, value: JSON.stringify(value) }));
    if (rows.length === 0) return this.current;
    await this.db
      .insertInto('settings')
      .values(rows)
      .onConflict((c) => c.column('key').doUpdateSet((eb) => ({ value: eb.ref('excluded.value') })))
      .execute();
    this.current = { ...this.current, ...values };
    this.onChange(this.current);
    return this.current;
  }
}

function contextOf({ agents }: SettingsOptions): SettingsContext {
  return { checkAgent: (name) => void agents.get(name) };
}
