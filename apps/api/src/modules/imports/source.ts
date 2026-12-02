// Reading one MIS date of a host feed from the DWH (spec §4.3, import-host's extractor): the readiness query first (no
// row = NOT READY: the DWH hasn't loaded that date), then each query card in order (owner 27 Nov: a feed may hold
// several), every column as text. All of them are checked plain SELECTs (checkSelect, DEC-066, inside the connector)
// with :julian_mis_date (YYYYDDD) and :mis_date bound.
import type { ImportQueryCard } from "@starterkit/shared/contracts/imports";
import { julianDate } from "@starterkit/shared/imports";
import type { Connector, From, Row } from "../ingest";

/** Rows a page of the DWH stream holds. */
const CHUNK = 1000;

/** `:mis_date` spelled as the connector's `:business_date` (a date parameter), outside string literals only. */
export const misQuery = (q: string): string =>
  q.split(/('(?:[^']|'')*')/).map((part, i) => (i % 2 ? part : part.replace(/(?<!:):mis_date\b/g, ":business_date"))).join("");

/** Whether a query names a date parameter (a feed's query must: one MIS date at a time). */
export const usesDate = (q: string): boolean => /(?<!:):(julian_mis_date|mis_date)\b/.test(q.split(/'(?:[^']|'')*'/).join(""));

/**
 * One card's rows on the date: its id and name, its columns in the query's order, its rows (stopped past the cap:
 * `capped`). A zip member's card (a file feed's package) also has the report date its own header prints, if any.
 */
export type CardRead = { id: string; name: string; columns: string[]; rows: Row[]; capped: boolean; reportDate?: string | null };
export type DateRead = { ready: false } | { ready: true; cards: CardRead[] };

/**
 * One MIS date: NOT READY when the readiness query gives no row, else every row of each card in `cards`, in order (a
 * card stopped past `cap` rows is `capped`). A connector failure throws (ConnectorError).
 */
export async function readDate(c: Connector, readinessQuery: string, cards: readonly Pick<ImportQueryCard, "id" | "name" | "query">[], date: string, cap = Infinity): Promise<DateRead> {
  const julian = julianDate(date);
  const ready: From = { query: misQuery(readinessQuery), businessDate: date, julianDate: julian };
  const first = (await c.introspect(ready))[0]!;
  if (!(await c.sample(ready, [first.name], 1)).length) return { ready: false };
  const out: CardRead[] = [];
  for (const card of cards) {
    const from = { query: misQuery(card.query), businessDate: date, julianDate: julian };
    const columns = (await c.introspect(from)).map((x) => x.name);
    const rows: Row[] = [];
    let capped = false;
    for await (const page of c.pullSnapshot(from.query, date, { columns, chunk: CHUNK, julianDate: julian })) {
      rows.push(...page);
      if (rows.length > cap) { rows.length = cap; capped = true; break; }
    }
    out.push({ id: card.id, name: card.name, columns, rows, capped });
  }
  return { ready: true, cards: out };
}
