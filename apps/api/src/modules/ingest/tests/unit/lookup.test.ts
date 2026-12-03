// Source lookups without a server (spec docs/superpowers/specs/2026-12-01-source-lookups-design.md §3–§5): the `:keys`
// binding as bound parameters for 1–5 key columns on PostgreSQL and SQL Server with each row's `_k`, SQL Server's
// batches under its 2,100 parameter limit over a fake driver, the join back on `_k` (several rows for one key, a `_k`
// not sent, a missing column), required against optional, key values out of the other database's range, a required
// lookup that matches nothing, and SQL Server sent nothing but the checked SELECT (no BEGIN, ROLLBACK, SET or COMMIT).
import { describe, expect, it } from "bun:test";
import type { SourceLookup, SourceSpec } from "@starterkit/shared/contracts/sources";
import { lookupBatchSize } from "@starterkit/shared/lookups";
import { type Column, ConnectorError, connectorOver, type Driver, type LookupKeyCol } from "../../connectors";
import { checkLookupSelect, lookupDescribeSql, lookupSql } from "../../connectors/dialect";
import { mssqlDriverOver } from "../../connectors/mssql";
import { keyOutOfRange, lookupRunner, lookupTimeoutText } from "../../lookup";
import { makeCalendar } from "../../map";

const refused = (d: "postgres" | "mssql", q: string) => {
  try { checkLookupSelect(d, q); return null; } catch (e) { return (e as ConnectorError).message; }
};

describe("checkLookupSelect: the SELECT check, :keys once and k._k answered", () => {
  it("passes one SELECT reading :keys and answering k._k; a WITH on PostgreSQL", () => {
    expect(refused("mssql", "SELECT k._k, t.b FROM :keys k JOIN dbo.t t ON t.a = k.a")).toBeNull();
    expect(refused("postgres", "WITH x AS (SELECT 1 AS one) SELECT k._k FROM :keys k, x")).toBeNull();
    expect(refused("postgres", "SELECT k._k, ':keys; DROP' AS note FROM :keys k")).toBeNull(); // text in quotes is text
  });
  it("refuses no :keys, :keys twice and no k._k", () => {
    expect(refused("postgres", "SELECT a FROM t")).toBe("The query reads the keys from :keys, such as FROM :keys k JOIN ….");
    expect(refused("postgres", "SELECT k._k FROM :keys k JOIN :keys j ON j.a = k.a")).toBe("Name :keys once in the query.");
    expect(refused("postgres", "SELECT k.a FROM :keys k")).toBe("The query must answer k._k, the number of each key row, so each answer row finds its row: SELECT k._k, ….");
  });
});

