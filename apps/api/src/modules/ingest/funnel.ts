// Count all rows (owner, 3 Dec 2026, on the Lookups step): how a database source's rows narrow over all its data, read
// page by page as a pull reads them, each row through the same steps as the preview and a pull (preview.ts): deleted
// at the source, the conditions on columns (Rows to load), the lookups in order, the conditions on lookup values, the
// mapping. Nothing is written; a lookup that fails stops the count with its sentence, as it stops a pull.
import type { SourceSpec } from "@starterkit/shared/contracts/sources";
import type { Row } from "./connectors";
import type { LookupRunner } from "./lookup";
import { businessDateOf, type Calendar, deletedRow, toRecord } from "./map";

/** What became of the rows counted so far: each row once, in the pipeline's order. */
export type FunnelTally = {
  /** Rows read from the source. */
  read: number;
  /** Rows of the one business date asked (all rows read when none was). */
  dated: number;
  deleted: number;
  /** Left out by a condition on a column or a computed column, before the lookups. */
  leftBefore: number;
  /** Per lookup, in the spec's order: rows it skipped (a required lookup without a match). */
  skipped: Record<string, number>;
  /** Left out by a condition on a lookup's value. */
  leftAfter: number;
  quarantined: number;
  kept: number;
};

export const emptyTally = (spec: SourceSpec): FunnelTally => ({
  read: 0, dated: 0, deleted: 0, leftBefore: 0, skipped: Object.fromEntries((spec.lookups ?? []).map((l) => [l.name, 0])), leftAfter: 0, quarantined: 0, kept: 0,
});

/**
 * Adds `rows` (one page of the source) to `t`: only those of `businessDate` when one is given (the date the mapping
 * gives them, before any lookup), each run through `lookups` (every lookup of the spec, as a pull asks them; null
 * without lookups) and the mapping. `arrivedDate`: a snapshot's business date (its rows are dated by it).
 */
export async function tallyRows(t: FunnelTally, rows: Row[], spec: SourceSpec, o: { calendar: Calendar; arrivedDate?: string; businessDate?: string | null; lookups: LookupRunner | null }): Promise<void> {
  const ctx = { calendar: o.calendar, ...(o.arrivedDate ? { arrivedDate: o.arrivedDate } : {}) };
  t.read += rows.length;
  const mine = o.businessDate ? rows.filter((r) => businessDateOf(r, spec, ctx) === o.businessDate) : rows;
  t.dated += mine.length;
  if (!mine.length) return;
  const looked = o.lookups && spec.lookups?.length ? await o.lookups.run(mine, ctx) : null;
  for (const [i, raw] of mine.entries()) {
    const got = looked?.[i];
    const del = deletedRow(raw, spec, ctx);
    if (del?.ok) { t.deleted++; continue; }
    if (del) { t.quarantined++; continue; }
    if (got?.kind === "skipped") { t.skipped[got.by] = (t.skipped[got.by] ?? 0) + 1; continue; }
    if (got?.kind === "quarantine") { t.quarantined++; continue; }
    const r = toRecord(raw, spec, { ...ctx, lookup: got?.kind === "values" ? got.values : undefined });
    if (!r.ok && r.left) { if (got?.kind === "values") t.leftAfter++; else t.leftBefore++; continue; }
    if (!r.ok) { t.quarantined++; continue; }
    t.kept++;
  }
}
