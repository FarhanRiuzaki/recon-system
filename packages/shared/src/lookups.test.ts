import { describe, expect, it } from "vitest";
import { formStillWrites, keysPlaceholders, lookupBatchSize, lookupFieldOf, lookupFormSql, lookupKeyValue } from "./lookups";

describe("source lookups (spec 2026-12-01)", () => {
  it("batches: 500 rows, fewer on SQL Server so keys × key columns stay under 2,000 parameters", () => {
    expect([lookupBatchSize("postgres", 5), lookupBatchSize("mssql", 1), lookupBatchSize("mssql", 4), lookupBatchSize("mssql", 5)]).toEqual([500, 500, 500, 400]);
  });
  it("a key value in one spelling, so the answer joins back; null when it isn't of its type", () => {
    expect([lookupKeyValue("integer", "0012"), lookupKeyValue("integer", "-0"), lookupKeyValue("integer", "1.5")]).toEqual(["12", "0", null]);
    expect([lookupKeyValue("decimal", "100.50"), lookupKeyValue("decimal", "+007.000"), lookupKeyValue("decimal", "1,5")]).toEqual(["100.5", "7", null]);
    expect([lookupKeyValue("date", "2026-11-02T10:00:00"), lookupKeyValue("date", "2026-02-30"), lookupKeyValue("text", " A ")]).toEqual(["2026-11-02", null, " A "]);
  });
  it(":keys counted outside string literals; lookup fields split", () => {
    expect([keysPlaceholders("SELECT k.a FROM :keys k"), keysPlaceholders("SELECT ':keys' FROM t"), keysPlaceholders("SELECT x::keys FROM t")]).toEqual([1, 0, 0]);
    expect([lookupFieldOf("lookup.otorisasi.auth_by"), lookupFieldOf("auth_by")]).toEqual([{ name: "otorisasi", column: "auth_by" }, null]);
  });
  it("the form writes one join, or EXISTS when it brings no column", () => {
    const form = { table: "dbo.auth", match: ["code", "card"], columns: [], pick: "one" as const };
    expect(lookupFormSql(form, ["auth_code", "card_number"])).toBe("SELECT k._k\nFROM :keys k\nWHERE EXISTS (SELECT 1 FROM dbo.auth t WHERE t.code = k.auth_code AND t.card = k.card_number)");
    const l = { form, keys: [{ as: "auth_code", from: "row.a" }, { as: "card_number", from: "row.b" }], query: lookupFormSql(form, ["auth_code", "card_number"]) };
    expect(formStillWrites(l)).toBe(true);
    expect(formStillWrites({ ...l, query: `${l.query} AND 1 = 1` })).toBe(false);
  });
});
