// Reading one MIS date of a host feed from the DWH (spec §4.3, import-host's extractor): the readiness query first (no
// row = NOT READY: the DWH hasn't loaded that date), then the feed's query, every column as text. Both are checked
// plain SELECTs (checkSelect, DEC-066) with :julian_mis_date (YYYYDDD) and :mis_date bound.
import type { ImportFeedSpec } from "@starterkit/shared/contracts/imports";
import { julianDate } from "@starterkit/shared/imports";
import type { Connector, From, Row } from "../ingest";

/** Rows a page of the DWH stream holds. */
const CHUNK = 1000;

/** `:mis_date` spelled as the connector's `:business_date` (a date parameter), outside string literals only. */
export const misQuery = (q: string): string =>
  q.split(/('(?:[^']|'')*')/).map((part, i) => (i % 2 ? part : part.replace(/(?<!:):mis_date\b/g, ":business_date"))).join("");

/** Whether a query names a date parameter (a feed's query must: one MIS date at a time). */
export const usesDate = (q: string): boolean => /(?<!:):(julian_mis_date|mis_date)\b/.test(q.split(/'(?:[^']|'')*'/).join(""));

export type DateRead = { ready: false } | { ready: true; columns: string[]; rows: Row[]; capped: boolean };

/**
 * One MIS date: NOT READY when the readiness query gives no row, else every row of the feed's query (stopped past
 * `cap` rows: `capped`). A connector failure throws (ConnectorError).
 */
export async function readDate(c: Connector, spec: Pick<ImportFeedSpec, "query" | "readinessQuery">, date: string, cap = Infinity): Promise<DateRead> {
  const julian = julianDate(date);
  const ready: From = { query: misQuery(spec.readinessQuery!), businessDate: date, julianDate: julian };
  const first = (await c.introspect(ready))[0]!;
  if (!(await c.sample(ready, [first.name], 1)).length) return { ready: false };
  const from = { query: misQuery(spec.query!), businessDate: date, julianDate: julian };
  const columns = (await c.introspect(from)).map((x) => x.name);
  const rows: Row[] = [];
  for await (const page of c.pullSnapshot(from.query, date, { columns, chunk: CHUNK, julianDate: julian })) {
    rows.push(...page);
    if (rows.length > cap) return { ready: true, columns, rows: rows.slice(0, cap), capped: true };
  }
  return { ready: true, columns, rows, capped: false };
}