describe("the :keys binding: bound parameters, never spliced text, each row numbered", () => {
  const keys = (n: number): LookupKeyCol[] => Array.from({ length: n }, (_, i) => ({ as: `k${i + 1}`, type: (["text", "integer", "decimal", "date", "text"] as const)[i]! }));
  const values = (n: number, rows: number) => Array.from({ length: rows }, (_, r) => Array.from({ length: n }, (_, i) => `v${r}-${i}'; DROP TABLE t; --`));
  const cols: Column[] = [{ name: "_k", type: "integer", nullable: null }, { name: "Auth_By", type: "character varying", nullable: null }];
  const PG = { text: "text", integer: "bigint", decimal: "numeric", date: "date" }, MS = { text: "varchar(8000)", integer: "bigint", decimal: "decimal(38,10)", date: "date" };

  for (const n of [1, 2, 3, 4, 5]) {
    it(`${n} key column${n > 1 ? "s" : ""}: a VALUES row per key, its number then each value a typed parameter, on PostgreSQL and SQL Server`, () => {
      const q = "SELECT k._k, t.auth_by AS auth_by FROM :keys k JOIN t ON t.x = k.k1";
      const pg = lookupSql("postgres", q, keys(n), values(n, 3), cols);
      expect(pg.params).toEqual(values(n, 3).flat());
      expect(pg.sql).not.toContain("DROP");
      expect(pg.sql).toContain(`(VALUES (1, ${keys(n).map((k, i) => `CAST($${i + 1} AS ${PG[k.type]})`).join(", ")}), (2, `);
      expect(pg.sql).toContain(`AS v("_k", ${keys(n).map((k) => `"${k.as}"`).join(", ")})) k JOIN t`);
      expect(pg.sql.startsWith(`SELECT q."_k"::text AS "_k", q."Auth_By"::text AS "auth_by" FROM (`)).toBe(true);
      const ms = lookupSql("mssql", q, keys(n), values(n, 3), cols);
      expect(ms.params).toEqual(values(n, 3).flat());
      expect(ms.sql).toContain(`(VALUES (1, ${keys(n).map((k, i) => `CAST(@p${i} AS ${MS[k.type]})`).join(", ")}), (2, `);
      expect(ms.sql).toContain(`AS v([_k], ${keys(n).map((k) => `[${k.as}]`).join(", ")})) k JOIN t`);
    });
  }

  it("a text key with a character outside ASCII goes as nvarchar on SQL Server; the describe binds one empty row", () => {
    const k: LookupKeyCol[] = [{ as: "name", type: "text" }];
    expect(lookupSql("mssql", "SELECT k._k FROM :keys k", k, [["Café"]], cols).sql).toContain("CAST(@p0 AS nvarchar(4000))");
    expect(lookupDescribeSql("postgres", "SELECT k._k FROM :keys k", k)).toEqual({ sql: `SELECT * FROM (SELECT k._k FROM (SELECT * FROM (VALUES (1, CAST($1 AS text))) AS v("_k", "name")) k) t WHERE 1 = 0`, params: [null] });
  });
});

const ctx = { calendar: makeCalendar({ weekend: [], holidays: [] }), arrivedDate: "2026-11-02" };

describe("SQL Server's parameter limit (keys × key columns under 2,100)", () => {
  it("batches stay under 2,000 parameters: 500 rows up to 4 key columns, 400 with 5; PostgreSQL 500", () => {
    expect([1, 2, 4, 5].map((n) => lookupBatchSize("mssql", n))).toEqual([500, 500, 500, 400]);
    expect(lookupBatchSize("postgres", 5)).toBe(500);
  });

  it("1,000 keys of 5 columns go as 3 queries of at most 2,000 parameters", async () => {
    const sent: number[] = [];
    const drv: Driver = {
      rows: async (_sql, params) => { sent.push(params.length); return []; },
      describe: async () => ["_k", "v"].map((name) => ({ name, type: "varchar", nullable: null })),
      stream: async function* () {},
      close: async () => {},
    };
    const c = connectorOver("mssql", drv, { connectS: 1, statementS: 1 });
    const lookup: SourceLookup = {
      name: "x", connection: "c", required: false, columns: ["v"],
      keys: [1, 2, 3, 4, 5].map((i) => ({ as: `k${i}`, from: `row.c${i}` })), query: "SELECT k._k, t.v FROM :keys k JOIN t ON t.a = k.k1",
    };
    const spec = { fields: [1, 2, 3, 4, 5].map((i) => ({ name: `c${i}`, type: "string", nullable: true, trim: false })), mapping: { business_date: { cel: "arrived_date" }, attrs: {} }, derive: {}, key_fields: [], mutable: false, calendar: "x", lookups: [lookup], input: { kind: "db_snapshot", query: "SELECT 1", schedule: "* * * * *" } } as unknown as SourceSpec;
    const r = lookupRunner(spec, new Map([["c", { engine: "mssql", connectSeconds: 1, connect: () => c }]]));
    const rows = Array.from({ length: 1000 }, (_, i) => ({ c1: `a${i}`, c2: "b", c3: "c", c4: "d", c5: "e" }));
    const got = await r.run(rows, ctx);
    expect(sent).toEqual([2000, 2000, 1000]);
    expect(got.every((g) => g.kind === "values")).toBe(true);
    expect(r.tally()).toEqual([{ name: "x", sent: 1000, matched: 0 }]);
  });
});

