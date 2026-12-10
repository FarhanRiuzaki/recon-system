// Source lookups at run time (spec docs/superpowers/specs/2026-12-01-source-lookups-design.md §4): for a batch of rows,
// each lookup of the version asks its own connection once per LOOKUP_BATCH distinct keys (fewer on SQL Server, 2,100
// parameters), and its answer is joined back to the rows by `_k`, the number of each key row in `:keys`.
//
// - The keys are the row's values after the computed columns (map.ts lookupKeysOf), sent in one spelling per type
//   (lookupKeyValue). A key value that isn't of its type, or that the other database's type can't hold (a whole number
//   past bigint, a year outside 1–9999, a decimal past decimal(38,10) on SQL Server, a text longer than its varchar or
//   nvarchar), quarantines its row: it is never sent, and never blocks the batch. An empty key value is no match.
// - The answer is joined back on `_k` only, never on the key values (SQL Server may compare text without case or
//   trailing spaces, and merge two keys in a GROUP BY). Every answer row must carry `_k` and the columns the lookup
//   brings (checked once, on the described columns), answer a `_k` that was sent, and at most one row per `_k`; anything
//   else fails the run with a sentence naming the lookup, so a batch is never stored half looked up (spec §4 step 6).
// - On a pull or a file (`guard`), a required lookup that finds none of 20 or more keys of a batch fails the run too:
//   its table is likely empty or being reloaded, and skipping every row would lose them for good.
// - Each query of a lookup (its columns described, each batch) has the lookup's own timeout (`timeoutSeconds`, 60 s when
//   left out; a caller may cap it: Test on the sample waits at most 60 s), timed here on the client: past it the run
//   fails with a sentence saying how to raise it. The connector's own statement timeout sits a little past it, so the
//   other database stops the query too (PostgreSQL: statement_timeout in its READ ONLY transaction; SQL Server: the
//   driver's requestTimeout, nothing sent but the checked SELECT). The first query of a lookup also opens its
//   connection, so it gets the connection's connect time on top.
// - What leaves this file in an error or the log: the lookup's name, column names and counts; never a value. A query the
//   lookup's database refused keeps that database's own words apart (ConnectorError.serverText, sanitised: masked
//   values, no host, user or password), shown only by Test on the sample, never in a pull's stored failure.
import { businessDatePlaceholders, lookupBatchSize, type LookupEngine, lookupKeyValue, type LookupKeyType, lookupTimeoutSeconds } from "@starterkit/shared/lookups";
import type { SourceSpec } from "@starterkit/shared/contracts/sources";
import { type Column, type Connector, ConnectorError, type LookupKeyCol, type Row } from "./connectors";
import { lookupKeysOf, type LookupValues, type MapContext } from "./map";

type Lookup = NonNullable<SourceSpec["lookups"]>[number];
/**
 * The connection a lookup queries: its engine, how long its connect may take (s), and a connector over it whose
 * statements stop after `statementTimeoutMs` (the caller sets its connect timeout; the runner closes it).
 */
export type LookupConnection = { engine: LookupEngine; connectSeconds: number; connect: (statementTimeoutMs: number) => Connector };

/** The connector's own statement timeout past the lookup's, so the client's timer speaks first and the server stops too. */
export const STATEMENT_GRACE_SECONDS = 2;
/** The time a connect may take on top of the first query: the connection's connect timeout and its retries' waits (connectors/index.ts). */
const CONNECT_RETRY_SECONDS = 5;
/** A lookup query that took longer than its timeout: what to do about it. */
export const lookupTimeoutText = (seconds: number) =>
  `The lookup didn't answer within ${seconds} s. Raise its timeout under Lookups, or make the query faster (index the columns it matches on).`;
/** `p`, or a timeout ConnectorError after `seconds` (+ `extraSeconds` to connect); a late answer or failure of `p` is dropped. */
async function timed<T>(p: Promise<T>, seconds: number, extraSeconds = 0): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  p.catch(() => {}); // a failure after the timer spoke goes nowhere
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ConnectorError("timeout", null, lookupTimeoutText(seconds), seconds)), (seconds + extraSeconds) * 1000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

