// A PostgreSQL connection the server refused at login is tried again before the operation fails. Production saw
// kofisdb answer `FATAL: no pg_hba.conf entry for host …` (SQLSTATE 28000) now and then for a host it allows, and the
// same connect pass seconds later (owner, 30 Nov). Only a refusal that proves nothing ran is retried: the server
// refused the connection before any statement reached it, so running the statement again can't apply it twice.
//
// - `isHbaRefusal`: SQLSTATE 28000 whose message names pg_hba.conf ("no pg_hba.conf entry …", "pg_hba.conf rejects
//   …"). A wrong password (28P01) and 28000 without pg_hba.conf (role not allowed to log in) are not retried.
//   Bun.SQL's PostgresError carries the SQLSTATE in `errno` (`code` = ERR_POSTGRES_SERVER_ERROR, `severity` FATAL:
//   checked against a server with such a pg_hba.conf); node-postgres and postgres.js carry it in `code`. A Drizzle
//   error wraps it in `cause`. The message is read only for the words pg_hba.conf, never logged or quoted (it names the
//   host, the user and the database).
// - `isConnectFailure`: a network failure at connect (refused, reset, timed out). Retried only where the statement is a
//   connect probe (migrations' first connection), never for a statement that may have run.
// - 3 attempts in all, 1 s then 3 s apart (`retryDefaults`, which tests set to no wait). Each retried refusal logs one
//   warn line: the error's name, SQLSTATE or code, the target's host and database; never the user, password or URL.
// - A retry that ends in success stays visible: every refused attempt, every connection that opened after refusals and
//   every operation that gave up is counted per target since the process started (`refusalStats`, in memory only), and a
//   success after refusals logs one info line.
// - An operation that keeps its own count (an import run, a source pull: Monitoring persists it, spec 2026-11-30 §6.9)
//   runs its work in a `refusalTally()`: every refusal noted while it runs, in its async context only (two runs at once
//   share the staging pool but never a tally), is counted there too, per target.
import { AsyncLocalStorage } from "node:async_hooks";
import type { SQL } from "bun";
import { log } from "./log";

/** Waits between attempts: attempt n+1 waits delaysMs[n-1]; attempts in all = delaysMs.length + 1. Tests replace them. */
export const retryDefaults: { delaysMs: readonly number[]; sleep: (ms: number) => Promise<void> } = {
  delaysMs: [1000, 3000],
  sleep: (ms) => Bun.sleep(ms),
};

type Fields = { errno?: unknown; code?: unknown; message?: unknown; name?: unknown; cause?: unknown };
/** The error and the driver error it wraps (Drizzle's DrizzleQueryError, a cause chain of one). */
const layers = (e: unknown): Fields[] => {
  const o = (e ?? {}) as Fields;
  return o.cause && typeof o.cause === "object" ? [o, o.cause as Fields] : [o];
};
const SQLSTATE = /^[0-9A-Z]{5}$/;

/** The SQLSTATE an error carries (Bun.SQL `errno`; node-postgres/postgres.js `code`), or null. */
export function sqlstateOf(e: unknown): string | null {
  for (const l of layers(e)) for (const v of [l.errno, l.code]) if (typeof v === "string" && SQLSTATE.test(v)) return v;
  return null;
}

/** The server refused the connection by its pg_hba.conf rules (SQLSTATE 28000 naming pg_hba.conf). */
export function isHbaRefusal(e: unknown): boolean {
  return layers(e).some((l) => (l.errno === "28000" || l.code === "28000") && typeof l.message === "string" && l.message.includes("pg_hba.conf"));
}

