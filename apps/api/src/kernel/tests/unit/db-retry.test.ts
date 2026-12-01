// A connection the server refused at login is tried again (kernel/db-retry.ts): which errors count, how many attempts
// and waits, what the warn line names, and that a statement or transaction that may have run is never run again.
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { DrizzleQueryError } from "drizzle-orm";
import {
  isConnectFailure, isConnectRefusal, isHbaRefusal, refusalStats, refusalTally, resetRefusalStats, retryingClient, sameTarget, sqlstateOf, targetOf, withConnectRetry,
} from "../../db-retry";
import { log } from "../../log";

/** Bun.SQL's PostgresError for a FATAL at startup, as seen from a server whose pg_hba.conf has no line for the host. */
const hba = (text = 'no pg_hba.conf entry for host "10.102.187.10", user "kofisapp", database "recon_engine_import", no encryption') =>
  Object.assign(new Error(text), { name: "PostgresError", code: "ERR_POSTGRES_SERVER_ERROR", errno: "28000", severity: "FATAL" });
const pgError = (errno: string, text: string) => Object.assign(new Error(text), { name: "PostgresError", code: "ERR_POSTGRES_SERVER_ERROR", errno });
/** node-postgres / postgres.js shape: the SQLSTATE in `code`. */
const nodePg = (code: string, text: string) => Object.assign(new Error(text), { name: "error", code, severity: "FATAL" });
const net = (code: string) => Object.assign(new Error("Failed to connect"), { name: "PostgresError", code });

const target = { host: "10.102.187.11", database: "recon_engine_import" };
const noWait = { delaysMs: [1000, 3000], sleep: async () => {} };

beforeEach(() => {
  resetRefusalStats();
  spyOn(log, "info").mockImplementation(() => {});
});
afterEach(() => {
  (log.warn as unknown as { mockRestore?: () => void }).mockRestore?.();
  (log.info as unknown as { mockRestore: () => void }).mockRestore();
});

describe("isHbaRefusal", () => {
  it("SQLSTATE 28000 naming pg_hba.conf, in Bun.SQL's, node-postgres' and a Drizzle-wrapped shape", () => {
    expect(isHbaRefusal(hba())).toBe(true);
    expect(isHbaRefusal(hba('pg_hba.conf rejects connection for host "10.0.0.1", user "u", database "d", no encryption'))).toBe(true);
    expect(isHbaRefusal(nodePg("28000", 'no pg_hba.conf entry for host "10.0.0.1"'))).toBe(true);
    expect(isHbaRefusal(new DrizzleQueryError("select 1", [], hba()))).toBe(true);
  });
  it("a wrong password (28P01), 28000 without pg_hba.conf, other errors and non-errors are not", () => {
    expect(isHbaRefusal(pgError("28P01", 'password authentication failed for user "kofisapp"'))).toBe(false);
    expect(isHbaRefusal(pgError("28000", 'role "kofisapp" is not permitted to log in'))).toBe(false);
    expect(isHbaRefusal(pgError("23505", "duplicate key value violates unique constraint pg_hba.conf"))).toBe(false);
    expect(isHbaRefusal(net("ERR_POSTGRES_CONNECTION_REFUSED"))).toBe(false);
    expect([isHbaRefusal(null), isHbaRefusal("pg_hba.conf"), isHbaRefusal({ errno: "28000" })]).toEqual([false, false, false]);
  });
  it("sqlstateOf reads errno (Bun.SQL) or a five-character code (node-postgres), never Bun's own code", () => {
    expect([sqlstateOf(hba()), sqlstateOf(nodePg("28000", "x")), sqlstateOf(net("ECONNRESET")), sqlstateOf(new DrizzleQueryError("q", [], pgError("57014", "x")))])
      .toEqual(["28000", "28000", null, "57014"]);
  });
});

