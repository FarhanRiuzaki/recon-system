import { describe, expect, it } from "vitest";
import type { ImportFeedSpec } from "@starterkit/shared/contracts/imports";
import { canonicalJson, HOST_BILLER_COLUMNS, HOST_BILLER_DEDUPE } from "@starterkit/shared/imports";
import {
  addRow, cleared, columnNameProblem, columnOf, draftOf, EMPTY_DRAFT, editRow, editRule, errorLabels, fromQuery, hostLayout, nextId, queryColumnOf,
  readColumn, removeRow, rowIdOf, sizeOf, sizeProblem, specWith, type TableDraft, tableNameProblem, toggleDedupe, toggleNormalize, typeText,
  validateDraft, valueOf, SYSTEM_COLUMNS_TEXT, sameSize,
} from "./table-model";

const spec = (over: Partial<ImportFeedSpec> = {}): ImportFeedSpec => ({
  kind: "db_host", historySource: "KAI_TLHIST", batchPrefix: "HISTORY_TLHIST", startDate: "2026-11-01", due: { time: "06:00", graceMinutes: 0 }, ...over,
});
const saved = {
  table: {
    name: "stg_kai_host",
    columns: [
      { name: "ref_id", type: "varchar" as const, required: true },
      { name: "amount", type: "numeric" as const, precision: 18, scale: 2, required: true },
      { name: "drcr", type: "char" as const, length: 1, required: false, allowed: ["D", "C"] },
    ],
    dedupe: [{ column: "amount", normalize: false }, { column: "ref_id", normalize: true }],
  },
  mapping: [{ column: "ref_id", expr: "row.TLBF15" }, { column: "amount", expr: "scale(row.TLBF04, -2)" }, { column: "drcr", expr: "" }],
  codeRules: { column: "TLBTCD", rules: [{ code: "4624", sourceType: "HOST", transactionType: "KAI", verified: true }] },
};

describe("table draft ↔ spec", () => {
  it("a saved definition reads back the same (jsonb key order aside), so it isn't changed", () => {
    const d = draftOf(spec(saved));
    expect(d.rows.map((r) => [r.id, r.name, r.size, r.allowed, r.expr])).toEqual([
      ["c1", "ref_id", "", "", "row.TLBF15"], ["c2", "amount", "18,2", "", "scale(row.TLBF04, -2)"], ["c3", "drcr", "1", "D, C", ""],
    ]);
    expect(d.dedupe).toEqual([{ id: "c2", normalize: false }, { id: "c1", normalize: true }]);
    expect(canonicalJson(valueOf(d))).toBe(canonicalJson(saved));
  });

  it("a numeric without a scale stays without one", () => {
    const col = { name: "fee", type: "numeric" as const, precision: 18, required: false };
    expect(sizeOf(col)).toBe("18");
    expect(columnOf({ id: "c1", name: "fee", type: "numeric", size: "18", required: false, allowed: "", expr: "" })).toEqual(col);
  });

  it("a size the type can't take is left out; types read as SQL", () => {
    expect(columnOf({ id: "c1", name: "d", type: "date", size: "4", required: true, allowed: "", expr: "" })).toEqual({ name: "d", type: "date", required: true });
    expect(typeText({ type: "numeric", size: "18, 2" })).toBe("numeric(18,2)");
    expect(typeText({ type: "date", size: "4" })).toBe("date");
  });

  it("the spec's rules are kept; without them the ones given (from the query) are the start", () => {
    const fallback = [{ code: "1", sourceType: "HOST", transactionType: "KAI", verified: false }];
    expect(draftOf(spec(saved), fallback).rules).toEqual(saved.codeRules.rules);
    expect(draftOf(spec(), fallback).rules).toEqual(fallback);
  });

  it("a draft without a name or columns defines no table: the spec keeps only the code rules", () => {
    const d: TableDraft = { ...EMPTY_DRAFT, rules: saved.codeRules.rules };
    expect(valueOf(d)).toEqual({ table: null, mapping: null, codeRules: saved.codeRules });
    const out = specWith(spec(saved), d);
    expect("table" in out || "mapping" in out).toBe(false);
    expect(out.codeRules).toEqual(saved.codeRules);
    expect(specWith(spec(), EMPTY_DRAFT).codeRules).toBeNull();
  });
});

describe("edits keep the dedupe key with its rows", () => {
  const d = draftOf(spec(saved));

  it("a renamed column stays in the key under its new name", () => {
    const next = editRow(d, "c1", { name: "reference" });
    expect(valueOf(next).table!.dedupe).toEqual([{ column: "amount", normalize: false }, { column: "reference", normalize: true }]);
    expect(valueOf(next).mapping![0]).toEqual({ column: "reference", expr: "row.TLBF15" });
  });

  it("a removed column leaves the key; no orphan is saved", () => {
    const next = removeRow(d, "c1");
    expect(next.rows.map((r) => r.id)).toEqual(["c2", "c3"]);
    expect(valueOf(next).table!.dedupe).toEqual([{ column: "amount", normalize: false }]);
  });

  it("in and out of the key (added last), and trimmed, any case", () => {
    const inKey = toggleDedupe(d, "c3");
    expect(inKey.dedupe.map((k) => k.id)).toEqual(["c2", "c1", "c3"]);
    expect(toggleNormalize(inKey, "c3").dedupe.at(-1)).toEqual({ id: "c3", normalize: true });
    expect(toggleDedupe(inKey, "c2").dedupe.map((k) => k.id)).toEqual(["c1", "c3"]);
  });

  it("a new row takes the next free id, never one in use", () => {
    expect(nextId(removeRow(d, "c2").rows)).toBe("c4");
    expect(addRow(d).rows.at(-1)).toMatchObject({ id: "c4", name: "", type: "varchar", expr: "" });
    expect(nextId([])).toBe("c1");
  });

  it("a type with another kind of size drops the size typed before", () => {
    expect(editRow(d, "c2", { type: "date" }).rows[1]!.size).toBe("");
    expect(editRow(d, "c3", { type: "varchar" }).rows[2]!.size).toBe("1");
  });

  it("a length typed for char stays for varchar; digits don't", () => {
    expect([sameSize("char", "varchar"), sameSize("numeric", "varchar"), sameSize("date", "time")]).toEqual([true, false, true]);
  });

  it("a code rule changes by its code", () => {
    expect(editRule(d, "4624", { verified: false }).rules[0]!.verified).toBe(false);
  });
});

