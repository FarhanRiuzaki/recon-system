// Source database connectors (spec §7 "Konektor DB sumber"): one contract, one driver file per engine (the only files
// that import their driver: boundaries.test.ts). Task 5's pipeline drives pulls; the sources module tests a connection,
// introspects a table and pulls a preview sample.
//
// - Identifiers come only from the source's catalog: every column a pull names (the spec's fields, the watermark and id
//   columns) must be one `introspect` returned, else a spec error ("Column "x" is not in table core.txn.").
// - Rows come back as text (dialect.ts): `Row` = column → string, SQL NULL → null (never ""), so row_hash and the
//   natural key tell them apart.
// - A watermark pull is keyset paging (S7): each page `chunk` rows ordered by (watermark, ids…), the next page after the
//   last row's (watermark, ids…) as text. With a cursor and lookback, the first page starts the look back before the
//   cursor's watermark (`>=`: seconds for a date or time, ids for an integer, lookbackOf); Task 5's dedup drops what
//   comes again. Each page reads one row more than it keeps: when that row repeats the page's last (watermark, ids…),
//   the next page would skip it, so the pull stops with a spec error (the source pauses) instead. A NULL watermark or
//   id (in a page, or found first in a column that may hold one) is a spec error too: keyset paging can't place such a
//   row, so it would be skipped. A page is fully read before the next query, and the caller consumes it before asking
//   for more, so memory stays at one page.
// - Every driver error becomes a ConnectorError with a fixed sentence (errors.ts); nothing here logs but a retried
//   pg_hba refusal (retryingConnect: the host and database only).
import type { DbEngine } from "@starterkit/shared/sources";
import type { Readable } from "node:stream";
import {
  CATALOG_DATABASES_MAX, CATALOG_TABLES_PAGE, type CatalogFilter, type CatalogTable, catalogSql, type Column, type Cursor, databasesSql, describeSql, type From, type Lookback, lookbackOf,
  countSql, familyOf, type LookupKeyCol, lookupDescribeSql, lookupSql, minusIds, minusSeconds, nullProbeSql, pingSql, rowsSql, serverSql, tableCountSql, tablesSql,
} from "./dialect";
import { type DbTarget, noteRecovered, noteRefusal, retryDefaults } from "../../../kernel/db-retry";
import { classify, ConnectorError, connectTimeoutError, deadlineError, isConnectTimeout, keepDriverError, specError, type Timeouts } from "./errors";
import { mssqlDriver } from "./mssql";
import { mysqlDriver } from "./mysql";
import { oracleDriver } from "./oracle";
import { postgresDriver } from "./postgres";

export { CATALOG_COUNT_CAP, CATALOG_DATABASES_MAX, CATALOG_TABLES_PAGE, type CatalogTable, checkLookupSelect, checkReadySelect, checkSelect, type Column, DEFAULT_DATABASE, type From, type Lookback, lookbackOf, type LookupKeyCol } from "./dialect";
export { ConnectorError, type ConnectorErrorKind, HOSTNAME_MISMATCH_CODES, NO_TLS_CODES, withServerText } from "./errors";
export { fromTableOf } from "./select-check";
export { noteSent } from "./server-text";

/** The stored credential (sources.source_connections.secret_enc, decrypted). */
export type Secret = { host: string; port: number; database: string; user: string; password: string };
export type ConnectorOptions = { tls: boolean; connectTimeoutSeconds: number; statementTimeoutMs: number };
export type Row = Record<string, string | null>;
export type DriverConfig = Secret & ConnectorOptions;
/** What an engine file gives: rows of one statement, the result columns of one, a cursor over one, and close. */
export type Driver = {
  rows(sql: string, params: (string | null)[]): Promise<Record<string, unknown>[]>;
  describe(sql: string, params: (string | null)[]): Promise<Column[]>;
  stream(sql: string, params: (string | null)[], chunk: number): AsyncGenerator<Record<string, unknown>[]>;
  close(): Promise<void>;
};

