import { describe, expect, it } from "vitest";
import type { ImportReportDetectDto, ImportReportFormat } from "@starterkit/shared/contracts/import-report";
import { shapeOf } from "@starterkit/shared/import-report";
import { readProblems, readSummary, reportCheckText, totalsState, unclassifiedNote } from "./file-model";
import { totalsShort } from "./import-model";
import {
  addFigure, codesOf, codesText, columnPlace, freeName, lineNumber, mergeWithNext, readOf, readSample, readsLike, removeColumn, removeFigure, renameRowName, reportProblems, roleLabel, scopedTotals,
  rowNameIndex, scopeNote, setColumn, setContext, setFigure, splitByProblem, splitColumn, splitColumnBy, summaryOf, totalLines, withKind, withScope,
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
    // the Amount figure doesn't move onto a name two columns share: it is left to pick again, never quietly reading code
    expect(reportProblems(setColumn(format(), 1, { name: "code" }))).toEqual(["Two columns are named code: give each its own name.", "Amount: pick the column it adds up."]);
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
    expect(totalLines(sample, format())).toEqual([{ label: "TOTAL", numbers: ["2", "1,500.50"], count: 1, rowsAfter: false, scope: "file" }]);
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

describe("what the total line totals (owner 2 Dec: no choice, it follows from where the line is printed)", () => {
  // two sections, each closed by its own TOTAL
  const sections = { ...sample, lines: ["REPORT", "--------", "AAAA0001    1,000.00", "TOTAL 1 1,000.00", "AAAA0002      500.50", "TOTAL 1 500.50"] };

  it("printed more than once: each section above it; once, after the last record: the whole file", () => {
    expect(totalLines(sections, format())).toMatchObject([{ label: "TOTAL", count: 2, scope: "section" }]);
    expect(scopeNote(totalLines(sections, format())[0], "file")).toBe("Totals each section above it (2 in the sample).");
    expect(scopeNote(totalLines(sample, format())[0], "section")).toBe("Totals the whole file: printed once, after the last record.");
    // the run reads the sections with it: 2 of 2 match
    expect(readSample(sections, withScope(format(), sections)).outcome.totals).toMatchObject({ scope: "section", checked: 2, matched: 2 });
  });

  it("printed once with rows after it, or in a sample that skips the middle: each section above it, and says why", () => {
    const after = { ...sample, lines: [...LINES, "AAAA0003       10.00"] };
    expect(totalLines(after, format())).toMatchObject([{ count: 1, rowsAfter: true, scope: "section" }]);
    expect(scopeNote(totalLines(after, format())[0], "file")).toBe("Totals the rows above it. The sample prints rows after it, which have no total of their own.");
    const cut = { ...sample, complete: false };
    expect(totalLines(cut, format())).toMatchObject([{ count: 1, rowsAfter: false, scope: "section" }]);
    expect(scopeNote(totalLines(cut, format())[0], "file")).toMatch(/^Totals each section above it: the sample skips the middle of the file/);
  });

  it("the stored scope follows the line chosen; a line the sample doesn't print keeps it", () => {
    const t = format().totals!; // stored as "file"
    expect(scopedTotals(t, totalLines(sections, format())).scope).toBe("section");
    expect(scopedTotals({ ...t, match: "GRAND TOTAL" }, totalLines(sections, format()))).toEqual({ ...t, match: "GRAND TOTAL" });
    expect(scopeNote(undefined, "file")).toBe("It isn't printed on this kind's pages in the sample, so it keeps totalling the whole file. Read a sample that prints it to check.");
    expect(withScope(format({ totals: { ...t, scope: "section" } }), sample).totals!.scope).toBe("file");
  });
});

describe("the Columns card's rows", () => {
  it("where each column sits on the record: its characters, its record line when there are more, or its label", () => {
    const f = format({ columns: [
      { name: "code", line: 0, start: 0, end: 8, type: "text", fillDown: true },
      { name: "amount", line: 0, start: 9, end: null, type: "number", decimal: ",", split: { name: "amount_rest" } },
      { name: "day", line: 0, start: 20, end: 30, type: "date", date: "DD/MM/YYYY" },
    ] });
    expect([0, 1, 2, 3].map((i) => columnPlace(f, i))).toEqual(["Characters 1 to 8", "Characters 10 to the end", "Characters 21 to 30", ""]);
    const two = { ...f, kinds: [{ ...f.kinds[0]!, lines: [...f.kinds[0]!.lines, ...f.kinds[0]!.lines] }], columns: [{ ...f.columns[0]!, line: 1 }] };
    expect(columnPlace(two, 0)).toBe("Characters 1 to 8 of record line 2");
    const labels = { ...f, kinds: [{ ...f.kinds[0]!, layout: "labels" as const }], columns: [{ name: "merchant", label: "MERCHANT NAME", type: "text" as const }] };
    expect(columnPlace(labels, 0)).toBe("Label MERCHANT NAME");
  });

  it("a labels column splits by a separator (owner, 4 Dec): the left keeps its name and rule, the right is new text; again by the same separator only", () => {
    const base = format();
    const f = { ...base, kinds: [{ ...base.kinds[0]!, layout: "labels" as const, lines: [], lead: "PAN" }], columns: [{ name: "cap", label: "POS CAP-ENTRY", type: "number" as const }], totals: null };
    const once = splitColumnBy(f, 0, "-");
    expect(once.columns).toEqual([
      { name: "cap", label: "POS CAP-ENTRY", type: "number", pick: { sep: "-", from: 0, to: 1 } },
      { name: "cap_2", label: "POS CAP-ENTRY", type: "text", pick: { sep: "-", from: 1, to: null } },
    ]);
    expect(columnPlace(once, 0)).toBe("Label POS CAP-ENTRY, part 1 of its value split by \u201c-\u201d");
    expect(columnPlace(once, 1)).toBe("Label POS CAP-ENTRY, parts 2 on of its value split by \u201c-\u201d");
    const twice = splitColumnBy(once, 1, "-");
    expect(twice.columns.slice(1).map((c) => [c.name, c.pick])).toEqual([["cap_2", { sep: "-", from: 1, to: 2 }], ["cap_2_2", { sep: "-", from: 2, to: null }]]);
    // refused: another separator on a split column, a single part, an empty separator, a sample value without it
    expect(splitColumnBy(once, 1, "/")).toBe(once);
    expect(splitByProblem(once.columns[0]!, "-")).toBe("It is one part already.");
    expect(splitByProblem(f.columns[0]!, "")).toBe("Type the separator, such as -.");
    expect(splitByProblem(f.columns[0]!, "/", "5-07")).toBe("The sample's value has no \u201c/\u201d.");
    expect(splitByProblem(f.columns[0]!, "-", "5-07")).toBeNull();
  });

  it("a column's place among the row's names counts the split rests before it", () => {
    const f = format({ columns: [
      { name: "a", line: 0, start: 0, end: 4, type: "number", split: { name: "a_rest" } }, { name: "b", line: 0, start: 4, end: 8, type: "text" }, { name: "c", line: 0, start: 8, end: null, type: "text" },
    ] });
    expect([0, 1, 2].map((i) => rowNameIndex(f, i))).toEqual([0, 2, 3]);
  });
});

describe("renaming columns", () => {
  it("a figure, a code filter and the report date follow a rename, a split part's too", () => {
    const f = format({ totals: { match: "TOTAL", scope: "file", figures: [{ name: "Amount", at: [2], measure: "sum", column: "amount", scale: 1, where: { column: "code", values: ["A"] } }] } });
    const r = renameRowName(f, 0, "kode");
    expect(r.totals!.figures[0]!.where!.column).toBe("kode");
    const split = format({ columns: [format().columns[0]!, { ...format().columns[1]!, split: { name: "rest" } }],
      totals: { match: "TOTAL", scope: "file", figures: [{ name: "Rows", at: [1], measure: "count", scale: 1, where: { column: "rest", values: ["1"] } }] } });
    expect(renameRowName(split, 2, "suffix").totals!.figures[0]!.where!.column).toBe("suffix");
    const ctx = format({ context: [{ from: "REP DATE", name: "rep_date", type: "date", date: "YYYY/MM/DD" }], reportDate: "rep_date" });
    expect(renameRowName(ctx, 2, "report_day").reportDate).toBe("report_day");
  });

  it("a name typed through another column's name never takes that column's figures", () => {
    // code -> amount (two columns named amount) -> amount2: the Amount figure still reads the amount column
    const f = format();
    const dup = renameRowName(f, 0, "amount");
    expect(dup.totals!.figures[1]!.column).toBe("amount");
    const away = renameRowName(dup, 0, "amount2");
    expect(away.columns.map((c) => c.name)).toEqual(["amount2", "amount"]);
    expect(away.totals!.figures[1]!.column).toBe("amount");
    // emptied and typed again, a column keeps its figures
    expect(renameRowName(renameRowName(f, 1, ""), 1, "nominal").totals!.figures[1]!.column).toBe("nominal");
  });
});

describe("another sample read over a reading", () => {
  it("keeps the reading, changes and all, when it reads the sample too; else the sample's proposal replaces it", () => {
    const changed = renameRowName(format(), 0, "kode");
    const other = { ...sample, lines: ["REPORT", "--------", "BBBB0009      700.00", "TOTAL 1 700.00"] };
    expect(readsLike(other, changed, format())).toBe(true);
    // a report whose lines fit none of its layouts
    // its record lines no longer fit (none allowed), where the sample's proposal reads them
    const broken = { ...changed, unclassified: 0, kinds: [{ ...changed.kinds[0]!, lines: [{ shapes: [[0, 1, 2]] }] }, changed.kinds[1]!] };
    expect(readsLike(sample, broken, format())).toBe(false);
    // lines the proposal can't place either don't count against the reading
    const odd = ["Q W E R T Y U I", "1 2 3 4 5 6 7 8 9", "ZZZZ ZZ Z ZZZ Z", "a b c d e f g h", "9 9 9 9 9 9 9 9 9 9 9", "k k k k k k k k k k k k"];
    expect(readsLike({ ...sample, lines: [...LINES.slice(0, 3), ...odd] }, changed, format())).toBe(true);
    // detect found other record kinds
    expect(readsLike(other, changed, format({ kinds: [format().kinds[0]!] }))).toBe(false);
  });

  it("a codes field keeps what is typed while it says the figure's codes, else shows the figure's own", () => {
    expect(codesText("3102, ", ["3102"])).toBe("3102, ");
    expect(codesText("3102 3300", ["3102", "3300"])).toBe("3102 3300");
    // a figure removed above: this field now shows another figure's codes
    expect(codesText("3102", ["8871", "9000"])).toBe("8871, 9000");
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
    const noCodes = format({ totals: { match: "TOTAL", scope: "file", figures: [{ name: "Rows", at: [1], measure: "count", scale: 1, where: { column: "code", values: [] } }] } });
    expect(readProblems(readOf(noCodes))).toEqual({ format: "Name the codes each totals figure's filter keeps, or count every row." });
  });

  it("a preview's report check and a check's totals, short", () => {
    expect(reportCheckText({ totals: null, reportDate: null, problems: [], lines: 1200, unclassified: 0 }, true)).toBe("Totals check off: the feed has no total line to compare. It reads like its format: 1,200 lines (the preview reads the file's first 16 MB), 0 fitting no layout.");
    const t = { match: "TOTAL", scope: "section" as const, checked: 40, matched: 40, skipped: 0, mismatch: null, message: "" };
    expect(totalsShort(t)).toBe("40 of 40 match");
    expect(totalsShort({ ...t, mismatch: { line: 1, names: [], file: [], read: [], message: "" } })).toBe("Doesn't match");
    expect(totalsShort(null)).toBe("–");
  });
});