describe("starts", () => {
  it("the query's columns: lower case names reading each column as it is", () => {
    const d = fromQuery({ ...EMPTY_DRAFT, name: "stg_kai_host" }, ["TLBTCD", "MIS DATE"]);
    expect(d.name).toBe("stg_kai_host");
    expect(d.rows.map((r) => [r.name, r.expr])).toEqual([["tlbtcd", "row.TLBTCD"], ["mis date", 'row["MIS DATE"]']]);
    expect(d.dedupe).toEqual([]);
  });

  it("the host-biller layout brings its columns and its dedupe key in its order", () => {
    const d = hostLayout(EMPTY_DRAFT);
    expect(d.rows).toHaveLength(HOST_BILLER_COLUMNS.length);
    expect(valueOf({ ...d, name: "stg_kai_host" }).table!.dedupe).toEqual(HOST_BILLER_DEDUPE);
    expect(validateDraft({ ...d, name: "stg_kai_host" })).toEqual({});
  });

  it("clearing keeps the name and the code rules", () => {
    const d = cleared(draftOf(spec(saved)));
    expect([d.name, d.rows.length, d.dedupe.length, d.rules.length]).toEqual(["stg_kai_host", 0, 0, 1]);
  });

  it("a source is a query column only as `row.X`", () => {
    expect([queryColumnOf("row.TLBF15"), queryColumnOf(" row.A "), queryColumnOf("trim(row.A)"), queryColumnOf("")]).toEqual(["TLBF15", "A", null, null]);
    expect(readColumn("A_1")).toBe("row.A_1");
  });
});

describe("checks, said on the field that fixes them", () => {
  it("the system columns read as a list", () => {
    expect(SYSTEM_COLUMNS_TEXT).toBe("file_history_id, uuid, created_at and updated_at");
  });

  it("a draft without a table has none", () => {
    expect(validateDraft(EMPTY_DRAFT)).toEqual({});
  });

  it("the table name", () => {
    expect(tableNameProblem("")).toMatch(/Give the table a name/);
    expect(tableNameProblem("kai")).toMatch(/such as stg_kai_host/);
    expect(tableNameProblem(" stg_kai_host ")).toBeNull();
  });

  it("column names: pattern, the system columns, the second of two alike", () => {
    expect(columnNameProblem("", [])).toMatch(/Give the column a name/);
    expect(columnNameProblem("Ref", [])).toMatch(/lower case/);
    expect(columnNameProblem("uuid", [])).toMatch(/on its own/);
    expect(columnNameProblem("ref", ["ref"])).toBe("Another column has this name.");
    const d = draftOf(spec(saved));
    const e = validateDraft(editRow(d, "c3", { name: "ref_id" }));
    expect(Object.keys(e)).toEqual(["c3-name"]);
  });

  it("sizes per type", () => {
    expect(sizeProblem("varchar", "")).toBeNull();
    expect(sizeProblem("varchar", "0")).toMatch(/whole number/);
    expect(sizeProblem("char", "")).toMatch(/length/);
    expect(sizeProblem("numeric", "18,2")).toBeNull();
    expect(sizeProblem("numeric", "2,4")).toBe("Use no more decimals than digits.");
    expect(sizeProblem("numeric", "40")).toMatch(/at most 38 digits/);
    expect(sizeProblem("date", "anything")).toBeNull();
  });

  it("a required column needs a source; columns, a dedupe key and allowed values within limits", () => {
    const d = draftOf(spec(saved));
    expect(validateDraft(editRow(d, "c1", { expr: " " }))).toEqual({ "c1-source": expect.stringMatching(/needs a source/) });
    expect(validateDraft(editRow(d, "c3", { allowed: "x".repeat(101) }))).toHaveProperty("c3-allowed");
    expect(validateDraft({ ...d, dedupe: [] })).toHaveProperty("dedupe");
    expect(validateDraft(cleared(d))).toEqual({ columns: expect.stringMatching(/at least one column/) });
  });

  it("each key belongs to its row, and the summary names the column", () => {
    const d = draftOf(spec(saved));
    expect([rowIdOf("c12-size"), rowIdOf("name"), rowIdOf("dedupe")]).toEqual(["c12", null, null]);
    const labels = errorLabels(addRow(d));
    expect([labels.name, labels["c2-size"], labels["c4-name"]]).toEqual(["Table name", "amount, size", "Column 4, name"]);
  });
});
