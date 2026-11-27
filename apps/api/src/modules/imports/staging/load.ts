// Writing a batch into a feed's staging table (import-host's loader.py and database.get_existing_keys). Values travel
// as one JSON parameter per statement (jsonb_to_recordset), every value text and cast to its column's type in SQL;
// identifiers come from the feed's checked table definition, quoted.
import { sql } from "drizzle-orm";
import type { ImportColumn, ImportTable } from "@starterkit/shared/contracts/imports";
import type { Tx } from "../../../kernel/db";
import { stagingNames } from "./pool";
import { columnType } from "./table";

/** Rows per INSERT (import-host's BATCH_SIZE). */
const BATCH = 1000;
/** Keys per existence query (import-host's EXISTING_KEYS_CHUNK). */
const KEYS_CHUNK = 5000;

const q = (name: string) => {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw new Error(`not an identifier: ${name}`);
  return `"${name}"`;
};
const tableRef = (t: Pick<ImportTable, "name">) => `${q(stagingNames().schema)}.${q(t.name)}`;
const colOf = (t: ImportTable, name: string): ImportColumn => t.columns.find((c) => c.name === name)!;

/** A number's canonical text ("050.10" → "50.1", "-0.00" → "0"), so equal amounts are one key as Python's Decimal compares them. */
function canonicalNumber(v: string): string {
  const m = /^\s*([+-]?)(\d*)(?:\.(\d*))?\s*$/.exec(v);
  if (!m) return v;
  const int = (m[2] ?? "").replace(/^0+(?=\d)/, "") || "0";
  const frac = (m[3] ?? "").replace(/0+$/, "");
  const out = frac ? `${int}.${frac}` : int;
  return m[1] === "-" && out !== "0" ? `-${out}` : out;
}

/** The dedupe key of mapped values, as the unique index sees it: trimmed and upper-cased when normalised, numbers canonical. */
export function keyOf(t: ImportTable, values: Record<string, string | null>): (string | null)[] {
  return t.dedupe.map((d) => {
    const v = values[d.column] ?? null;
    if (v === null) return null;
    if (d.normalize) return v.trim().toUpperCase();
    return ["numeric", "integer", "bigint"].includes(colOf(t, d.column).type) ? canonicalNumber(v) : v;
  });
}

/**
 * Which of `keys` (by index) are already in the table, ignoring rows of `exclude` (the earlier versions about to be
 * replaced). Both sides go through the unique index's expressions and the column types, so "50000" and "50000.00" are
 * one amount, and the index is used.
 */
export async function existingKeys(on: Tx, t: ImportTable, keys: (string | null)[][], exclude: string[]): Promise<Set<number>> {
  const found = new Set<number>();
  const parts = t.dedupe.map((d, i) => ({ col: q(d.column), k: `k${i}`, type: columnType(colOf(t, d.column)), normalize: d.normalize }));
  const expr = (p: (typeof parts)[number]) => (p.normalize ? `upper(btrim(t.${p.col}))` : `t.${p.col}`);
  const select = sql.raw(`SELECT DISTINCT k.i FROM ${tableRef(t)} t JOIN jsonb_to_recordset(`);
  const on1 = sql.raw(`::text::jsonb) AS k(i int, ${parts.map((p) => `${p.k} text`).join(", ")}) ON ${parts.map((p) => `${expr(p)} = (k.${p.k})::${p.type}`).join(" AND ")} `
    + "WHERE t.file_history_id IS NULL OR NOT (t.file_history_id::text IN (SELECT jsonb_array_elements_text(");
  const close = sql.raw("::text::jsonb)))");
  for (let i = 0; i < keys.length; i += KEYS_CHUNK) {
    const chunk = keys.slice(i, i + KEYS_CHUNK).map((k, j) => ({ i: i + j, ...Object.fromEntries(k.map((v, n) => [`k${n}`, v])) }));
    const rows = (await on.execute(sql`${select}${JSON.stringify(chunk)}${on1}${JSON.stringify(exclude)}${close}`)) as unknown as { i: number }[];
    for (const r of rows) found.add(Number(r.i));
  }
  return found;
}

const ids = (list: string[]) => sql`(SELECT jsonb_array_elements_text(${JSON.stringify(list)}::text::jsonb))`;

/** Deletes the rows earlier versions loaded (caller's transaction); how many. */
export async function deleteRows(on: Tx, t: ImportTable, historyIds: string[]): Promise<number> {
  if (!historyIds.length) return 0;
  const [r] = (await on.execute(sql`WITH d AS (DELETE FROM ${sql.raw(tableRef(t))} WHERE file_history_id::text IN ${ids(historyIds)} RETURNING 1) SELECT count(*)::int AS n FROM d`)) as unknown as { n: number }[];
  return r?.n ?? 0;
}

/** How many rows earlier versions loaded (a dry run's "would replace"). */
export async function countRows(on: Tx, t: ImportTable, historyIds: string[]): Promise<number> {
  if (!historyIds.length) return 0;
  const [r] = (await on.execute(sql`SELECT count(*)::int AS n FROM ${sql.raw(tableRef(t))} WHERE file_history_id::text IN ${ids(historyIds)}`)) as unknown as { n: number }[];
  return r?.n ?? 0;
}

/** Inserts mapped rows in batches (caller's transaction), each value cast to its column's type; uuid and the stamps from the defaults. */
export async function insertRows(on: Tx, t: ImportTable, rows: Record<string, string | null>[], historyId: string): Promise<number> {
  const cols = t.columns;
  const head = `INSERT INTO ${tableRef(t)} (${cols.map((c) => q(c.name)).join(", ")}, file_history_id) `
    + `SELECT ${cols.map((c) => `r.${q(c.name)}::${columnType(c)}`).join(", ")}, `;
  const recordset = ` FROM jsonb_to_recordset(`;
  const shape = `) AS r(${cols.map((c) => `${q(c.name)} text`).join(", ")})`;
  let n = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    await on.execute(sql`${sql.raw(head)}${historyId}::uuid${sql.raw(recordset)}${JSON.stringify(batch)}::text::jsonb${sql.raw(shape)}`);
    n += batch.length;
  }
  return n;
}

/** The rows one batch loaded, every column as text (the comparison script reads them; nothing is written). */
export async function batchValues(on: Tx, t: ImportTable, historyId: string): Promise<Record<string, string | null>[]> {
  const cols = t.columns.map((c) => `${q(c.name)}::text AS ${q(c.name)}`).join(", ");
  return (await on.execute(sql`${sql.raw(`SELECT ${cols} FROM ${tableRef(t)} WHERE file_history_id = `)}${historyId}::uuid`)) as unknown as Record<string, string | null>[];
}
