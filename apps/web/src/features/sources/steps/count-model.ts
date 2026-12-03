// Count all rows on the Lookups step (owner, 3 Dec 2026), without React: the funnel of a count as steps (each the rows
// left after it, with what it took away from the step before), its one-line summary, and a running count's progress.
// The counts come from the worker (API sources/count.ts) over all the source's rows; the sample's rows are Test on the
// sample's.
import type { SourceCountDto, SourceFunnelDto } from "@starterkit/shared/contracts/sources";
import { COUNT_ROWS_MAX } from "@starterkit/shared/lookups";
import { appDayStart, formatDate, formatNumber, formatPercent } from "@starterkit/ui/lib/format";

/** One step of the funnel: the rows left after it, and the rows it took away from the step before (null for the first). */
export type FunnelStep = { key: string; label: string; value: number; drop: number | null; caption: string; share: number };

/** A date as the screens write it ("2 Nov 2026"). */
const day = (date: string) => formatDate(appDayStart(date));
const less = (n: number, what: string) => (n ? `−${formatNumber(n)} ${what}` : `None ${what}`);

/**
 * The steps of funnel `f` in the pipeline's order: the table's rows (when the table could be told), the query's (in
 * query mode), the one business date's (when counted for one), then after the rows deleted at the source and Rows to
 * load (where they took any), after each lookup (always, a lookup that skips none says so), after Rows to load on lookup
 * values (where it took any), and the rows kept (the quarantined ones taken away). `share`: of the first step's rows.
 */
export function funnelSteps(f: SourceFunnelDto): FunnelStep[] {
  const out: FunnelStep[] = [];
  const add = (key: string, label: string, value: number, caption: (drop: number | null) => string) => {
    const prev = out[out.length - 1];
    const drop = prev ? prev.value - value : null;
    out.push({ key, label, value, drop, caption: caption(drop), share: 0 });
  };
  if (f.table) add("table", "Rows in the table", f.table.rows, () => f.table!.name);
  if (f.query !== null) add("query", "After the query", f.query, (d) => (d === null ? "The source's own query" : d < 0 ? "The source's own query" : less(d, "by its WHERE")));
  if (f.dated) add("dated", `On ${day(f.dated.date)}`, f.dated.rows, (d) => (d === null ? "Rows of this business date" : less(d, "of other dates")));
  let left = f.dated?.rows ?? f.query ?? f.table?.rows ?? 0;
  if (f.deleted) { left -= f.deleted; add("deleted", "After rows deleted at the source", left, (d) => less(d ?? 0, "deleted at the source")); }
  if (f.leftBefore) { left -= f.leftBefore; add("before", "After Rows to load", left, (d) => less(d ?? 0, "left out")); }
  for (const l of f.lookups) { left -= l.skipped; add(`lookup.${l.name}`, `After ${l.name}`, left, (d) => less(d ?? 0, "without a match")); }
  if (f.leftAfter) { left -= f.leftAfter; add("after", "After Rows to load on lookup values", left, (d) => less(d ?? 0, "left out")); }
  add("kept", "Kept", f.kept, (d) => (d === null ? "Become records" : less(d, "quarantined")));
  const first = out[0]?.value ?? 0;
  return out.map((s) => ({ ...s, share: first > 0 ? Math.min(1, Math.max(0, s.value / first)) : 0 }));
}

/** The rows a count read through its steps: the date's, else the query's, else the table's. */
export const funnelStart = (f: SourceFunnelDto) => f.dated?.rows ?? f.query ?? f.table?.rows ?? 0;

/** One sentence: how many of the rows read would be kept, with the share. */
export function funnelSentence(f: SourceFunnelDto): string {
  const n = funnelStart(f);
  const of = f.dated ? `of business date ${day(f.dated.date)}` : f.query !== null ? "the query gives" : "in the table";
  if (n === 0) return "No row was there to count, so nothing would be loaded";
  return `${formatNumber(f.kept)} of the ${formatNumber(n)} row${n === 1 ? "" : "s"} ${of} would be loaded (${formatPercent(f.kept / n)})`;
}

/** What a queued or running count is doing, for its progress line. */
export function countProgress(c: Pick<SourceCountDto, "status" | "rowsDone" | "rowsTotal">): { text: string; value: number | null; max: number } {
  if (c.status === "queued") return { text: "Waiting for the worker", value: null, max: 1 };
  if (c.rowsTotal === null) return { text: "Counting the table and the query", value: null, max: 1 };
  return { text: `${formatNumber(c.rowsDone)} of ${formatNumber(c.rowsTotal)} rows read`, value: c.rowsDone, max: Math.max(1, c.rowsTotal) };
}

/** A count is still going (the panel asks again until it isn't). */
export const counting = (c: Pick<SourceCountDto, "status"> | null | undefined) => c?.status === "queued" || c?.status === "running";

/** The limits said under the button. */
export const COUNT_NOTE = `Reads every row of the source on the server, up to ${formatNumber(COUNT_ROWS_MAX)}, through each lookup as a pull would. No rows are loaded.`;
