import { describe, expect, it } from "vitest";
import type { SourceSpec } from "@starterkit/shared/contracts/sources";
import { type Draft, EMPTY_CONN, emptySpec } from "./model";
import { readiness, summaryRows } from "./review";

const wm = (input: Partial<Extract<SourceSpec["input"], { kind: "db_watermark" }>>, keep?: SourceSpec["keep"]): Draft => {
  const spec = emptySpec("db_watermark");
  return {
    name: "Core", code: "core", kind: "db_watermark", conn: EMPTY_CONN, from: "table",
    spec: { ...spec, fields: [{ name: "u", type: "date", nullable: false, trim: false }], mapping: { ...spec.mapping, business_date: { field: "u" } }, ...(keep ? { keep } : {}),
      input: { kind: "db_watermark", table: "t", watermark: { column: "u", id_columns: ["u"] }, chunk: 2000, when: { every_minutes: 15 }, ...input } },
  };
};
const value = (rows: ReturnType<typeof summaryRows>, label: string) => rows.find((r) => r.label === label);

describe("the review step lists every setting the checker approves (maker-checker)", () => {
  it("a watermark pull: when to read, the look back (its default named) and rows per page, editable on step 1 by a source admin only", () => {
    const admin = summaryRows(wm({}), true, "date");
    expect(value(admin, "When to read")).toEqual({ label: "When to read", value: "Every 15 minutes", step: 0 });
    expect(value(admin, "Look back")?.value).toBe("1 day (default)");
    expect(value(admin, "Rows per page")?.value).toBe("2,000");
    // a config maker sees them too, without Change (the connection step is a source admin's)
    expect(value(summaryRows(wm({}), false, "date"), "Look back")).toEqual({ label: "Look back", value: "1 day (default)" });
  });
  it("a snapshot's query and schedule; rows to load", () => {
    const d = wm({}, [{ field: "u", op: "is_null" }]);
    const snap: Draft = { ...d, kind: "db_snapshot", spec: { ...d.spec, input: { kind: "db_snapshot", query: "SELECT * FROM t WHERE d = :business_date", schedule: "0 6 * * *" } } };
    const rows = summaryRows(snap, true, null);
    expect(value(rows, "Query")?.value).toBe("SELECT * FROM t WHERE d = :business_date");
    expect(value(rows, "Schedule")?.value).toBe("Daily at 06:00 WIB");
    expect(value(rows, "Rows to load")?.value).toBe("u is empty");
  });
  it("deleted rows: listed and checked for rows that can change only", () => {
    const d = wm({});
    expect(value(summaryRows(d, true, "date"), "Deleted rows")).toBeUndefined();
    const mutable: Draft = { ...d, spec: { ...d.spec, mutable: true, key_fields: ["u"], deleted_when: { field: "gone_at" } } };
    expect(value(summaryRows(mutable, true, "date"), "Deleted rows")).toEqual({ label: "Deleted rows", value: "Deleted when gone_at has a value", step: 1 });
    expect(readiness(mutable.spec, null).find((c) => c.check === "Deleted rows")).toMatchObject({ ready: true });
    expect(readiness(d.spec, null).some((c) => c.check === "Deleted rows")).toBe(false);
    // the preview says how many sample rows read as deleted; all of them is a column that is never empty
    const pv = (ok: number, deleted: number) => ({ lines: ok + deleted, ok, skipped: 0, quarantined: 0, deleted, columns: [], records: [], quarantine: [] });
    expect(readiness(mutable.spec, pv(9, 1)).find((c) => c.check === "Deleted rows")).toMatchObject({ ready: true, details: expect.stringContaining("1 of 10 sample rows read as deleted.") });
    expect(readiness(mutable.spec, pv(9, 1)).find((c) => c.check === "Preview")!.details).toBe("9 of 10 sample rows become records; the other 1 read as deleted at the source.");
    expect(readiness(mutable.spec, pv(0, 4)).find((c) => c.check === "Deleted rows")).toMatchObject({ ready: false, details: expect.stringMatching(/^Every sample row has a value in gone_at/) });
  });
});

describe("lookups in the review (spec 2026-12-01)", () => {
  it("a source without lookups says so in one row; with some, each lookup's parts and its connection's server, never a secret", () => {
    const d = wm({});
    expect(value(summaryRows(d, true, "date"), "Lookups")).toEqual({ label: "Lookups", value: "No lookups", step: 2 });
    expect(readiness(d.spec, null).some((c) => c.check === "Lookups")).toBe(false);
    const l = { name: "otorisasi", connection: "c1", keys: [{ as: "ref", from: "row.u" }], query: "SELECT k.ref, t.by AS auth_by FROM :keys k JOIN t ON t.r = k.ref", columns: ["auth_by"], required: true };
    const rows = summaryRows({ ...d, spec: { ...d.spec, lookups: [l] } }, false, "date", new Map([["c1", "ro@dwh:1433/dwh, SQL Server"]]));
    expect(value(rows, "Lookup otorisasi: connection")).toEqual({ label: "Lookup otorisasi: connection", value: "ro@dwh:1433/dwh, SQL Server" });
    expect(value(rows, "Lookup otorisasi: without a match")?.value).toBe("The row is skipped");
    // the query timeout: 60 s when the spec leaves it out, else its own
    expect(value(rows, "Lookup otorisasi: query timeout")?.value).toBe("60 s a batch");
    const own = summaryRows({ ...d, spec: { ...d.spec, lookups: [{ ...l, timeoutSeconds: 180 }] } }, false, "date");
    expect(value(own, "Lookup otorisasi: query timeout")?.value).toBe("180 s a batch");
    expect(readiness({ ...d.spec, lookups: [l] }, null).find((c) => c.check === "Lookups")).toMatchObject({ ready: false, details: "Not tested on the sample yet." });
  });
});
