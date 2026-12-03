// @vitest-environment happy-dom
// The print report's reading on screen (report-read.tsx) as the New feed wizard and the File tab use it: the Columns,
// Rows read and Totals check cards after "Read a sample", a second sample, and the step hidden and shown again (Back).
import { Activity, act, createElement as h, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImportReportDetectDto, ImportReportFormat } from "@starterkit/shared/contracts/import-report";
import type { ImportFileRead } from "@starterkit/shared/contracts/imports";
import { shapeOf } from "@starterkit/shared/import-report";
import { TooltipProvider } from "@starterkit/ui/ui/tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let detect: () => ImportReportDetectDto;
vi.mock("@/lib/client/api", () => ({
  api: async () => detect(),
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));
const { ReportRead } = await import("./report-read");
const { isReport } = await import("./report-model");

/** Two sections of two codes and an amount, each with its TOTAL line. */
const LINES = ["REPORT", "--------", "AAAA0001    1,000.00", "AAAA0002      500.50", "TOTAL 2 1,500.50", "AAAA0003       10.00", "TOTAL 1 10.00"];
const FORMAT: ImportReportFormat = {
  kind: "report", encoding: "utf-8", asa: false, page: { start: null, header: [["SEP"]] }, skip: [], contextLines: [], headerFree: [],
  kinds: [{ id: "k1", title: "Payments", layout: "columns", pages: ["REPORT"], titles: [], lines: [{ shapes: [[...shapeOf(LINES[2]!)]] }] }],
  load: "k1", columns: [{ name: "code", line: 0, start: 0, end: 8, type: "text" }, { name: "amount", line: 0, start: 9, end: null, type: "number" }],
  context: [], totals: { match: "TOTAL", scope: "section", figures: [{ name: "Rows", at: [1], measure: "count", scale: 1 }, { name: "Amount", at: [2], measure: "sum", column: "amount", scale: 1 }] },
  unclassified: 5,
};
const dto = (lines = LINES, format: ImportReportFormat = FORMAT): ImportReportDetectDto => ({
  file: { name: "R.TXT", size: 100, path: "/R.TXT", from: "server" }, sample: { lines, tailFrom: null, tailLine: null, complete: true }, format,
  kinds: [{ id: "k1", title: "Payments", layout: "columns", rows: 3, columns: format.columns, totals: format.totals, totalsNote: "", confirm: [], cards: [] }], context: [], notes: [],
});

let root: Root | null = null;
let reads: (ImportFileRead | null)[] = [];
let submits = 0;
let showStep: (shown: boolean) => void = () => {};
const errors = vi.spyOn(console, "error");

/** The wizard's step as it holds the reading: in a form (Enter submits it), hidden by Back and shown again by Next/Edit. */
function Harness() {
  const [read, setRead] = useState<ImportFileRead | null>(null);
  const [shown, setShown] = useState(true);
  useEffect(() => { showStep = setShown; }, []);
  return h(TooltipProvider, null, h("form", { onSubmit: (e: Event) => { e.preventDefault(); submits++; } },
    h(Activity, {
      mode: shown ? "visible" : "hidden",
      children: h(ReportRead, {
        read, onRead: (r: ImportFileRead) => { reads.push(r); setRead(r); }, location: { path: "/R.TXT" }, connection: { engine: "sftp" } as never,
        idPrefix: "t", canChange: true, date: "2026-11-30", onDate: () => {},
      }),
    })));
}

const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const byText = (sel: string, text: string) => [...document.querySelectorAll<HTMLElement>(sel)].find((x) => x.textContent?.trim() === text);
const last = () => { const r = reads.at(-1); if (!isReport(r)) throw new Error("no report reading"); return r.format; };
const nameInput = (i: number) => document.querySelector<HTMLInputElement>(`input[aria-label="Column ${i + 1} name"]`)!;
/** Types into a controlled input as React sees it. */
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}
async function pick(el: HTMLSelectElement, value: string) {
  await act(async () => { el.value = value; el.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
}
async function readSample() {
  await act(async () => byText("button", "Read a sample")!.click());
  await settle();
}
const rowCells = () => [...document.querySelectorAll('table[aria-label="Rows read from the sample"] tbody tr')].map((tr) => [...tr.querySelectorAll("td")].slice(1).map((td) => td.textContent));

beforeEach(async () => {
  detect = () => dto();
  reads = [];
  submits = 0;
  errors.mockClear();
  document.body.innerHTML = `<div id="root"></div>`;
  root = createRoot(document.getElementById("root")!);
  await act(async () => root!.render(h(Harness)));
  await settle();
});
afterEach(async () => { await act(async () => root?.unmount()); root = null; });

describe("Read the report: the columns after a sample", () => {
  it("renames in the header of Rows read; a name typed through another column's keeps two columns and never warns", async () => {
    await readSample();
    expect(document.body.textContent).toContain("Rows read");
    expect(rowCells()[0]).toEqual(["AAAA0001", "1000.00"]);
    await type(nameInput(0), "amount");
    // two columns named amount for a moment: still two columns of cells (no duplicate React keys), the problem named
    expect(rowCells()[0]).toHaveLength(2);
    expect(nameInput(0).getAttribute("aria-invalid")).toBe("true");
    expect(document.body.textContent).toContain("Two columns are named amount: give each its own name.");
    await type(nameInput(0), "kode");
    expect(rowCells()[0]).toEqual(["AAAA0001", "1000.00"]);
    expect(last().columns.map((c) => c.name)).toEqual(["kode", "amount"]);
    expect(last().totals!.figures[1]!.column).toBe("amount"); // the Amount figure never moved onto the renamed column
    expect(errors.mock.calls.map((c) => String(c[0]))).not.toContainEqual(expect.stringContaining("same key"));
  });

  it("a long name widens its header input instead of scrolling inside it", async () => {
    await readSample();
    await type(nameInput(1), "transaction_amount_in_rupiah");
    expect(nameInput(1).style.width).toBe("calc(29ch + 1rem)");
  });

  it("a kind without rows in the sample still shows the names to rename", async () => {
    detect = () => dto(["REPORT", "--------", "TOTAL 0 0.00"]);
    await readSample();
    expect(nameInput(0).value).toBe("code");
    expect(document.body.textContent).toContain("No row of this kind in the sample.");
  });

  it("Enter in Split at character splits the column there and doesn't submit the step", async () => {
    await readSample();
    const at = document.querySelector<HTMLInputElement>("#t-col-0-at")!;
    await type(at, "5");
    await act(async () => { at.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    await settle();
    expect(submits).toBe(0);
    expect(last().columns.map((c) => c.name)).toEqual(["code", "code_2", "amount"]);
  });

  it("another sample that reads alike keeps every change; one that doesn't is replaced by its proposal, and says so", async () => {
    await readSample();
    await type(nameInput(0), "kode");
    detect = () => dto(["REPORT", "--------", "BBBB0009      700.00", "TOTAL 1 700.00"]);
    await readSample();
    expect(last().columns.map((c) => c.name)).toEqual(["kode", "amount"]);
    expect(document.body.textContent).toContain("This sample reads like the reading below, so your changes to it are kept.");
    // the proposal on request
    await act(async () => byText("button", "Use this sample's proposal instead")!.click());
    await settle();
    expect(last().columns.map((c) => c.name)).toEqual(["code", "amount"]);
    // another report: detect finds another record kind
    await type(nameInput(0), "kode");
    detect = () => dto(LINES, { ...FORMAT, kinds: [{ ...FORMAT.kinds[0]!, title: "Refunds" }] });
    await readSample();
    expect(last().columns.map((c) => c.name)).toEqual(["code", "amount"]);
    expect(last().kinds[0]!.title).toBe("Refunds");
    expect(document.body.textContent).toContain("This sample doesn't read like the reading before, so its own proposal replaces it.");
  });

  it("hidden by Back and shown again, the sample, the columns and their names are as they were left", async () => {
    await readSample();
    await type(nameInput(0), "kode");
    await act(async () => showStep(false));
    await act(async () => showStep(true));
    await settle();
    expect(nameInput(0).value).toBe("kode");
    expect(rowCells()[0]).toEqual(["AAAA0001", "1000.00"]);
    expect(document.body.textContent).toContain("Each row is a column of the record's line");
  });
});

describe("Read the report: the Columns card, one row per column with its settings in place", () => {
  const rows = () => [...document.querySelectorAll('table[aria-label="Columns"] tbody tr')];
  const colName = (i: number) => document.querySelector<HTMLTextAreaElement>(`#t-col-${i}-name`)!;
  const labelled = (row: Element) => [...row.querySelectorAll("[aria-label]")].map((x) => x.getAttribute("aria-label"));
  /** A row's printed text as screen readers get it. */
  const sr = (row: Element) => row.querySelector("td")!.querySelector<HTMLElement>(".sr-only")?.textContent ?? null;
  /** A row's printed text as drawn: the character before its box, each box's characters, the character after. */
  const printed = (row: Element) => {
    const drawn = row.querySelector<HTMLElement>('td [aria-hidden="true"].font-mono')!;
    const kids = [...drawn.children] as HTMLElement[];
    const boxes = kids.filter((k) => k.classList.contains("border"));
    const at = (k: HTMLElement | undefined) => (k && !k.classList.contains("border") ? k.textContent : null);
    return { before: at(kids[0]), boxes: boxes.map((b) => b.textContent), after: at(kids.at(-1)) };
  };

  it("lists every column top to bottom with its settings shown: no Edit, nothing to open, only what applies to its type", async () => {
    await readSample();
    expect(document.querySelector('table[aria-label="Columns"] [aria-expanded]:not([aria-label^="About"])')).toBeNull();
    expect([...document.body.querySelectorAll("button")].some((b) => /^Edit\b/.test(b.textContent?.trim() ?? ""))).toBe(false);
    expect(rows().map((r) => r.querySelector("textarea")!.value)).toEqual(["code", "amount"]);
    expect(rows()[0]!.textContent).toContain("Characters 1 to 8: AAAA0001");
    expect(rows()[1]!.textContent).toContain("Characters 10 to the end: 1000.00");
    // text: read as, fill down, split, merge, remove; no format or rest. A number adds its decimal mark and its rest
    expect(labelled(rows()[0]!)).toEqual(expect.arrayContaining(["Name of column 1", "How code is read", "Fill down code", "Split code at character", "Remove column code"]));
    expect(labelled(rows()[0]!)).not.toContain("Decimal mark of code");
    expect(labelled(rows()[1]!)).toEqual(expect.arrayContaining(["How amount is read", "Decimal mark of amount", "Keep the rest of amount apart", "Name of the rest of amount"]));
    // a date asks how it is written
    await pick(document.querySelector<HTMLSelectElement>("#t-col-0-type")!, "date");
    expect(last().columns[0]).toMatchObject({ type: "date", date: "DD/MM/YYYY" });
    expect(labelled(rows()[0]!)).toContain("Dates of code written as");
    expect(labelled(rows()[0]!)).not.toContain("Decimal mark of code");
  });

  it("a name typed in its row is the name Rows read shows, whole: a name never cut, Enter never submits the step", async () => {
    await readSample();
    const long = "transaction_amount_in_rupiah_as_printed_on_the_report";
    await type(colName(1), long);
    expect(last().columns.map((c) => c.name)).toEqual(["code", long]);
    expect(nameInput(1).value).toBe(long);
    expect(colName(1).value).toBe(long);
    expect(colName(1).tagName).toBe("TEXTAREA"); // wraps onto more lines, never wider and never cut
    await act(async () => { colName(1).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    expect(submits).toBe(0);
    // renamed in Rows read's header: the row follows
    await type(nameInput(0), "kode");
    expect(colName(0).value).toBe("kode");
  });

  it("each row shows its characters as printed, boxed, with the one either side: a digit left just outside shows; no ruler", async () => {
    await readSample();
    expect(document.querySelector('button[aria-label^="Column "]')).toBeNull(); // no band to press: the rows are the one place
    expect(sr(rows()[0]!)).toBe("Printed in the sample: \u201cAAAA0001\u201d, before a space.");
    expect(sr(rows()[1]!)).toBe("Printed in the sample: \u201c   1,000.00\u201d, after a space.");
    expect(printed(rows()[0]!)).toEqual({ before: null, boxes: ["AAAA0001"], after: " " });
    // a column cut one character short: the digit it leaves out shows right after its box
    detect = () => dto(LINES, { ...FORMAT, columns: [FORMAT.columns[0]!, { ...FORMAT.columns[1]!, end: 19 }] });
    await readSample();
    await act(async () => byText("button", "Use this sample's proposal instead")?.click());
    await settle();
    expect(rows()[1]!.textContent).toContain("Characters 10 to 19");
    expect(printed(rows()[1]!)).toEqual({ before: " ", boxes: ["   1,000.0"], after: "0" });
    expect(sr(rows()[1]!)).toBe("Printed in the sample: \u201c   1,000.0\u201d, after a space, before \u201c0\u201d.");
  });

  it("a character pressed in a row's printed text picks where to split: two boxes, the Split at field filled; Split makes the column", async () => {
    await readSample();
    // its first character can't start a new column
    expect(rows()[0]!.querySelector('button[title="Split here: a new column from character 1"]')).toBeNull();
    await act(async () => rows()[0]!.querySelector<HTMLButtonElement>('button[title="Split here: a new column from character 5"]')!.click());
    await settle();
    const at = document.querySelector<HTMLInputElement>("#t-col-0-at")!;
    expect(at.value).toBe("5");
    expect(document.activeElement).toBe(at);
    expect(printed(rows()[0]!).boxes).toEqual(["AAAA", "0001"]);
    expect(last().columns).toHaveLength(2); // nothing split until Split
    // a typed position shows the same way, and one outside the column shows no cut
    await type(at, "3");
    expect(printed(rows()[0]!).boxes).toEqual(["AA", "AA0001"]);
    await type(at, "12");
    expect(printed(rows()[0]!).boxes).toEqual(["AAAA0001"]);
    await type(at, "5");
    await act(async () => [...rows()[0]!.querySelectorAll("button")].find((b) => b.textContent === "Split code")!.click());
    await settle();
    expect(last().columns.map((c) => [c.name, c.start, c.end])).toEqual([["code", 0, 4], ["code_2", 4, 8], ["amount", 9, null]]);
    expect(printed(rows()[1]!)).toEqual({ before: "A", boxes: ["0001"], after: " " });
  });

  it("a number keeping its rest apart names the rest in its row", async () => {
    await readSample();
    const rest = () => document.querySelector<HTMLTextAreaElement>("#t-col-1-rest")!;
    expect(rest().disabled).toBe(true);
    await act(async () => document.querySelector<HTMLButtonElement>("#t-col-1-split")!.click());
    await settle();
    expect(rest().disabled).toBe(false);
    expect(rest().value).toBe("amount_rest");
    await type(rest(), "suffix");
    expect(last().columns[1]!.split).toEqual({ name: "suffix" });
  });

  it("removing a column moves focus to the name of the column now in its place, or the one before when it was the last", async () => {
    await readSample();
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Remove column code"]')!.click());
    await settle();
    expect(last().columns.map((c) => c.name)).toEqual(["amount"]);
    expect(document.activeElement).toBe(colName(0));
    expect(colName(0).value).toBe("amount");
  });

  it("merging keeps focus on the row's Merge, now blocked as the last on its line; the split typed in a row stays that row's", async () => {
    await readSample();
    await type(document.querySelector<HTMLInputElement>("#t-col-1-at")!, "15");
    await act(async () => document.querySelector<HTMLButtonElement>("#t-col-0-merge")!.click());
    await settle();
    expect(last().columns).toHaveLength(1);
    expect(last().columns[0]).toMatchObject({ name: "code", start: 0, end: null });
    expect(document.activeElement).toBe(document.querySelector("#t-col-0-merge"));
    expect(document.querySelector("#t-col-0-merge")!.getAttribute("aria-disabled")).toBe("true");
    expect(document.querySelector<HTMLInputElement>("#t-col-0-at")!.value).toBe("");
  });
});

describe("Read the report: the totals check", () => {
  it("no scope to choose: a line printed in each section says so, and the scope saved follows the line", async () => {
    // detect stored "file" by mistake: the sample prints TOTAL twice, so the reading saves "section"
    detect = () => dto(LINES, { ...FORMAT, totals: { ...FORMAT.totals!, scope: "file" } });
    await readSample();
    expect(document.querySelector('[role="radiogroup"][aria-label="It totals"]')).toBeNull();
    expect(document.querySelector("#t-totals-line-note")?.textContent).toBe("Totals each section above it (2 in the sample).");
    // any change to the totals saves the derived scope
    await type(document.querySelector<HTMLInputElement>("#t-totals-0-name")!, "Count");
    expect(last().totals).toMatchObject({ scope: "section", figures: [{ name: "Count" }, { name: "Amount" }] });
  });

  it("a code filter: the codes kept as typed, handed up at once, and a removed figure's codes never shown for the next", async () => {
    await readSample();
    await pick(document.querySelector<HTMLSelectElement>("#t-totals-0-where")!, "code");
    const codes = () => document.querySelector<HTMLInputElement>("#t-totals-0-codes")!;
    expect(codes()).not.toBeNull();
    expect(document.querySelector("#t-totals-0-codes-note")?.textContent).toMatch(/^Separated by commas or spaces/);
    await type(codes(), "AAAA0002, ");
    expect(codes().value).toBe("AAAA0002, ");
    expect(last().totals!.figures[0]!.where).toEqual({ column: "code", values: ["AAAA0002"] });
    // the second figure gets its own filter, then the first figure goes: the field shows the second's codes
    await pick(document.querySelector<HTMLSelectElement>("#t-totals-1-where")!, "code");
    await type(document.querySelector<HTMLInputElement>("#t-totals-1-codes")!, "AAAA0001");
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Remove figure Rows"]')!.click());
    await settle();
    expect(codes().value).toBe("AAAA0001");
    // switching the filter's column keeps the codes
    await pick(document.querySelector<HTMLSelectElement>("#t-totals-0-where")!, "amount");
    expect(codes().value).toBe("AAAA0001");
  });
});
