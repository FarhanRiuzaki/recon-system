// A report design's lookups at run time (DEC-072 stage 4, owner 11 Dec 2026): for a page of rows, each lookup asks its
// database once per batch of distinct keys and its answer columns become the fields `lookup:<name>.<column>` of the
// row. The same connector as a source's lookup (ingest): one checked SELECT with `:keys` bound as parameters, PostgreSQL
// in a READ ONLY transaction, SQL Server sent nothing but that SELECT; the query is checked again before every batch.
//
// Unlike a source's lookup (which skips or quarantines a row), a report keeps every row (owner): no match, an empty
// key or a key value that isn't of its type leaves the fields empty; of several answer rows for one key the first is
// used and counted, so the designer's preview can say so. A lookup that fails stops the file: a query its database
// refuses is final (the file says why in one fixed sentence), a database that doesn't answer is tried again by the
// queue. Nothing but the lookup's name, column names and counts leaves this file; never a value.
import type { ReportLookup, ReportSpec } from "@starterkit/shared/contracts/reports";
import { KEY_NO, lookupBatchSize, type LookupEngine, type LookupKeyType, lookupKeyValue, lookupTimeoutSeconds } from "@starterkit/shared/lookups";
import { lookupRef } from "@starterkit/shared/reports";
import { ApiError } from "../../kernel/errors";
import type { InTx } from "../../kernel/db";
import { checkLookupSelect, type Column, type Connector, ConnectorError, connectorFor, keyOutOfRange, lookupFailed, lookupTimeoutText, type Row } from "../ingest";
import type { DataRow } from "./cells";
import { databasesById, databaseSecret } from "./databases";

/** The database a lookup asks: its engine, its connect time (s) and a connector whose statements stop after `ms`. */
export type LookupDatabase = { engine: LookupEngine; connectSeconds: number; connect: (statementTimeoutMs: number) => Connector };
/** What a lookup did over the rows so far: distinct keys sent, how many found a row, keys with several answer rows, key values not of their type. */
export type LookupNote = { name: string; sent: number; matched: number; several: number; badKeys: number };

const GRACE_SECONDS = 2, CONNECT_RETRY_SECONDS = 5;
const keyType = (l: ReportLookup, j: number): LookupKeyType => l.keys[j]!.type ?? "text";
const keyCols = (l: ReportLookup) => l.keys.map((k, j) => ({ as: k.as, type: keyType(l, j) }));
const fail = (name: string, message: string) => new ConnectorError("query", null, `Lookup ${name}: ${message}`);

async function timed<T>(p: Promise<T>, seconds: number, extra = 0): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  p.catch(() => {});
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ConnectorError("timeout", null, lookupTimeoutText(seconds), seconds)), (seconds + extra) * 1000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

/** Whether a lookup's failure is final for the file (its query or design), not worth another try. */
export const lookupIsFinal = (e: ConnectorError) => e.kind === "query" || e.kind === "spec";

/**
 * The lookups of `spec` over `databases` (by id), for one file or preview: each connector opens on first use and is
 * kept; every key asked keeps its answer. `timeoutSeconds` caps each lookup's own (the preview). Call close().
 */
