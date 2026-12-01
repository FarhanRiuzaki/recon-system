// Writing a batch into a feed's staging table (import-host's loader.py and database.get_existing_keys) and revising a
// date read again (spec 2026-11-30 §8: compared on the dedupe key, rows updated in place, added, marked deleted, never
// removed). Values travel as one JSON parameter per statement (jsonb_to_recordset), every value text and cast to its
// column's type in SQL; identifiers come from the feed's checked table definition, quoted.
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

/**
 * A number's canonical text as PostgreSQL's numeric compares it ("050.10" → "50.1", "-0.00" → "0"), first rounded to
 * `scale` digits half away from zero when the column fixes one (numeric(18,2) stores 50000.005 as 50000.01).
 */
export function canonicalNumber(v: string, scale: number | null = null): string {
  const m = /^\s*([+-]?)(\d*)(?:\.(\d*))?\s*$/.exec(v);
  if (!m) return v;
  let int = m[2] ?? "";
  let frac = m[3] ?? "";
  if (scale !== null && frac.length > scale) {
    const up = frac.charCodeAt(scale) >= 53; // the first digit dropped is 5 or more
    frac = frac.slice(0, scale);
    if (up) {
      // add one at the last kept digit, carrying into the integer part
      const digits = (int + frac).split("").map(Number);
      let i = digits.length - 1;
      while (i >= 0 && digits[i] === 9) digits[i--] = 0;
      if (i < 0) digits.unshift(1); else digits[i]! += 1;
      const all = digits.join("");
      int = all.slice(0, all.length - frac.length);
      frac = all.slice(all.length - frac.length);
    }
  }
  int = int.replace(/^0+(?=\d)/, "") || "0";
  frac = frac.replace(/0+$/, "");
  const out = frac ? `${int}.${frac}` : int;
  return m[1] === "-" && out !== "0" ? `-${out}` : out;
}

/** btrim's default: spaces only (not tabs or no-break spaces, which JavaScript's trim takes too). */
const btrim = (v: string) => v.replace(/^ +| +$/g, "");

/**
 * A mapped value as the table stores and compares it: a number rounded to its column's scale and without trailing zeros
 * (50000 = 50000.00), a char without its trailing spaces (char ignores them); anything else as it is.
 */
export function canonicalOf(c: ImportColumn, v: string | null): string | null {
  if (v === null) return null;
  if (c.type === "numeric") return canonicalNumber(v, c.precision ? (c.scale ?? 0) : null);
  if (c.type === "integer" || c.type === "bigint") return canonicalNumber(v, 0);
  if (c.type === "char") return v.replace(/ +$/, "");
  return v;
}

/** The dedupe key of mapped values, as the unique index sees it: btrim'd and upper-cased when normalised, else canonical. */
export function keyOf(t: ImportTable, values: Record<string, string | null>): (string | null)[] {
  return t.dedupe.map((d) => {
    const v = values[d.column] ?? null;
    if (v === null) return null;
    if (d.normalize) return btrim(v).toUpperCase();
    return canonicalOf(colOf(t, d.column), v);
  });
}

/** A mapped row as the table would hold it, every column canonical: two rows of one key with the same image are one row. */
export const imageOf = (t: ImportTable, values: Record<string, string | null>): string =>
  JSON.stringify(t.columns.map((c) => canonicalOf(c, values[c.name] ?? null)));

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

/** `list` (history ids) as a uuid set, for `file_history_id IN …` (the column's index is used). */
const ids = (list: string[]) => sql`(SELECT jsonb_array_elements_text(${JSON.stringify(list)}::text::jsonb)::uuid)`;

/** Whether rows of the batches `historyIds` (a date's earlier versions) are in the table. */
export async function hasRows(on: Tx, t: ImportTable, historyIds: string[]): Promise<boolean> {
  if (!historyIds.length) return false;
  const [r] = (await on.execute(sql`SELECT exists (SELECT 1 FROM ${sql.raw(tableRef(t))} WHERE file_history_id IN ${ids(historyIds)}) AS ok`)) as unknown as { ok: boolean }[];
  return r?.ok === true;
}

/** A date's rows and their business dates: every `date` column's values (the recon sign-off check reads them). */
export type DatePair = { column: string; date: string };

/** Days a date column's range is spread into at most; a wider range keeps its first and last RANGE_DAYS_MAX days. */
const RANGE_DAYS_MAX = 31;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * The days `t`'s date columns hold among the rows of `historyIds` (dates' versions), deleted rows too, by batch: one
 * aggregate pass (min and max per batch and column, through the batch index), each range spread into its days. A range
 * covers the days between too, so it may name a day no row holds (a recon refusal errs on the safe side); a range over
 * RANGE_DAYS_MAX days keeps its ends.
 */
