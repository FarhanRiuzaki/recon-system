import { describe, expect, it } from "bun:test";
import type { ImportFeedSpec } from "@starterkit/shared/contracts/imports";
import { blockers, feedChanges, renamesHistory, validateRow } from "../../rules";

const watch: ImportFeedSpec = { kind: "db_host", historySource: "KAI_TLHIST", batchPrefix: "HISTORY_TLHIST", startDate: "2026-10-31", due: { time: "06:00", graceMinutes: 30 } };
const full: ImportFeedSpec = {
  ...watch, query: "the query",
  readinessQuery: "the readiness query",
  table: { name: "stg_kai_host", columns: [{ name: "x", type: "integer", required: true }], dedupe: [{ column: "x", normalize: false }] },
  mapping: [{ column: "x", expr: "row.x" }], schedule: { crons: ["30 6 * * *"], maxMinutes: 30 },
};

describe("blockers: what keeps a feed's scheduler off", () => {
  it("a feed entered for Monitoring lists every missing part, in the order of the screen", () => {
    expect(blockers(watch, "missing", false)).toEqual([
      "Save the host connection (Feeds, Host connection).", "Write the query.", "Write the readiness query.", "Define the target table.", "Map the table's columns.", "Set when it runs (its cron).",
    ]);
  });

  it("a complete spec still needs its table created or adopted", () => {
    expect(blockers(full, "missing", true)).toEqual(["Create or adopt the target table."]);
    expect(blockers(full, "created", true)).toEqual([]);
    expect(blockers(full, "adopted", true)).toEqual([]);
  });

  it("an empty mapping counts as missing", () => {
    expect(blockers({ ...full, mapping: [] }, "created", true)).toEqual(["Map the table's columns."]);
    expect(blockers(full, "created", false)).toEqual(["Save the host connection (Feeds, Host connection)."]);
  });
});

describe("feedChanges", () => {
  it("only the fields that differ; the spec compared whole", () => {
    expect(feedChanges({ name: "KAI", spec: watch }, {})).toBeNull();
    expect(feedChanges({ name: "KAI", spec: watch }, { name: "KAI", spec: { ...watch } })).toBeNull();
    // jsonb gives the keys back in its own order: the same spec in another key order is no change
    const reversed = Object.fromEntries(Object.entries(watch).reverse()) as typeof watch;
    expect(feedChanges({ name: "KAI", spec: watch }, { spec: reversed })).toBeNull();
    expect(feedChanges({ name: "KAI", spec: watch }, { name: "KAI host" })).toEqual({ before: { name: "KAI" }, after: { name: "KAI host" } });
    const due = { ...watch, due: { time: "07:00", graceMinutes: 30 } };
    expect(feedChanges({ name: "KAI", spec: watch }, { spec: due })).toEqual({ before: { spec: watch }, after: { spec: due } });
  });
});

describe("renamesHistory", () => {
  it("a different history source or batch prefix renames what history is keyed by; other fields don't", () => {
    expect(renamesHistory(watch, { ...watch, historySource: "KAI2_TLHIST" })).toBe(true);
    expect(renamesHistory(watch, { ...watch, batchPrefix: "TLHIST" })).toBe(true);
    expect(renamesHistory(watch, full)).toBe(false);
  });
});

describe("validateRow", () => {
  const table = { name: "stg_kai_host", dedupe: [{ column: "ref_id", normalize: true }], columns: [
    { name: "ref_id", type: "varchar" as const, required: true },
    { name: "date", type: "date" as const, required: true },
    { name: "time", type: "time" as const, required: true },
    { name: "amount", type: "numeric" as const, precision: 18, scale: 2, required: true },
    { name: "drcr", type: "char" as const, length: 1, required: true, allowed: ["D", "C"] },
    { name: "n", type: "integer" as const, required: false },
    { name: "remark", type: "varchar" as const, length: 5, required: false },
  ] };
  const ok = { ref_id: "A", date: "2026-11-03", time: "10:46:55", amount: "50000.00", drcr: "D", n: null, remark: null };

  it("a good row has no problem", () => {
    expect(validateRow(ok, table)).toEqual([]);
  });

  it("required, allowed values, and each type's shape, one sentence each (import-host's validate + the table's types)", () => {
    expect(validateRow({ ...ok, ref_id: null, drcr: "X" }, table)).toEqual(["ref_id is required", 'drcr must be D or C, got "X"']);
    expect(validateRow({ ...ok, date: "2026-02-30", time: "24:00:00", n: "1.5", remark: "toolong" }, table)).toEqual([
      'date must be a date (YYYY-MM-DD), got "2026-02-30"', 'time must be a time (HH:MM:SS), got "24:00:00"', 'n must be a whole number (integer), got "1.5"', "remark is longer than 5 characters",
    ]);
    expect(validateRow({ ...ok, amount: "1.005" }, table)).toEqual(["amount doesn't fit numeric(18,2): 1.005"]);
    expect(validateRow({ ...ok, amount: "1234567890123456789" }, table)).toEqual(["amount doesn't fit numeric(18,2): 1234567890123456789"]);
    expect(validateRow({ ...ok, amount: "12.50" }, table)).toEqual([]);
    expect(validateRow({ ...ok, n: "2147483648" }, table)).toEqual(['n must be a whole number (integer), got "2147483648"']);
  });
});
