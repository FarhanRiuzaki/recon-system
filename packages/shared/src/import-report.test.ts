import { describe, expect, it } from "vitest";
import { type ImportReportFormat, ImportReportFormat as ImportReportFormatSchema } from "./contracts/import-report";
import {
  blockLabel, blockNumbers, cleanLine, ReportReader, SEP, skeleton, unclassifiedAllowed, formatMicro, maskCards, nameOfLabel, readDate, readNumber, readReportLines, readTime, reportRowNames, shapeOf, signedNumber, splitComposite, toMicro, totalsScope, valueOf,
} from "./import-report";

describe("report values", () => {
  it("numbers: thousands separators, .00, leading and trailing signs, a comma decimal; anything else isn't one", () => {
    expect(readNumber("1,295,276.00")).toBe("1295276.00");
    expect(readNumber(".00")).toBe("0.00");
    expect(readNumber("1,234-")).toBe("-1234");
    expect(readNumber("-12.50")).toBe("-12.50");
    expect(readNumber("+7")).toBe("7");
    expect(readNumber("0.00-")).toBe("0.00");
    expect(readNumber("001829")).toBe("1829");
    expect(readNumber("1.234.567,89", ",")).toBe("1234567.89");
    expect(readNumber("12,34")).toBeNull();
    expect(readNumber("--5")).toBeNull();
    expect(readNumber("ABC")).toBeNull();
    expect(readNumber("")).toBeNull();
  });

  it("dates in the reports' forms, two-digit years as 20yy below 70; a date that isn't a day is null", () => {
    expect(readDate("DD/MM/YY", "03/10/26")).toBe("2026-10-03");
    expect(readDate("YY/MM/DD", "26/10/03")).toBe("2026-10-03");
    expect(readDate("DD/MM/YY", "26/10/03")).toBe("2003-10-26");
    expect(readDate("DD-MM-YY", "04-10-26")).toBe("2026-10-04");
    expect(readDate("YYYY/MM/DD", "2026/10/03")).toBe("2026-10-03");
    expect(readDate("DDMMYYYY", "30112026")).toBe("2026-11-30");
    expect(readDate("YYMMDD", "261003")).toBe("2026-10-03");
    expect(readDate("DD/MM/YY", "03/10/85")).toBe("1985-10-03");
    expect(readDate("DD/MM/YYYY", "31/02/2026")).toBeNull();
    expect(readDate("DD/MM/YYYY", "3/10/2026")).toBe("2026-10-03");
    expect(readDate("DDMMYYYY", "3102026")).toBeNull();
    // a form with separators takes one or two digits for its day and month, two-digit years included
    expect(readDate("DD/MM/YY", "3/1/26")).toBe("2026-01-03");
    expect(readDate("MM-DD-YY", "1-3-26")).toBe("2026-01-03");
  });

  it("times: HH:MM:SS, HHMMSS, hundredths dropped; a bare four digits isn't a time", () => {
    expect(readTime("10:52:45")).toBe("10:52:45");
    expect(readTime("002746")).toBe("00:27:46");
    expect(readTime("22:03:3900")).toBe("22:03:39");
    expect(readTime("12:30")).toBe("12:30:00");
    expect(readTime("1430")).toBeNull();
    expect(readTime("24:00:00")).toBeNull();
  });

  it("a composite value splits into its number and the rest; a trailing - with nothing after it is the sign", () => {
    expect(splitComposite("1,185,000.00-360 (2)")).toEqual(["1,185,000.00", "360 (2)"]);
    expect(splitComposite("15000000-360")).toEqual(["15000000", "360"]);
    expect(splitComposite("0.00-")).toEqual(["0.00-", ""]);
    // a minus, then a space and text: the number's sign stays
    expect(splitComposite("1,234.00- CR")).toEqual(["1,234.00-", "CR"]);
    expect(splitComposite("ABC")).toEqual(["ABC", ""]);
  });

  it("a value as the row gives it, or as printed when it doesn't read", () => {
    expect(valueOf(" 1,000.50 ", { type: "number" })).toBe("1000.50");
    expect(valueOf("N/A", { type: "number" })).toBe("N/A");
    expect(valueOf("26/10/03", { type: "date", date: "YY/MM/DD" })).toBe("2026-10-03");
    expect(valueOf("  KAI  RTS ", { type: "text" })).toBe("KAI  RTS");
    expect(valueOf("", { type: "date", date: "YY/MM/DD" })).toBe("");
  });

  it("exact sums in millionths, printed with separators", () => {
    expect(toMicro("123456789012.53")).toBe(123456789012530000n);
    expect(toMicro("-0.000001")).toBe(-1n);
    expect(toMicro("1,000")).toBeNull();
    expect(formatMicro(12_345_678_900_000_000n, 0)).toBe("12,345,678,900");
    expect(formatMicro(-1_500_000n, 2)).toBe("-1.50");
  });
});

