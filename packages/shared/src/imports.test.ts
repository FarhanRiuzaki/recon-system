import { describe, expect, it } from "vitest";
import { COLUMN_NAME, DATE_STATES, HISTORY_SOURCE, BATCH_PREFIX, julianDate, RUN_TIME, SCHEDULER_STATES, STG_TABLE_NAME, canonicalJson } from "./imports";
import { withViews } from "./permissions";

describe("import names", () => {
  it("a target table is stg_<name>_host in lower case, at most 63 characters", () => {
    for (const n of ["stg_kai_host", "stg_indovision_host", "stg_mnc_vision_host", "stg_a1_host"]) expect(STG_TABLE_NAME.test(n), n).toBe(true);
    for (const n of ["stg_host", "stg_Kai_host", "stg_kai_biller", "kai_host", "stg__kai_host", "stg_kai-x_host", `stg_${"x".repeat(55)}_host`]) {
      expect(STG_TABLE_NAME.test(n), n).toBe(false);
    }
    expect(STG_TABLE_NAME.test(`stg_${"x".repeat(54)}_host`)).toBe(true);
  });

  it("a column name is a lower case identifier", () => {
    for (const n of ["date", "ref_id", "tlbf05"]) expect(COLUMN_NAME.test(n), n).toBe(true);
    for (const n of ["Date", "1a", "a-b", "_a", "", "x".repeat(64)]) expect(COLUMN_NAME.test(n), n).toBe(false);
  });

  it("a history source is upper case like import-host's (KAI_TLHIST); a batch prefix the same with letters and digits", () => {
    for (const n of ["KAI_TLHIST", "INDOVISION_TLHIST", "GARUDA_TLHIST", "A1"]) expect(HISTORY_SOURCE.test(n), n).toBe(true);
    for (const n of ["kai_tlhist", "KAI TLHIST", "1KAI", "K", ""]) expect(HISTORY_SOURCE.test(n), n).toBe(false);
    expect(BATCH_PREFIX.test("HISTORY_TLHIST")).toBe(true);
    for (const n of ["HISTORY:TLHIST", "history", ""]) expect(BATCH_PREFIX.test(n), n).toBe(false);
  });

  it("a run time is HH:MM on the 24-hour clock", () => {
    for (const t of ["06:30", "00:00", "23:59"]) expect(RUN_TIME.test(t), t).toBe(true);
    for (const t of ["6:30", "24:00", "06:60", "0630"]) expect(RUN_TIME.test(t), t).toBe(false);
  });
});

describe("import vocabulary", () => {
  it("lists the monitor states of a date and of a scheduler", () => {
    expect(DATE_STATES).toEqual(["waiting", "not_ready", "imported", "late", "missing", "failed", "rerun"]);
    expect(SCHEDULER_STATES).toEqual(["ok", "missed", "stuck", "lock_left", "connection_failing", "off"]);
  });

  it("the julian MIS date is YYYYDDD, as HISTORY_TLHIST's clustered key", () => {
    expect(julianDate("2026-11-03")).toBe(2026307);
    expect(julianDate("2026-01-01")).toBe(2026001);
    expect(julianDate("2024-12-31")).toBe(2024366);
  });

  it("import.manage brings import.view", () => {
    expect([...withViews(["import.manage"])].sort()).toEqual(["import.manage", "import.view"]);
  });
});