describe("isConnectFailure", () => {
  it("a connect refused, reset or timed out on the network; not a server error", () => {
    for (const c of ["ERR_POSTGRES_CONNECTION_REFUSED", "ERR_POSTGRES_CONNECTION_TIMEOUT", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT"]) expect([c, isConnectFailure(net(c))]).toEqual([c, true]);
    expect(isConnectFailure(hba())).toBe(false);
    expect(isConnectFailure(pgError("28P01", "x"))).toBe(false);
    expect([isConnectRefusal(hba()), isConnectRefusal(net("ECONNREFUSED")), isConnectRefusal(pgError("28P01", "x"))]).toEqual([true, true, false]);
  });
});

describe("targetOf", () => {
  it("names the host and database of a URL, never its user or password", () => {
    const t = targetOf("postgres://kofisapp:S3cret%40pw@10.102.187.11:5432/recon_engine_import?sslmode=disable");
    expect(t).toEqual({ host: "10.102.187.11", database: "recon_engine_import" });
    expect(JSON.stringify(t)).not.toContain("kofisapp");
    expect(targetOf(undefined)).toEqual({ host: null, database: null });
    expect(targetOf("not a url")).toEqual({ host: null, database: null });
  });
});

describe("withConnectRetry", () => {
  it("refused twice, then connected: 3 attempts, 1 s then 3 s apart, one warn line per retry naming host, database, name and SQLSTATE only", async () => {
    const warn = spyOn(log, "warn").mockImplementation(() => {});
    const waits: number[] = [];
    let calls = 0;
    const got = await withConnectRetry(async (n) => { calls++; if (n < 3) throw hba(); return "ok"; }, { target, sleep: async (ms) => { waits.push(ms); } });
    expect([got, calls, waits]).toEqual(["ok", 3, [1000, 3000]]);
    expect(warn).toHaveBeenCalledTimes(2);
    const [fields, msg] = warn.mock.calls[0] as unknown as [Record<string, unknown>, string];
    expect(fields).toEqual({ errorName: "PostgresError", sqlstate: "28000", host: "10.102.187.11", database: "recon_engine_import", attempt: 1, of: 3, waitMs: 1000 });
    expect(msg).toBe("database connection refused; trying again");
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain("kofisapp");
    expect(logged).not.toContain("pg_hba.conf entry");
  });

  it("a file server's refusal and recovery are worded for a file server, not a database", async () => {
    const warn = spyOn(log, "warn").mockImplementation(() => {});
    const info = spyOn(log, "info").mockImplementation(() => {});
    const server = { host: "ftp://files.example:21", database: null };
    await withConnectRetry(async (n) => { if (n < 2) throw hba(); return "ok"; }, { target: server, what: "file server", sleep: async () => {} });
    expect((warn.mock.calls[0] as unknown as [unknown, string])[1]).toBe("file server connection refused; trying again");
    expect((info.mock.calls.at(-1) as unknown as [unknown, string])[1]).toBe("file server connection opened after refusals");
  });

  it("refused 3 times: the last refusal is thrown as it came, after 2 waits", async () => {
    spyOn(log, "warn").mockImplementation(() => {});
    const waits: number[] = [];
    let calls = 0;
    const last = hba();
    const got = await withConnectRetry(async (n) => { calls++; throw n === 3 ? last : hba(); }, { target, sleep: async (ms) => { waits.push(ms); } }).catch((e) => e);
    expect([got === last, calls, waits]).toEqual([true, 3, [1000, 3000]]);
  });

  it("anything else passes through at once: a wrong password, a query error, a network error unless retryIf takes it", async () => {
    const warn = spyOn(log, "warn").mockImplementation(() => {});
    for (const e of [pgError("28P01", "password authentication failed"), pgError("23505", "duplicate"), net("ECONNRESET"), new Error("boom")]) {
      let calls = 0;
      const got = await withConnectRetry(async () => { calls++; throw e; }, { target, ...noWait }).catch((x) => x);
      expect([got === e, calls]).toEqual([true, 1]);
    }
    expect(warn).not.toHaveBeenCalled();
    let calls = 0;
    expect(await withConnectRetry(async () => { if (++calls < 2) throw net("ECONNREFUSED"); return 1; }, { target, ...noWait, retryIf: isConnectRefusal })).toBe(1);
    expect(calls).toBe(2);
  });

  it("the waits are injectable: no wait in tests, more attempts when asked", async () => {
    spyOn(log, "warn").mockImplementation(() => {});
    let calls = 0;
    const got = await withConnectRetry(async () => { calls++; throw hba(); }, { target, delaysMs: [0, 0, 0, 0], sleep: async () => {} }).catch((e) => e);
    expect([isHbaRefusal(got), calls]).toEqual([true, 5]);
  });
});

describe("a retry that ends in success stays visible", () => {
  it("onRefused hears every refused attempt, the last one of a run that gave up included", async () => {
    spyOn(log, "warn").mockImplementation(() => {});
    const heard: [number, boolean][] = [];
    await withConnectRetry(async (n) => { if (n < 3) throw hba(); return 1; }, { target, ...noWait, onRefused: (n, e) => heard.push([n, isHbaRefusal(e)]) });
    expect(heard).toEqual([[1, true], [2, true]]);
    heard.length = 0;
    await withConnectRetry(async () => { throw hba(); }, { target, ...noWait, onRefused: (n, e) => heard.push([n, isHbaRefusal(e)]) }).catch(() => {});
    expect(heard).toEqual([[1, true], [2, true], [3, true]]);
    heard.length = 0;
    await withConnectRetry(async () => { throw pgError("28P01", "password"); }, { target, ...noWait, onRefused: (n) => heard.push([n, false]) }).catch(() => {});
    expect(heard).toEqual([]); // not a refusal: not heard, not counted
  });

  it("refusalStats counts per host and database since the process started: refused attempts, recovered connections, runs that gave up", async () => {
    spyOn(log, "warn").mockImplementation(() => {});
    const other = { host: "10.0.0.9", database: "recon" };
    await withConnectRetry(async (n) => { if (n < 3) throw hba(); return 1; }, { target, ...noWait }); // 2 refused, recovered
    await withConnectRetry(async (n) => { if (n < 2) throw hba(); return 1; }, { target, ...noWait }); // 1 refused, recovered
    await withConnectRetry(async () => { throw hba(); }, { target, ...noWait }).catch(() => {}); // 3 refused, gave up
    await withConnectRetry(async () => 1, { target: other, ...noWait }); // no refusal: no entry
    await withConnectRetry(async (n) => { if (n < 2) throw net("ECONNREFUSED"); return 1; }, { target: other, ...noWait, retryIf: isConnectRefusal });
    const [a, b] = refusalStats();
    expect(refusalStats()).toHaveLength(2);
    expect({ ...a, lastRefusedAt: null }).toEqual({ host: "10.102.187.11", database: "recon_engine_import", refused: 6, recovered: 2, exhausted: 1, lastRefusedAt: null, lastCode: "28000" });
    expect(a!.lastRefusedAt).toBeInstanceOf(Date);
    expect({ ...b, lastRefusedAt: null }).toEqual({ host: "10.0.0.9", database: "recon", refused: 1, recovered: 1, exhausted: 0, lastRefusedAt: null, lastCode: "ECONNREFUSED" });
    // copies: a reader can't change the counts
    a!.refused = 0;
    expect(refusalStats()[0]!.refused).toBe(6);
    // a success after refusals logs one info line, without the user
    const infos = (log.info as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(infos[0]).toEqual([{ host: "10.102.187.11", database: "recon_engine_import", refused: 2 }, "database connection opened after refusals"]);
  });

  it("retryingClient's statements and transactions count too", async () => {
    spyOn(log, "warn").mockImplementation(() => {});
    const { client } = fakeClient(2);
    const c = retryingClient(client as never, target, noWait) as unknown as typeof client;
    await c.unsafe("a read (R1)");
    expect(refusalStats().map((s) => [s.refused, s.recovered, s.exhausted])).toEqual([[2, 1, 0]]);
  });

  it("a tally counts the refusals of its own work only, per target, also with two at once on one client (an import run, a pull)", async () => {
    spyOn(log, "warn").mockImplementation(() => {});
    const other = { host: "DWH01", database: "HISTORY" };
    const { client } = fakeClient(2);
    const c = retryingClient(client as never, target, noWait) as unknown as typeof client;
    const [a, b] = [refusalTally(), refusalTally()];
    await Promise.all([
      a.run(async () => {
        await c.unsafe("refused twice, then in");
        await withConnectRetry(async (n) => { if (n === 1) throw hba(); return 1; }, { target: other, ...noWait });
      }),
      b.run(async () => { await Bun.sleep(1); await c.unsafe("in at once"); }),
    ]);
    await withConnectRetry(async (n) => { if (n < 3) throw hba(); return 1; }, { target, ...noWait }); // outside any tally
    expect([a.refused(), a.refused((t) => sameTarget(t, target)), a.refused((t) => sameTarget(t, { host: "dwh01", database: "HISTORY" })), b.refused()]).toEqual([3, 2, 1, 0]);
    expect(refusalStats().map((s) => s.refused)).toEqual([4, 1]);
  });
});

/** A stand-in for Bun.SQL: `unsafe` and `begin` refuse the first `refuse` connects, then run. */
function fakeClient(refuse: number, opts: { failInBody?: unknown; statementError?: unknown } = {}) {
  const state = { connects: 0, statements: [] as string[], bodies: 0, commits: 0 };
  const connect = () => { state.connects++; if (state.connects <= refuse) throw hba(); };
  const client = {
    unsafe(q: string) {
      const run = async () => { connect(); if (opts.statementError) throw opts.statementError; state.statements.push(q); return [{ q }]; };
      return { then: (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) => run().then(ok, fail), values: () => run().then((r) => r.map((x) => [x.q])) };
    },
    async begin(fn: (tx: unknown) => Promise<unknown>) {
      connect();
      state.bodies++;
      const r = await fn({ tx: true });
      state.commits++;
      return r;
    },
    close: async () => "closed",
    options: { max: 1 },
  };
  return { client, state };
}

describe("retryingClient", () => {
  it("a statement refused at connect is sent again: awaited and .values(), each run once in the end", async () => {
    spyOn(log, "warn").mockImplementation(() => {});
    const { client, state } = fakeClient(2);
    const c = retryingClient(client as never, target, noWait) as unknown as typeof client;
    expect(await c.unsafe("a write (W1)")).toEqual([{ q: "a write (W1)" }]);
    expect([state.connects, state.statements]).toEqual([3, ["a write (W1)"]]);
    expect(await c.unsafe("a read (R2)").values()).toEqual([["a read (R2)"]]);
  });

  it("refused 3 times: the refusal is thrown and the statement never ran", async () => {
    spyOn(log, "warn").mockImplementation(() => {});
    const { client, state } = fakeClient(3);
    const c = retryingClient(client as never, target, noWait) as unknown as typeof client;
    const got = await Promise.resolve(c.unsafe("a write (W1)")).catch((e) => e);
    expect([isHbaRefusal(got), state.connects, state.statements]).toEqual([true, 3, []]);
  });

  it("a write that failed any other way is never sent again (a reset connection may have committed it)", async () => {
    const { client, state } = fakeClient(0, { statementError: net("ECONNRESET") });
    const c = retryingClient(client as never, target, noWait) as unknown as typeof client;
    const got = await Promise.resolve(c.unsafe("a write (W1)")).catch((e) => e);
    expect([(got as { code: string }).code, state.connects]).toEqual(["ECONNRESET", 1]);
  });

  it("a transaction refused before its body started is opened again; its body runs once", async () => {
    spyOn(log, "warn").mockImplementation(() => {});
    const { client, state } = fakeClient(2);
    const c = retryingClient(client as never, target, noWait) as unknown as typeof client;
    expect(await c.begin(async () => "done")).toBe("done");
    expect([state.connects, state.bodies, state.commits]).toEqual([3, 1, 1]);
  });

  it("a transaction whose body started is never run again, whatever it threw", async () => {
    const { client, state } = fakeClient(0);
    const c = retryingClient(client as never, target, noWait) as unknown as typeof client;
    let runs = 0;
    const got = await c.begin(async () => { runs++; throw hba(); }).catch((e) => e);
    expect([isHbaRefusal(got), runs, state.bodies, state.commits]).toEqual([true, 1, 1, 0]);
  });

  it("everything else is the client's own", async () => {
    const { client } = fakeClient(0);
    const c = retryingClient(client as never, target, noWait) as unknown as typeof client;
    expect([await c.close(), c.options]).toEqual(["closed", { max: 1 }]);
  });
});
