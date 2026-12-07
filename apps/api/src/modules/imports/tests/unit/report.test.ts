// The Report format (spec 2026-12-01 §7, §8) on synthetic reports of each layout family: detect proposes the reading,
// the reader reads it, the totals and every-day checks judge it; and a large file streams in bounded memory.
import { describe, expect, it } from "bun:test";
import type { ImportReportFormat, ImportReportTotals } from "@starterkit/shared/contracts/import-report";
import { ImportReportFormat as FormatSchema } from "@starterkit/shared/contracts/import-report";
import { readReportLines, reportRowNames } from "@starterkit/shared/import-report";
import { detectReport, inferType, type ReportProposal } from "../../report-detect";
import { detectBounded } from "../../report-detect-run";
import { linesOf, readReport, reportProblemMessage, sampleOfBytes, sampleOfLines } from "../../report-file";
import { bigTwoLine, fakeCard, seeded, fillDownReport, JOURNAL_CR, JOURNAL_DB, journalReport, labelReport, multiKindReport, refundReport, streamOf, twoLineReport } from "./report-fixtures";

const whole = (lines: string[]) => ({ lines, tailFrom: null, complete: true });
const detected = (lines: string[]): ReportProposal & { format: ImportReportFormat } => {
  const p = detectReport(whole(lines), "utf-8");
  expect(p.format).not.toBeNull();
  // what detect proposes is a valid stored format
  expect(FormatSchema.safeParse(p.format).success).toBe(true);
  return p as ReportProposal & { format: ImportReportFormat };
};
/** The proposal's format loading kind `id` with its own columns and suggested totals (or `totals`). */
const loading = (p: ReportProposal & { format: ImportReportFormat }, id: string, totals?: ImportReportTotals | null): ImportReportFormat => {
  const k = p.kinds.find((x) => x.id === id)!;
  return { ...p.format, load: id, columns: k.columns, totals: totals === undefined ? k.totals : totals };
};
const names = (p: ReportProposal, id = "k1") => p.kinds.find((k) => k.id === id)!.columns.map((c) => `${c.line ? "L2:" : ""}${c.name}`);

