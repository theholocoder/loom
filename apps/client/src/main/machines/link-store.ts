import type { MachineNumber } from '../../shared/machine-ids';
import { UserError } from '../../shared/errors';
import type { LoomDatabase } from '../storage/database';
import type { MachineLinksTable } from '../storage/schema';
import { sql, type Selectable, type Updateable } from 'kysely';
import type { PublicKey } from './identity';
import type { Hello } from './link-messages';

const ACCESS_KEY = 'machineAccess';
const RESTORES_KEY = 'machineRestoresSettled';

export interface Access {
  on: boolean;
  name?: string;
  port?: number;
}

export interface MachineLink {
  number: MachineNumber;
  publicKey: PublicKey;
  name: string;
  theirName: string;
  address: string | null;
  reachesThis: boolean;
  version: string;
  awaited: boolean;
}

const NUMBERS_PER_RESTORE = 1_000;

async function settleRestores(db: LoomDatabase, restores: number): Promise<void> {
  if (restores === ((await keptSetting<number>(db, RESTORES_KEY)) ?? 0)) return;
  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom('machine_links').where('address', 'is', null).execute();
    await trx.updateTable('machine_links').set({ reaches_this: 0 }).execute();
    await keepSetting(trx, ACCESS_KEY, { ...(await accessIn(trx)), on: false });
    const counted = await sql<{ seq: number }>`select seq from sqlite_sequence where name = 'machine_links'`.execute(trx);
    const last = Math.max(counted.rows[0]?.seq ?? 0, restores * NUMBERS_PER_RESTORE);
    await sql`delete from sqlite_sequence where name = 'machine_links'`.execute(trx);
    await sql`insert into sqlite_sequence (name, seq) values ('machine_links', ${last})`.execute(trx);
    await keepSetting(trx, RESTORES_KEY, restores);
  });
}

async function accessIn(db: LoomDatabase): Promise<Access> {
  return (await keptSetting<Access>(db, ACCESS_KEY)) ?? { on: false };
}

async function keptSetting<T>(db: LoomDatabase, key: string): Promise<T | undefined> {
  const kept = await db.selectFrom('settings').select('value').where('key', '=', key).executeTakeFirst();
  return kept && (JSON.parse(kept.value) as T);
}

async function keepSetting(db: LoomDatabase, key: string, kept: unknown): Promise<void> {
  const value = JSON.stringify(kept);
  await db
    .insertInto('settings')
    .values({ key, value })
    .onConflict((c) => c.column('key').doUpdateSet({ value }))
    .execute();
}

export class LinkStore {
  private constructor(
    private readonly db: LoomDatabase,
    private kept: Access,
    private readonly links: Map<MachineNumber, MachineLink>,
  ) {}

  static async load(db: LoomDatabase, restores: number): Promise<LinkStore> {
    await settleRestores(db, restores);
    const rows = await db.selectFrom('machine_links').selectAll().orderBy('number').execute();
    return new LinkStore(db, await accessIn(db), new Map(rows.map((row) => [row.number, linkOf(row)])));
  }

  get access(): Access {
    return this.kept;
  }

  async keepAccess(change: Partial<Access>): Promise<void> {
    const access = { ...this.kept, ...change };
    await keepSetting(this.db, ACCESS_KEY, access);
    this.kept = access;
  }

  async closeAccessEvenIfNotKept(): Promise<void> {
    this.kept = { ...this.kept, on: false };
    await this.keepAccess({ on: false });
  }

  all(): MachineLink[] {
    return [...this.links.values()];
  }

  find(number: MachineNumber): MachineLink | undefined {
    return this.links.get(number);
  }

  get(number: MachineNumber): MachineLink {
    const link = this.links.get(number);
    if (!link) throw new UserError('That machine is no longer linked.');
    return link;
  }

  allowed(key: PublicKey): MachineLink | undefined {
    return this.all().find(({ publicKey, reachesThis }) => reachesThis && publicKey === key);
  }

  async link(key: PublicKey, { name, app }: Hello, change: { address?: string; reachesThis?: true; awaited?: true }): Promise<MachineLink> {
    const given = { name, version: app, ...(change.address !== undefined && { address: change.address }), ...(change.reachesThis && { reaches_this: 1 }), ...(change.awaited && { awaited: 1 }) };
    if (!this.all().some(({ publicKey }) => publicKey === key)) await this.db.deleteFrom('machine_links').where('public_key', '=', key).execute();
    return this.keep(
      await this.db
        .insertInto('machine_links')
        .values({ public_key: key, given_name: null, address: null, reaches_this: 0, ...given })
        .onConflict((c) => c.column('public_key').doUpdateSet(given))
        .returningAll()
        .executeTakeFirstOrThrow(),
    );
  }

  async change(number: MachineNumber, change: Pick<Updateable<MachineLinksTable>, 'name' | 'given_name' | 'address' | 'version' | 'awaited'>): Promise<MachineLink> {
    this.get(number);
    return this.keep(await this.db.updateTable('machine_links').set(change).where('number', '=', number).returningAll().executeTakeFirstOrThrow());
  }

  async remove(number: MachineNumber): Promise<void> {
    this.links.delete(number);
    await this.db.deleteFrom('machine_links').where('number', '=', number).execute();
  }

  private keep(row: Selectable<MachineLinksTable>): MachineLink {
    const link = linkOf(row);
    this.links.set(link.number, link);
    return link;
  }
}

function linkOf(row: Selectable<MachineLinksTable>): MachineLink {
  return {
    number: row.number,
    publicKey: row.public_key as PublicKey,
    name: row.given_name ?? row.name,
    theirName: row.name,
    address: row.address,
    reachesThis: row.reaches_this === 1,
    awaited: row.awaited === 1,
    version: row.version,
  };
}
