// Count all rows (owner, 3 Dec 2026): the COUNT(*) a connector sends per dialect (the table, or the checked query with
// its parameters bound), the one table a query's top-level FROM names ("Rows in the table") or why it can't be told,
// and the business date a row has before any lookup (counting one date).
import { describe, expect, it } from "bun:test";
import type { SourceSpec } from "@starterkit/shared/contracts/sources";
import { countSql } from "../../connectors/dialect";
import { ConnectorError } from "../../connectors/errors";
import { fromTableOf } from "../../connectors/select-check";
import { businessDateOf, makeCalendar } from "../../map";

describe("countSql", () => {
  it("counts the table, quoted per dialect", () => {
    expect(countSql("postgres", { table: "core.txn" })).toEqual({ sql: 'SELECT COUNT(*) AS n FROM "core"."txn" t', params: [] });
    expect(countSql("mssql", { table: "dbo.txn" }).sql).toBe("SELECT COUNT(*) AS n FROM [dbo].[txn] t");
  });

  it("counts the checked query with its parameters bound, never spliced", () => {
    const b = countSql("postgres", { query: "SELECT id FROM txn WHERE d = :business_date", businessDate: "2026-11-02" });
    expect(b.sql).toBe("SELECT COUNT(*) AS n FROM (SELECT id FROM txn WHERE d = CAST($1 AS date)) t");
    expect(b.params).toEqual(["2026-11-02"]);
    expect(countSql("mssql", { query: "SELECT id FROM dbo.txn WHERE d = :business_date", businessDate: "2026-11-02" }).sql)
      .toBe("SELECT COUNT(*) AS n FROM (SELECT id FROM dbo.txn WHERE d = CAST(@p0 AS date)) t");
  });

  it("refuses a query that isn't one plain SELECT, as every other read does", () => {
    for (const q of ["DELETE FROM txn", "SELECT 1; DROP TABLE txn", "SELECT * INTO x FROM txn", "SELECT 1 -- x"]) {
      let e: unknown = null;
      try { countSql("mssql", { query: q }); } catch (x) { e = x; }
      expect([q, e instanceof ConnectorError && e.kind]).toEqual([q, "spec"]);
    }
  });
});

describe("fromTableOf", () => {
  it("names the one table after the top-level FROM, as written", () => {
    expect(fromTableOf("postgres", "SELECT id, amount FROM core.txn WHERE amount > 0")).toEqual({ name: "core.txn", query: "SELECT * FROM core.txn" });
    expect(fromTableOf("postgres", "select * from txn t where t.d = :business_date order by id")).toMatchObject({ name: "txn" });
    expect(fromTableOf("postgres", 'SELECT a FROM "Core"."Txn" AS x')).toMatchObject({ name: '"Core"."Txn"' });
    expect(fromTableOf("mssql", "SELECT a FROM [dbo].[stg_kai] s GROUP BY a")).toMatchObject({ name: "[dbo].[stg_kai]" });
    expect(fromTableOf("mssql", "SELECT a FROM db.dbo.t")).toMatchObject({ name: "db.dbo.t" });
    // a subquery in the column list or the WHERE doesn't count: its FROM isn't at the top level
    expect(fromTableOf("postgres", "SELECT a, (SELECT max(b) FROM y) FROM t WHERE a IN (SELECT a FROM z)")).toMatchObject({ name: "t" });
    expect(fromTableOf("postgres", "SELECT a FROM t LIMIT 10")).toMatchObject({ name: "t" });
  });

  it("says why when the table can't be told: a join, a list, a subquery, a set operation, a WITH, a function", () => {
    const why = (q: string, d: "postgres" | "mssql" = "postgres") => {
      const r = fromTableOf(d, q);
      return "why" in r ? r.why : `named ${r.name}`;
    };
    expect(why("SELECT a FROM t JOIN u ON u.id = t.id")).toBe("The query joins more than one table, so the table it reads can't be told.");
    expect(why("SELECT a FROM t LEFT OUTER JOIN u ON true")).toMatch(/joins more than one table/);
    expect(why("SELECT a FROM t, u")).toMatch(/joins more than one table/);
    expect(why("SELECT a FROM t x CROSS JOIN u")).toMatch(/joins more than one table/);
    expect(why("SELECT a FROM (SELECT a FROM t) q")).toBe("The query reads a subquery, so the table it reads can't be told.");
    expect(why("SELECT a FROM t UNION SELECT a FROM u")).toBe("The query combines several SELECTs, so it reads more than one table.");
    expect(why("WITH q AS (SELECT a FROM t) SELECT a FROM q")).toBe("The query starts with WITH, so the table it reads can't be told.");
    expect(why("SELECT a FROM generate_series(1, 3) a")).toBe("The query reads a function's rows, not a table.");
    expect(why("SELECT 1")).toBe("The query reads no table.");
    expect(why("SELECT a FROM t WITH (NOLOCK)", "mssql")).toBe("The query reads its table with options, so the table it reads can't be told.");
  });
});

describe("businessDateOf", () => {
  const spec = (over: Partial<SourceSpec> = {}): SourceSpec => ({
    fields: [{ name: "ref", type: "string", nullable: false, trim: true }, { name: "at", type: "datetime", nullable: false, trim: true }, { name: "amount", type: "decimal", nullable: true, trim: true }],
    mapping: { business_date: { field: "at" }, attrs: {} }, derive: {}, key_fields: [], mutable: false, calendar: "id-default",
    input: { kind: "db_watermark", table: "t", watermark: { column: "at", id_columns: ["ref"] }, chunk: 100 }, ...over,
  }) as SourceSpec;
  const ctx = { calendar: makeCalendar({ weekend: [6, 7], holidays: [] }) };

  it("is the mapping's date in Asia/Jakarta, before any lookup, whatever the conditions and the other columns say", () => {
    const s = spec({ keep: [{ field: "amount", op: "gt", value: "0" }] });
    expect(businessDateOf({ ref: "R1", at: "2026-11-02T18:00:00Z", amount: "5" }, s, ctx)).toBe("2026-11-03");
    // left out by a condition, or quarantined for another column: still of its date
    expect(businessDateOf({ ref: "R1", at: "2026-11-02T01:00:00Z", amount: "0" }, s, ctx)).toBe("2026-11-02");
    expect(businessDateOf({ ref: null, at: "2026-11-02T01:00:00Z", amount: "x" }, s, ctx)).toBe("2026-11-02");
    expect(businessDateOf({ ref: "R1", at: "not a date", amount: "1" }, s, ctx)).toBeNull();
  });

  it("an expression's date too", () => {
    const s = spec({ mapping: { business_date: { cel: 'row.at.substring(0, 10)' }, attrs: {} } });
    expect(businessDateOf({ ref: "R1", at: "2026-11-02T18:00:00Z", amount: "5" }, s, ctx)).toBe("2026-11-02");
  });
});
