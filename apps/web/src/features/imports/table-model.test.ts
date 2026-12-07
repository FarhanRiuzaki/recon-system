import { describe, expect, it } from "vitest";
import type { ImportDbFeedSpec } from "@starterkit/shared/contracts/imports";
import { canonicalJson, HOST_BILLER_COLUMNS, HOST_BILLER_DEDUPE } from "@starterkit/shared/imports";
import {
  addRow, cardRefs, cardToFix, cleared, columnNameProblem, columnOf, draftOf, draftValue, EMPTY_DRAFT, editRow, editRule, errorLabels, exprIn, fromQuery, hostLayout, nextId, queryColumnOf,
  readColumn, removeRow, rowIdOf, sameSources, savedValue, setSource, sizeOf, sizeProblem, specWith, type TableDraft, tableNameProblem, toggleDedupe, toggleNormalize, typeText,
  validateDraft, valueOf, readTypes, SYSTEM_COLUMNS_TEXT, sameSize, withCard, withoutCard, correctableKeyColumns, dedupeText, withRenamedSource, fileValueOf, suggestedFileValue,
} from "./table-model";

const spec = (over: Partial<ImportDbFeedSpec> = {}): ImportDbFeedSpec => ({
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
  queries: [{
    id: "q1", name: "Host codes", query: "SELECT * FROM t WHERE TLBTCD IN (4624)",
    mapping: [{ column: "ref_id", expr: "row.TLBF15" }, { column: "amount", expr: "scale(row.TLBF04, -2)" }, { column: "drcr", expr: "" }],
  }],
  codeRules: { column: "TLBTCD", rules: [{ code: "4624", sourceType: "HOST", transactionType: "KAI", verified: true }] },
};

describe("table draft ↔ spec", () => {
  it("a saved definition reads back the same (jsonb key order aside), so it isn't changed", () => {
    const d = draftOf(spec(saved));
    expect(d.rows.map((r) => [r.id, r.name, r.size, r.allowed, exprIn(r, "q1")])).toEqual([
      ["c1", "ref_id", "", "", "row.TLBF15"], ["c2", "amount", "18,2", "", "scale(row.TLBF04, -2)"], ["c3", "drcr", "1", "D, C", ""],
    ]);
    expect(d.dedupe).toEqual([{ id: "c2", normalize: false }, { id: "c1", normalize: true }]);
    expect(canonicalJson(draftValue(spec(saved), d))).toBe(canonicalJson(savedValue(spec(saved))));
    expect(canonicalJson(specWith(spec(saved), d))).toBe(canonicalJson(spec(saved)));
  });

  it("a numeric without a scale stays without one", () => {
    const col = { name: "fee", type: "numeric" as const, precision: 18, required: false };
    expect(sizeOf(col)).toBe("18");
    expect(columnOf({ id: "c1", name: "fee", type: "numeric", size: "18", required: false, allowed: "", exprs: {} })).toEqual(col);
  });

  it("a size the type can't take is left out; types read as SQL", () => {
    expect(columnOf({ id: "c1", name: "d", type: "date", size: "4", required: true, allowed: "", exprs: {} })).toEqual({ name: "d", type: "date", required: true });
    expect(typeText({ type: "numeric", size: "18, 2" })).toBe("numeric(18,2)");
    expect(typeText({ type: "date", size: "4" })).toBe("date");
  });

  it("the spec's rules are kept; without them the ones given (from the query) are the start", () => {
    const fallback = [{ code: "1", sourceType: "HOST", transactionType: "KAI", verified: false }];
    expect(draftOf(spec(saved), fallback).rules).toEqual(saved.codeRules.rules);
    expect(draftOf(spec(), fallback).rules).toEqual(fallback);
  });

  it("a draft without a name or columns defines no table: the spec keeps only the code rules, and its cards no mapping", () => {
    const d: TableDraft = { ...EMPTY_DRAFT, rules: saved.codeRules.rules };
    expect(valueOf(d)).toEqual({ table: null, mappings: null, codeRules: saved.codeRules });
    const out = specWith(spec(saved), d);
    expect("table" in out).toBe(false);
    expect(out.queries!.map((q) => [q.id, q.name, "mapping" in q])).toEqual([["q1", "Host codes", false]]);
    expect(out.codeRules).toEqual(saved.codeRules);
    expect(specWith(spec(), EMPTY_DRAFT).codeRules).toBeNull();
  });
});

describe("edits keep the dedupe key with its rows", () => {
  const d = draftOf(spec(saved));

  it("a renamed column stays in the key under its new name", () => {
    const next = editRow(d, "c1", { name: "reference" });
    expect(valueOf(next).table!.dedupe).toEqual([{ column: "amount", normalize: false }, { column: "reference", normalize: true }]);
    expect(valueOf(next).mappings!.q1![0]).toEqual({ column: "reference", expr: "row.TLBF15" });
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
    expect(addRow(d).rows.at(-1)).toMatchObject({ id: "c4", name: "", type: "varchar", exprs: {} });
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
    expect(d.rows.map((r) => [r.name, exprIn(r, "q1")])).toEqual([["tlbtcd", "row.TLBTCD"], ["mis date", 'row["MIS DATE"]']]);
    expect(d.dedupe).toEqual([]);
  });

  it("a print report's columns start with the type its reading gives them (owner, 7 Dec); a text reading's stay varchar", () => {
    const read = {
      columns: ["tanggal", "jam", "amount", "amount_2", "merchant", "issuer"],
      format: {
        kind: "report", encoding: "utf-8", asa: false, page: { start: null, header: [["SEP"]] }, skip: [], contextLines: [], headerFree: [],
        kinds: [{ id: "k1", title: "Rows", layout: "columns", pages: ["R"], titles: [], lines: [{ shapes: [[0, 1]] }] }], load: "k1",
        columns: [
          { name: "tanggal", line: 0, start: 0, end: 8, type: "date", date: "ddMMyy" }, { name: "jam", line: 0, start: 8, end: 16, type: "time" },
          { name: "amount", line: 0, start: 16, end: 30, type: "number", split: { name: "amount_2" } }, { name: "merchant", line: 0, start: 30, end: null, type: "text" },
        ],
        context: [{ from: "ISSUER", name: "issuer", type: "text" }], unclassified: 0,
      },
    } as unknown as Parameters<typeof readTypes>[0];
    const types = readTypes(read);
    expect(types).toEqual({ tanggal: "date", jam: "time", amount: "numeric", amount_2: "varchar", merchant: "varchar", issuer: "varchar" });
    const d = fromQuery(EMPTY_DRAFT, read!.columns, ["file"], types);
    expect(d.rows.map((r) => [r.name, r.type, r.size])).toEqual([
      ["tanggal", "date", ""], ["jam", "time", ""], ["amount", "numeric", "18,2"], ["amount_2", "varchar", ""], ["merchant", "varchar", ""], ["issuer", "varchar", ""],
    ]);
    // the number's size is what the table is made with: numeric(18,2), so 0.47 fits (a numeric without one holds whole numbers only)
    expect(valueOf({ ...d, name: "stg_d4_npg" }).table!.columns.find((c) => c.name === "amount")).toMatchObject({ type: "numeric", precision: 18, scale: 2 });
    expect(readTypes({ format: { kind: "delimited", delimiter: ";", quote: null, header: false, encoding: "utf-8" }, columns: ["a"] })).toEqual({});
    expect(readTypes(null)).toEqual({});
    expect(fromQuery(EMPTY_DRAFT, ["a"], ["file"]).rows[0]!.type).toBe("varchar");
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
    expect(SYSTEM_COLUMNS_TEXT).toBe("file_history_id, uuid, created_at, updated_at and deleted_at");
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
    expect(validateDraft(setSource(d, "c1", "q1", " "))).toEqual({ "c1-source": expect.stringMatching(/needs a source/) });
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

describe("query cards: one list of columns, a source per card", () => {
  const two = spec({
    ...saved,
    queries: [
      saved.queries[0]!,
      { id: "q2", name: "DWH codes", query: "SELECT * FROM t WHERE TLBTCD IN (4785) AND RMAPID = 'X'", mapping: [{ column: "ref_id", expr: "row.TLBDS1" }, { column: "amount", expr: "scale(row.TLBF04, -2)" }, { column: "drcr", expr: "row.TLBDC1" }] },
    ],
  });
  const cards = cardRefs(two);

  it("the cards of a spec, or the one to come", () => {
    expect(cards).toEqual([{ id: "q1", name: "Host codes" }, { id: "q2", name: "DWH codes" }]);
    expect(cardRefs(spec())).toEqual([{ id: "q1", name: "Query 1" }]);
  });

  it("draftOf and specWith round trip with two cards: each card keeps its own mapping", () => {
    const d = draftOf(two);
    expect(d.rows.map((r) => [r.name, r.exprs])).toEqual([
      ["ref_id", { q1: "row.TLBF15", q2: "row.TLBDS1" }], ["amount", { q1: "scale(row.TLBF04, -2)", q2: "scale(row.TLBF04, -2)" }], ["drcr", { q1: "", q2: "row.TLBDC1" }],
    ]);
    expect(canonicalJson(specWith(two, d))).toBe(canonicalJson(two));
    expect(canonicalJson(draftValue(two, d))).toBe(canonicalJson(savedValue(two)));
    const edited = specWith(two, setSource(d, "c3", "q2", "trimmed(row.TLBDC1)"));
    expect(edited.queries!.map((q) => q.mapping!.find((m) => m.column === "drcr")!.expr)).toEqual(["", "trimmed(row.TLBDC1)"]);
  });

  it("a card saved without a mapping starts with the first card's sources, and that reads as a change to save", () => {
    const { mapping: _m, ...bare } = two.queries![1]!;
    const s = spec({ ...two, queries: [two.queries![0]!, bare] });
    const d = draftOf(s);
    expect(d.rows.map((r) => exprIn(r, "q2"))).toEqual(["row.TLBF15", "scale(row.TLBF04, -2)", ""]);
    expect(canonicalJson(draftValue(s, d))).not.toBe(canonicalJson(savedValue(s)));
    expect(sameSources(d, "q2", "q1")).toBe(true);
  });

  it("a card added takes the first card's sources; only the differences need editing; removed, its sources go", () => {
    const d = draftOf(two);
    const added = withCard(d, "q1", "q3");
    expect(added.rows.map((r) => exprIn(r, "q3"))).toEqual(added.rows.map((r) => exprIn(r, "q1")));
    expect(sameSources(added, "q3", "q1")).toBe(true);
    expect(sameSources(setSource(added, "c1", "q3", "row.X"), "q3", "q1")).toBe(false);
    expect(withoutCard(added, "q3").rows.every((r) => !("q3" in r.exprs))).toBe(true);
  });

  it("a start fills every card the same way", () => {
    const d = fromQuery(EMPTY_DRAFT, ["A"], ["q1", "q2"]);
    expect(d.rows[0]!.exprs).toEqual({ q1: "row.A", q2: "row.A" });
    expect(hostLayout(EMPTY_DRAFT, ["q1", "q2"]).rows[0]!.exprs).toEqual({ q1: "row.TLBTCD", q2: "row.TLBTCD" });
  });

  it("a required column needs a source in every card; the problem names the cards without one", () => {
    const d = draftOf(two);
    expect(validateDraft(d, cards)).toEqual({});
    const e = validateDraft(setSource(d, "c1", "q2", ""), cards);
    expect(e["c1-source"]).toBe("A required column needs a source in every query card: pick one in DWH codes.");
    const both = validateDraft(setSource(setSource(d, "c1", "q2", ""), "c1", "q1", ""), cards);
    expect(both["c1-source"]).toMatch(/pick one in Host codes and DWH codes\.$/);
    // an optional column may stay empty in a card
    expect(validateDraft(setSource(d, "c3", "q2", ""), cards)).toEqual({});
  });

  it("after a blocked save, the card to show is one a required column has no source in, unless the one shown is", () => {
    const d = setSource(draftOf(two), "c1", "q2", "");
    expect(cardToFix(d, cards, "q1")).toBe("q2");
    expect(cardToFix(d, cards, "q2")).toBeNull();
    expect(cardToFix(draftOf(two), cards, "q1")).toBeNull();
  });

  it("a spec without cards keeps no mapping", () => {
    const d = draftOf(spec(saved));
    const out = specWith(spec({ ...saved, queries: undefined }), d);
    expect(["table" in out, "queries" in out]).toEqual([true, false]);
    expect(draftValue(spec({ ...saved, queries: undefined }), d).mappings).toBeNull();
  });
});

describe("the dedupe key of a created table (spec 2026-11-30 §8)", () => {
  const t = { columns: [{ name: "date", type: "date" as const, required: true }, { name: "ref_id", type: "varchar" as const, required: true }, { name: "amount", type: "numeric" as const, required: true }, { name: "time", type: "time" as const, required: true }] };
  it("read back in its order, a normalised column said so; the columns a source may correct (numbers, times) named", () => {
    const key = [{ column: "date", normalize: false }, { column: "ref_id", normalize: true }, { column: "amount", normalize: false }];
    expect(dedupeText(key)).toBe("date, ref_id (trimmed, any case), amount");
    expect(correctableKeyColumns(t, key)).toEqual(["amount"]);
    expect(correctableKeyColumns(t, [...key, { column: "time", normalize: false }])).toEqual(["amount", "time"]);
    expect(correctableKeyColumns(t, key.slice(0, 2))).toEqual([]);
  });
});

describe("withRenamedSource (a file column renamed on Read the file, the mapping already made)", () => {
  const d = fromQuery(EMPTY_DRAFT, ["col_01", "AMT"], ["file"]);
  const exprs = (x: TableDraft) => x.rows.map((r) => exprIn(r, "file"));

  it("the sources reading the old name read the new one, step by step as it is typed, an emptied name included", () => {
    expect(exprs(withRenamedSource(d, ["col_01", "AMT"], ["card no", "AMT"]))).toEqual(['row["card no"]', "row.AMT"]);
    const emptied = withRenamedSource(d, ["col_01", "AMT"], ["", "AMT"]);
    expect(exprs(withRenamedSource(emptied, ["", "AMT"], ["pan", "AMT"]))).toEqual(["row.pan", "row.AMT"]);
  });

  it("nothing moves for another sample (several names at once), a different count, or a name two columns share", () => {
    expect(withRenamedSource(d, ["col_01", "AMT"], ["a", "b"])).toBe(d);
    expect(withRenamedSource(d, ["col_01", "AMT"], ["col_01"])).toBe(d);
    expect(withRenamedSource(d, ["col_01", "AMT"], ["AMT", "AMT"])).toBe(d);
    expect(withRenamedSource(d, ["col_01", "col_01"], ["x", "col_01"])).toBe(d);
  });
});

describe("file values (file.*, a file feed's mapping)", () => {
  it("an expression that reads one as it is names it; anything else is null", () => {
    expect(["file.date", " file.name ", "file.member", "file.reportDate"].map(fileValueOf)).toEqual(["date", "name", "member", "reportDate"]);
    expect(["file.dat", "file.date + row.A", "row.file", "", "file"].map(fileValueOf)).toEqual([null, null, null, null, null]);
  });

  it("a column named like one suggests it, in any case or spelling of its separators", () => {
    expect(["file_date", "FILE_DATE", "fileDate", "file name", "src_file", "zip_member", "report_date"].map(suggestedFileValue))
      .toEqual(["date", "date", "date", "name", "name", "member", "reportDate"]);
    expect(["date", "ref_id", "business_date", ""].map(suggestedFileValue)).toEqual([null, null, null, null]);
  });
});
