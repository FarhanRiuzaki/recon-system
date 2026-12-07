// A feed's target table in the staging database (spec §4.4): the DDL from its definition (Create), a check of an existing
// table against it (Adopt: no DDL), one nullable column added, `deleted_at` added to a table made before it (Prepare for
// revisions) and its dedupe key changed (spec 2026-11-30 §8). SQL for another database than ours, written here from
// validated, quoted identifiers and quoted literals (boundaries.test.ts RAW_SQL_OK); never a value from a row.
import { sql } from "drizzle-orm";
import type { ImportColumn, ImportDedupeKey, ImportTable } from "@starterkit/shared/contracts/imports";
import { COLUMN_NAME, KEY_CLASHES_MAX } from "@starterkit/shared/imports";
import { DEDUPE_KEY_DEADLINE_MS } from "@starterkit/shared/body-limit";
import { SOURCE_MEMBER, STG_FILE_TABLE_NAME } from "@starterkit/shared/import-files";
import type { Tx } from "../../../kernel/db";
import { stagingNames } from "./pool";

const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;
/** A validated identifier, double-quoted ("date" and "time" are SQL words). */
function q(name: string): string {
  if (!IDENT.test(name)) throw new Error(`not an identifier: ${name}`);
  return `"${name}"`;
}
/** A string literal, its quotes doubled. */
const lit = (v: string) => `'${v.replaceAll("'", "''")}'`;

export function columnType(c: ImportColumn): string {
  switch (c.type) {
    case "varchar": return c.length ? `varchar(${c.length})` : "varchar";
    case "char": return `char(${c.length ?? 1})`;
    case "numeric": return c.precision ? `numeric(${c.precision},${c.scale ?? 0})` : "numeric";
    default: return c.type;
  }
}

/** The dedupe key as index expressions: `col`, or `upper(btrim(col))` when normalised (the engine's lookup uses the same). */
export const dedupeExprs = (t: Pick<ImportTable, "dedupe">, alias = ""): string[] =>
  t.dedupe.map((d) => (d.normalize ? `upper(btrim(${alias}${q(d.column)}))` : `${alias}${q(d.column)}`));
/** The unique index Create makes on the dedupe key (a table adopted may name its own otherwise). */
const dedupeIndexName = (table: string) => `ux_${table}_dedupe`.slice(0, 63);

/**
 * The statements that create `t` in STAGING_SCHEMA, in order (one transaction); `member`: a zip package's table, which
 * also gets source_member (the member each row was read from, spec 2026-12-01 §6).
 */
export function ddlOf(t: ImportTable, o: { member?: boolean } = {}): string[] {
  // any stg_<name> (a host feed's stg_<biller>_host is one of them)
  if (!STG_FILE_TABLE_NAME.test(t.name) || t.columns.some((c) => !COLUMN_NAME.test(c.name))) throw new Error("table or column name outside its pattern");
  const { schema, history, readonlyRole } = stagingNames();
  const table = `${q(schema)}.${q(t.name)}`;
  const cols = t.columns.map((c) => `    ${q(c.name)} ${columnType(c)}${c.required ? " NOT NULL" : ""}${c.allowed ? ` CHECK (${q(c.name)} IN (${c.allowed.map(lit).join(", ")}))` : ""}`);
  const system = [
    `    "file_history_id" uuid REFERENCES ${q(schema)}.${q(history)} ("id")`,
    `    "uuid" uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY`,
    `    "created_at" timestamptz NOT NULL DEFAULT now()`,
    `    "updated_at" timestamptz NOT NULL DEFAULT now()`,
    `    "deleted_at" timestamptz`,
    ...(o.member ? [`    ${q(SOURCE_MEMBER)} varchar`] : []),
  ];
  return [
    `CREATE TABLE ${table} (\n${[...cols, ...system].join(",\n")}\n)`,
    `CREATE INDEX ${q(`ix_${t.name}_file_history_id`.slice(0, 63))} ON ${table} ("file_history_id")`,
    `CREATE UNIQUE INDEX ${q(dedupeIndexName(t.name))} ON ${table} (${dedupeExprs(t).join(", ")})`,
    ...(readonlyRole ? [`GRANT SELECT ON ${table} TO ${q(readonlyRole)}`] : []),
  ];
}

/** Whether `name` exists in STAGING_SCHEMA. */
export async function tableExists(on: Tx, name: string): Promise<boolean> {
  const [r] = (await on.execute(sql`select to_regclass(${`${q(stagingNames().schema)}.${q(name)}`}) is not null as ok`)) as unknown as { ok: boolean }[];
  return r?.ok === true;
}