/** What a row is given by the lookups: its values, or why it goes no further (a required lookup without a match, a bad key). */
export type Looked =
  | { kind: "none" }
  | { kind: "values"; values: LookupValues }
  | { kind: "skipped"; by: string; values: LookupValues }
  | { kind: "quarantine"; reasons: Record<string, string> };

/** A lookup that failed: the run stops (a pull fails, a file is tried again later), never read as "no match". */
export const lookupFailed = (name: string, e: unknown): ConnectorError => {
  if (!(e instanceof ConnectorError)) throw e;
  // a lookup's own spec problem (no such column, a refused SELECT) fails the run; it never pauses the source
  return new ConnectorError(e.kind === "spec" ? "query" : e.kind, e.code, `Lookup ${name}: ${e.message}`, e.seconds, null, e.serverText);
};
const fail = (name: string, message: string) => new ConnectorError("query", null, `Lookup ${name}: ${message}`);

/** The column of `:keys` numbering its rows (dialect.ts KEY_NO). */
const KEY_NO = "_k";
/** A required lookup finding none of at least this many keys of a batch fails the run (its table empty or reloading). */
export const EMPTY_GUARD_MIN = 20;
const keyType = (l: Lookup, j: number): LookupKeyType => l.keys[j]!.type ?? "text";

const INT64 = 9223372036854775807n;
/**
 * Why key value `v` (lookupKeyValue's spelling) can't be sent to `engine` as `type`, or null: what the cast of the
 * other database (dialect.ts keyCast) would refuse or change, so the answer could never find the row again.
 */
export function keyOutOfRange(engine: LookupEngine, type: LookupKeyType, v: string): string | null {
  if (type === "integer") return BigInt(v) > INT64 || BigInt(v) < -INT64 - 1n ? "is past the largest whole number the database takes" : null;
  if (type === "date") return Number(v.slice(0, 4)) < 1 ? "is before the year 1" : null;
  if (type === "decimal") {
    const [whole = "", frac = ""] = v.replace(/^-/, "").split(".");
    if (engine === "mssql" && (whole.length > 28 || frac.length > 10)) return "has more digits than SQL Server's decimal(38,10) holds (28 before the point, 10 after)";
    return whole.length > 1000 ? "has too many digits" : null;
  }
  if (engine !== "mssql") return null;
  const ascii = /^[\x00-\x7f]*$/.test(v);
  return ascii ? (v.length > 8000 ? "is longer than 8,000 characters" : null) : v.length > 4000 ? "is longer than 4,000 characters" : null;
}
const sayType = (t: LookupKeyType) => (t === "integer" ? "a whole number" : t === "decimal" ? "a number" : "a date (yyyy-mm-dd)");

/**
 * The lookups of one spec over its connections, for one run (a pull, a file, a snapshot, a preview): each connector
 * opens on first use and is kept for the run; each lookup's answer columns are described once; every key asked keeps its
 * answer for the run, so a file asked once before its write transaction is written without asking again (`cached`).
 * `guard`: a required lookup finding none of a batch's 20+ keys fails the run (a pull or file, not a preview).
 * `timeoutSeconds`: each lookup's query timeout (its own, else 60 s; Test on the sample caps it). Call close().
 */
