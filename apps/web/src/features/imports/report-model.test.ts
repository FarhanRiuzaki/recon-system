import { describe, expect, it } from "vitest";
import type { ImportReportDetectDto, ImportReportFormat } from "@starterkit/shared/contracts/import-report";
import { shapeOf } from "@starterkit/shared/import-report";
import { readProblems, readSummary, reportCheckText, totalsState, unclassifiedNote } from "./file-model";
import { totalsShort } from "./import-model";
import {
  addFigure, codesOf, freeName, lineNumber, mergeWithNext, readOf, readSample, removeColumn, removeFigure, reportProblems, roleLabel, setColumn, setContext, setFigure, splitColumn,
  summaryOf, totalLines, withKind,
} from "./report-model";

/** A one-page report: a title, a ruler, rows of a code and an amount, a TOTAL line. */
const LINES = ["REPORT", "--------", "AAAA0001    1,000.00", "AAAA0002      500.50", "TOTAL 2 1,500.50"];
const format = (over: Partial<ImportReportFormat> = {}): ImportReportFormat => ({
  kind: "report", encoding: "utf-8", asa: false, page: { start: null, header: [["SEP"]] }, skip: [], contextLines: [], headerFree: [],
  kinds: [
    { id: "k1", title: "Payments", layout: "columns", pages: ["REPORT"], titles: [], lines: [{ shapes: [[...shapeOf(LINES[2]!)]] }] },
    { id: "k2", title: "Summary", layout: "columns", pages: ["OTHER"], titles: [], lines: [{ shapes: [[0, 1]] }] },
  ],
  load: "k1", columns: [{ name: "code", line: 0, start: 0, end: 8, type: "text" }, { name: "amount", line: 0, start: 9, end: null, type: "number" }],
  context: [], totals: { match: "TOTAL", scope: "file", figures: [{ name: "Rows", at: [1], measure: "count", scale: 1 }, { name: "Amount", at: [2], measure: "sum", column: "amount", scale: 1 }] },
  unclassified: 5, ...over,
});
const sample: ImportReportDetectDto["sample"] = { lines: LINES, tailFrom: null, tailLine: null, complete: true };

describe("a report's columns", () => {
  it("splits a column at a character: the left keeps its name and rule, the right is new text", () => {
    const f = splitColumn(format(), 0, 4);
    expect(f.columns.slice(0, 2)).toEqual([{ name: "code", line: 0, start: 0, end: 4, type: "text" }, { name: "code_2", line: 0, start: 4, end: 8, type: "text" }]);
    expect(readSample(sample, f).rows[0]!.row).toMatchObject({ code: "AAAA", code_2: "0001" });
    // outside the column: nothing changes
    expect(splitColumn(format(), 0, 8)).toEqual(format());
  });

  it("merges a column with the next on its line, and drops figures that read the one merged away", () => {
    const f = mergeWithNext(format(), 0);
    expect(f.columns).toEqual([{ name: "code", line: 0, start: 0, end: null, type: "text" }]);
    expect(f.totals!.figures.map((g) => g.name)).toEqual(["Rows"]);
    expect(mergeWithNext(format(), 1)).toEqual(format());
  });

  it("removes a column (never the last one), its figures with it", () => {
    expect(removeColumn(format(), 1).columns.map((c) => c.name)).toEqual(["code"]);
    expect(removeColumn(format(), 1).totals!.figures).toHaveLength(1);
    expect(removeColumn(format({ columns: [format().columns[0]!] }), 0).columns).toHaveLength(1);
  });

  it("a new type keeps only its parts of the rule; a free name avoids every taken one", () => {
    const f = setColumn(format({ columns: [{ name: "amount", line: 0, start: 0, end: 8, type: "number", decimal: ",", split: { name: "rest" } }] }), 0, { type: "text" });
    expect(f.columns[0]).toEqual({ name: "amount", line: 0, start: 0, end: 8, type: "text" });
    expect(freeName(format(), "code")).toBe("code_2");
  });

  it("context values carried or left out, in the order detect found them", () => {
    const all = [{ from: "ISSUER", name: "issuer", type: "text" as const }, { from: "REP DATE", name: "rep_date", type: "date" as const, date: "YYYY/MM/DD" as const }];
    let f = setContext(format(), all, "REP DATE", {});
    f = setContext(f, all, "ISSUER", { name: "bank" });
    expect(f.context.map((c) => c.name)).toEqual(["bank", "rep_date"]);
    expect(setContext(f, all, "ISSUER", null).context.map((c) => c.name)).toEqual(["rep_date"]);
    expect(readOf(f).columns).toEqual(["code", "amount", "bank", "rep_date"]);
  });

  it("the problems that keep it from saving, in words", () => {
    expect(reportProblems(format())).toEqual([]);
    expect(reportProblems(setColumn(format(), 1, { name: "code" }))).toEqual(["Two columns are named code: give each its own name."]);
    expect(setColumn(format(), 1, { name: "sum" }).totals!.figures[1]!.column).toBe("sum");
    expect(reportProblems(setColumn(format(), 1, { type: "date" }))).toContain("amount: confirm how its dates are written.");
    expect(reportProblems(format({ totals: { match: "TOTAL", scope: "file", figures: [{ name: "Sum", at: [1], measure: "sum", scale: 1 }] } }))).toEqual(["Sum: pick the column it adds up."]);
  });

  it("another record kind: its columns and suggested totals", () => {
    const kinds = [{ id: "k2", title: "Summary", layout: "columns" as const, rows: 1, columns: [{ name: "x", line: 0, start: 0, end: 3, type: "text" as const }], totals: null, totalsNote: "", confirm: [], cards: [] }];
    expect(withKind(format(), kinds, "k2")).toMatchObject({ load: "k2", columns: kinds[0]!.columns, totals: null });
  });
});

