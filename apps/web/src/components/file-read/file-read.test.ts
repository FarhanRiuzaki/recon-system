// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DetectDto, FileFormat } from "@starterkit/shared/contracts/sources";
import { FileRead } from "./file-read";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = ""; });
async function mount(props: Record<string, unknown>) {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(h(FileRead, { busy: false, error: null, canChange: true, onChange: () => {}, onPickFile: () => {}, ...props } as never)));
}
const FORMAT: FileFormat = { kind: "delimited", delimiter: "|", quote: '"', header: false, encoding: "utf-8", skip_bottom: 1 };
const result = (o: Partial<Extract<DetectDto, { supported: true }>> = {}): DetectDto => ({
  supported: true, sampleId: "s", fileName: "act20261125.txt", format: FORMAT, columns: ["col_01", "col_02"], confidence: "high", notes: [],
  rows: [{ line: 1, role: "detail", cells: ["A1", "B1"] }, { line: 2, role: "trailer", cells: ["T", "2"] }], ...o,
});
const text = () => document.body.textContent ?? "";

describe("FileRead", () => {
  it("a confident read folds into its summary, with the rows and their roles; Change opens the settings", async () => {
    await mount({ result: result(), format: FORMAT });
    expect(text()).toContain("act20261125.txt · Delimited · Pipe | · UTF-8 · No header · 1 row skipped at the end");
    expect([...document.querySelectorAll("td[data-role]")].map((x) => x.textContent)).toEqual(["Row", "Trailer"]);
    expect(document.querySelector('[role="radiogroup"][aria-label="File kind"]')).toBeNull();
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Change how the file is read"]')!.click());
    expect(document.querySelector('[role="radiogroup"][aria-label="File kind"]')).not.toBeNull();
  });

  it("a close call opens the settings with a notice; no rule at all says so", async () => {
    await mount({ result: result({ confidence: "low", notes: ["Check these settings: the file was hard to read."] }), format: FORMAT });
    expect(text()).toContain("Check these settings: the file was hard to read.");
    expect(document.querySelector('[role="radiogroup"][aria-label="File kind"]')).not.toBeNull();
    await act(async () => root!.render(h(FileRead, { busy: false, error: null, canChange: true, onChange: () => {}, onPickFile: () => {}, format: FORMAT,
      result: result({ confidence: "none", notes: ["This file can't be read automatically yet. Set how it is read below."] }) } as never)));
    expect(text()).toContain("This file can't be read automatically yet. Set how it is read below.");
  });

  it("a type it can't read says which and what to ask for", async () => {
    await mount({ result: { supported: false, fileName: "x.pdf", type: "PDF", reason: "PDF files aren't supported yet. Ask the sender for CSV, TXT or Excel." }, format: FORMAT });
    expect(text()).toContain("PDF files aren't supported yet. Ask the sender for CSV, TXT or Excel.");
  });

  it("someone who doesn't set how sources are read sees the summary without Change", async () => {
    await mount({ result: result(), format: FORMAT, canChange: false });
    expect(document.querySelector('button[aria-label="Change how the file is read"]')).toBeNull();
  });

  it("changing the kind hands the new format up", async () => {
    const onChange = vi.fn();
    await mount({ result: result({ confidence: "low" }), format: FORMAT, onChange });
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[aria-label="File kind"] [role="radio"]')].find((b) => b.textContent === "Excel")!.click());
    expect(onChange).toHaveBeenCalledWith({ kind: "excel", sheet: { kind: "first" }, header: false, skip_bottom: 1 }); // skips carry over
  });

  it("a fixed-length format cuts the sample as it now stands: rows, ruler and names count the same columns", async () => {
    const detected: FileFormat = { kind: "fixed_width", encoding: "utf-8", header: false, columns: [{ start: 1, length: 4 }, { start: 5, length: 4 }] };
    const now: FileFormat = { ...detected, columns: [{ start: 1, length: 2 }, { start: 3, length: 2 }, { start: 5, length: 4 }] };
    await mount({ result: result({ format: detected, rows: [{ line: 1, role: "detail", cells: ["AAAA", "  12"] }] }), format: now,
      names: { values: ["a", "b", "c"], note: "Names", idPrefix: "t" } });
    const cells = [...document.querySelectorAll("tbody tr td")].slice(2).map((x) => x.textContent);
    expect(cells).toEqual(["AA", "AA", "  12"]);
    expect(document.querySelectorAll('thead input[aria-label$=" name"]')).toHaveLength(3);
  });

  it("a delimited sample set to fixed length shows its line with the delimiters on the ruler", async () => {
    const fixed: FileFormat = { kind: "fixed_width", encoding: "utf-8", header: false, columns: [{ start: 1, length: 5 }] };
    await mount({ result: result({ confidence: "low" }), format: fixed });
    const ruler = [...document.querySelectorAll<HTMLButtonElement>('button[aria-label*="character"]')].map((b) => b.textContent).join("");
    expect(ruler).toBe("A1|B1");
  });

  it("a column's name in the header is as wide as the whole name, however long: never cut, never scrolled inside its input", async () => {
    const long = "transaction_reference_number_as_printed_by_the_biller_on_the_settlement";
    await mount({ result: result(), format: FORMAT, names: { values: ["a", long], note: "Names", idPrefix: "t" } });
    const inputs = [...document.querySelectorAll<HTMLInputElement>('thead input[aria-label$=" name"]')];
    expect(inputs.map((x) => x.style.width)).toEqual(["calc(8ch + 1rem)", `calc(${long.length + 1}ch + 1rem)`]);
    expect(long.length).toBeGreaterThan(48);
  });
});