describe("the join back on _k", () => {
  const spec = (l: Partial<SourceLookup>): SourceSpec => ({
    fields: [{ name: "a", type: "string", nullable: true, trim: true }, { name: "n", type: "string", nullable: true, trim: true }],
    mapping: { business_date: { cel: "arrived_date" }, attrs: {} }, derive: {}, key_fields: [], mutable: false, calendar: "x",
    lookups: [{ name: "x", connection: "c", required: true, columns: ["v"], keys: [{ as: "a", from: "row.a" }, { as: "n", from: "row.n", type: "integer" }], query: "SELECT k._k, t.v FROM :keys k JOIN t ON t.a = k.a", ...l }],
    input: { kind: "db_snapshot", query: "SELECT 1", schedule: "* * * * *" },
  });
  const over = (answer: (params: (string | null)[]) => Record<string, unknown>[], cols = ["_k", "v"]) => connectorOver("postgres", {
    rows: async (_s, p) => answer(p), describe: async () => cols.map((name) => ({ name, type: name === "_k" ? "integer" : "text", nullable: null })), stream: async function* () {},
    close: async () => {},
  }, { connectS: 1, statementS: 1 });
  const run = (l: Partial<SourceLookup>, answer: Parameters<typeof over>[0], rows: Record<string, string | null>[], cols?: string[], guard = false, engine: "postgres" | "mssql" = "postgres") =>
    lookupRunner(spec(l), new Map([["c", { engine, connectSeconds: 1, connect: () => over(answer, cols) }]]), { guard }).run(rows, ctx);
  const failure = (p: Promise<unknown>) => p.then(() => null, (e: ConnectorError) => [e.kind, e.message]);

  it("finds each row by its _k, whatever the answer's key columns say (a collation that merges text never mixes rows)", async () => {
    // keys sent: (A, 12) as _k 1, (a, 12) as _k 2; the answer echoes the same key text for both, as a case-blind GROUP BY would
    const got = await run({}, () => [{ _k: "1", v: "S" }, { _k: "2", v: "T" }], [{ a: "A", n: "0012" }, { a: "a", n: "12" }, { a: "B", n: "1" }, { a: "", n: "1" }]);
    expect(got).toEqual([
      { kind: "values", values: { x: { v: "S" } } },
      { kind: "values", values: { x: { v: "T" } } },
      { kind: "skipped", by: "x", values: { x: null } },
      { kind: "skipped", by: "x", values: { x: null } },
    ]);
  });

  it("an optional lookup keeps the row without a match; a key not of its type quarantines the row, never sent", async () => {
    const asked: (string | null)[][] = [];
    const got = await run({ required: false }, (p) => { asked.push(p); return []; }, [{ a: "A", n: "x1" }, { a: "B", n: "2" }]);
    expect(got).toEqual([{ kind: "quarantine", reasons: { "lookup.x": "lookup.x: key n \"x1\" is not a whole number" } }, { kind: "values", values: { x: null } }]);
    expect(asked).toEqual([["B", "2"]]);
  });

  it("a key value past the other database's type quarantines its row only; the rest of the batch is asked", async () => {
    const asked: (string | null)[][] = [];
    const rows = [{ a: "A", n: "9223372036854775808" }, { a: "B", n: "7" }];
    expect(await run({}, (p) => { asked.push(p); return [{ _k: "1", v: "S" }]; }, rows)).toEqual([
      { kind: "quarantine", reasons: { "lookup.x": "lookup.x: key n \"9223372036854775808\" is past the largest whole number the database takes" } },
      { kind: "values", values: { x: { v: "S" } } },
    ]);
    expect(asked).toEqual([["B", "7"]]);
    expect(keyOutOfRange("mssql", "decimal", "1.12345678901")).toMatch(/decimal\(38,10\)/);
    expect(keyOutOfRange("postgres", "decimal", "1.12345678901")).toBeNull();
    expect(keyOutOfRange("mssql", "date", "0000-01-01")).toBe("is before the year 1");
    expect(keyOutOfRange("mssql", "text", "x".repeat(8001))).toBe("is longer than 8,000 characters");
    expect(keyOutOfRange("mssql", "text", "é".repeat(4001))).toBe("is longer than 4,000 characters");
    expect(keyOutOfRange("postgres", "text", "x".repeat(9000))).toBeNull();
  });

  it("refuses several rows for one key, a _k not sent, and a missing _k or column: the run fails, never as no match", async () => {
    expect(await failure(run({}, () => [{ _k: "1", v: "S" }, { _k: "1", v: "T" }], [{ a: "A", n: "1" }])))
      .toEqual(["query", "Lookup x: more than one row answers one key (a, n). Answer one row per key, such as MAX(…) with GROUP BY k._k, or EXISTS."]);
    expect(await failure(run({}, () => [{ _k: "9", v: "S" }], [{ a: "A", n: "1" }])))
      .toEqual(["query", "Lookup x: the answer has a row whose _k wasn't sent. Answer k._k as :keys holds it."]);
    expect(await failure(run({}, () => [], [{ a: "A", n: "1" }], ["v"])))
      .toEqual(["query", "Lookup x: the answer has no column _k. Answer k._k, the number of each key row, so each answer row finds its row: SELECT k._k, …."]);
    expect(await failure(run({}, () => [], [{ a: "A", n: "1" }], ["_k"])))
      .toEqual(["query", "Lookup x: the answer has no column v. The query must answer each column the lookup brings."]);
  });

  it("on a pull, a required lookup that finds none of 20 or more keys fails the run (its table empty or reloading); 19, or a preview, doesn't", async () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ a: `A${i}`, n: String(i) }));
    expect(await failure(run({}, () => [], rows(20), undefined, true)))
      .toEqual(["query", "Lookup x matched none of the 20 rows sent: its table may be empty or reloading. Nothing was stored; the next pull tries again."]);
    expect((await run({}, () => [], rows(19), undefined, true)).every((g) => g.kind === "skipped")).toBe(true);
    expect((await run({}, () => [], rows(20), undefined, false)).every((g) => g.kind === "skipped")).toBe(true);
    expect((await run({ required: false }, () => [], rows(20), undefined, true)).every((g) => g.kind === "values")).toBe(true);
  });
});