export async function datePairsOf(on: Tx, t: ImportTable, historyIds: string[]): Promise<(DatePair & { historyId: string })[]> {
  const cols = t.columns.filter((c) => c.type === "date");
  if (!historyIds.length || !cols.length) return [];
  const agg = cols.map((c, i) => `min(t.${q(c.name)})::text AS lo${i}, max(t.${q(c.name)})::text AS hi${i}`).join(", ");
  const rows = (await on.execute(sql`${sql.raw(`SELECT t.file_history_id::text AS h, ${agg} FROM ${tableRef(t)} t WHERE t.file_history_id IN `)}${ids(historyIds)}${sql.raw(" GROUP BY t.file_history_id")}`)) as unknown as Record<string, string | null>[];
  const out: (DatePair & { historyId: string })[] = [];
  for (const r of rows) {
    cols.forEach((c, i) => {
      const lo = r[`lo${i}`], hi = r[`hi${i}`];
      if (!lo || !hi) return;
      const days = Math.round((Date.parse(hi) - Date.parse(lo)) / 86_400_000);
      const spread = days < 2 * RANGE_DAYS_MAX ? Array.from({ length: days + 1 }, (_, n) => addDays(lo, n))
        : [...Array.from({ length: RANGE_DAYS_MAX }, (_, n) => addDays(lo, n)), ...Array.from({ length: RANGE_DAYS_MAX }, (_, n) => addDays(hi, n - RANGE_DAYS_MAX + 1))];
      for (const date of spread) out.push({ historyId: r.h!, column: c.name, date });
    });
  }
  return out;
}

/**
 * Inserts mapped rows in batches (caller's transaction), each value cast to its column's type; uuid from its default,
 * created_at and updated_at = `stamp` (the writer's clock, writeStamp), or now() without one.
 */
export async function insertRows(on: Tx, t: ImportTable, rows: Record<string, string | null>[], historyId: string, stamp: string | null = null): Promise<number> {
  const cols = t.columns;
  const head = `INSERT INTO ${tableRef(t)} (${cols.map((c) => q(c.name)).join(", ")}, file_history_id, created_at, updated_at) `
    + `SELECT ${cols.map((c) => `r.${q(c.name)}::${columnType(c)}`).join(", ")}, `;
  const recordset = ` FROM jsonb_to_recordset(`;
  const shape = `) AS r(${cols.map((c) => `${q(c.name)} text`).join(", ")})`;
  let n = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    await on.execute(sql`${sql.raw(head)}${historyId}::uuid, coalesce(${stamp}::timestamptz, now()), coalesce(${stamp}::timestamptz, now())${sql.raw(recordset)}${JSON.stringify(batch)}::text::jsonb${sql.raw(shape)}`);
    n += batch.length;
  }
  return n;
}

/** The rows one batch loaded, every column as text (the comparison script reads them; nothing is written). */
export async function batchValues(on: Tx, t: ImportTable, historyId: string): Promise<Record<string, string | null>[]> {
  const cols = t.columns.map((c) => `${q(c.name)}::text AS ${q(c.name)}`).join(", ");
  return (await on.execute(sql`${sql.raw(`SELECT ${cols} FROM ${tableRef(t)} WHERE file_history_id = `)}${historyId}::uuid`)) as unknown as Record<string, string | null>[];
}

/**
 * The canonical text of a key part as the unique index compares it: normalised = upper(btrim(…)); a number of a column
 * without a fixed scale without its trailing zeros (50000.00 and 50000 are one key there); else the value of the
 * column's type as text. `ref` = `t."col"` (stored) or `(k."col")::<type>` (read again), so both sides agree.
 */
function keyText(c: ImportColumn, normalize: boolean, ref: string): string {
  // NULL as a character no value holds, so a NULL part matches only a NULL part
  if (normalize) return `coalesce(upper(btrim((${ref})::text)), chr(1))`;
  if (c.type === "numeric" && !c.precision) return `coalesce(trim_scale(${ref})::text, chr(1))`;
  // an instant as its epoch: the same text whatever the session's TimeZone
  if (c.type === "timestamptz") return `coalesce(extract(epoch from ${ref})::text, chr(1))`;
  return `coalesce((${ref})::text, chr(1))`;
}