/** Codes of a connect that failed on the network (Bun.SQL's own, Node's socket codes). */
const CONNECT_CODES = new Set(["ERR_POSTGRES_CONNECTION_REFUSED", "ERR_POSTGRES_CONNECTION_TIMEOUT", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT"]);

/** The connect failed on the network: refused, reset or timed out. Only for a statement that provably didn't run. */
export function isConnectFailure(e: unknown): boolean {
  return layers(e).some((l) => typeof l.code === "string" && CONNECT_CODES.has(l.code));
}

/** A pg_hba refusal or a network failure at connect: what a connect probe (no statement of ours) retries. */
export const isConnectRefusal = (e: unknown): boolean => isHbaRefusal(e) || isConnectFailure(e);

/** Where a connection goes, as a log line may name it: host and database only. */
export type DbTarget = { host: string | null; database: string | null };

/** The host and database of a postgres:// URL (never its user or password); nulls when it doesn't parse. */
export function targetOf(url: string | undefined): DbTarget {
  try {
    const u = new URL(url ?? "");
    return { host: u.hostname || null, database: decodeURIComponent(u.pathname.slice(1)) || null };
  } catch {
    return { host: null, database: null };
  }
}

/** Refusals of one target (host and database) since the process started: what Monitoring will persist and show next. */
export type RefusalStat = {
  host: string | null;
  database: string | null;
  /** Attempts refused (each counted, the last of a run that gave up included). */
  refused: number;
  /** Connections that opened after one or more refusals: a retry that ended in success. */
  recovered: number;
  /** Operations that failed because every attempt was refused. */
  exhausted: number;
  lastRefusedAt: Date | null;
  /** The last refusal's SQLSTATE (28000) or connect code (ECONNREFUSED …); never the server's text. */
  lastCode: string | null;
};
const stats = new Map<string, RefusalStat>();
const statOf = (t: DbTarget): RefusalStat => {
  const key = JSON.stringify([t.host, t.database]);
  let s = stats.get(key);
  if (!s) stats.set(key, (s = { host: t.host, database: t.database, refused: 0, recovered: 0, exhausted: 0, lastRefusedAt: null, lastCode: null }));
  return s;
};
const codeOf = (e: unknown): string | null =>
  sqlstateOf(e) ?? layers(e).map((l) => l.code).find((c): c is string => typeof c === "string" && CONNECT_CODES.has(c)) ?? null;

/** Every target's refusal counts since the process started (copies, in first-refused order); in-process only. */
export function refusalStats(): RefusalStat[] {
  return [...stats.values()].map((s) => ({ ...s }));
}
/** Forgets the counts (tests). */
export function resetRefusalStats(): void {
  stats.clear();
}

/** Refusals counted for one operation while `run` is on, per target (host and database). */
export type RefusalTally = {
  /** `fn`, with every refusal noted in its async context counted here (as well as in refusalStats). */
  run<T>(fn: () => Promise<T>): Promise<T>;
  /** Refused attempts counted, of the targets `which` accepts (default: every one). */
  refused(which?: (t: DbTarget) => boolean): number;
};
const tallies = new AsyncLocalStorage<Map<string, { target: DbTarget; refused: number }>>();

/** Two targets are the same database: same host (any case) and database. */
export const sameTarget = (a: DbTarget, b: DbTarget): boolean =>
  (a.host ?? "").toLowerCase() === (b.host ?? "").toLowerCase() && a.database === b.database;

/** A new, empty tally; nested tallies count in the innermost only. */
export function refusalTally(): RefusalTally {
  const counts = new Map<string, { target: DbTarget; refused: number }>();
  return {
    run: (fn) => tallies.run(counts, fn),
    refused: (which = () => true) => [...counts.values()].filter((c) => which(c.target)).reduce((n, c) => n + c.refused, 0),
  };
}

/**
 * Counts one refused attempt of `target`. `waitMs` = the wait before the next attempt (one warn line: the error's name,
 * SQLSTATE or code, host, database), or null when it was the last attempt (counted as exhausted; the caller's failure
 * is logged as before).
 */
export function noteRefusal(e: unknown, target: DbTarget, attempt: number, of: number, waitMs: number | null, what: RetryWhat = "database"): void {
  const s = statOf(target);
  const code = codeOf(e);
  s.refused++;
  const tally = tallies.getStore();
  if (tally) {
    const key = JSON.stringify([(target.host ?? "").toLowerCase(), target.database]);
    const t = tally.get(key) ?? { target, refused: 0 };
    t.refused++;
    tally.set(key, t);
  }
  s.lastRefusedAt = new Date();
  s.lastCode = code;
  if (waitMs === null) {
    s.exhausted++;
    return;
  }
  const top = (e ?? {}) as Fields;
  // `sqlstate`, not `code`: the log redacts a key named code (one-time codes)
  log.warn({ errorName: typeof top.name === "string" ? top.name : "Error", sqlstate: code, host: target.host, database: target.database, attempt, of, waitMs },
    `${what} connection refused; trying again`);
}

/** Counts a connection of `target` that opened after `refused` refusals (a retry that ended in success); one info line. */
export function noteRecovered(target: DbTarget, refused: number, what: RetryWhat = "database"): void {
  statOf(target).recovered++;
  log.info({ host: target.host, database: target.database, refused }, `${what} connection opened after refusals`);
}

/** What a target is, as its log lines name it (an Import file feed's FTP / SFTP server is a "file server"). */
export type RetryWhat = "database" | "file server";

export type RetryOptions = {
  /** What the target is, for the log lines (default "database"). */
  what?: RetryWhat;
  /** Which errors are tried again (default: a pg_hba refusal only). Anything else is thrown at once. */
  retryIf?: (e: unknown) => boolean;
  target: DbTarget;
  delaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
  /** Called on every refused attempt `retryIf` accepted, the last one included (after it is counted and logged). */
  onRefused?: (attempt: number, e: unknown) => void;
};

/**
 * `fn`, tried again after each refusal `retryIf` accepts, up to delaysMs.length + 1 attempts; the last error is thrown
 * as it came. Every refusal is counted per target (`refusalStats`), and a success after refusals too.
 */
export async function withConnectRetry<T>(fn: (attempt: number) => Promise<T>, o: RetryOptions): Promise<T> {
  const delays = o.delaysMs ?? retryDefaults.delaysMs;
  const sleep = o.sleep ?? retryDefaults.sleep;
  const retryIf = o.retryIf ?? isHbaRefusal;
  for (let attempt = 1; ; attempt++) {
    let value: T;
    try {
      value = await fn(attempt);
    } catch (e) {
      if (!retryIf(e)) throw e;
      const wait = delays[attempt - 1];
      noteRefusal(e, o.target, attempt, delays.length + 1, wait ?? null, o.what);
      o.onRefused?.(attempt, e);
      if (wait === undefined) throw e;
      await sleep(wait);
      continue;
    }
    if (attempt > 1) noteRecovered(o.target, attempt - 1, o.what);
    return value;
  }
}

type Query = PromiseLike<unknown> & { values(): PromiseLike<unknown> };
type Client = Pick<SQL, "unsafe" | "begin">;

/**
 * `client` whose statements and transactions are tried again on a pg_hba refusal (`withConnectRetry`), for Drizzle's
 * bun-sql driver, which calls only `unsafe(q, params)` (awaited, or `.values()`) and `begin(fn)`. A refused statement
 * never reached the server; a transaction is tried again only when its body never started (the refusal came while
 * opening its connection), so a write is never run twice. Everything else is the client's own.
 */
export function retryingClient<C extends Client>(client: C, target: DbTarget, opts: Omit<RetryOptions, "target" | "retryIf"> = {}): C {
  const unsafe = (q: string, params?: unknown[]): Query => {
    const run = (values: boolean) => withConnectRetry(() => {
      const query = client.unsafe(q, params) as unknown as Query;
      return Promise.resolve(values ? query.values() : query);
    }, { ...opts, target });
    return {
      then: <A = unknown, B = never>(ok?: ((v: unknown) => A | PromiseLike<A>) | null, fail?: ((r: unknown) => B | PromiseLike<B>) | null) => run(false).then(ok, fail),
      values: () => run(true),
    };
  };
  const begin = (...args: unknown[]): Promise<unknown> => {
    const body = args[args.length - 1] as (tx: unknown) => unknown;
    const head = args.slice(0, -1);
    let started = false;
    const wrapped = (tx: unknown) => { started = true; return body(tx); };
    return withConnectRetry(() => {
      started = false;
      return (client.begin as unknown as (...a: unknown[]) => Promise<unknown>).apply(client, [...head, wrapped]);
    }, { ...opts, target, retryIf: (e) => !started && isHbaRefusal(e) });
  };
  return new Proxy(client, {
    get(t, key) {
      if (key === "unsafe") return unsafe;
      if (key === "begin") return begin;
      const v: unknown = Reflect.get(t, key, t);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
}