describe("SQL Server is sent nothing but the checked SELECT (the user's DWH rule)", () => {
  it("rows, describe and a lookup: one parameterised request each, holding only the SELECT; no transaction, no SET", async () => {
    const sent: string[] = [];
    const request = () => ({
      input(n: string, v: unknown) { sent.push(`${n}=${String(v)}`); return this; },
      query: async (q: string) => { sent.push(q); return { recordset: Object.assign([{ _k: "1", v: "S" }], { columns: { _k: { name: "_k", type: { declaration: "int" } }, v: { name: "v", type: { declaration: "varchar" } } } }) }; },
      toReadableStream: () => { throw new Error("not used"); },
    });
    const pool = { connect: async () => pool, request, close: async () => {} } as unknown as Parameters<typeof mssqlDriverOver>[0];
    const c = connectorOver("mssql", mssqlDriverOver(pool), { connectS: 1, statementS: 1 });
    const keys: LookupKeyCol[] = [{ as: "a", type: "text" }];
    const q = "SELECT k._k, t.v FROM :keys k JOIN dbo.t t ON t.a = k.a";
    const cols = await c.lookupColumns(q, keys);
    await c.lookupRows(q, keys, [["A"]], cols);
    const statements = sent.filter((x) => !/^p\d+=/.test(x));
    expect(statements).toHaveLength(2);
    for (const st of statements) expect(st).toMatch(/^SELECT /);
    expect(statements.join(" ")).not.toMatch(/\b(BEGIN|ROLLBACK|COMMIT|SET|TRAN|TRANSACTION|@@TRANCOUNT)\b/i);
    expect(sent.filter((x) => /^p\d+=/.test(x))).toEqual(["p0=null", "p0=A"]);
  });
});