/** What a revision did (or would do, a dry run) to a date's rows. */
export type Revision = {
  /** Keys new to the table: inserted with a new uuid. */
  inserted: number;
  /** Rows whose values changed, updated in place (uuid and created_at kept), `restored` included. */
  updated: number;
  /** Rows marked deleted earlier (or another date's) found again: brought back, their values updated. */
  restored: number;
  /** The date's rows the source no longer has: marked deleted (never removed). */
  deleted: number;
  /** The date's rows found again with the same values: untouched but for their batch. */
  unchanged: number;
  /** Keys another date's live row holds: not loaded again (as a first load skips them). */
  alreadyInDb: number;
};

/**
 * A date read again (spec 2026-11-30 §8), in the caller's transaction: `rows` (mapped, each key once) compared with the
 * date's rows (those of `earlier`, its versions, deleted ones too) on the dedupe key, the parts as the unique index
 * compares them (NULL parts equal here: within one date a key is one row). Then, unless `historyId` is null (a dry run:
 * only counted):
 * - same values (every column of the table, typed: 50000 = 50000.00) → untouched, only re-pointed to the new batch;
 * - changed → updated in place: uuid and created_at kept, the values, updated_at and the batch new;
 * - a key marked deleted, found again → brought back (deleted_at cleared), values, updated_at and batch new;
 * - the date's live rows not found again → marked deleted (deleted_at, updated_at), re-pointed to the new batch;
 * - a new key → inserted, unless another date's row holds it: a live one keeps it (already in the table, as a first
 *   load does), a deleted one is brought back into this date (the unique index has room for one row per key).
 * Every row of the date then belongs to the new batch; nothing is physically deleted. The table must have deleted_at.
 * `quiet`: columns written with a row but left out of the compare (a zip package's source_member: a row otherwise the
 * same keeps its old value; one updated for another column takes the new one). Every stamp written is `stamp` (writeStamp: the writer's clock under writerLock, not the transaction's start). A
 * first load of a date on a prepared table goes through here too (`earlier` holds no row), so a key deleted under
 * another date is brought back rather than skipped. Linear in the date's rows: the date's rows are read once and hash
 * joined with every row read again in one statement; the other lookups go through the unique and primary key indexes.
 */