describe("report lines", () => {
  it("drops the carriage-control character and trailing space, blanks control characters, cuts a long line", () => {
    expect(cleanLine("1 PAGE 1   ", true)).toBe(" PAGE 1");
    expect(cleanLine("A\fB", false)).toBe("A B");
    expect(cleanLine("x".repeat(3000), false)).toHaveLength(2000);
  });

  it("a total block's label and numbers in reading order", () => {
    const lines = ["   TOT DB NBR     TOT DB AMT        TOT CR NBR     TOT CR AMT", " TOTAL  000002    1,316,577.00   000001     21,301.00-"];
    expect(blockLabel(lines)).toBe("TOT DB NBR TOT DB AMT TOT CR NBR TOT CR AMT");
    expect(blockNumbers(lines).map((n) => n.text)).toEqual(["000002", "1,316,577.00", "000001", "21,301.00-"]);
    expect(blockNumbers(lines)[3]!.value).toBe(-21_301_000_000n);
    expect(blockLabel(["  *** HASH TOTALS ***  COUNT=   12   TRAN AMT= 12,345,678,900"])).toBe("*** HASH TOTALS *** COUNT");
    expect(blockNumbers(["SALES   B24-DNA01  03/10/26  11"]).map((n) => n.text)).toEqual(["11"]);
    // a report printing decimal commas
    expect(blockNumbers(["TOTAL 3 1.295.276,50"], ",").map((n) => n.value)).toEqual([3_000_000n, 1_295_276_500_000n]);
  });

  it("separators and numbers are read in linear time, whatever the line", () => {
    const t = performance.now();
    expect(SEP.test(`${"-".repeat(200_000)}x`)).toBe(false);
    expect(SEP.test(`${"-=".repeat(100_000)}`)).toBe(true);
    expect(SEP.test(" +---------+ ")).toBe(true);
    expect(SEP.test("--------")).toBe(true);
    expect(SEP.test("-------")).toBe(false);
    expect(blockNumbers([`${"1,".repeat(100_000)}x`]).length).toBe(0);
    expect(blockNumbers([`${"9".repeat(200_000)}.x`]).length).toBe(0);
    expect(performance.now() - t).toBeLessThan(1000);
  });

  it("names a mapping reads, and card numbers masked for a log line", () => {
    expect(nameOfLabel("NO-KARTU", "x")).toBe("no_kartu");
    expect(nameOfLabel("CONV RTE #2", "x")).toBe("conv_rte_2");
    expect(nameOfLabel("9F26", "x")).toBe("c_9f26");
    expect(nameOfLabel("***", "col_3")).toBe("col_3");
    expect(maskCards("PAN 9999990000000014 ok")).toBe("PAN 999999…0014 ok");
  });
});

/** A one-page table with a TOTAL line: the smallest format the reader takes. */
const table = (over: Partial<ImportReportFormat> = {}): ImportReportFormat => ({
  kind: "report", encoding: "utf-8", asa: false, page: { start: null, header: [["SEP"]] }, skip: [], contextLines: [], headerFree: [],
  kinds: [{ id: "k1", title: "T", layout: "columns", pages: ["REPORT"], titles: [], lines: [{ shapes: [[...shapeOf("AAAA0001    1,000.00")]] }] }],
  load: "k1", columns: [{ name: "code", line: 0, start: 0, end: 8, type: "text" }, { name: "amount", line: 0, start: 9, end: null, type: "number" }],
  context: [], totals: { match: "TOTAL", scope: "file", figures: [{ name: "Rows", at: [1], measure: "count", scale: 1 }, { name: "Amount", at: [2], measure: "sum", column: "amount", scale: 1 }] },
  unclassified: 0, ...over,
});