describe("a lookup's query timeout (timeoutSeconds), timed on the client", () => {
  const lookup: SourceLookup = { name: "x", connection: "c", required: false, columns: ["v"], keys: [{ as: "a", from: "row.a" }], query: "SELECT k._k, t.v FROM :keys k JOIN dbo.t t ON t.a = k.a" };
  const spec = (l: Partial<SourceLookup> = {}) => ({
    fields: [{ name: "a", type: "string", nullable: true, trim: true }], mapping: { business_date: { cel: "arrived_date" }, attrs: {} }, derive: {}, key_fields: [], mutable: false, calendar: "x",
    lookups: [{ ...lookup, ...l }], input: { kind: "db_snapshot", query: "SELECT 1", schedule: "* * * * *" },
  }) as unknown as SourceSpec;
  /** A SQL Server stand-in whose lookup answer takes `ms`; every statement sent is kept. */
  const slowServer = (ms: number, sent: string[]) => {
    const request = () => ({
      input() { return this; },
      query: async (q: string) => {
        sent.push(q);
        if (!q.endsWith("WHERE 1 = 0")) await Bun.sleep(ms); // the describe answers at once
        return { recordset: Object.assign([{ _k: "1", v: "S" }], { columns: { _k: { name: "_k", type: { declaration: "int" } }, v: { name: "v", type: { declaration: "varchar" } } } }) };
      },
      toReadableStream: () => { throw new Error("not used"); },
    });
    const pool = { connect: async () => pool, request, close: async () => {} } as unknown as Parameters<typeof mssqlDriverOver>[0];
    return connectorOver("mssql", mssqlDriverOver(pool), { connectS: 1, statementS: 1 });
  };
  const run = (ms: number, seconds: number, sent: string[] = [], statementMs: number[] = []) =>
    lookupRunner(spec(), new Map([["c", { engine: "mssql", connectSeconds: 1, connect: (t: number) => { statementMs.push(t); return slowServer(ms, sent); } }]]), { timeoutSeconds: () => seconds })
      .run([{ a: "A" }], ctx);

  it("a batch answering just under it is waited for", async () => {
    expect(await run(60, 0.2)).toEqual([{ kind: "values", values: { x: { v: "S" } } }]);
  });
  it("a batch answering just over it fails the run, saying how to raise it; SQL Server was sent only the SELECTs", async () => {
    const sent: string[] = [];
    const e = await run(400, 0.2, sent).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ConnectorError);
    expect([(e as ConnectorError).kind, (e as ConnectorError).message]).toEqual(["timeout", `Lookup x: ${lookupTimeoutText(0.2)}`]);
    expect(lookupTimeoutText(45)).toBe("The lookup didn't answer within 45 s. Raise its timeout under Lookups, or make the query faster (index the columns it matches on).");
    expect(sent.length).toBeGreaterThan(0);
    for (const q of sent) expect(q).toMatch(/^SELECT /);
    expect(sent.join(" ")).not.toMatch(/\b(BEGIN|ROLLBACK|COMMIT|SET|TRAN|TRANSACTION)\b/i);
  });
  it("the connector's own statement timeout is the lookup's and 2 s more; left out, the lookup's is 60 s", async () => {
    const statementMs: number[] = [];
    await run(0, 30, [], statementMs);
    const dflt: number[] = [];
    await lookupRunner(spec(), new Map([["c", { engine: "mssql", connectSeconds: 1, connect: (t: number) => { dflt.push(t); return slowServer(0, []); } }]])).run([{ a: "A" }], ctx);
    const own: number[] = [];
    await lookupRunner(spec({ timeoutSeconds: 120 }), new Map([["c", { engine: "mssql", connectSeconds: 1, connect: (t: number) => { own.push(t); return slowServer(0, []); } }]])).run([{ a: "A" }], ctx);
    expect([statementMs, dflt, own]).toEqual([[32_000], [62_000], [122_000]]);
  });
});