describe("two lines per record (a debit EFT report)", () => {
  const fx = twoLineReport();
  const p = detected(fx.lines);

  it("finds the page header (ASA), one kind of two-line records, its columns, the issuer printed above the rows", () => {
    expect(p.format.asa).toBe(true);
    expect(p.format.page.start).not.toBeNull();
    expect(p.kinds).toHaveLength(1);
    expect(p.kinds[0]!.rows).toBe(fx.rows);
    expect(names(p)).toEqual(["no", "tanggal", "jam", "tx_cd", "no_kartu", "amount", "fee", "trace_no", "L2:ref_no", "L2:term_id", "L2:merchant"]);
    expect(p.kinds[0]!.cards).toEqual(["no_kartu"]);
    expect(p.context.map((c) => c.name)).toContain("issuer");
  });

  it("reads each record's two lines into one row, typed, with the context values carried down", () => {
    const r = readReportLines(fx.lines, loading(p, "k1"), { keep: 100 });
    expect(r.outcome.rows).toBe(fx.rows);
    expect(r.outcome.roles.unclassified).toBe(0);
    const first = r.rows[0]!.row;
    expect(first).toMatchObject({ no: "1", tanggal: "2026-10-03", tx_cd: "10", no_kartu: fakeCard(1), ref_no: "100300000001", issuer: "AA-BANK ALPHA", ctx_tanggal: "2026-10-04" });
    expect(first.amount).toMatch(/^\d+\.\d{2}$/);
    // the second section's rows carry its own issuer, across its page breaks
    expect(r.rows[9]!.row.issuer).toBe("AB-BANK BRAVO");
    expect(r.rows.reduce((s, x) => s + Math.round(Number(x.row.amount) * 100), 0)).toBe(fx.amount);
    expect(r.roles.filter((x) => x.role === "record" && x.slot === 1)).toHaveLength(fx.rows);
  });

  it("suggests the section totals (count and amount) and they match every section", () => {
    expect(p.kinds[0]!.totals).toEqual({ match: "TOTAL FREK. JUMLAH IDR", scope: "section", figures: [
      { name: "Rows", at: [1], measure: "count", scale: 1 }, { name: "amount", at: [2], measure: "sum", column: "amount", scale: 1 },
    ] });
    const r = readReportLines(fx.lines, loading(p, "k1"));
    expect(r.outcome.totals).toMatchObject({ checked: 4, matched: 4, mismatch: null });
    expect(r.outcome.problems).toEqual([]);
  });

  it("a section whose total doesn't match fails the file, naming the line and both sides", () => {
    const bad = twoLineReport({ badTotal: true });
    const o = readReportLines(bad.lines, loading(p, "k1")).outcome;
    expect(o.totals!.matched).toBe(3);
    expect(o.problems).toHaveLength(1);
    expect(o.problems[0]).toMatch(/^Total doesn't match \(the total on line [\d,]+\): the file says Rows 9, amount [\d,]+\.\d{2}; read Rows 9, amount [\d,]+\.\d{2}\. Nothing was loaded\.$/);
    expect(reportProblemMessage(o)).toBe(o.problems[0]!);
  });
});

describe("label : value blocks (a card scheme's report)", () => {
  const fx = labelReport();
  const p = detected(fx.lines);

  it("finds a labels layout led by PAN, the composite amount split, the report's dates as context", () => {
    expect(p.kinds[0]!.layout).toBe("labels");
    expect(p.format.kinds[0]!.lead).toBe("PAN");
    const tran = p.kinds[0]!.columns.find((c) => c.name === "tran")!;
    expect(tran).toMatchObject({ label: "TRAN", type: "number", split: { name: "tran_rest" } });
    expect(p.kinds[0]!.columns.find((c) => c.name === "tran_dte")).toMatchObject({ type: "date", date: "YYMMDD" });
    expect(p.context.find((c) => c.name === "rep_date")).toMatchObject({ from: "REP DATE", type: "date", date: "YYYY/MM/DD" });
    // the report's own date: proposed from REP DATE, read on the first page, information only
    expect(p.format.reportDate).toBe("rep_date");
    expect(readReportLines(fx.lines, loading(p, "k1")).outcome.reportDate).toBe("2026-10-03");
  });

  it("stitches a block a page break cuts: one row per block, every field", () => {
    const r = readReportLines(fx.lines, loading(p, "k1"), { keep: 100 });
    expect(r.outcome.rows).toBe(fx.rows);
    for (const { row } of r.rows) expect(row.pan && row.tran && row.merchnt && row.city).toBeTruthy();
    expect(r.rows[3]!.row).toMatchObject({ pan: fakeCard(4), tran_rest: "360 (2)", rep_date: "2026-10-03" });
  });

  it("suggests the HASH TOTALS line: count, and the amount ×100 (minor units)", () => {
    expect(p.kinds[0]!.totals).toEqual({ match: "*** HASH TOTALS *** COUNT", scope: "file", figures: [
      { name: "Rows", at: [1], measure: "count", scale: 1 }, { name: "tran", at: [2], measure: "sum", column: "tran", scale: 100 },
    ] });
    expect(readReportLines(fx.lines, loading(p, "k1")).outcome.totals).toMatchObject({ checked: 1, matched: 1 });
    // ×1 doesn't match: the file prints minor units
    const once = { ...p.kinds[0]!.totals!, figures: p.kinds[0]!.totals!.figures.map((f) => ({ ...f, scale: 1 as const })) };
    expect(readReportLines(fx.lines, loading(p, "k1", once)).outcome.problems[0]).toStartWith("Total doesn't match: the file says Rows 12, tran ");
  });
});

describe("several tables in one report (a host-to-host ATM report)", () => {
  const fx = multiKindReport();
  const p = detected(fx.lines);

  it("tells the tables apart by their page titles and loads one, counting the other's records", () => {
    expect(p.kinds.map((k) => [k.title, k.rows])).toEqual([["TERMINAL ACTIVITY REPORT", 20], ["CARDHOLDER ACTIVITY REPORT", 14]]);
    const r = readReportLines(fx.lines, loading(p, "k2"), { keep: 100 });
    expect(r.outcome.rows).toBe(fx.cardholder.rows);
    expect(r.outcome.kinds).toEqual({ k1: fx.terminal.rows, k2: fx.cardholder.rows });
    expect(r.rows.every((x) => x.row.rpt_no === "BMS1010")).toBe(true);
  });

  it("each table's own total: its count is approved + declined (two numbers added), its amount one", () => {
    for (const id of ["k1", "k2"]) {
      const t = p.kinds.find((k) => k.id === id)!.totals!;
      expect(t.figures[0]).toEqual({ name: "Rows", at: [1, 3], measure: "count", scale: 1 });
      expect(readReportLines(fx.lines, loading(p, id)).outcome.totals).toMatchObject({ checked: 1, matched: 1 });
    }
  });
});

describe("a column printed once per group (a merchant payment list)", () => {
  const fx = fillDownReport();
  const p = detected(fx.lines);

  it("fills the merchant id down, asks to confirm YY/MM/DD dates, matches each merchant's TOTAL", () => {
    const k = p.kinds[0]!;
    expect(k.columns.find((c) => c.name === "mid")).toMatchObject({ fillDown: true });
    expect(k.confirm.map((c) => [c.name, c.options])).toEqual([["settle_date", ["DD/MM/YY", "YY/MM/DD"]], ["tran_date", ["DD/MM/YY", "YY/MM/DD"]]]);
    const f = loading(p, "k1");
    // the user confirms YY/MM/DD
    f.columns = f.columns.map((c) => (c.type === "date" ? { ...c, date: "YY/MM/DD" as const } : c));
    const r = readReportLines(fx.lines, f, { keep: 100 });
    expect(r.rows.map((x) => x.row.mid)).toEqual(fx.mids);
    expect(r.rows[0]!.row.tran_date).toBe("2026-10-03");
    expect(r.outcome.totals).toMatchObject({ scope: "section", checked: 6, matched: 6 });
  });

  it("without fill-down the group's later rows are blank", () => {
    const f = loading(p, "k1");
    f.columns = f.columns.map((c) => ({ ...c, fillDown: false }));
    expect(readReportLines(fx.lines, f, { keep: 100 }).rows.filter((x) => !x.row.mid).length).toBe(fx.rows - 6);
  });
});

describe("refunds printed with a trailing minus (a merchant payment list)", () => {
  const fx = refundReport();
  const p = detected(fx.lines);
  const amounts = ["tran_amount", "disc_amount", "nett_amount"];

  it("the amounts' read spans take the sign after them, though too few rows print one to count as occupied", () => {
    const k = p.kinds[0]!;
    const cols = amounts.map((n) => k.columns.find((c) => c.name === n)!);
    expect(cols.map((c) => c.type)).toEqual(["number", "number", "number"]);
    // a refund's tran and nett span end on the sign's character, after the digits' right edge; disc prints no sign (.000000)
    expect(cols.map((c) => c.end)).toEqual([77, 93, 111]);
    // the YY-MM-DD dates beside them stay dates, their "-" never a sign
    expect(k.columns.find((c) => c.name === "tran_date")?.type).toBe("date");
    expect(k.totals).toMatchObject({ match: "TOTAL", scope: "section" });
  });

  it("reads each refund negative; every merchant's TOTAL and the FINAL TOTALS match", () => {
    const f = loading(p, "k1");
    const r = readReportLines(fx.lines, f, { keep: 1000 });
    expect(r.outcome.rows).toBe(fx.rows);
    expect(r.rows.filter((x) => x.row.tran_amount!.startsWith("-")).map((x) => x.row.tran_description)).toEqual(["QR PAY REFUND", "QR PAY REFUND"]);
    expect(r.outcome.totals).toMatchObject({ scope: "section", checked: 40, matched: 40, mismatch: null });
    expect(r.outcome.problems).toEqual([]);
    const sum = (n: string, unit: number) => r.rows.reduce((s, x) => s + Math.round(Number(x.row[n]) * unit), 0);
    expect([sum("tran_amount", 100), sum("disc_amount", 1e6), sum("nett_amount", 100)]).toEqual([fx.tran, fx.disc, fx.nett]);
    const figures = amounts.map((n, i) => ({ name: n, at: [i + 1], measure: "sum" as const, column: n, scale: 1 as const }));
    const file = readReportLines(fx.lines, loading(p, "k1", { match: "FINAL TOTALS", scope: "file", figures })).outcome;
    expect(file.totals).toMatchObject({ scope: "file", checked: 1, matched: 1, mismatch: null });
    expect(file.problems).toEqual([]);
  });

  it("a format saved before, its spans stopping short of the sign, reads the refunds the same", () => {
    const f = loading(p, "k1");
    f.columns = f.columns.map((c) => (c.name === "tran_amount" || c.name === "nett_amount" ? { ...c, end: c.end! - 1 } : c));
    const r = readReportLines(fx.lines, f, { keep: 1000 });
    expect(r.rows.filter((x) => x.row.nett_amount!.startsWith("-"))).toHaveLength(fx.refunds);
    expect(r.outcome.totals).toMatchObject({ checked: 40, matched: 40, mismatch: null });
  });
});

describe("pages whose headers differ but print the same column titles (owner, 7 Dec: SCM5420H_01 loaded half its rows)", () => {
  it("are one table: a product printed without its description doesn't make a second kind, and every record is read", () => {
    const fx = journalReport({ products: 4, bare: [1, 3] });
    const p = detected(fx.lines);
    expect(p.kinds.map((k) => [k.id, k.rows])).toEqual([["k1", fx.rows]]);
    expect(p.format.kinds[0]!.pages).toHaveLength(2);
    const r = readReportLines(fx.lines, loading(p, "k1"));
    expect([r.outcome.rows, r.outcome.roles.unclassified]).toEqual([fx.rows, 0]);
  });
});

describe("values printed above the rows, totals that count only some codes (a card journal)", () => {
  const fx = journalReport();
  const p = detected(fx.lines);
  const filtered = (codes: string[]) => ({ column: "tran_cde", values: codes });
  const totals: ImportReportTotals = { match: "TOT DB NBR TOT DB AMT TOT CR NBR TOT CR AMT", scope: "section", figures: [
    { name: "Debit rows", at: [1], measure: "count", scale: 1, where: filtered(JOURNAL_DB) },
    { name: "Debit amount", at: [2], measure: "sum", column: "tran_amt", scale: 1, where: filtered(JOURNAL_DB) },
    { name: "Credit rows", at: [3], measure: "count", scale: 1, where: filtered(JOURNAL_CR) },
    { name: "Credit amount", at: [4], measure: "sum", column: "tran_amt", scale: 1, where: filtered(JOURNAL_CR) },
  ] };

  it("carries the product code of each section onto its rows", () => {
    const r = readReportLines(fx.lines, loading(p, "k1", null), { keep: 100 });
    expect(r.outcome.rows).toBe(fx.rows);
    expect([...new Set(r.rows.map((x) => x.row.prodt_code))]).toEqual(fx.products);
    expect(r.rows[0]!.row).toMatchObject({ bank_code: "0426", tran_date: "2026-10-03", xp_cde: "R1" });
  });

  it("suggests nothing (no figure matches every row) and says to set a code filter", () => {
    expect(p.kinds[0]!.totals).toBeNull();
    expect(p.kinds[0]!.totalsNote).toContain("code filter");
  });

  it("matches every section with the DB and CR code filters, and not without them", () => {
    expect(readReportLines(fx.lines, loading(p, "k1", totals)).outcome.totals).toMatchObject({ checked: 3, matched: 3, mismatch: null });
    const unfiltered = { ...totals, figures: totals.figures.map(({ where: _w, ...f }) => f) };
    const o = readReportLines(fx.lines, loading(p, "k1", unfiltered)).outcome;
    expect(o.totals!.matched).toBe(0);
    expect(o.problems[0]).toStartWith("Total doesn't match (the total on line");
  });
});

describe("the every-day check (§7.3)", () => {
  const fx = twoLineReport();
  const p = detected(fx.lines);
  const f = loading(p, "k1");

  it("another report's layout: its page header isn't there", () => {
    const o = readReportLines(journalReport().lines, f).outcome;
    expect(o.problems).toContain("The report's page header isn't in the file: it no longer reads like the confirmed format.");
  });

  it("lines that fit no layout past the threshold fail the file, naming the first by its number only", () => {
    const lines = [...fx.lines];
    const after = lines.findIndex((l) => l.trimStart().startsWith("100300000002")) + 1;
    lines.splice(after, 0, ...Array.from({ length: 8 }, (_, i) => `ZZZ ${i} UNEXPECTED ${fakeCard(i)}`));
    const o = readReportLines(lines, f).outcome;
    expect(o.roles.unclassified).toBe(8);
    expect(o.problems.find((x) => x.includes("fit none"))).toBe(`8 lines fit none of the report's layouts (1 allowed), the first on line ${after + 1}: the file no longer reads like the confirmed format.`);
    expect(o.problems.join(" ")).not.toContain("999999");
  });

  it("a total line gone fails the file; rows after the last total too", () => {
    const noTotals = fx.lines.filter((l) => !/TOTAL|SALES/.test(l));
    expect(readReportLines(noTotals, f).outcome.problems).toEqual(['The total line "TOTAL FREK. JUMLAH IDR" isn\'t in the file: its totals can\'t be checked.']);
    const lastGone = fx.lines.slice(0, fx.lines.length - 3);
    expect(readReportLines(lastGone, f).outcome.problems).toEqual(['9 rows after the last total line "TOTAL FREK. JUMLAH IDR" have no total of their own: the file no longer reads like the confirmed format.']);
  });

  it("the file as confirmed passes", () => {
    expect(readReportLines(fx.lines, f).outcome.problems).toEqual([]);
  });
});

describe("values detect types", () => {
  it("a short code isn't a date; a card number is text; an amount column of integers is a number", () => {
    expect(inferType(["0210", "0230"], "TYPE", null)).toEqual({ type: "text" });
    expect(inferType([fakeCard(1), fakeCard(2)], "PAN", null)).toEqual({ type: "text", card: true });
    expect(inferType(["100,000", "250,000"], "TRANSACTION AMOUNT", null)).toEqual({ type: "number", decimal: "." });
    expect(inferType(["03/10/26"], "TANGGAL", Date.parse("2026-10-04T00:00:00Z"))).toEqual({ type: "date", date: "DD/MM/YY" });
  });
});

describe("samples and streaming", () => {
  it("a sample of a big file: its head and tail, the tail's place marked", async () => {
    const s = await sampleOfLines(linesOf(streamOf(() => bigTwoLine(20_000, 40)), "utf-8"));
    expect(s.complete).toBe(false);
    expect(s.lines).toHaveLength(6000);
    expect(s.tailFrom).toBe(5000);
    expect(s.lineCount).toBe(500 * 88);
    const small = await sampleOfLines(linesOf(streamOf(() => twoLineReport().lines.values() as Generator<string>), "utf-8"));
    expect(small).toMatchObject({ complete: true, tailFrom: null });
  });

  it("a sample from a head and a tail cut mid-line drops the cut lines", async () => {
    const text = new TextEncoder().encode(twoLineReport().text);
    const s = await sampleOfBytes(text.subarray(0, 500), text.subarray(text.length - 300), false, "utf-8");
    expect(s.lines.every((l) => twoLineReport().lines.includes(l))).toBe(true);
    expect(s.tailFrom).toBeGreaterThan(0);
  });

  it("streams a large report (40 MB, 440,000 lines) in bounded memory, every row counted", async () => {
    const p = detected([...bigTwoLine(120, 40)]);
    const f = { ...loading(p, "k1", null) };
    const records = 220_000;
    Bun.gc(true);
    const before = process.memoryUsage().heapUsed;
    let peak = before;
    const probe = setInterval(() => { peak = Math.max(peak, process.memoryUsage().heapUsed); }, 50);
    const r = await readReport(streamOf(() => bigTwoLine(records, 40)), f, { cap: 0 });
    clearInterval(probe);
    expect(r.outcome.rows).toBe(records);
    expect(r.rows).toHaveLength(0);
    expect(r.outcome.roles.unclassified).toBe(0);
    // what is held is the line and record in progress, not the file: well under the file's size
    expect(peak - before).toBeLessThan(64 * 1024 * 1024);
  }, 120_000);

  it("the row's names are the format's (columns, split parts, context)", () => {
    const p = detected(labelReport().lines);
    const f = loading(p, "k1");
    const r = readReportLines(labelReport().lines, f, { keep: 1 });
    expect(Object.keys(r.rows[0]!.row)).toEqual(reportRowNames(f));
  });
});

describe("detect's bounds (it runs off the event loop, with a deadline)", () => {
  /** Lines of digits at random places: every line a shape of its own, page headers between them. */
  function pathological(n: number): string[] {
    const rnd = seeded(13);
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      if (i % 50 === 0) out.push("ODD REPORT", "REPORT ID  X1   DATE  01/12/2026");
      // its indent too: hundreds of line shapes for the clustering
      let l = " ".repeat(Math.floor(rnd() * 600));
      const cells = 3 + Math.floor(rnd() * 25);
      for (let c = 0; c < cells; c++) l += " ".repeat(1 + Math.floor(rnd() * 6)) + String(Math.floor(rnd() * 1e6));
      out.push(l);
    }
    return out;
  }

  it("a pathological sample (10,000 lines, each its own shape) is detected within its budget", () => {
    const t = performance.now();
    const p = detectReport({ lines: pathological(10_000), tailFrom: null, complete: true }, "utf-8");
    expect(performance.now() - t).toBeLessThan(5_000);
    expect(p.notes.join(" ")).toContain("too many shapes");
  });

  it("in its thread it answers as detect does; past its deadline the thread is ended and the detect is a 400", async () => {
    const lines = twoLineReport().lines;
    const sample = { lines, tailFrom: null, complete: true };
    expect(await detectBounded(sample, "utf-8")).toEqual(detectReport(sample, "utf-8"));
    let ticks = 0;
    const tick = setInterval(() => { ticks++; }, 5);
    const e = await detectBounded({ lines: pathological(10_000), tailFrom: null, complete: true }, "utf-8", 300).catch((x: unknown) => x);
    clearInterval(tick);
    expect((e as { code?: string }).code).toBe("bad_request");
    // the event loop kept turning while the thread worked
    expect(ticks).toBeGreaterThan(10);
  });
});

describe("a report printing decimal commas", () => {
  const comma = (l: string) => l.replace(/(\d),(\d{3})/g, "$1§$2").replace(/(\d),(\d{3})/g, "$1§$2").replace(/(\d)\.(\d{2})\b/g, "$1,$2").replaceAll("§", ".");
  it("detect finds the mark; values and totals read with it", () => {
    const fx = twoLineReport();
    const lines = fx.lines.map(comma);
    const p = detected(lines);
    expect(p.format.decimal).toBe(",");
    const r = readReportLines(lines, loading(p, "k1"), { keep: 1 });
    expect(r.rows[0]!.row.amount).toMatch(/^\d+\.\d{2}$/);
    expect(r.outcome.totals).toMatchObject({ checked: 4, matched: 4 });
  });
});

describe("a labels report with no ruler between its blocks", () => {
  it("detect still names the label a record starts with", () => {
    const lines = labelReport().lines.filter((l) => !/^-{20,}$/.test(l));
    const p = detected(lines);
    expect(p.format.kinds[0]).toMatchObject({ layout: "labels", lead: "PAN" });
    expect(readReportLines(lines, loading(p, "k1")).outcome.rows).toBe(12);
  });
});