export function lookupRunner(spec: ReportSpec, databases: ReadonlyMap<string, LookupDatabase>, o: { timeoutSeconds?: number } = {}) {
  const lookups = spec.lookups ?? [];
  const secondsOf = (l: ReportLookup) => Math.min(lookupTimeoutSeconds(l), o.timeoutSeconds ?? Infinity);
  const open = new Map<string, Connector>();
  const described = new Map<string, Column[]>();
  const answers = new Map<string, Map<string, Record<string, string | null> | null>>(lookups.map((l) => [l.name, new Map()]));
  const notes = new Map<string, LookupNote>(lookups.map((l) => [l.name, { name: l.name, sent: 0, matched: 0, several: 0, badKeys: 0 }]));
  const engineOf = (l: ReportLookup): LookupEngine => databases.get(l.database)?.engine ?? "postgres";

  function connectorOf(l: ReportLookup): Connector {
    const db = databases.get(l.database);
    if (!db) throw fail(l.name, "its database is gone. Pick the lookup's database again in a new version of the design.");
    let c = open.get(l.name);
    if (!c) { c = db.connect((secondsOf(l) + GRACE_SECONDS) * 1000); open.set(l.name, c); }
    return c;
  }

  async function columnsOf(l: ReportLookup, c: Connector): Promise<Column[]> {
    let cols = described.get(l.name);
    if (cols) return cols;
    const connect = (databases.get(l.database)?.connectSeconds ?? 0) + CONNECT_RETRY_SECONDS;
    try { cols = await timed(c.lookupColumns(l.query, keyCols(l)), secondsOf(l), connect); } catch (e) { throw lookupFailed(l.name, e); }
    const have = new Set(cols.map((x) => x.name.toLowerCase()));
    if (!have.has(KEY_NO)) throw fail(l.name, `the answer has no column ${KEY_NO}. Answer k.${KEY_NO}, the number of each key row: SELECT k.${KEY_NO}, ….`);
    const missing = l.columns.filter((n) => !have.has(n));
    if (missing.length) throw fail(l.name, `the answer has no column ${missing.join(", ")}. The query must answer each column the lookup brings.`);
    const wanted = new Set([KEY_NO, ...l.columns]);
    cols = cols.filter((x) => wanted.has(x.name.toLowerCase()));
    described.set(l.name, cols);
    return cols;
  }

  async function ask(l: ReportLookup, ids: Map<string, string[]>): Promise<void> {
    const known = answers.get(l.name)!;
    const todo = [...ids].filter(([id]) => !known.has(id));
    if (!todo.length) return;
    const c = connectorOf(l);
    const cols = await columnsOf(l, c);
    const size = lookupBatchSize(engineOf(l), l.keys.length);
    const note = notes.get(l.name)!;
    for (let i = 0; i < todo.length; i += size) {
      const batch = todo.slice(i, i + size);
      let rows: Row[];
      try { rows = await timed(c.lookupRows(l.query, keyCols(l), batch.map(([, v]) => v), cols), secondsOf(l)); } catch (e) { throw lookupFailed(l.name, e); }
      const got = new Map<number, Record<string, string | null>>();
      const twice = new Set<number>();
      for (const r of rows) {
        const n = Number(r[KEY_NO]);
        if (!Number.isInteger(n) || n < 1 || n > batch.length) throw fail(l.name, `the answer has a row whose ${KEY_NO} wasn't sent. Answer k.${KEY_NO} as :keys holds it.`);
        // several rows for one key: the first the database answered is used (owner); the preview says how many keys
        if (got.has(n)) { twice.add(n); continue; }
        got.set(n, Object.fromEntries(l.columns.map((col) => [col, r[col] ?? null])));
      }
      batch.forEach(([id], j) => known.set(id, got.get(j + 1) ?? null));
      note.sent += batch.length; note.matched += got.size; note.several += twice.size;
    }
  }

  /** Fills the lookup fields of `rows` in place; a row without a match keeps them empty. */
  async function enrich(rows: DataRow[]): Promise<void> {
    for (const l of lookups) {
      const wanted = new Map<string, string[]>();
      const idOf: (string | null)[] = rows.map((row) => {
        const sent: string[] = [];
        for (const [j, k] of l.keys.entries()) {
          const raw = row.values[k.ref];
          if (raw === null || raw === undefined || raw === "") return null;
          const v = lookupKeyValue(keyType(l, j), String(raw));
          if (v === null || keyOutOfRange(engineOf(l), keyType(l, j), v) !== null) { notes.get(l.name)!.badKeys += 1; return null; }
          sent.push(v);
        }
        const id = JSON.stringify(sent);
        wanted.set(id, sent);
        return id;
      });
      await ask(l, wanted);
      const known = answers.get(l.name)!;
      rows.forEach((row, i) => {
        const got = idOf[i] ? known.get(idOf[i]!) ?? null : null;
        for (const col of l.columns) row.values[lookupRef(l.name, col)] = got?.[col] ?? null;
      });
    }
  }

  return {
    enrich,
    notes: () => [...notes.values()],
    /** The lookup fields marked customer data. */
    customer: () => lookups.flatMap((l) => l.customer.map((col) => lookupRef(l.name, col))),
    close: async () => { await Promise.all([...open.values()].map((c) => c.close().catch(() => {}))); open.clear(); },
  };
}
export type ReportLookupRunner = ReturnType<typeof lookupRunner>;

/** The runner of `spec` over the space's stored report databases; null for a design without lookups. */
export async function lookupsOf(tx: InTx, spaceId: string, spec: ReportSpec, o: { timeoutSeconds?: number; connectSeconds?: number } = {}): Promise<ReportLookupRunner | null> {
  if (!spec.lookups?.length) return null;
  const rows = await databasesById(tx, spaceId, [...new Set(spec.lookups.map((l) => l.database))]);
  return lookupRunner(spec, new Map([...rows].map(([id, r]): [string, LookupDatabase] => {
    const opt = r.options as { tls: boolean; connectTimeoutSeconds: number };
    const connectSeconds = Math.min(opt.connectTimeoutSeconds, o.connectSeconds ?? Infinity);
    return [id, { engine: r.engine as LookupEngine, connectSeconds, connect: (ms) => connectorFor(r.engine as LookupEngine, databaseSecret(r), { tls: opt.tls, connectTimeoutSeconds: connectSeconds, statementTimeoutMs: ms }) }];
  })), o);
}

/**
 * A design's lookups at a save and an unsaved preview: each names a report database of the space, and its query is
 * one plain SELECT reading `:keys` on that database's engine (checked again before every run). 400 naming the place.
 */
export async function checkLookups(tx: InTx, spaceId: string, spec: ReportSpec): Promise<void> {
  const list = spec.lookups ?? [];
  if (!list.length) return;
  const dbs = await databasesById(tx, spaceId, [...new Set(list.map((l) => l.database))]);
  for (const [i, l] of list.entries()) {
    const db = dbs.get(l.database);
    if (!db) throw new ApiError("bad_request", `Check lookups.${i}.database: Pick the lookup's database: this space has no such report database.`);
    try { checkLookupSelect(db.engine as LookupEngine, l.query); } catch (e) {
      throw e instanceof ConnectorError ? new ApiError("bad_request", `Check lookups.${i}.query: ${e.message}`) : e;
    }
  }
}