export function lookupRunner(spec: SourceSpec, connections: ReadonlyMap<string, LookupConnection>, o: { guard?: boolean; timeoutSeconds?: (l: Lookup) => number } = {}) {
  const secondsOf = o.timeoutSeconds ?? lookupTimeoutSeconds;
  const lookups = spec.lookups ?? [];
  const open = new Map<string, Connector>();
  const described = new Map<string, Column[]>();
  /** Per lookup: every key asked (as sent) → its answer, null for none. */
  const answers = new Map<string, Map<string, Record<string, string | null> | null>>(lookups.map((l) => [l.name, new Map()]));
  /** Per lookup, how many distinct keys it was sent and how many found a row (the preview says it). */
  const tally = new Map<string, { sent: number; matched: number }>(lookups.map((l) => [l.name, { sent: 0, matched: 0 }]));
  const engineOf = (l: Lookup): LookupEngine | null => connections.get(l.connection)?.engine ?? null;

  function connectorOf(l: Lookup): Connector {
    const conn = connections.get(l.connection);
    if (!conn) throw fail(l.name, "its connection is gone. Set the lookup's connection again in a new version.");
    let c = open.get(l.name);
    if (!c) { c = conn.connect((secondsOf(l) + STATEMENT_GRACE_SECONDS) * 1000); open.set(l.name, c); }
    return c;
  }

  const keyCols = (l: Lookup): LookupKeyCol[] => l.keys.map((k, j) => ({ as: k.as, type: keyType(l, j) }));

  /** The answer columns of `l`, checked: `_k` and every column it brings are there. */
  async function columnsOf(l: Lookup, c: Connector): Promise<Column[]> {
    let cols = described.get(l.name);
    if (cols) return cols;
    // the lookup's first query: it opens the connection too
    const connect = (connections.get(l.connection)?.connectSeconds ?? 0) + CONNECT_RETRY_SECONDS;
    try { cols = await timed(c.lookupColumns(l.query, keyCols(l)), secondsOf(l), connect); } catch (e) { throw lookupFailed(l.name, e); }
    const have = new Set(cols.map((x) => x.name.toLowerCase()));
    if (!have.has(KEY_NO)) throw fail(l.name, `the answer has no column ${KEY_NO}. Answer k.${KEY_NO}, the number of each key row, so each answer row finds its row: SELECT k.${KEY_NO}, ….`);
    const missing = l.columns.filter((n) => !have.has(n));
    if (missing.length) throw fail(l.name, `the answer has no column ${missing.join(", ")}. The query must answer each column the lookup brings.`);
    const wanted = new Set([KEY_NO, ...l.columns]);
    cols = cols.filter((x) => wanted.has(x.name.toLowerCase()));
    described.set(l.name, cols);
    return cols;
  }

  /** Asks `l` for the keys of `ids` not asked yet this run (key id → its values as sent), keeping each answer. */
  async function ask(l: Lookup, ids: Map<string, string[]>): Promise<void> {
    const known = answers.get(l.name)!;
    const todo = [...ids].filter(([id]) => !known.has(id));
    if (!todo.length) return;
    const c = connectorOf(l);
    const cols = await columnsOf(l, c);
    const size = lookupBatchSize(engineOf(l) ?? "postgres", l.keys.length);
    const t = tally.get(l.name)!;
    for (let i = 0; i < todo.length; i += size) {
      const batch = todo.slice(i, i + size);
      let rows: Row[];
      try { rows = await timed(c.lookupRows(l.query, keyCols(l), batch.map(([, v]) => v), cols), secondsOf(l)); } catch (e) { throw lookupFailed(l.name, e); }
      const got = new Map<number, Record<string, string | null>>();
      for (const r of rows) {
        const n = Number(r[KEY_NO]);
        if (!Number.isInteger(n) || n < 1 || n > batch.length) throw fail(l.name, `the answer has a row whose ${KEY_NO} wasn't sent. Answer k.${KEY_NO} as :keys holds it.`);
        if (got.has(n)) throw fail(l.name, `more than one row answers one key (${l.keys.map((k) => k.as).join(", ")}). Answer one row per key, such as MAX(…) with GROUP BY k.${KEY_NO}, or EXISTS.`);
        got.set(n, Object.fromEntries(l.columns.map((col) => [col, r[col] ?? null])));
      }
      if (o.guard && l.required && batch.length >= EMPTY_GUARD_MIN && got.size === 0) {
        throw new ConnectorError("query", null, `Lookup ${l.name} matched none of the ${batch.length} rows sent: its table may be empty or reloading. Nothing was stored; the next pull tries again.`);
      }
      batch.forEach(([id], j) => known.set(id, got.get(j + 1) ?? null));
      t.sent += batch.length;
      t.matched += got.size;
    }
  }

  /**
   * The lookups for `rows` (raw rows of one batch, in order): each row's values, or why it goes no further. A row that
   * never reaches the lookups (its conditions or columns decide it: toRecord says how) is `none`. `cached`: answer only
   * from the keys asked before this run (a file's write, after its keys were all asked): a key not asked is no match.
   */
  async function run(rows: readonly (Record<string, string | null> | null)[], ctx: MapContext, how: { cached?: boolean } = {}): Promise<Looked[]> {
    if (!lookups.length) return rows.map(() => ({ kind: "none" }));
    const out: Looked[] = [];
    // per lookup: its distinct keys (as sent) and each row's key id
    const wanted = new Map<string, Map<string, string[]>>(lookups.map((l) => [l.name, new Map()]));
    const ids: (Record<string, string | null> | null)[] = [];
    for (const raw of rows) {
      const k = raw ? lookupKeysOf(raw, spec, ctx) : null;
      if (!k) { out.push({ kind: "none" }); ids.push(null); continue; }
      if ("reasons" in k) { out.push({ kind: "quarantine", reasons: k.reasons }); ids.push(null); continue; }
      const reasons: Record<string, string> = {};
      const mine: Record<string, string | null> = {};
      for (const l of lookups) {
        const vals = k.keys[l.name];
        if (!vals) { mine[l.name] = null; continue; }
        const sent = vals.map((v, j) => lookupKeyValue(keyType(l, j), v));
        const bad = sent.findIndex((v, j) => v === null || keyOutOfRange(engineOf(l) ?? "postgres", keyType(l, j), v) !== null);
        if (bad >= 0) {
          const t = keyType(l, bad);
          const why = sent[bad] === null ? `is not ${sayType(t)}` : keyOutOfRange(engineOf(l) ?? "postgres", t, sent[bad]!)!;
          reasons[`lookup.${l.name}`] = `lookup.${l.name}: key ${l.keys[bad]!.as} ${JSON.stringify(vals[bad]!.length > 64 ? `${vals[bad]!.slice(0, 64)}…` : vals[bad])} ${why}`;
          continue;
        }
        const id = JSON.stringify(sent);
        wanted.get(l.name)!.set(id, sent as string[]);
        mine[l.name] = id;
      }
      if (Object.keys(reasons).length) { out.push({ kind: "quarantine", reasons }); ids.push(null); continue; }
      out.push({ kind: "values", values: {} });
      ids.push(mine);
    }
    if (!how.cached) for (const l of lookups) await ask(l, wanted.get(l.name)!);
    return out.map((o, i) => {
      const mine = ids[i];
      if (o.kind !== "values" || !mine) return o;
      const values: LookupValues = {};
      let by: string | null = null;
      for (const l of lookups) {
        const id = mine[l.name];
        values[l.name] = id ? answers.get(l.name)!.get(id) ?? null : null;
        if (values[l.name] === null && l.required && by === null) by = l.name;
      }
      return by ? { kind: "skipped", by, values } : { kind: "values", values };
    });
  }

  /**
   * The first lookup whose Ready when (owner, 9 Dec) finds no row, or null when each one with a check finds one: its
   * checked SELECT counted on its own connection, with its timeout (the connect on top). `dated`: whether that check
   * still names `:business_date` (bound to `businessDate`; a check written in full, owner 10 Dec, names none).
   */
  async function ready(businessDate: string): Promise<{ name: string; dated: boolean } | null> {
    for (const l of lookups) {
      if (l.ready === undefined) continue;
      const c = connectorOf(l);
      const connect = (connections.get(l.connection)?.connectSeconds ?? 0) + CONNECT_RETRY_SECONDS;
      let n: number;
      try { n = await timed(c.count({ query: l.ready, businessDate }), secondsOf(l), connect); } catch (e) { throw lookupFailed(l.name, e); }
      if (n === 0) return { name: l.name, dated: businessDatePlaceholders(l.ready) > 0 };
    }
    return null;
  }

  return {
    run,
    ready,
    /** Per lookup, the distinct keys sent so far and how many found a row. */
    tally: () => lookups.map((l) => ({ name: l.name, ...tally.get(l.name)! })),
    close: async () => { await Promise.all([...open.values()].map((c) => c.close())); open.clear(); },
  };
}
export type LookupRunner = ReturnType<typeof lookupRunner>;
