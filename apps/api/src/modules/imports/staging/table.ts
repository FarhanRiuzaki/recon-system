// A feed's target table in the staging database (spec §4.4): the DDL from its definition (Create), a check of an existing
// table against it (Adopt: no DDL), and one nullable column added. SQL for another database than ours, written here
// from validated, quoted identifiers and quoted literals (boundaries.test.ts RAW_SQL_OK); never a value from a row.
import { sql } from "drizzle-orm";
import type { ImportColumn, ImportTable } from "@starterkit/shared/contracts/imports";
import { COLUMN_NAME, STG_TABLE_NAME } from "@starterkit/shared/imports";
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
export const dedupeExprs = (t: Pick<ImportTable, "dedupe">): string[] => t.dedupe.map((d) => (d.normalize ? `upper(btrim(${q(d.column)}))` : q(d.column)));

/** The statements that create `t` in STAGING_SCHEMA, in order (one transaction). */
export function ddlOf(t: ImportTable): string[] {
  if (!STG_TABLE_NAME.test(t.name) || t.columns.some((c) => !COLUMN_NAME.test(c.name))) throw new Error("table or column name outside its pattern");
  const { schema, history, readonlyRole } = stagingNames();
  const table = `${q(schema)}.${q(t.name)}`;
  const cols = t.columns.map((c) => `    ${q(c.name)} ${columnType(c)}${c.required ? " NOT NULL" : ""}${c.allowed ? ` CHECK (${q(c.name)} IN (${c.allowed.map(lit).join(", ")}))` : ""}`);
  const system = [
    `    "file_history_id" uuid REFERENCES ${q(schema)}.${q(history)} ("id")`,
    `    "uuid" uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY`,
    `    "created_at" timestamptz NOT NULL DEFAULT now()`,
    `    "updated_at" timestamptz NOT NULL DEFAULT now()`,
  ];
  return [
    `CREATE TABLE ${table} (\n${[...cols, ...system].join(",\n")}\n)`,
    `CREATE INDEX ${q(`ix_${t.name}_file_history_id`.slice(0, 63))} ON ${table} ("file_history_id")`,
    `CREATE UNIQUE INDEX ${q(`ux_${t.name}_dedupe`.slice(0, 63))} ON ${table} (${dedupeExprs(t).join(", ")})`,
    ...(readonlyRole ? [`GRANT SELECT ON ${table} TO ${q(readonlyRole)}`] : []),
  ];
}

/** Whether `name` exists in STAGING_SCHEMA. */
export async function tableExists(on: Tx, name: string): Promise<boolean> {
  const [r] = (await on.execute(sql`select to_regclass(${`${q(stagingNames().schema)}.${q(name)}`}) is not null as ok`)) as unknown as { ok: boolean }[];
  return r?.ok === true;
}

/** Runs the create statements in one transaction. */
export async function createTable(on: Tx, t: ImportTable): Promise<void> {
  await on.transaction(async (tx) => {
    for (const s of ddlOf(t)) await tx.execute(sql.raw(s));
  });
}

type CatalogColumn = { name: string; type: string; length: number | null; precision: number | null; scale: number | null; nullable: string };
const TYPE_OF: Record<string, ImportColumn["type"]> = {
  "character varying": "varchar", character: "char", numeric: "numeric", integer: "integer", bigint: "bigint", date: "date",
  "time without time zone": "time", "timestamp with time zone": "timestamptz",
};
/** An index's key list, compared without quotes, casts, parentheses and spaces. */
const canonical = (s: string) => s.replace(/"/g, "").replace(/::[a-z ]+/g, "").replace(/[()\s]/g, "").toLowerCase();

/**
 * How the existing table `t.name` differs from `t` (empty = it matches): every column with its type, size and NOT NULL,
 * the system columns, and a unique index on the dedupe key (as the engine queries it). Extra columns are listed too.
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
  for (const s of ["file_history_id", "uuid", "created_at", "updated_at"]) if (!byName.has(s)) out.push(`The table has no ${s} column (every staging table needs it).`);
  const known = new Set([...t.columns.map((c) => c.name), "file_history_id", "uuid", "created_at", "updated_at"]);
  for (const c of cols) if (!known.has(c.name)) out.push(`The table has a column ${c.name} the feed doesn't define.`);
  const indexes = (await on.execute(sql`select indexdef from pg_indexes where schemaname = ${schema} and tablename = ${t.name}`)) as unknown as { indexdef: string }[];
  const key = canonical(dedupeExprs(t).join(","));
  const unique = indexes.some((i) => /^CREATE UNIQUE INDEX/i.test(i.indexdef) && !/\bWHERE\b/i.test(i.indexdef) && canonical(/\((.*)\)\s*$/.exec(i.indexdef)?.[1] ?? "") === key);
  if (!unique) out.push(`The table has no unique index on the dedupe key (${t.dedupe.map((d) => (d.normalize ? `upper(btrim(${d.column}))` : d.column)).join(", ")}).`);
  return out;
}

/** Adds one nullable column (the only change once a table has rows). */
export async function addColumn(on: Tx, table: string, c: ImportColumn): Promise<void> {
  if (c.required) throw new Error("a column added later is nullable");
  await on.execute(sql.raw(`ALTER TABLE ${q(stagingNames().schema)}.${q(table)} ADD COLUMN ${q(c.name)} ${columnType(c)}${c.allowed ? ` CHECK (${q(c.name)} IN (${c.allowed.map(lit).join(", ")}))` : ""}`));
}