describe("the sample and the totals", () => {
  it("each line's role, the rows, the totals on the sample", () => {
    const r = readSample(sample, format());
    expect(r.roles.map((x) => roleLabel(x, 1))).toEqual(["Page header", "Page header", "Record", "Record", "Total"]);
    expect(roleLabel({ role: "record", slot: 1 }, 2)).toBe("Record line 2");
    expect(r.rows.map((x) => x.row.amount)).toEqual(["1000.00", "500.50"]);
    expect(r.outcome.totals).toMatchObject({ checked: 1, matched: 1, message: "The file's total matches." });
  });

  it("the total lines of the loaded kind's pages, with their numbers", () => {
    expect(totalLines(sample, format())).toEqual([{ label: "TOTAL", numbers: ["2", "1,500.50"], count: 1 }]);
    expect(totalLines(sample, format({ load: "k2" }))).toEqual([]);
  });

  it("figures added, changed, removed; codes typed as a list", () => {
    const t = format().totals!;
    expect(addFigure(t, ["amount"]).figures[2]).toEqual({ name: "amount", at: [3], measure: "sum", column: "amount", scale: 1 });
    expect(setFigure(t, 1, { measure: "count" }).figures[1]).toEqual({ name: "Amount", at: [2], measure: "count", scale: 1 });
    expect(removeFigure(removeFigure(t, 0)!, 0)).toBeNull();
    expect(codesOf("3102, 3300 3102;8871")).toEqual(["3102", "3300", "8871"]);
  });

  it("a sample's line numbers: the head as is, the tail from its first line's number", () => {
    const s = { lines: ["a", "b", "c"], tailFrom: 2, tailLine: 900, complete: false };
    expect([0, 1, 2].map((i) => lineNumber(s, i))).toEqual([1, 2, 900]);
    expect(lineNumber({ ...s, tailLine: null }, 2)).toBeNull();
  });

  it("one-line summaries", () => {
    expect(summaryOf(format(), 2)).toBe("Print report: Payments, one line per record, 2 rows in the sample, 2 columns, totals check on.");
    expect(readSummary(readOf(format()))).toBe('Print report: Payments, 2 columns; totals check on ("TOTAL")');
    expect(readSummary({ format: { kind: "delimited", delimiter: ";", quote: null, header: false, encoding: "utf-8" }, columns: ["a"] })).toBe("Delimited, 1 columns");
  });
});

describe("the feed's File tab and checks", () => {
  it("says whether the totals check is on, and why off", () => {
    expect(totalsState(null)).toMatch(/^Off: a delimited or fixed-width file/);
    expect(totalsState(readOf(format({ totals: null })))).toMatch(/^Off: no total line is confirmed/);
    expect(totalsState(readOf(format()))).toBe('On: each date\'s file is compared with its total line "TOTAL" (the whole file: Rows, Amount) before anything loads.');
  });

  it("says the every-day threshold: a number set, the default with a totals check, none without one", () => {
    expect(unclassifiedNote({ unclassified: 12, totals: null })).toBe("Up to 12 lines may fit no layout; one more fails the date. Empty: the default.");
    expect(unclassifiedNote({ unclassified: null, totals: {} })).toMatch(/one in a thousand of the file's non-blank lines, at most 50/);
    expect(unclassifiedNote({ unclassified: null, totals: null })).toMatch(/^Empty: none, since the file has no totals check/);
    expect(totalsState(readOf(format({ totals: null, unclassified: null })))).toMatch(/Every line must then fit a layout\.$/);
  });

  it("a report reading's problems: names, dates to confirm", () => {
    expect(readProblems(readOf(format()))).toEqual({});
    expect(readProblems({ ...readOf(format()), columns: ["a", "a"] })).toEqual({ columns: "Give each column and context value its own name." });
    expect(readProblems(readOf(setColumn(format(), 1, { type: "date" })))).toEqual({ format: "Confirm how each date column is written." });
  });

  it("a preview's report check and a check's totals, short", () => {
    expect(reportCheckText({ totals: null, reportDate: null, problems: [], lines: 1200, unclassified: 0 }, true)).toBe("Totals check off: the feed has no total line to compare. It reads like its format: 1,200 lines (the preview reads the file's first 16 MB), 0 fitting no layout.");
    const t = { match: "TOTAL", scope: "section" as const, checked: 40, matched: 40, skipped: 0, mismatch: null, message: "" };
    expect(totalsShort(t)).toBe("40 of 40 match");
    expect(totalsShort({ ...t, mismatch: { line: 1, names: [], file: [], read: [], message: "" } })).toBe("Doesn't match");
    expect(totalsShort(null)).toBe("–");
  });
});