describe("totalsScope", () => {
  it("a line printed once after the last record of a whole sample totals the file; anything else, each section above it", () => {
    expect(totalsScope({ printed: 1, rowsAfter: false, complete: true })).toBe("file");
    expect(totalsScope({ printed: 445, rowsAfter: false, complete: true })).toBe("section");
    // rows after it: it can't total them, so it totals the rows above it (and the rows after fail the check)
    expect(totalsScope({ printed: 1, rowsAfter: true, complete: true })).toBe("section");
    // a sample that skips the file's middle may hide more of it
    expect(totalsScope({ printed: 1, rowsAfter: false, complete: false })).toBe("section");
    expect(totalsScope({ printed: 0, rowsAfter: false, complete: true })).toBe("section");
  });
});

describe("ReportRun", () => {
  const file = ["REPORT", "--------", "AAAA0001    1,000.00", "AAAA0002      500.50", "TOTAL 2 1,500.50"];

  it("reads the rows and checks the file total", () => {
    const r = readReportLines(file, table());
    expect(r.rows.map((x) => x.row)).toEqual([{ code: "AAAA0001", amount: "1000.00" }, { code: "AAAA0002", amount: "500.50" }]);
    expect(r.outcome.totals).toMatchObject({ checked: 1, matched: 1, mismatch: null });
    expect(r.outcome.problems).toEqual([]);
    expect(r.roles.map((x) => x.role)).toEqual(["page", "page", "record", "record", "total"]);
  });

  it("a total that doesn't match says both sides; a filter on a code counts only its rows", () => {
    const bad = readReportLines([...file.slice(0, 4), "TOTAL 2 1,500.51"], table());
    expect(bad.outcome.problems).toEqual(["Total doesn't match: the file says Rows 2, Amount 1,500.51; read Rows 2, Amount 1,500.50. Nothing was loaded."]);
    const only = table({ totals: { match: "TOTAL", scope: "file", figures: [{ name: "Rows", at: [1], measure: "count", scale: 1, where: { column: "code", values: ["AAAA0002"] } }] } });
    expect(readReportLines([...file.slice(0, 4), "TOTAL 1"], only).outcome.problems).toEqual([]);
  });

  it("a ×100 total compares the sum in minor units", () => {
    const f = table({ totals: { match: "TOTAL", scope: "file", figures: [{ name: "Amount", at: [1], measure: "sum", column: "amount", scale: 100 }] } });
    expect(readReportLines([...file.slice(0, 4), "TOTAL 150,050"], f).outcome.totals?.matched).toBe(1);
  });

  it("the every-day check: lines that fit no layout past the threshold, a missing total line", () => {
    const odd = readReportLines([...file.slice(0, 4), "#", "#", "TOTAL 2 1,500.50"], table());
    expect(odd.outcome.problems).toEqual(["2 lines fit none of the report's layouts (0 allowed), the first on line 5: the file no longer reads like the confirmed format."]);
    expect(readReportLines(file.slice(0, 4), table()).outcome.problems).toEqual(['The total line "TOTAL" isn\'t in the file: its totals can\'t be checked.']);
    // a sample (part of the file) doesn't judge what needs all of it
    expect(readReportLines(file.slice(0, 4), table(), { partial: true }).outcome.problems).toEqual([]);
  });

  it("names: columns, split parts, context values", () => {
    expect(reportRowNames({ columns: [{ name: "a", type: "number", split: { name: "a_rest" } }, { name: "b", type: "text" }], context: [{ from: "ISSUER", name: "issuer", type: "text" }] }))
      .toEqual(["a", "a_rest", "b", "issuer"]);
  });
});

describe("the every-day threshold", () => {
  it("a number set is used; else one in a thousand of the non-blank lines, at most 50; none without a totals check", () => {
    expect(unclassifiedAllowed(7, 100, false)).toBe(7);
    expect(unclassifiedAllowed(null, 100, true)).toBe(1);
    expect(unclassifiedAllowed(null, 12_345, true)).toBe(13);
    expect(unclassifiedAllowed(null, 1_000_000, true)).toBe(50);
    expect(unclassifiedAllowed(null, 1_000_000, false)).toBe(0);
  });
});