/** Runs the create statements in one transaction. */
export async function createTable(on: Tx, t: ImportTable, o: { member?: boolean } = {}): Promise<void> {
  await on.transaction(async (tx) => {
    for (const s of ddlOf(t, o)) await tx.execute(sql.raw(s));
  });
}

/** The system columns a table can't load without; `deleted_at` is added by Prepare for revisions when missing. */
const REQUIRED_SYSTEM = ["file_history_id", "uuid", "created_at", "updated_at"] as const;
const DELETED_AT = "deleted_at";

type CatalogColumn = { name: string; type: string; length: number | null; precision: number | null; scale: number | null; nullable: string };
const TYPE_OF: Record<string, ImportColumn["type"]> = {
  "character varying": "varchar", character: "char", numeric: "numeric", integer: "integer", bigint: "bigint", date: "date",
  "time without time zone": "time", "timestamp with time zone": "timestamptz",
};
/** An index's key list, compared without quotes, casts, parentheses and spaces. */
const canonical = (s: string) => s.replace(/"/g, "").replace(/::[a-z ]+/g, "").replace(/[()\s]/g, "").toLowerCase();

/** The unique index on exactly `t`'s dedupe key (as the engine queries it, no WHERE), by name; null when there is none. */
async function dedupeIndex(on: Tx, t: Pick<ImportTable, "name" | "dedupe">): Promise<string | null> {
  const indexes = (await on.execute(sql`select indexname as name, indexdef from pg_indexes where schemaname = ${stagingNames().schema} and tablename = ${t.name}`)) as unknown as { name: string; indexdef: string }[];
  const key = canonical(dedupeExprs(t).join(","));
  return indexes.find((i) => /^CREATE UNIQUE INDEX/i.test(i.indexdef) && !/\bWHERE\b/i.test(i.indexdef) && canonical(/\((.*)\)\s*$/.exec(i.indexdef)?.[1] ?? "") === key)?.name ?? null;
}

/**
 * How the existing table `t.name` differs from `t` (empty = it matches): every column with its type, size and NOT NULL,
 * the system columns, and a unique index on the dedupe key (as the engine queries it). Extra columns are listed too.
 * `deleted_at` may be missing (a table made before revisions: Prepare for revisions adds it); when there, it is the
 * nullable timestamptz the engine writes.
 */
export async function tableDifferences(on: Tx, t: ImportTable): Promise<string[]> {
  const schema = stagingNames().schema;
  const cols = (await on.execute(sql`
    select column_name as name, data_type as type, character_maximum_length as length, numeric_precision as precision, numeric_scale as scale, is_nullable as nullable
    from information_schema.columns where table_schema = ${schema} and table_name = ${t.name} order by ordinal_position`)) as unknown as CatalogColumn[];
  if (!cols.length) return [`The table ${t.name} doesn't exist in the staging database.`];
  const out: string[] = [];
  const byName = new Map(cols.map((c) => [c.name, c]));
  for (const c of t.columns) {
    const have = byName.get(c.name);
    if (!have) { out.push(`The table has no column ${c.name}.`); continue; }
    const type = TYPE_OF[have.type];
    const size = type === "numeric" ? (have.precision !== null ? `(${have.precision},${have.scale ?? 0})` : "") : have.length !== null ? `(${have.length})` : "";
    const want = columnType(c);
    const got = `${type ?? have.type}${size}`;
    if (got !== want && !(type === "char" && want === `char(${have.length})`)) out.push(`${c.name} is ${got} in the table, ${want} in the feed.`);
    if ((have.nullable === "NO") !== c.required) out.push(`${c.name} is ${have.nullable === "NO" ? "NOT NULL" : "nullable"} in the table, ${c.required ? "required" : "optional"} in the feed.`);
  }
  for (const s of REQUIRED_SYSTEM) if (!byName.has(s)) out.push(`The table has no ${s} column (every staging table needs it).`);
  const deleted = byName.get(DELETED_AT);
  if (deleted && (deleted.type !== "timestamp with time zone" || deleted.nullable !== "YES")) out.push(`${DELETED_AT} is ${deleted.type}${deleted.nullable === "NO" ? " NOT NULL" : ""} in the table: it must be a nullable timestamptz.`);
  const member = byName.get(SOURCE_MEMBER);
  if (member && (member.type !== "character varying" || member.nullable !== "YES")) out.push(`${SOURCE_MEMBER} is ${member.type}${member.nullable === "NO" ? " NOT NULL" : ""} in the table: it must be a nullable varchar.`);
  const known = new Set([...t.columns.map((c) => c.name), ...REQUIRED_SYSTEM, DELETED_AT, SOURCE_MEMBER]);
  for (const c of cols) if (!known.has(c.name)) out.push(`The table has a column ${c.name} the feed doesn't define.`);
  // a trigger (an updated_at one, say) would change rows a revision leaves untouched, and their stamps with them
  const triggers = (await on.execute(sql`select t.tgname as name from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = ${schema} and c.relname = ${t.name} and not t.tgisinternal order by t.tgname`)) as unknown as { name: string }[];
  for (const tr of triggers) out.push(`The table has a trigger ${tr.name}: a revision leaves unchanged rows untouched, and a trigger may change them or their updated_at. Remove it before adopting the table.`);
  if (!(await dedupeIndex(on, t))) out.push(`The table has no unique index on the dedupe key (${t.dedupe.map((d) => (d.normalize ? `upper(btrim(${d.column}))` : d.column)).join(", ")}).`);
  return out;
}

/** Adds one nullable column (the only change once a table has rows). */
export async function addColumn(on: Tx, table: string, c: ImportColumn): Promise<void> {
  if (c.required) throw new Error("a column added later is nullable");
  await on.execute(sql.raw(`ALTER TABLE ${q(stagingNames().schema)}.${q(table)} ADD COLUMN ${q(c.name)} ${columnType(c)}${c.allowed ? ` CHECK (${q(c.name)} IN (${c.allowed.map(lit).join(", ")}))` : ""}`));
}

/** Whether `table` has `deleted_at`, so a date read again can mark rows deleted (spec 2026-11-30 §8). */
export async function revisionsReady(on: Tx, table: string): Promise<boolean> {
  const [r] = (await on.execute(sql`select exists (select 1 from information_schema.columns where table_schema = ${stagingNames().schema} and table_name = ${table} and column_name = ${DELETED_AT}) as ok`)) as unknown as { ok: boolean }[];
  return r?.ok === true;
}

/** Whether `table` has source_member, so a zip package's rows can say which member each came from (spec 2026-12-01 §6). */
export async function membersReady(on: Tx, table: string): Promise<boolean> {
  const [r] = (await on.execute(sql`select exists (select 1 from information_schema.columns where table_schema = ${stagingNames().schema} and table_name = ${table} and column_name = ${SOURCE_MEMBER}) as ok`)) as unknown as { ok: boolean }[];
  return r?.ok === true;
}

/**
 * Prepare for zip members (spec 2026-12-01 §6), as Prepare for revisions: adds `source_member varchar` (nullable, no
 * default: no rewrite) when missing, in one staging transaction under the writer lock (at most 10 s behind a load);
 * whether this call added it. Rows loaded before keep it empty.
 */
export async function prepareMembers(on: Tx, table: string): Promise<boolean> {
  return on.transaction(async (tx) => {
    await tx.execute(sql.raw("SET LOCAL lock_timeout = '10s'"));
    await writerLock(tx, table);
    if (await membersReady(tx, table)) return false;
    await tx.execute(sql.raw(`ALTER TABLE ${q(stagingNames().schema)}.${q(table)} ADD COLUMN IF NOT EXISTS ${q(SOURCE_MEMBER)} varchar`));
    return true;
  });
}

/**
 * The one writer of a staging table at a time (spec 2026-11-30 §8): every write path of this engine (a load, a revision,
 * Prepare for revisions, a dedupe key change) takes this transaction lock on the table's name first, so updated_at
 * stamps taken after it (clock_timestamp) never go back in time for a source reading the table by its watermark.
 */
export async function writerLock(on: Tx, table: string): Promise<void> {
  await on.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`recon-imports:${stagingNames().schema}.${table}`}, 0))`);
}

/** The writer's stamp, taken once it holds writerLock and just before it writes: every row it touches gets this updated_at. */
export async function writeStamp(on: Tx): Promise<string> {
  const [r] = (await on.execute(sql`select clock_timestamp()::text as at`)) as unknown as { at: string }[];
  return r!.at;
}

/**
 * Prepare for revisions: adds `deleted_at timestamptz` (nullable, no default: a catalog change, no table rewrite) when
 * missing, in one staging transaction under the writer lock, waiting at most 10 s for the table (a load holding it);
 * whether this call added it (false = it was there already, nothing ran). Run again after a failure, it finds the
 * column there and does nothing.
 */
export async function prepareRevisions(on: Tx, table: string): Promise<boolean> {
  return on.transaction(async (tx) => {
    await tx.execute(sql.raw("SET LOCAL lock_timeout = '10s'"));
    await writerLock(tx, table);
    if (await revisionsReady(tx, table)) return false;
    await tx.execute(sql.raw(`ALTER TABLE ${q(stagingNames().schema)}.${q(table)} ADD COLUMN IF NOT EXISTS ${q(DELETED_AT)} timestamptz`));
    return true;
  });
}

/** A key the new unique index would see twice: its parts as text, how many rows, their MIS dates. */
export type KeyClash = { key: (string | null)[]; rows: number; dates: string[] };

/** Each of Change dedupe key's two long statements; both, with the 10 s lock wait, stay under DEDUPE_KEY_DEADLINE_MS. */
export const DEDUPE_STATEMENT_SECONDS = Math.floor((DEDUPE_KEY_DEADLINE_MS / 1000 - 20) / 2);

/**
 * Changes the dedupe key of the existing table `t` to `next` (spec 2026-11-30 §8), in one staging transaction under the
 * writer lock: writes to the table wait (SHARE lock, at most 10 s behind a run that is loading). Indexes are found by
 * their columns, not their names. A unique index on `next` there already (an earlier call whose answer was lost) = the
 * check is done: only an index left on the old key goes. Else every row already there, deleted ones too, is checked to
 * stay unique under `next` (a key with a NULL part never clashes, as in the unique index), then the old key's index and
 * anything else named ux_<table>_dedupe are dropped and the new one made. Clashes found = nothing changed, the first
 * KEY_CLASHES_MAX answered. Safe to run again after any failure.
 */
export async function changeDedupe(on: Tx, t: ImportTable, next: ImportDedupeKey): Promise<KeyClash[]> {
  const { schema, history } = stagingNames();
  const table = `${q(schema)}.${q(t.name)}`;
  const exprs = dedupeExprs({ dedupe: next }, "t.");
  let clashes: KeyClash[] = [];
  await on.transaction(async (tx) => {
    await tx.execute(sql.raw("SET LOCAL lock_timeout = '10s'"));
    // the clash check and the unique index each read every row: more than the API's usual 5 s on a large table (48 s for
    // both on 4.3M rows, owner 7 Dec); together under the web's wait for this call, so its answer always arrives
    await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${DEDUPE_STATEMENT_SECONDS}s'`));
    await writerLock(tx, t.name);
    await tx.execute(sql.raw(`LOCK TABLE ${table} IN SHARE MODE`));
    const done = await dedupeIndex(tx, { name: t.name, dedupe: next });
    const old = await dedupeIndex(tx, t);
    if (done) {
      if (old && old !== done) await tx.execute(sql.raw(`DROP INDEX ${q(schema)}.${q(old)}`));
      return;
    }
    const rows = (await tx.execute(sql.raw(
      `SELECT ${exprs.map((e, i) => `(${e})::text AS k${i}`).join(", ")}, count(*)::int AS n, `
      + `array_agg(DISTINCT coalesce(h.file_date::text, h.file_name, '')) AS dates `
      + `FROM ${table} t LEFT JOIN ${q(schema)}.${q(history)} h ON h.id = t.file_history_id `
      + `WHERE ${exprs.map((e) => `(${e}) IS NOT NULL`).join(" AND ")} `
      + `GROUP BY ${exprs.join(", ")} HAVING count(*) > 1 ORDER BY count(*) DESC, 1 LIMIT ${KEY_CLASHES_MAX}`,
    ))) as unknown as Record<string, unknown>[];
    clashes = rows.map((r) => ({ key: next.map((_, i) => (r[`k${i}`] as string | null) ?? null), rows: Number(r.n), dates: ((r.dates as string[] | null) ?? []).filter(Boolean).sort() }));
    if (clashes.length) return;
    if (old) await tx.execute(sql.raw(`DROP INDEX ${q(schema)}.${q(old)}`));
    // the name the new index takes, held by an index on another key (made by hand): it goes too
    if (old !== dedupeIndexName(t.name)) await tx.execute(sql.raw(`DROP INDEX IF EXISTS ${q(schema)}.${q(dedupeIndexName(t.name))}`));
    await tx.execute(sql.raw(`CREATE UNIQUE INDEX ${q(dedupeIndexName(t.name))} ON ${table} (${dedupeExprs({ dedupe: next }).join(", ")})`));
  });
  return clashes;
}