describe("the host-biller template", () => {
  it("builds import-host's KAI feed: its query, the stg_kai_host layout, the mapping and code rules", async () => {
    const { hostBillerParts, HOST_BILLER_MAPPING } = await import("./imports");
    const p = hostBillerParts({ table: "stg_kai_host", hostCodes: [4624, 4625], dwhCodes: [4785, 4788], provider: "PAY TICKET KAI", label: "KAI", verified: [4624] });
    expect(p.query).toBe("SELECT JULIAN_MIS_DATE, MIS_DATE, TLBTCD, TLBTDT, TLBJSN, TLBID, TLSVBR, TLBF01, TLBF04, TLBF15, TLBF16, TLBTPN, TLBDS1, TLBDS2, TERR01, TLTXOK, TLBDEL, TLBCOR, TLBDC1, RMAPID\n"
      + "FROM [dbo].[HISTORY_TLHIST]\nWHERE JULIAN_MIS_DATE = :julian_mis_date\n  AND (TLBTCD IN (4624, 4625) OR (TLBTCD IN (4785, 4788) AND RMAPID = 'PAY TICKET KAI'))");
    expect(p.table.columns.map((c) => c.name)).toEqual(HOST_BILLER_MAPPING.map((m) => m.column));
    expect(p.codeRules.rules).toEqual([
      { code: "4624", sourceType: "HOST", transactionType: "KAI", verified: true }, { code: "4625", sourceType: "HOST", transactionType: "KAI", verified: false },
      { code: "4785", sourceType: "DWH", transactionType: "", verified: false }, { code: "4788", sourceType: "DWH", transactionType: "", verified: false },
    ]);
  });

  it("Garuda's raw columns go to columns of their own; a quote in the provider is escaped", async () => {
    const { hostBillerParts } = await import("./imports");
    const p = hostBillerParts({ table: "stg_garuda_host", hostCodes: [4620, 4621], dwhCodes: [4785, 4788], provider: "O'NEIL", label: "GARUDA", verified: [4620], extra: ["TLBF05", "TLBF07", "TLBF10"] });
    expect(p.query).toContain("RMAPID, TLBF05, TLBF07, TLBF10\nFROM");
    expect(p.query).toContain("RMAPID = 'O''NEIL'");
    expect(p.table.columns.slice(-3)).toEqual([{ name: "tlbf05", type: "numeric", required: false }, { name: "tlbf07", type: "numeric", required: false }, { name: "tlbf10", type: "numeric", required: false }]);
    expect(p.mapping.slice(-1)).toEqual([{ column: "tlbf10", expr: "row.TLBF10" }]);
  });
});

describe("a feed from its query", () => {
  it("the default history source is the name's first word + _TLHIST, as import-host's", async () => {
    const { defaultHistorySource, labelOf } = await import("./imports");
    expect([defaultHistorySource("KAI host"), defaultHistorySource("Indovision host"), defaultHistorySource(" garuda"), defaultHistorySource("1x"), defaultHistorySource("")])
      .toEqual(["KAI_TLHIST", "INDOVISION_TLHIST", "GARUDA_TLHIST", "", ""]);
    expect(labelOf("GARUDA_TLHIST")).toBe("GARUDA");
  });

  it("code rules come from the query's TLBTCD lists: HOST codes take the label, codes beside RMAPID are DWH; verified flags stay", async () => {
    const { codeRulesFromQuery } = await import("./imports");
    const q = "SELECT * FROM [dbo].[HISTORY_TLHIST] WHERE JULIAN_MIS_DATE = :julian_mis_date AND (TLBTCD IN (4624, 4625) OR (TLBTCD IN (4785,4788) AND RMAPID = 'PAY TICKET KAI'))";
    expect(codeRulesFromQuery(q, "KAI")).toEqual({ column: "TLBTCD", rules: [
      { code: "4624", sourceType: "HOST", transactionType: "KAI", verified: false }, { code: "4625", sourceType: "HOST", transactionType: "KAI", verified: false },
      { code: "4785", sourceType: "DWH", transactionType: "", verified: false }, { code: "4788", sourceType: "DWH", transactionType: "", verified: false },
    ] });
    const kept = codeRulesFromQuery(q, "KAI", [{ code: "4624", sourceType: "HOST", transactionType: "KAI", verified: true }, { code: "4733", sourceType: "HOST", transactionType: "X", verified: true }]);
    expect(kept!.rules.map((r) => [r.code, r.verified])).toEqual([["4624", true], ["4625", false], ["4785", false], ["4788", false]]); // 4733 left the query
    expect(codeRulesFromQuery("select a from t where d = :mis_date", "KAI")).toBeNull();
  });
});

describe("canonicalJson", () => {
  it("is blind to key order (jsonb reorders keys) but not to array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: null } })).toBe(canonicalJson({ a: { c: null, d: [2, 1] }, b: 1 }));
    expect(canonicalJson({ a: [1, 2] })).not.toBe(canonicalJson({ a: [2, 1] }));
    expect(canonicalJson({ a: 1, b: undefined })).toBe(canonicalJson({ a: 1 }));
  });
});
