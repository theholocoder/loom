import type { MachineNumber } from '../../shared/machine-ids';
import { UserError } from '../../shared/errors';
import type { LoomDatabase } from '../storage/database';
import type { MachineLinksTable } from '../storage/schema';
import { sql, type Selectable } from 'kysely';
import type { PublicKey } from './identity';
import type { Hello } from './link-messages';

const ACCESS_KEY = 'machineAccess';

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
}

const NUMBERS_SKIPPED_BY_A_RESTORE = 1_000;

export async function closeAccessAfterRestore(db: LoomDatabase): Promise<void> {
  const store = await LinkStore.load(db);
  await store.keepAccess({ on: false });
  const counted = await sql<{ seq: number }>`select seq from sqlite_sequence where name = 'machine_links'`.execute(db);
  const next = (counted.rows[0]?.seq ?? 0) + NUMBERS_SKIPPED_BY_A_RESTORE;
  await sql`delete from sqlite_sequence where name = 'machine_links'`.execute(db);
  await sql`insert into sqlite_sequence (name, seq) values ('machine_links', ${next})`.execute(db);
}

export class LinkStore {
  private constructor(
    private readonly db: LoomDatabase,
    private kept: Access,
    private readonly links: Map<MachineNumber, MachineLink>,
  ) {}

  static async load(db: LoomDatabase): Promise<LinkStore> {
    const access = await db.selectFrom('settings').select('value').where('key', '=', ACCESS_KEY).executeTakeFirst();
    const rows = await db.selectFrom('machine_links').selectAll().orderBy('number').execute();
    return new LinkStore(db, access ? (JSON.parse(access.value) as Access) : { on: false }, new Map(rows.map((row) => [row.number, linkOf(row)])));
  }

  get access(): Access {
    return this.kept;
  }

  async keepAccess(change: Partial<Access>): Promise<void> {
    const access = { ...this.kept, ...change };
    const value = JSON.stringify(access);
    await this.db
      .insertInto('settings')
      .values({ key: ACCESS_KEY, value })
      .onConflict((c) => c.column('key').doUpdateSet({ value }))
      .execute();
    this.kept = access;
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

  async link(key: PublicKey, { name, app }: Hello, change: { address?: string; reachesThis?: true }): Promise<MachineLink> {
    const given = { name, version: app, ...(change.address !== undefined && { address: change.address }), ...(change.reachesThis && { reaches_this: 1 }) };
    return this.keep(
      await this.db
        .insertInto('machine_links')
        .values({ public_key: key, given_name: null, address: null, reaches_this: 0, ...given })
        .onConflict((c) => c.column('public_key').doUpdateSet(given))
        .returningAll()
        .executeTakeFirstOrThrow(),
    );
  }

  async change(number: MachineNumber, change: Partial<Pick<MachineLinksTable, 'name' | 'given_name' | 'address' | 'version'>>): Promise<MachineLink> {
    this.get(number);
    return this.keep(await this.db.updateTable('machine_links').set(change).where('number', '=', number).returningAll().executeTakeFirstOrThrow());
  }

  async remove(number: MachineNumber): Promise<void> {
    await this.db.deleteFrom('machine_links').where('number', '=', number).execute();
    this.links.delete(number);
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
    version: row.version,
  };
}
