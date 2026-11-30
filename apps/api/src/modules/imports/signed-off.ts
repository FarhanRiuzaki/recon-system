// Signed-off dates can't run (spec 2026-11-30 §8, decision 30 Nov later): a MIS date of a feed is refused when a recon
// of any space that reads the feed's staging table (through a published database source, recon_tables_read's rule) has
// signed off a business date the date's rows carry. Which business date a row lands on is the source's: the column its
// mapping takes business_date from. So each MIS date is asked as pairs (column, date): every date column's values among
// its rows, and ("", the MIS date) for a source whose business date isn't one of those columns (a CEL value, or a column
// whose dates we don't have), which counts every pair. The owner's recon_table_days_signed (drizzle/0094) answers the
// pairs that are signed off and nothing else: no recon, source or space leaves it.
import { sql } from "drizzle-orm";
import type { ImportFeedSpec } from "@starterkit/shared/contracts/imports";
import { COLUMN_NAME } from "@starterkit/shared/imports";
import type { Tx } from "../../kernel/db";
import { type DatePair, datePairsOf } from "./staging/load";
import { tableExists } from "./staging/table";

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Of `pairs` (by MIS date), the MIS dates one of whose pairs a recon reading `table` signed off; `on` = our database. */
export async function signedOffDates(on: Tx, table: string, pairs: ReadonlyMap<string, readonly DatePair[]>): Promise<Set<string>> {
  // plain names and ISO dates only, so the array literals below can't be broken by a quote or a comma
  const asked = [...pairs.values()].flat().filter((p) => (p.column === "" || COLUMN_NAME.test(p.column)) && ISO.test(p.date));
  if (!/^[a-z0-9_]+$/.test(table) || !asked.length) return new Set();
  const unique = [...new Map(asked.map((p) => [`${p.column}|${p.date}`, p])).values()];
  const rows = await on.select({ column: sql<string>`col`, date: sql<string>`signed_date::text` })
    .from(sql`recon_table_days_signed(${table}, ${`{${unique.map((p) => `"${p.column}"`).join(",")}}`}::text[], ${`{${unique.map((p) => p.date).join(",")}}`}::date[])`);
  const signed = new Set(rows.map((r) => `${r.column}|${r.date}`));
  return new Set([...pairs].filter(([, ps]) => ps.some((p) => signed.has(`${p.column}|${p.date}`))).map(([d]) => d));
}

/** Each MIS date's pairs: ("", the date) and the date columns' values of `rows` (mapped values, or a version's rows). */
export function withMisDate(date: string, more: readonly DatePair[] = []): DatePair[] {
  return [{ column: "", date }, ...more];
}

/** The date columns' values of mapped rows, as pairs. */
export function pairsOfRows(spec: ImportFeedSpec, rows: readonly Record<string, string | null>[]): DatePair[] {
  const cols = spec.table?.columns.filter((c) => c.type === "date").map((c) => c.name) ?? [];
  const seen = new Map<string, DatePair>();
  for (const r of rows) for (const c of cols) { const v = r[c]; if (v && ISO.test(v)) seen.set(`${c}|${v}`, { column: c, date: v }); }
  return [...seen.values()];
}

/**
 * The MIS dates of `versions` (each date's current versions in staging) a recon signed off, judged on the rows those
 * versions hold now (`st` = staging, `on` = ours). A table not there yet holds no rows: only the MIS dates count.
 */
export async function signedOffNow(on: Tx, st: Tx, spec: ImportFeedSpec, versions: ReadonlyMap<string, readonly string[]>): Promise<Set<string>> {
  const t = spec.table;
  if (!t || !versions.size) return new Set();
  const dateOf = new Map([...versions].flatMap(([date, ids]) => ids.map((id) => [id, date] as const)));
  const found = dateOf.size && await tableExists(st, t.name) ? await datePairsOf(st, t, [...dateOf.keys()]) : [];
  const pairs = new Map([...versions.keys()].map((d) => [d, withMisDate(d)]));
  for (const p of found) pairs.get(dateOf.get(p.historyId)!)?.push({ column: p.column, date: p.date });
  return signedOffDates(on, t.name, pairs);
}
