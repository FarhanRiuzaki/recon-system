import { SQL } from "bun";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fromBunSql, PgBoss } from "pg-boss";
import { isConnectRefusal, targetOf, withConnectRetry } from "../kernel/db-retry";
import { errorDetail } from "../kernel/errors";
import { LOCKS } from "../kernel/locks";
import { log } from "../kernel/log";

/**
 * One connection as the schema owner (MIGRATION_DATABASE_URL, else DATABASE_URL), no statement timeout; the caller
 * closes it. Reads only those two keys, so `db:migrate` runs without the app's secrets.
 */
export function migrationSql(): SQL {
  const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw new Error("Set MIGRATION_DATABASE_URL or DATABASE_URL to migrate.");
  return new SQL(url, { max: 1 });
}

/**
 * Opens `sql`'s connection with `select 1`; a refusal at connect (the server's pg_hba.conf, or the network: refused,
 * reset, timed out) is tried again, 3 attempts in all (kernel/db-retry.ts). Nothing of ours has run on it yet, so a
 * retry can't apply anything twice. The deploy's migrate container (migrations, then the system seed) starts here.
 * A pool of one keeps that connection for what follows.
 */
export async function connectMigrationSql(sql: SQL): Promise<SQL> {
  await withConnectRetry(() => sql.unsafe("select 1"), { retryIf: isConnectRefusal, target: targetOf(process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL) });
  return sql;
}

/** drizzle-kit's output (generated from every modules/<m>/schema.ts, plus custom SQL); meta/ is drizzle-kit's own. */
const DIR = join(import.meta.dir, "../../drizzle");

/**
 * Applies the pending `NNNN_name.sql` files of `dir` in name order, each in its own transaction, under a session
 * advisory lock (concurrent runners wait, then see the files as applied). Returns the names applied. An applied file
 * whose SHA-256 changed throws before anything runs. Without `db`, opens and closes a MIGRATION_DATABASE_URL connection.
 */
export async function migrate(db?: SQL, dir = DIR): Promise<string[]> {
  const pool = db ?? migrationSql();
  try {
    if (!db) await connectMigrationSql(pool);
    const conn = await pool.reserve();
    try {
      await conn`select pg_advisory_lock(${LOCKS.migrations})`;
      try {
        return await applyPending(conn, dir);
      } finally {
        // A failed unlock (a broken connection drops the lock anyway) must not hide the error above.
        await conn`select pg_advisory_unlock(${LOCKS.migrations})`.catch(() => {});
      }
    } finally {
      conn.release();
    }
  } finally {
    if (!db) await pool.close();
  }
}

async function applyPending(conn: SQL, dir: string): Promise<string[]> {
  await conn`create table if not exists schema_migrations (
    name text primary key, checksum text not null, applied_at timestamptz not null default now())`;
  const done = new Map<string, string>();
  for (const r of await conn`select name, checksum from schema_migrations`) done.set(r.name, r.checksum);
  const files = (await readdir(dir)).filter((f) => /^\d{4}_[\w-]+\.sql$/.test(f)).sort();
  const pending: { name: string; text: string; checksum: string }[] = [];
  for (const name of files) {
    const text = await Bun.file(join(dir, name)).text();
    const checksum = new Bun.CryptoHasher("sha256").update(text).digest("hex");
    if (!done.has(name)) pending.push({ name, text, checksum });
    else if (done.get(name) !== checksum) throw new Error(`migration ${name} changed after it was applied`);
  }
  for (const m of pending) {
    await conn.begin(async (tx) => {
      await tx.unsafe(m.text);
      await tx`insert into schema_migrations (name, checksum) values (${m.name}, ${m.checksum})`;
    });
    log.info({ migration: m.name }, "migration applied");
  }
  return pending.map((m) => m.name);
}

/** Creates the database `url` names when it doesn't exist, connecting to the server's `postgres` database. */
export async function createDatabase(url: string): Promise<boolean> {
  const target = new URL(url);
  const name = decodeURIComponent(target.pathname.slice(1));
  target.pathname = "/postgres";
  const server = new SQL(target.href, { max: 1 });
  try {
    const [found] = await server`select 1 from pg_database where datname = ${name}`;
    if (found) return false;
    await server.unsafe(`create database "${name.replaceAll('"', '""')}"`);
    return true;
  } finally {
    await server.close();
  }
}

/** Drops every object of the `public` schema (db:reset; the caller refuses production), then migrates it again. */
export async function resetSchema(db: SQL): Promise<string[]> {
  await db.unsafe("drop schema public cascade; create schema public;");
  return migrate(db);
}

/**
 * Installs or upgrades pg-boss's schema (`pgboss`) as the schema owner, then grants APP_DB_ROLE, when set, DML on its
 * tables, now and on the ones later pg-boss upgrades create: the app role never runs DDL, so workers start pg-boss with
 * `migrate: false` (kernel/jobs.ts). It also grants APP_DB_ROLE EXECUTE on recon_ensure_month_partitions (0009 revokes
 * it from PUBLIC), recon_analyze_month_partitions (0026), recon_analyze_table (0033), recon_source_day_closed (0042), recon_connector_used_by (0058), recon_source_due (0068), recon_category_used_by (0086), recon_tables_read and recon_pull_refusals (0088), recon_table_days_signed (0094), recon_source_closed_days (0096).
 * Opens and closes its own
 * MIGRATION_DATABASE_URL connection.
 */
export async function migrateJobs(): Promise<void> {
  const conn = migrationSql();
  try {
    await connectMigrationSql(conn);
    const boss = new PgBoss({ db: fromBunSql(conn), supervise: false, schedule: false, registerInstance: false });
    boss.on("error", (err) => log.error({ err: errorDetail(err) }, "pg-boss migration error"));
    await boss.start();
    await boss.stop({ close: false });
    const role = process.env.APP_DB_ROLE;
    if (!role) return;
    const r = `"${role.replaceAll('"', '""')}"`;
    await conn.unsafe(`grant usage on schema pgboss to ${r};
grant select, insert, update, delete on all tables in schema pgboss to ${r};
grant usage, select on all sequences in schema pgboss to ${r};
alter default privileges in schema pgboss grant select, insert, update, delete on tables to ${r};
alter default privileges in schema pgboss grant usage, select on sequences to ${r};
grant execute on function recon_ensure_month_partitions(regclass, date, int) to ${r};
grant execute on function recon_analyze_month_partitions(regclass, date, date, int) to ${r};
grant execute on function recon_analyze_table(regclass, int) to ${r};
grant execute on function recon_source_day_closed(uuid, uuid, date) to ${r};
grant execute on function recon_connector_used_by(uuid[]) to ${r};
grant execute on function recon_source_due(uuid[], uuid[]) to ${r};
grant execute on function recon_category_used_by(uuid[]) to ${r};
grant execute on function recon_tables_read(text[]) to ${r};
grant execute on function recon_pull_refusals(text, text, timestamptz) to ${r};
grant execute on function recon_table_days_signed(text, text[], date[]) to ${r};
grant execute on function recon_source_closed_days(uuid, uuid, date) to ${r};`);
  } finally {
    await conn.close();
  }
}

if (import.meta.main) {
  const applied = await migrate();
  await migrateJobs();
  log.info({ applied: applied.length }, applied.length ? "migrations done" : "no pending migrations");
}