export type WatermarkPull = {
  from: From;
  /** The spec's field names; the watermark and id columns are added. */
  columns: string[];
  watermark: { column: string; id_columns: string[] };
  /**
   * The last row pulled before (its watermark and ids, in id_columns order, as this connector wrote them), or null for
   * the start; `ids` null = ids that no longer fit the id columns (other names, order or number): resumes at the watermark.
   */
  after: { wm: string; ids: string[] | null } | null;
  /** The spec's look back (lookbackOf: seconds for a date or time watermark, ids for an integer one). */
  lookback: Lookback;
  chunk: number;
};

export type Connector = {
  /** Connects and runs SELECT 1. */
  test(): Promise<void>;
  /** A table's columns from the catalog (spec error when there is none), or a SELECT's result columns. */
  introspect(from: From): Promise<Column[]>;
  pullWatermark(o: WatermarkPull): AsyncGenerator<Row[]>;
  /**
   * Whether `from` holds a row past `after` (its watermark and ids, no look back): one row at most is asked for. A pull
   * that finds none reads nothing (owner, 9 Dec: a schedule that runs again over data already pulled costs one query).
   */
  hasNew(o: { from: From; watermark: { column: string; id_columns: string[] }; after: { wm: string; ids: string[] } }): Promise<boolean>;
  /**
   * IT's snapshot SELECT for one business date (`:business_date` bound; `:julian_mis_date` too when `julianDate` is
   * given, an import feed's MIS date), streamed `chunk` rows at a time.
   */
  pullSnapshot(query: string, businessDate: string, o: { columns: string[]; chunk: number; julianDate?: number }): AsyncGenerator<Row[]>;
  /** The first `limit` rows of `from`, no watermark predicate (preview). */
  sample(from: From, columns: string[], limit: number): Promise<Row[]>;
  /**
   * The first `limit` rows of `from` whose column `days.column` is on or after `days.from` and before `days.to` (dates):
   * a watermark source's preview for one business date (owner, 7 Dec). A column that isn't a date or time can't be
   * filtered there: the first `limit` rows, `filtered` false.
   */
  sampleDays(from: From, columns: string[], limit: number, days: { column: string; from: string; to: string }): Promise<{ rows: Row[]; filtered: boolean }>;
  /** How many rows `from` has (Count all rows): SELECT COUNT(*) over the table, or over the checked query with its parameters bound. */
  count(from: From): Promise<number>;
  /** Every row of `from`, no watermark predicate and no order, streamed `chunk` rows at a time (Count all rows). */
  scan(from: From, columns: string[], chunk: number): AsyncGenerator<Row[]>;
  /** A lookup's answer columns (spec 2026-12-01): its SELECT described with one empty key row; a spec error when it has none or one twice. */
  lookupColumns(query: string, keys: LookupKeyCol[]): Promise<Column[]>;
  /**
   * A lookup for `rows` (a value per key each), its answer `cols` as text: its checked SELECT alone (PostgreSQL in its
   * READ ONLY transaction; SQL Server gets nothing but the SELECT).
   */
  lookupRows(query: string, keys: LookupKeyCol[], rows: string[][], cols: Column[]): Promise<Row[]>;
  /** The server's version, the login and the database (Oracle: its name) the session is in. */
  server(): Promise<{ version: string; user: string; database: string | null }>;
  /** The databases this login can open (Oracle: the schemas it can read in), CATALOG_DATABASES_MAX at most. */
  databases(): Promise<{ names: string[]; truncated: boolean }>;
  /** One page (CATALOG_TABLES_PAGE) of the tables and views this login can SELECT, after `after`; `next` = the page after. */
  tables(f: CatalogFilter & { after?: { schema: string; name: string } }): Promise<{ items: CatalogTable[]; next: { schema: string; name: string } | null }>;
  /** How many tables and views `f` matches, counted up to `cap`. */
  countTables(f: CatalogFilter, cap: number): Promise<number>;
  close(): Promise<void>;
};

const DRIVERS: Record<DbEngine, (c: DriverConfig) => Driver> = { postgres: postgresDriver, mysql: mysqlDriver, mssql: mssqlDriver, oracle: oracleDriver };