describe("label blocks and page headers", () => {
  const BLOCK = (n: number) => [`  PAN:99999900000000${n}    RSN :1401`, `  AMT :${n},000.00`];
  /** A report of label blocks led by PAN, a page header of one or two lines, no ruler between blocks. */
  const fmt = (pages: string[], over: Partial<ImportReportFormat> = {}): ImportReportFormat => ({
    kind: "report", encoding: "utf-8", asa: false, page: { start: "REPORT", header: [["ISSUER", "NOTE"]] }, skip: [], contextLines: [], headerFree: [],
    kinds: [{ id: "k1", title: "Blocks", layout: "labels", pages, titles: [], lines: [], lead: "PAN" }], load: "k1",
    columns: [{ name: "pan", label: "PAN", type: "text" }, { name: "amt", label: "AMT", type: "number" }],
    context: [{ from: "ISSUER", name: "issuer", type: "text" }], totals: null, unclassified: null, ...over,
  });
  const key = (zone: string[]) => zone.map(skeleton).filter((x) => x && x !== "SEP").join(" / ");
  const read = (lines: string[], f: ImportReportFormat) => {
    const rows: Record<string, string>[] = [];
    const r = new ReportReader(f, { row: (row) => rows.push(row) });
    for (const l of lines) r.push(l);
    r.end();
    return rows;
  };

  it("a record starts at its lead label: two blocks split by a page break and no ruler are two rows, a cut block one", () => {
    const p1 = ["REPORT", "ISSUER : AA-BANK"], p2 = ["REPORT", "ISSUER : AB-BANK"];
    const f = fmt([key(p1), key(p2)]);
    const rows = read([...p1, ...BLOCK(1), ...p2, ...BLOCK(2), BLOCK(3)[0]!, ...p2, BLOCK(3)[1]!], f);
    expect(rows.map((r) => [r.pan, r.amt])).toEqual([["999999000000001", "1000.00"], ["999999000000002", "2000.00"], ["999999000000003", "3000.00"]]);
  });

  it("a page header's values don't carry over to a page that doesn't print them", () => {
    const p1 = ["REPORT", "ISSUER : AA-BANK"], p2 = ["REPORT", "NOTE : X"];
    const rows = read([...p1, ...BLOCK(1), ...p2, ...BLOCK(2)], fmt([key(p1), key(p2)]));
    expect(rows.map((r) => r.issuer)).toEqual(["AA-BANK", ""]);
  });

  it("a block right after a total line starts a record, not more of the total", () => {
    const p1 = ["REPORT", "ISSUER : AA-BANK"];
    const rows = read([...p1, ...BLOCK(1), "  TOTAL COUNT= 1", ...BLOCK(2)], fmt([key(p1)]));
    expect(rows.map((r) => r.amt)).toEqual(["1000.00", "2000.00"]);
  });

  it("a labels column split by a separator reads its part of the value; a part the value lacks is blank (owner, 4 Dec)", () => {
    const p1 = ["REPORT", "ISSUER : AA-BANK"];
    const f = fmt([key(p1)], { columns: [
      { name: "rsn", label: "RSN", type: "text" },
      { name: "cap", label: "CAP", pick: { sep: "-", from: 0, to: 1 }, type: "text" },
      { name: "entry", label: "CAP", pick: { sep: "-", from: 1, to: null }, type: "text" },
    ] });
    expect(ImportReportFormatSchema.safeParse(f).success).toBe(true);
    const rows = read([...p1, "  PAN:1    CAP:5-07-X", "  RSN :1401", "  PAN:2    CAP:9", "  RSN :1402"], f);
    expect(rows.map((r) => [r.rsn, r.cap, r.entry])).toEqual([["1401", "5", "07-X"], ["1402", "9", ""]]);
    const bad = (pick: unknown) => ImportReportFormatSchema.safeParse({ ...f, columns: [{ name: "cap", label: "CAP", pick, type: "text" }] }).success;
    expect([bad({ sep: "", from: 0, to: 1 }), bad({ sep: "-", from: 1, to: 1 }), bad({ sep: "------", from: 0, to: null })]).toEqual([false, false, false]);
  });

  it("a labels kind without its lead label is refused at save", () => {
    const p1 = ["REPORT", "ISSUER : AA-BANK"];
    const f = fmt([key(p1)]);
    expect(ImportReportFormatSchema.safeParse(f).success).toBe(true);
    const { lead: _lead, ...noLead } = f.kinds[0]!;
    const bad = ImportReportFormatSchema.safeParse({ ...f, kinds: [noLead] });
    expect(bad.success).toBe(false);
    expect(JSON.stringify(bad.error!.issues)).toContain("say which label starts a record");
  });
});