export async function revise(on: Tx, t: ImportTable, rows: Record<string, string | null>[], earlier: string[], historyId: string | null, stamp: string | null, quiet: readonly string[] = []): Promise<Revision> {
  const cols = t.columns;
  const keyCols = t.dedupe.map((d) => ({ c: colOf(t, d.column), normalize: d.normalize }));
  const shape = `${cols.map((c) => `${q(c.name)} text`).join(", ")}`;
  const typed = (c: ImportColumn) => `(k.${q(c.name)})::${columnType(c)}`;
  // 1. the date's own rows by key: a hash join on the canonical key texts (the date's rows through their batch index)
  const mineSql = `WITH m AS MATERIALIZED (SELECT * FROM ${tableRef(t)} t WHERE t.file_history_id IN (SELECT jsonb_array_elements_text($E$::text::jsonb)::uuid)) `
    + `SELECT k.i, m.uuid::text AS uuid, m.deleted_at IS NOT NULL AS gone, (${cols.filter((c) => !quiet.includes(c.name)).map((c) => `m.${q(c.name)} IS DISTINCT FROM ${typed(c)}`).join(" OR ")}) AS changed `
    + `FROM jsonb_to_recordset($K$::text::jsonb) AS k(i int, ${shape}) JOIN m ON ${keyCols.map(({ c, normalize }) => `${keyText(c, normalize, `m.${q(c.name)}`)} = ${keyText(c, normalize, typed(c))}`).join(" AND ")}`;
  const [beforeE, afterE] = mineSql.split("$E$") as [string, string];
  const [midK, endK] = afterE.split("$K$") as [string, string];
  type Hit = { i: number; uuid: string; gone: boolean; changed: boolean };
  const hits = new Map<number, Hit>();
  // one statement for every row: the date's rows are read once (chunks would read them again for each)
  if (rows.length && earlier.length) {
    const found = (await on.execute(sql`${sql.raw(beforeE)}${JSON.stringify(earlier)}${sql.raw(midK)}${JSON.stringify(rows.map((r, i) => ({ i, ...r })))}${sql.raw(endK)}`)) as unknown as Hit[];
    for (const h of found) hits.set(Number(h.i), { ...h, i: Number(h.i) });
  }
  const [live] = (await on.execute(sql`SELECT count(*)::int AS n FROM ${sql.raw(tableRef(t))} WHERE deleted_at IS NULL AND file_history_id IN ${ids(earlier)}`)) as unknown as { n: number }[];
  // 2. keys not the date's: another date's row (through the unique index; a key with a NULL part is never one)
  const rest = rows.map((_, i) => i).filter((i) => !hits.has(i) && keyOf(t, rows[i]!).every((v) => v !== null));
  const others = new Map<number, { uuid: string; gone: boolean }>();
  const otherSql = `SELECT DISTINCT ON (k.i) k.i, t.uuid::text AS uuid, t.deleted_at IS NOT NULL AS gone, coalesce(t.file_history_id IN (SELECT jsonb_array_elements_text($E$::text::jsonb)::uuid), false) AS mine `
    + `FROM ${tableRef(t)} t JOIN jsonb_to_recordset($K$::text::jsonb) AS k(i int, ${shape}) `
    + `ON ${keyCols.map(({ c, normalize }) => (normalize ? `upper(btrim(t.${q(c.name)})) = upper(btrim(${typed(c)}))` : `t.${q(c.name)} = ${typed(c)}`)).join(" AND ")} ORDER BY k.i`;
  const [beforeO, afterOE] = otherSql.split("$E$") as [string, string];
  const [midO, endO] = afterOE.split("$K$") as [string, string];
  for (let n = 0; n < rest.length; n += KEYS_CHUNK) {
    const chunk = rest.slice(n, n + KEYS_CHUNK).map((i) => ({ i, ...rows[i] }));
    const found = (await on.execute(sql`${sql.raw(beforeO)}${JSON.stringify(earlier)}${sql.raw(midO)}${JSON.stringify(chunk)}${sql.raw(endO)}`)) as unknown as { i: number; uuid: string; gone: boolean; mine: boolean }[];
    // the date's own row the index finds but the key texts didn't (a spelling the index reads as equal): it is the date's
    for (const f of found) if (f.mine) hits.set(Number(f.i), { i: Number(f.i), uuid: f.uuid, gone: f.gone, changed: true }); else others.set(Number(f.i), f);
  }
  const changed: { uuid: string; row: Record<string, string | null> }[] = [];
  const unchanged: string[] = [];
  const fresh: Record<string, string | null>[] = [];
  let restored = 0, alreadyInDb = 0, liveMatched = 0;
  rows.forEach((row, i) => {
    const h = hits.get(i);
    if (h) {
      if (!h.gone) liveMatched++;
      if (h.gone) { restored++; changed.push({ uuid: h.uuid, row }); } else if (h.changed) changed.push({ uuid: h.uuid, row }); else unchanged.push(h.uuid);
      return;
    }
    const o = others.get(i);
    if (o && !o.gone) { alreadyInDb++; return; }
    if (o) { restored++; changed.push({ uuid: o.uuid, row }); return; }
    fresh.push(row);
  });
  const out: Revision = { inserted: fresh.length, updated: changed.length, restored, deleted: (live?.n ?? 0) - liveMatched, unchanged: unchanged.length, alreadyInDb };
  if (historyId === null || stamp === null) return out;
  // 3. the writes, in this order: matched rows leave the earlier batches first, so what is left of them live is gone
  const table = sql.raw(tableRef(t));
  const set = `${cols.map((c) => `${q(c.name)} = r.${q(c.name)}::${columnType(c)}`).join(", ")}, deleted_at = NULL, file_history_id = `;
  for (let n = 0; n < changed.length; n += BATCH) {
    const batch = changed.slice(n, n + BATCH).map((x) => ({ ...x.row, uuid: x.uuid }));
    await on.execute(sql`${sql.raw(`UPDATE ${tableRef(t)} t SET ${set}`)}${historyId}::uuid, updated_at = ${stamp}::timestamptz${sql.raw(" FROM jsonb_to_recordset(")}${JSON.stringify(batch)}::text::jsonb${sql.raw(`) AS r(uuid text, ${shape}) WHERE t.uuid = r.uuid::uuid`)}`);
  }
  for (let n = 0; n < unchanged.length; n += KEYS_CHUNK) {
    await on.execute(sql`UPDATE ${table} SET file_history_id = ${historyId}::uuid WHERE uuid IN ${ids(unchanged.slice(n, n + KEYS_CHUNK))}`);
  }
  const [gone] = (await on.execute(sql`WITH d AS (UPDATE ${table} SET deleted_at = ${stamp}::timestamptz, updated_at = ${stamp}::timestamptz, file_history_id = ${historyId}::uuid WHERE deleted_at IS NULL AND file_history_id IN ${ids(earlier)} RETURNING 1) SELECT count(*)::int AS n FROM d`)) as unknown as { n: number }[];
  out.deleted = gone?.n ?? 0;
  // rows deleted before and still gone: they belong to the new batch too (stamps untouched)
  await on.execute(sql`UPDATE ${table} SET file_history_id = ${historyId}::uuid WHERE file_history_id IN ${ids(earlier)}`);
  out.inserted = await insertRows(on, t, fresh, historyId, stamp);
  return out;
}
