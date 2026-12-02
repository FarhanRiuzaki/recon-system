// The read-only comparison of this engine against what import-host loaded (spec §10, plan Task 15): per MIS date, the
// DWH rows of every query card mapped as a run would map them (each card through its own mapping), against the rows of
// the date's IMPORTED batch in staging, column by column, and the batch's content hash against the batch's. Only SELECTs: the DWH through checkSelect, staging through its pool.
import { and, eq } from "drizzle-orm";
import type { ImportFeedSpec } from "@starterkit/shared/contracts/imports";
import type { Tx } from "../../kernel/db";
import { connectorOf, hostCredential } from "./connections";
import type { FeedRow } from "./engine";
import { batchHash } from "./hash";
import { compileAll, mapRow } from "./mapping";
import { codesInTwoCards, twiceReadMessage, validateRow } from "./rules";
import { history } from "./staging/history-table";
import { batchValues, keyOf } from "./staging/load";
import { staging } from "./staging/pool";
import { readDate } from "./source";

export type DateComparison = {
  date: string;
  /** same: every row and column equal and the hash too; differs: see `differences`; no_batch: nothing IMPORTED in history; not_ready: the DWH has nothing yet. */
  result: "same" | "differs" | "no_batch" | "not_ready";
  /** Rows the DWH gave, every card together. */
  dwhRows: number;
  /** Rows each card gave, in card order. */
  cards: { id: string; name: string; rows: number }[];
  stagingRows: number;
  hashSame: boolean | null;
  differences: string[];
};

/** A value as both sides spell it: trimmed; a number without trailing zeros. */
function norm(v: string | null, type: string): string | null {
  if (v === null) return null;
  const s = v.trim();
  if (type === "numeric" || type === "integer" || type === "bigint") {
    const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(s);
    if (!m) return s;
    const int = (m[2] ?? "").replace(/^0+(?=\d)/, "") || "0";
    const frac = (m[3] ?? "").replace(/0+$/, "");
    return `${m[1] === "-" && (int !== "0" || frac) ? "-" : ""}${int}${frac ? `.${frac}` : ""}`;
  }
  return s;
}

export async function compareDate(on: Tx, feed: FeedRow, date: string, st: Tx = staging()): Promise<DateComparison> {
  const spec = feed.spec as ImportFeedSpec;
  if (spec.kind !== "db_host") throw new Error("Only a host feed is compared with the DWH.");
  const table = spec.table!;
  if (!spec.queries?.length || !spec.readinessQuery || !table) throw new Error("The feed needs its queries, its readiness query and its table to be compared.");
  const cred = await hostCredential(on);
  const c = connectorOf(cred.options, cred.password);
  let read: Awaited<ReturnType<typeof readDate>>;
  try {
    read = await readDate(c, spec.readinessQuery, spec.queries, date);
  } finally {
    void c.close().catch(() => {});
  }
  const base = { date, dwhRows: 0, cards: [] as DateComparison["cards"], stagingRows: 0, hashSame: null, differences: [] as string[] };
  if (!read.ready) return { ...base, result: "not_ready" };
  const cards = read.cards;
  const dwhRows = cards.reduce((n, c) => n + c.rows.length, 0);
  const perCard = cards.map((c) => ({ id: c.id, name: c.name, rows: c.rows.length }));
  const h = history();
  const [batch] = await st.select({ id: h.id, hash: h.fileHash }).from(h)
    .where(and(eq(h.source, spec.historySource), eq(h.fileName, `${spec.batchPrefix}:${date}`), eq(h.status, "IMPORTED")));
  if (!batch) return { ...base, dwhRows, cards: perCard, result: "no_batch" };
  const differences: string[] = [];
  // a code two cards read: a run fails the date, so this engine wouldn't load it as it reads now
  const column = spec.codeRules?.column ?? "TLBTCD";
  const twice = cards.length > 1 ? codesInTwoCards(cards, column) : [];
  if (twice.length) differences.push(twiceReadMessage(column, twice));
  const ours = new Map<string, Record<string, string | null>>();
  for (const card of cards) {
    const compiled = compileAll(spec.queries?.find((q) => q.id === card.id)?.mapping ?? [], "db_host");
    if ("error" in compiled) throw new Error(`Mapping of ${card.name}: ${compiled.column}: ${compiled.error}`);
    for (const raw of card.rows) {
      const m = mapRow(raw, spec.codeRules, compiled);
      if (!("values" in m)) { differences.push(`A DWH row isn't loadable: ${"unmapped" in m ? m.unmapped : m.error}`); continue; }
      const errors = validateRow(m.values, table);
      if (errors.length) { differences.push(`A DWH row is invalid: ${errors.join("; ")}`); continue; }
      const k = JSON.stringify(keyOf(table, m.values));
      if (!ours.has(k)) ours.set(k, m.values);
    }
  }
  const theirs = new Map<string, Record<string, string | null>>();
  const stored = await batchValues(st, table, batch.id);
  for (const r of stored) theirs.set(JSON.stringify(keyOf(table, r)), r);
  for (const [k, v] of ours) {
    const t = theirs.get(k);
    if (!t) { differences.push(`Key ${k}: mapped from the DWH, not in the batch (another batch may hold it)`); continue; }
    for (const col of table.columns) {
      const a = norm(v[col.name] ?? null, col.type), b = norm(t[col.name] ?? null, col.type);
      if (a !== b) differences.push(`Key ${k}: ${col.name} is ${JSON.stringify(a)} here, ${JSON.stringify(b)} in staging`);
    }
  }
  for (const k of theirs.keys()) if (!ours.has(k)) differences.push(`Key ${k}: in the batch, not mapped from the DWH now`);
  const hashSame = batchHash(cards) === batch.hash.trim();
  return { date, dwhRows, cards: perCard, stagingRows: stored.length, hashSame, differences, result: differences.length || !hashSame ? "differs" : "same" };
}
