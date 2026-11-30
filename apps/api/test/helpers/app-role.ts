// Row level security tests: the test database connects as a superuser, which skips every policy, so a test that doesn't
// switch roles passes whatever the policy says.
import { SQL } from "bun";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { date, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { client, db, type Tx } from "../../src/kernel/db";
import { budget } from "./perf";

/**
 * Switches `tx`, until it ends, to `recon_app_probe` (NOLOGIN, no BYPASSRLS, DML on every table of the current schema and of pgboss,
 * EXECUTE on recon_ensure_month_partitions, recon_analyze_month_partitions, recon_analyze_table, recon_source_day_closed,
 * recon_connector_used_by, recon_source_due, recon_category_used_by, recon_tables_read, recon_pull_refusals, recon_table_days_signed and recon_source_closed_days as db:migrate grants APP_DB_ROLE), creating it when missing. Temp tables get no grant from here: a test grants on its own.
 */
export async function asAppRole(tx: Tx): Promise<void> {
  await tx.execute(sql.raw(`do $$
begin
  begin
    create role recon_app_probe nologin nosuperuser nobypassrls;
  exception when duplicate_object or unique_violation then null; -- another test file made it first
  end;
  alter role recon_app_probe nologin nosuperuser nobypassrls;
  execute format('grant usage on schema %I to recon_app_probe', current_schema());
  execute format('grant select, insert, update, delete on all tables in schema %I to recon_app_probe', current_schema());
  execute format('grant execute on function %I.recon_ensure_month_partitions(regclass, date, int) to recon_app_probe', current_schema());
  execute format('grant execute on function %I.recon_analyze_month_partitions(regclass, date, date, int) to recon_app_probe', current_schema());
  execute format('grant execute on function %I.recon_analyze_table(regclass, int) to recon_app_probe', current_schema());
  execute format('grant execute on function %I.recon_source_day_closed(uuid, uuid, date) to recon_app_probe', current_schema());
  execute format('grant execute on function %I.recon_connector_used_by(uuid[]) to recon_app_probe', current_schema());
  execute format('grant execute on function %I.recon_source_due(uuid[], uuid[]) to recon_app_probe', current_schema());
  execute format('grant execute on function %I.recon_category_used_by(uuid[]) to recon_app_probe', current_schema());
  execute format('grant execute on function %I.recon_tables_read(text[]) to recon_app_probe', current_schema());
  execute format('grant execute on function %I.recon_pull_refusals(text, text, timestamptz) to recon_app_probe', current_schema());
  execute format('grant execute on function %I.recon_table_days_signed(text, text[], date[]) to recon_app_probe', current_schema());
  execute format('grant execute on function %I.recon_source_closed_days(uuid, uuid, date) to recon_app_probe', current_schema());
  -- pg-boss's tables, as db:migrate grants APP_DB_ROLE: a run queues its dashboard rollup in its own transaction
  if exists (select 1 from pg_namespace where nspname = 'pgboss') then
    grant usage on schema pgboss to recon_app_probe;
    grant select, insert, update, delete on all tables in schema pgboss to recon_app_probe;
    grant usage, select on all sequences in schema pgboss to recon_app_probe;
  end if;
end
$$`));
  await tx.execute(sql`set local role recon_app_probe`);
}

/**
 * A space-owned table for policy tests, as a test creates it in pg_temp (`create temp table probe …`); declared here
 * because src/ allows tables only in a module's schema.ts and queries only through the builder.
 */
export const probe = pgTable("probe", { spaceId: uuid("space_id").notNull(), ref: text("ref").notNull() });

/** A second space-owned table for the index test (`create temp table probe_ix …`), declared here for the same reason. */
export const probeIx = pgTable("probe_ix", { spaceId: uuid("space_id").notNull(), x: integer("x").notNull() });

/**
 * A domain table partitioned by month of business_date, as Plan 2+ declares one (`part_probe`, created and dropped by
 * kernel/tests/integration/partitions.test.ts), declared here for the same reason.
 */
export const partProbe = pgTable("part_probe", { spaceId: uuid("space_id").notNull(), ref: text("ref").notNull(), businessDate: date("business_date").notNull() });

/**
 * A Drizzle pool whose every connection is `recon_app_probe` (startup parameter `role`), as a worker's `workerDb` is the
 * app role: a job handler run on it meets row level security. Close it with `.$client.close()`.
 */
export async function appRoleDb() {
  await db.transaction((tx) => asAppRole(tx)); // the role and its grants, on the tables there now
  return drizzle({ client: new SQL(process.env.DATABASE_URL!, { max: 4, connection: { role: "recon_app_probe", statement_timeout: budget(30_000), idle_in_transaction_session_timeout: 10_000 } }) });
}

/**
 * Inside `tx` (the caller rolls it back): makes `recon_owner_probe` (NOLOGIN, no superuser, no BYPASSRLS, SELECT on
 * every table of the current schema) the owner of function `signature` ("name(arg types)"), as a production schema
 * owner is: forced row level security applies to the function's own queries. With `become`, `tx` then runs as that
 * role too (to show what its queries see without the function).
 */
export async function ownedByNonBypassingRole(tx: Tx, signature: string, become = false): Promise<void> {
  await tx.execute(sql.raw(`do $$
begin
  begin
    create role recon_owner_probe nologin nosuperuser nobypassrls;
  exception when duplicate_object or unique_violation then null; -- another test made it first
  end;
  alter role recon_owner_probe nologin nosuperuser nobypassrls;
  execute format('grant usage on schema %I to recon_owner_probe', current_schema());
  execute format('grant select on all tables in schema %I to recon_owner_probe', current_schema());
end
$$`));
  if (!/^[a-z_]+\([a-z0-9_, [\]]*\)$/.test(signature)) throw new Error(`ownedByNonBypassingRole: not a function signature: ${signature}`);
  await tx.execute(sql.raw(`alter function ${signature} owner to recon_owner_probe`));
  if (become) await tx.execute(sql`set local role recon_owner_probe`);
}

/**
 * Runs `fn` while recon_category_used_by answers no row at all (a count that misses every recon, as 0086 did for a
 * production owner outside the caller's spaces), then puts the function back exactly as it was (pg_get_functiondef;
 * create or replace keeps its owner and grants).
 */
export async function withBlindCategoryCount<T>(fn: () => Promise<T>): Promise<T> {
  const [{ def }] = (await client`select pg_get_functiondef('recon_category_used_by(uuid[])'::regprocedure) as def`) as [{ def: string }];
  await client.unsafe(`create or replace function recon_category_used_by(ids uuid[]) returns table (category_id uuid, recons int)
language sql stable as $f$ select null::uuid, 0 where false $f$`);
  try {
    return await fn();
  } finally {
    await client.unsafe(def);
  }
}