/** Rows of an object-mode stream in arrays of `chunk`, read as the consumer asks (back-pressure). */
export async function* batches(s: Readable, chunk: number): AsyncGenerator<Record<string, unknown>[]> {
  let page: Record<string, unknown>[] = [];
  for await (const row of s) {
    page.push(row as Record<string, unknown>);
    if (page.length >= chunk) { yield page; page = []; }
  }
  if (page.length) yield page;
}

/** The connector of `engine`; nothing connects until the first call. Call close() when done. */
export function connectorFor(engine: DbEngine, secret: Secret, options: ConnectorOptions): Connector {
  // the credential is masked in a query's refusal should the server quote it (server-text.ts)
  const t: Timeouts = { connectS: options.connectTimeoutSeconds, statementS: Math.ceil(options.statementTimeoutMs / 1000), redact: { host: secret.host, user: secret.user, password: secret.password } };
  const perAttempt = { ...secret, ...options, connectTimeoutSeconds: Math.max(1, Math.floor(options.connectTimeoutSeconds * ATTEMPT_SHARE)) };
  return connectorOver(engine, retryingConnect(() => DRIVERS[engine](perAttempt), t, { host: secret.host, database: secret.database }), t);
}

// A connect that stalls is retried once on a fresh driver: through Docker Desktop's host.docker.internal the dev stack saw
// 8006 ms and 5248 ms stalls on two concurrent tests ending together (api log 2026-11-21), while 300+ cold connects
// from the container took 6-43 ms. Each attempt gets 40 % of the connect timeout, so two leave room for the statements
// inside the caller's deadline. Only a classified connect timeout, and only before the driver answered once.
// A login the server refused by its pg_hba.conf (kofisdb, now and then, 30 Nov: kernel/db-retry.ts) is retried on a
// fresh driver too, 3 attempts in all, retryDefaults' waits apart (1 s, 3 s), each retry one warn line naming the host
// and database, each refusal and a connect that opened after refusals counted per target (kernel refusalStats); also
// only before the driver answered once, so no statement of a pull runs twice (and every statement
// here is read-only anyway).
const ATTEMPTS = 2;
const ATTEMPT_SHARE = 0.4;

/**
 * A driver that starts over on a fresh one when the connect times out (once) or the server refuses this host by its
 * pg_hba.conf (twice, after a wait); its timeout error counts the time spent. `target` names the server in the log.
 */
export function retryingConnect(make: () => Driver, t: Timeouts, target: DbTarget = { host: null, database: null }): Driver {
  let drv = make();
  let connected = false;
  const started = Date.now();
  let attempt = 1;
  let refusals = 0;
  let closed = false;
  /** The wait (ms) before a retry on a fresh driver, else the error to throw. */
  function again(e: unknown, c: ConnectorError): number | ConnectorError {
    if (connected) return c;
    if (c.kind === "access") {
      const delays = retryDefaults.delaysMs;
      const next = delays[refusals];
      noteRefusal(e, target, ++refusals, delays.length + 1, next ?? null); // counted per target (refusalStats)
      return next ?? c;
    }
    if (!isConnectTimeout(c)) return c;
    if (attempt >= ATTEMPTS) return connectTimeoutError(c.code, Math.max(1, Math.round((Date.now() - started) / 1000)));
    attempt++;
    return 0;
  }
  /** Swaps in a fresh driver after the wait, or throws; a connector closed meanwhile (a caller's deadline) stays closed. */
  async function retry(e: unknown): Promise<void> {
    const c = classify(e, t);
    const r = again(e, c);
    // keeps the driver's error, so connectorOver reads a query's refusal again with the query it ran (server-text.ts)
    if (r === c) throw keepDriverError(c, e);
    if (r instanceof ConnectorError) throw r;
    if (r > 0) await retryDefaults.sleep(r);
    if (closed) throw c;
    const stale = drv;
    drv = make();
    void stale.close().catch(() => {});
  }
  /** The driver answered: nothing is retried from now on; a connect that took refusals counts as recovered. */
  function answered(): void {
    if (!connected && refusals > 0) noteRecovered(target, refusals);
    connected = true;
  }
  async function run<T>(f: (d: Driver) => Promise<T>): Promise<T> {
    for (;;) {
      try {
        const r = await f(drv);
        answered();
        return r;
      } catch (e) {
        await retry(e);
      }
    }
  }
  return {
    rows: (q, p) => run((d) => d.rows(q, p)),
    describe: (q, p) => run((d) => d.describe(q, p)),
    async *stream(q, p, chunk) {
      for (;;) {
        let first = true;
        try {
          for await (const page of drv.stream(q, p, chunk)) { first = false; answered(); yield page; }
          return;
        } catch (e) {
          if (!first) throw e;
          await retry(e);
        }
      }
    },
    close: () => { closed = true; return drv.close(); },
  };
}