describe("a sign printed beside a number column's span", () => {
  it("a - or + touching the span, then a space or the line's end (after it) or after a space or the line's start (before it)", () => {
    // the span (2, 12) stops before the refund's "-"
    expect(signedNumber("  241,998.00- QR PAY", 2, 12, [])).toBe("241,998.00-");
    expect(signedNumber("  241,998.00-", 2, 12, [])).toBe("241,998.00-");
    expect(signedNumber("  241,998.00+ X", 2, 12, [])).toBe("241,998.00");
    // a leading minus just before the span
    expect(signedNumber(" -241,998.00 X", 2, 12, [])).toBe("-241,998.00");
    expect(signedNumber("-.50 X", 1, 4, [])).toBe("-.50");
    expect(signedNumber("-1.234,50 X", 1, 9, [], ",")).toBe("-1.234,50");
    // a decimal comma read with its sign
    expect(readNumber(signedNumber("  1.234,50- X", 2, 10, [], ","), ",")).toBe("-1234.50");
  });

  it("a minus followed by text, or not touching the number, or another column's, or a value already signed: left alone", () => {
    expect(signedNumber("  100.00-ABC", 2, 8, [])).toBe("100.00");
    expect(signedNumber("  100.00 - X", 2, 8, [])).toBe("100.00");
    expect(signedNumber("  100.00   - X", 2, 10, [])).toBe("100.00");
    // the next column reads from that character: its value, not this one's sign
    expect(signedNumber("  100.00- X", 2, 8, [[8, null]])).toBe("100.00");
    expect(signedNumber("  100.00-- X", 2, 9, [])).toBe("100.00-");
    expect(signedNumber("x-100.00 X", 2, 8, [])).toBe("100.00");
    // a value that isn't a number gets no sign
    expect(signedNumber("  ABC- X", 2, 5, [])).toBe("ABC");
  });

  it("a date's - is never a sign: a date column isn't a number, a number beside a date takes none", () => {
    // a number span cut inside a date ("18" of 26-11-18): the "-" before it follows a digit, or is the date column's
    expect(signedNumber("26-11-18 5", 6, 8, [])).toBe("18");
    expect(signedNumber("26-11-18 5", 6, 8, [[0, 6]])).toBe("18");
    // a number, then a date right after it
    expect(signedNumber("  100.00-26-11-18", 2, 8, [])).toBe("100.00");
    const lines = ["AAAA0001     1,000.00 26-11-18", "AAAA0002       500.50-26-11-18"];
    const f = table({
      kinds: [{ id: "k1", title: "T", layout: "columns", pages: ["REPORT"], titles: [], lines: [{ shapes: lines.map((l) => [...shapeOf(l)]) }] }],
      columns: [{ name: "code", line: 0, start: 0, end: 8, type: "text" }, { name: "amount", line: 0, start: 9, end: 21, type: "number" },
        { name: "day", line: 0, start: 22, end: null, type: "date", date: "YY-MM-DD" }],
      totals: null,
    });
    const r = readReportLines(["REPORT", "--------", ...lines], f, { partial: true });
    expect(r.rows.map((x) => [x.row.amount, x.row.day])).toEqual([["1000.00", "2026-11-18"], ["500.50", "2026-11-18"]]);
  });

  it("a composite value reads as it did: its number and the rest, the sign past its span not taken", () => {
    const shapes = (ls: string[]) => [{ id: "k1", title: "T", layout: "columns" as const, pages: ["REPORT"], titles: [], lines: [{ shapes: ls.map((l) => [...shapeOf(l)]) }] }];
    const f = table({ kinds: shapes(["AAAA0001 1,185,000.00-360 (2)", "AAAA0002 1,234.00- CR"]), columns: [{ name: "code", line: 0, start: 0, end: 8, type: "text" }, { name: "amount", line: 0, start: 9, end: null, type: "number", split: { name: "amount_rest" } }], totals: null });
    const r = readReportLines(["REPORT", "--------", "AAAA0001 1,185,000.00-360 (2)", "AAAA0002 1,234.00- CR"], f, { partial: true });
    expect(r.rows.map((x) => [x.row.amount, x.row.amount_rest])).toEqual([["1185000.00", "360 (2)"], ["-1234.00", "CR"]]);
    const cut = table({ kinds: shapes(["AAAA0001 1,185,000.00- X"]), columns: [{ name: "code", line: 0, start: 0, end: 8, type: "text" }, { name: "amount", line: 0, start: 9, end: 21, type: "number", split: { name: "amount_rest" } }], totals: null });
    expect(readReportLines(["REPORT", "--------", "AAAA0001 1,185,000.00- X"], cut, { partial: true }).rows[0]!.row).toMatchObject({ amount: "1185000.00", amount_rest: "" });
  });

  /**
   * A merchant payment list's detail (made up): three amounts right-aligned with one character after each for its sign,
   * so a refund prints "241,998.00-"; the stored spans (from character occupancy) stop before that character.
   */
  const field = (v: string, w: number) => (v.endsWith("-") ? v.padStart(w + 1) : `${v.padStart(w)} `);
  const merch = (mid: string, day: string, tran: string, disc: string, nett: string, desc: string) => `${mid.padEnd(6)}${day}  ${field(tran, 13)}${field(disc, 13)}${field(nett, 13)} ${desc}`;
  const total = (label: string, tran: string, disc: string, nett: string) => `${label.padEnd(16)}${field(tran, 13)}${field(disc, 13)}${field(nett, 13)}`.trimEnd();
  const merchFormat = (totals: ImportReportFormat["totals"]): ImportReportFormat => table({
    kinds: [{ id: "k1", title: "MPL", layout: "columns", pages: ["REPORT"], titles: [], lines: [{ shapes: merchFile.filter((l) => l.includes("26-11-18")).map((l) => [...shapeOf(l)]) }] }],
    columns: [
      { name: "mid", line: 0, start: 0, end: 6, type: "text", fillDown: true }, { name: "day", line: 0, start: 6, end: 14, type: "date", date: "YY-MM-DD" },
      { name: "tran_amount", line: 0, start: 15, end: 29, type: "number" }, { name: "disc_amount", line: 0, start: 30, end: 43, type: "number" },
      { name: "nett_amount", line: 0, start: 44, end: 57, type: "number" }, { name: "desc", line: 0, start: 59, end: null, type: "text" },
    ],
    totals,
  });
  const merchFile = [
    "REPORT", "--------",
    merch("M001", "26-11-18", "289,585.00", "5,212.530000", "284,372.47", "COFFEE BEAN"),
    merch("", "26-11-18", "241,998.00-", ".000000", "241,998.00-", "QR PAY REFUND"),
    merch("", "26-11-18", "1,000.00", "18.000000", "982.00", "COFFEE BEAN"),
    "------------------------------",
    total("TOTAL", "48,587.00", "5,230.530000", "43,356.47"),
    merch("M002", "26-11-18", "500,000.00", "9,000.000000", "491,000.00", "AIGNER"),
    merch("", "26-11-18", "10.00-", ".000000", "10.00-", "QR PAY"),
    "------------------------------",
    total("TOTAL", "499,990.00", "9,000.000000", "490,990.00"),
    "", "FINAL TOTALS",
    total("TOTAL", "548,577.00", "14,230.530000", "534,346.47"),
  ];
  const figures = [{ name: "tran_amount", column: "tran_amount" }, { name: "disc_amount", column: "disc_amount" }, { name: "nett_amount", column: "nett_amount" }]
    .map((x, i) => ({ ...x, at: [i + 1], measure: "sum" as const, scale: 1 as const }));

  it("a refund printed with a trailing minus reads negative, and every merchant's total and the file's match", () => {
    const section = readReportLines(merchFile, merchFormat({ match: "TOTAL", scope: "section", figures }), { keep: 10 });
    expect(section.rows.map((x) => [x.row.mid, x.row.tran_amount, x.row.disc_amount, x.row.nett_amount, x.row.desc])).toEqual([
      ["M001", "289585.00", "5212.530000", "284372.47", "COFFEE BEAN"],
      ["M001", "-241998.00", "0.000000", "-241998.00", "QR PAY REFUND"],
      ["M001", "1000.00", "18.000000", "982.00", "COFFEE BEAN"],
      ["M002", "500000.00", "9000.000000", "491000.00", "AIGNER"],
      ["M002", "-10.00", "0.000000", "-10.00", "QR PAY"],
    ]);
    expect(section.outcome.totals).toMatchObject({ scope: "section", checked: 2, matched: 2, mismatch: null });
    expect(section.outcome.problems).toEqual([]);
    const file = readReportLines(merchFile, merchFormat({ match: blockLabel(merchFile.slice(-2)), scope: "file", figures }));
    expect(file.outcome.totals).toMatchObject({ match: "FINAL TOTALS", scope: "file", checked: 1, matched: 1, mismatch: null });
    expect(file.outcome.problems).toEqual([]);
  });
});