/** The connector logic over any driver of dialect `d` (connectorFor's engine driver, or a test's fake). */
export function connectorOver(d: DbEngine, drv: Driver, t: Timeouts): Connector {
  /** `p`'s failure as a ConnectorError; `query`: the person's SELECT the statement carried (a refusal's position is told against it). */
  const wrap = <T>(p: Promise<T>, query?: string): Promise<T> => p.catch((e) => { throw classify(e, t, query); });
  const queryOf = (from: From) => ("query" in from ? from.query : undefined);
  const where = (from: From) => ("table" in from ? `table ${from.table}` : "the query");
  const text = (r: Record<string, unknown>, cols: Column[]): Row => Object.fromEntries(cols.map((c) => [c.name, r[c.name] == null ? null : String(r[c.name])]));

  async function introspect(from: From): Promise<Column[]> {
    if ("table" in from) {
      const b = catalogSql(d, from.table);
      const rows = await wrap(drv.rows(b.sql, b.params));
      if (!rows.length) throw specError(`There is no table or view ${from.table} that this user can read.`);
      const yes = (v: unknown) => /^y/i.test(String(v));
      return rows.map((r) => ({ name: String(r.name), type: String(r.type), nullable: yes(r.nullable), unique: yes(r.unique), indexed: yes(r.indexed) }));
    }
    const b = describeSql(d, from);
    const cols = await wrap(drv.describe(b.sql, b.params), from.query);
    // every engine: a query read as no column is refused, never answered as an empty list (a SELECT names at least one)
    if (!cols.length) throw specError("The query returns no columns. Select the columns to read, such as SELECT id, amount FROM ….");
    const twice = cols.find((c, i) => cols.findIndex((x) => x.name === c.name) !== i);
    if (twice) throw specError(`The query returns column "${twice.name}" twice. Give each column its own name.`);
    return cols.map((c) => ({ ...c, unique: null, indexed: null }));
  }

  /** `names` as catalog columns, in that order; a name the source lacks is a spec error. */
  function pick(all: Column[], names: string[], from: From): Column[] {
    return names.map((n) => {
      const c = all.find((x) => x.name === n);
      if (!c) throw specError(`Column "${n}" is not in ${where(from)}.`);
      return c;
    });
  }

  async function* pullWatermark(o: WatermarkPull): AsyncGenerator<Row[]> {
    const all = await introspect(o.from);
    const [wm, ...ids] = pick(all, [o.watermark.column, ...o.watermark.id_columns], o.from) as [Column, ...Column[]];
    const cols = pick(all, [...new Set([...o.columns, wm.name, ...ids.map((c) => c.name)])], o.from);
    const lb = lookbackOf(d, wm, o.lookback);
    if ("problem" in lb) throw specError(lb.problem);
    let cursor: Cursor = null;
    if (o.after) {
      const back = lb.n === 0 ? null : lb.by === "ids" ? minusIds(o.after.wm, lb.n) : minusSeconds(o.after.wm, lb.n);
      cursor = back !== null ? { from: back } : o.after.ids === null ? { from: o.after.wm } : { after: { wm: o.after.wm, ids: o.after.ids } };
    }
    const empty = (c: Column) => specError(`Column "${c.name}" is empty (NULL) in a row of ${where(o.from)}: a pull can't place that row after the last one it read, `
      + `so it would be skipped. Fill "${c.name}" in every row, or pick a watermark and id columns that are never empty.`);
    // a NULL watermark is past no cursor and a NULL id tied at the cursor's watermark is past none either: such rows are
    // never pulled, so a keyset column that may hold NULL (a SELECT's, say a LEFT JOIN) is looked for one first
    const maybeNull = [wm, ...ids].filter((c) => c.nullable !== false);
    if (maybeNull.length) {
      // ponytail: runs the whole SELECT once per pull when it has no NULL; a NOT NULL table column is never probed
      const probe = nullProbeSql(d, o.from, maybeNull);
      const [hit] = await wrap(drv.rows(probe.sql, probe.params), queryOf(o.from));
      if (hit) throw empty(maybeNull[Number(hit.i)] ?? maybeNull[0]!);
    }
    const keyOf = (r: Row) => [wm, ...ids].map((c) => r[c.name]);
    const same = (a: Row, b: Row) => keyOf(a).every((v, j) => v === keyOf(b)[j]);
    for (;;) {
      // one row past the page: when it repeats the page's last (watermark, ids…), the next page (`>` that key) would skip it
      const b = rowsSql(d, { from: o.from, columns: cols, keyset: { wm, ids, cursor }, limit: o.chunk + 1 });
      const read = (await wrap(drv.rows(b.sql, b.params), queryOf(o.from))).map((r) => text(r, cols));
      const page = read.slice(0, o.chunk);
      for (const r of page) { const c = [wm, ...ids].find((x) => r[x.name] === null); if (c) throw empty(c); }
      const last = page[page.length - 1];
      if (last && read.length > o.chunk && same(last, read[o.chunk]!)) {
        const one = ids.length === 1;
        throw specError(`More than one row has watermark ${last[wm.name]} and ${one ? "id" : "ids"} ${ids.map((c) => last[c.name]).join(", ")} in `
          + `${[wm, ...ids].map((c) => `"${c.name}"`).join(", ")}: a pull that stops between them would skip the rest. Pick id columns that are unique together with the watermark.`);
      }
      if (page.length) yield page;
      if (read.length <= o.chunk) return;
      const next = { wm: last![wm.name]!, ids: ids.map((c) => last![c.name]!) };
      // a full page that ends where it started: the source compares the columns differently from their text (a SQL
      // Server datetime read back at another precision, a collation); asking again would return the same page forever
      if (cursor && "after" in cursor && cursor.after.wm === next.wm && cursor.after.ids.every((v, j) => v === next.ids[j])) {
        const one = ids.length === 1;
        throw specError(`The pull did not move past watermark ${next.wm} and ${one ? "id" : "ids"} ${next.ids.join(", ")}: the source compares "${wm.name}" or `
          + `${ids.map((c) => `"${c.name}"`).join(", ")} differently from its own text. Use another watermark or id column.`);
      }
      cursor = { after: next };
    }
  }

  async function hasNew(o: { from: From; watermark: { column: string; id_columns: string[] }; after: { wm: string; ids: string[] } }): Promise<boolean> {
    const [wm, ...ids] = pick(await introspect(o.from), [o.watermark.column, ...o.watermark.id_columns], o.from) as [Column, ...Column[]];
    const b = rowsSql(d, { from: o.from, columns: [wm], keyset: { wm, ids, cursor: { after: o.after } }, limit: 1 });
    return (await wrap(drv.rows(b.sql, b.params), queryOf(o.from))).length > 0;
  }

  async function* pullSnapshot(query: string, businessDate: string, o: { columns: string[]; chunk: number; julianDate?: number }): AsyncGenerator<Row[]> {
    const from: From = { query, businessDate, ...(o.julianDate === undefined ? {} : { julianDate: o.julianDate }) };
    const cols = pick(await introspect(from), o.columns, from);
    const b = rowsSql(d, { from, columns: cols });
    try {
      for await (const page of drv.stream(b.sql, b.params, o.chunk)) yield page.map((r) => text(r, cols));
    } catch (e) {
      throw classify(e, t, query);
    }
  }

  async function lookupColumns(query: string, keys: LookupKeyCol[]): Promise<Column[]> {
    const b = lookupDescribeSql(d, query, keys);
    const cols = await wrap(drv.describe(b.sql, b.params), query);
    if (!cols.length) throw specError("The query returns no columns. Select the keys and the columns to bring.");
    const twice = cols.find((c, i) => cols.findIndex((x) => x.name.toLowerCase() === c.name.toLowerCase()) !== i);
    if (twice) throw specError(`The query returns column "${twice.name}" twice. Give each column its own name.`);
    return cols;
  }

  return {
    test: async () => { await wrap(drv.rows(pingSql(d), [])); },
    lookupColumns,
    async lookupRows(query, keys, rows, cols) {
      const b = lookupSql(d, query, keys, rows, cols); // PostgreSQL and SQL Server only (a spec error for another)
      const names = cols.map((c) => ({ ...c, name: c.name.toLowerCase() }));
      return (await wrap(drv.rows(b.sql, b.params), query)).map((r) => text(r, names));
    },
    introspect,
    pullWatermark,
    hasNew,
    pullSnapshot,
    async count(from) {
      const b = countSql(d, from);
      const [r] = await wrap(drv.rows(b.sql, b.params), queryOf(from));
      const n = Number(r?.n ?? r?.N ?? 0);
      if (!Number.isSafeInteger(n) || n < 0) throw specError("The database answered a count that isn't a whole number.");
      return n;
    },
    async *scan(from, columns, chunk) {
      const cols = pick(await introspect(from), columns, from);
      const b = rowsSql(d, { from, columns: cols });
      try {
        for await (const page of drv.stream(b.sql, b.params, chunk)) yield page.map((r) => text(r, cols));
      } catch (e) {
        throw classify(e, t, queryOf(from));
      }
    },
    async sample(from, columns, limit) {
      const cols = pick(await introspect(from), columns, from);
      const b = rowsSql(d, { from, columns: cols, limit });
      return (await wrap(drv.rows(b.sql, b.params), queryOf(from))).map((r) => text(r, cols));
    },
    async sampleDays(from, columns, limit, days) {
      const all = await introspect(from);
      const cols = pick(all, columns, from);
      const [on] = pick(all, [days.column], from) as [Column];
      const filtered = ["date", "ts", "tstz"].includes(familyOf(d, on.type));
      const b = rowsSql(d, { from, columns: cols, limit, ...(filtered ? { days: { column: on, from: days.from, to: days.to } } : {}) });
      return { rows: (await wrap(drv.rows(b.sql, b.params), queryOf(from))).map((r) => text(r, cols)), filtered };
    },
    async server() {
      const [r] = await wrap(drv.rows(serverSql(d), []));
      const str = (v: unknown) => (v == null ? "" : String(v));
      return { version: str(r?.version), user: str(r?.user), database: r?.database == null ? null : String(r.database) };
    },
    async databases() {
      const names = (await wrap(drv.rows(databasesSql(d), []))).map((r) => String(r.name));
      return { names: names.slice(0, CATALOG_DATABASES_MAX), truncated: names.length > CATALOG_DATABASES_MAX };
    },
    async tables(f) {
      const b = tablesSql(d, { ...f, limit: CATALOG_TABLES_PAGE + 1 });
      const rows = (await wrap(drv.rows(b.sql, b.params))).map((r): CatalogTable => ({
        schema: String(r.schema), name: String(r.name), kind: r.kind === "view" ? "view" : "table", columns: Number(r.columns),
      }));
      const items = rows.slice(0, CATALOG_TABLES_PAGE);
      const last = items[items.length - 1];
      return { items, next: rows.length > CATALOG_TABLES_PAGE && last ? { schema: last.schema, name: last.name } : null };
    },
    async countTables(f, cap) {
      const b = tableCountSql(d, f, cap);
      const [r] = await wrap(drv.rows(b.sql, b.params));
      return Number(r?.n ?? 0);
    },
    close: () => drv.close().catch(() => {}),
  };
}

/**
 * `fn(connector)` within `seconds` in all (connect and statements together); the connector is then closed in the
 * background. For a request
 * someone waits on: the web's backend client gives up after 10 s (apps/web/src/lib/server/backend.ts).
 */
export async function within<T>(c: Connector, seconds: number, fn: (c: Connector) => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([fn(c), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(deadlineError(seconds)), seconds * 1000); })]);
  } finally {
    clearTimeout(timer);
    // not awaited: a driver may close only after its in-flight statement ends, past the deadline the caller waits on
    void c.close().catch(() => {});
  }
}
