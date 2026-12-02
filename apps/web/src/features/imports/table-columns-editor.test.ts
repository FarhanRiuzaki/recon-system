// @vitest-environment happy-dom
import { act, createElement as h, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { ImportFeedSpec } from "@starterkit/shared/contracts/imports";
import { TooltipProvider } from "@starterkit/ui/ui/tooltip";
import { TableMappingEditor, type TableMappingEditorProps } from "./table-columns-editor";
import { draftOf, exprIn, FILE_CARD, type TableDraft, validateDraft, withCard } from "./table-model";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SPEC = {
  table: {
    name: "stg_kai_host",
    columns: [{ name: "ref_id", type: "varchar", required: true }, { name: "amount", type: "numeric", precision: 18, scale: 2, required: true }, { name: "remark", type: "varchar", required: false }],
    dedupe: [{ column: "ref_id", normalize: true }, { column: "amount", normalize: false }],
  },
  queries: [{ id: "q1", name: "Query 1", query: "SELECT 1", mapping: [{ column: "ref_id", expr: "row.TLBF15" }, { column: "amount", expr: "scale(row.TLBF04, -2)" }, { column: "remark", expr: "" }] }],
} as unknown as ImportFeedSpec;
const CARDS = [{ id: "q1", name: "Host codes" }, { id: "q2", name: "DWH codes" }];

let root: Root | null = null;
/** The draft as the editor last handed it back. */
const seen: { last: TableDraft } = { last: draftOf(SPEC) };
const tick = () => new Promise((r) => setTimeout(r, 5));

type HarnessProps = Partial<TableMappingEditorProps> & { start?: TableDraft; check?: boolean; onDraft?: (d: TableDraft) => void };
function Harness({ start, check, onDraft, ...p }: HarnessProps) {
  const [d, setD] = useState<TableDraft>(start ?? draftOf(SPEC));
  const onChange = (next: TableDraft) => { onDraft?.(next); setD(next); };
  return h(TooltipProvider, null, h(TableMappingEditor, { value: d, onChange, queryColumns: { q1: ["TLBF15", "TLBF04"], q2: ["TLBDS1", "TLBF04"] }, errors: check ? validateDraft(d, p.cards ?? undefined) : {}, ...p }));
}
const record = (d: TableDraft) => { seen.last = d; };
async function render(p: HarnessProps = {}) {
  const el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  await act(async () => root!.render(h(Harness, { onDraft: record, ...p })));
  return el;
}
// the editor moves focus a task after the change is on screen
const click = async (e: Element | null | undefined) => { await act(async () => { (e as HTMLElement).click(); await tick(); }); await act(tick); };
const button = (el: Element, name: RegExp) => [...el.querySelectorAll("button")].find((b) => name.test(b.textContent ?? "") || name.test(b.getAttribute("aria-label") ?? ""));

afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe("TableMappingEditor", () => {
  it("read-only reads every column back in its row, never as a control to type in or press", async () => {
    const el = await render({ readOnly: true });
    expect(el.querySelectorAll("input, select, textarea")).toHaveLength(0);
    expect([...el.querySelectorAll('[role="checkbox"]')].every((c) => c.getAttribute("aria-readonly") === "true")).toBe(true);
    expect([...el.querySelectorAll("button:not([role=checkbox])")].every((b) => b.getAttribute("aria-label")?.startsWith("About "))).toBe(true);
    expect(el.textContent).toContain("stg_kai_host");
    expect(el.textContent).toContain("numeric(18,2)");
    expect(el.textContent).toContain("From TLBF15");
    expect(el.querySelector('[aria-label="ref_id in the dedupe key"]')!.getAttribute("aria-checked")).toBe("true");
    expect(el.textContent).toContain("Dedupe key: ref_id (trimmed, any case), amount");
  });

  it("one row per column with every setting in place and named: no Edit, nothing to open", async () => {
    const el = await render();
    expect(button(el, /^Edit\b/)).toBeUndefined();
    expect(el.querySelector("[aria-expanded]:not([aria-label^='About'])")).toBeNull();
    const rows = [...el.querySelectorAll('table[aria-label="Columns and their sources"] tbody tr')];
    expect(rows.map((r) => r.getAttribute("data-row"))).toEqual(["c1", "c2", "c3"]);
    const named = (r: Element) => [...r.querySelectorAll("[aria-label]")].map((x) => x.getAttribute("aria-label"));
    expect(named(rows[0]!)).toEqual(expect.arrayContaining([
      "Name of column 1", "Type of ref_id", "Length of ref_id", "Source of ref_id", "Allowed values of ref_id", "ref_id is required", "ref_id in the dedupe key", "Compare ref_id trimmed, in any case", "Remove ref_id",
    ]));
    // a numeric takes digits and decimals; a column outside the dedupe key has no "trimmed" choice
    expect(named(rows[1]!)).toContain("Digits, decimals of amount");
    expect(named(rows[2]!)).not.toContain("Compare remark trimmed, in any case");
    // a type without a size has no size field
    const type = el.querySelector<HTMLSelectElement>("#tm-c3-type")!;
    await act(async () => { type.value = "date"; type.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(el.querySelector("#tm-c3-size")).toBeNull();
    // an expression shows its field in the row
    expect(el.querySelector<HTMLInputElement>("#tm-c2-expr")!.value).toBe("scale(row.TLBF04, -2)");
  });

  it("the dedupe key in its order: ticking adds a column at the end, its position shown in the row", async () => {
    const el = await render();
    await click(el.querySelector('[aria-label="remark in the dedupe key"]'));
    expect(seen.last.dedupe.map((k) => k.id)).toEqual(["c1", "c2", "c3"]);
    expect(el.querySelector('[data-row="c3"]')!.textContent).toContain("Position 3");
    await click(el.querySelector('[aria-label="Compare remark trimmed, in any case"]'));
    expect(seen.last.dedupe[2]).toEqual({ id: "c3", normalize: true });
    expect(el.textContent).toContain("Dedupe key: ref_id (trimmed, any case), amount, remark (trimmed, any case)");
  });

  it("a removed column leaves the dedupe key, and focus moves to the column now in its place", async () => {
    const el = await render();
    await click(button(el, /^Remove ref_id$/));
    expect(seen.last.rows.map((r) => r.name)).toEqual(["amount", "remark"]);
    expect(seen.last.dedupe).toEqual([{ id: "c2", normalize: false }]);
    expect(document.activeElement?.id).toBe("tm-c2-name");
    await click(button(el, /^Remove remark$/));
    expect(document.activeElement?.id).toBe("tm-c2-name");
  });

  it("renaming a column keeps it in the dedupe key", async () => {
    const el = await render();
    const input = el.querySelector<HTMLTextAreaElement>("#tm-c1-name")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "reference");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(seen.last.dedupe[0]).toEqual({ id: "c1", normalize: true });
    expect(el.textContent).toContain("Dedupe key: reference (trimmed, any case), amount");
  });

  it("Add column puts focus in the new column's name; a blocked save focuses the first problem, shown under its control", async () => {
    const el = await render({ check: true });
    await click(button(el, /^Add column$/));
    expect(document.activeElement?.id).toBe("tm-c4-name");
    expect(el.querySelector("#tm-c4-name")?.getAttribute("aria-invalid")).toBe("true");
    (document.activeElement as HTMLElement).blur();
    await act(async () => root!.render(h(Harness, { check: true, reveal: 1, onDraft: record })));
    await act(tick);
    expect(document.activeElement?.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement?.id).toBe("tm-c4-name");
    expect(el.querySelector("#tm-c4-name-error")?.textContent).toBeTruthy();
    expect(el.querySelector("#tm-c4-name")?.getAttribute("aria-describedby")).toBe("tm-c4-name-error");
  });

  it("a created or adopted table keeps its columns: only the source of a column changes, the rest read back with the reason", async () => {
    const el = await render({ fixed: true });
    expect(button(el, /^Remove/)).toBeUndefined();
    expect(button(el, /^Add column$/)).toBeUndefined();
    expect(el.querySelector("#tm-c2-name")).toBeNull();
    expect(el.querySelector("#tm-c2-type")).toBeNull();
    expect(el.querySelector("#tm-c2-allowed")).toBeNull();
    expect(el.querySelector('[data-row="c2"]')!.textContent).toContain("numeric(18,2)");
    expect(el.querySelector("#tm-c2-source")).toBeTruthy();
    expect(el.querySelector<HTMLInputElement>("#tm-name")?.readOnly).toBe(true);
    const key = el.querySelector("#tm-c1-key")!;
    expect(key.getAttribute("aria-readonly")).toBe("true");
    expect(document.getElementById(key.getAttribute("aria-describedby")!)?.textContent).toMatch(/^Fixed once the table is created or adopted: change it with Change dedupe key/);
    await click(key);
    expect(seen.last.dedupe).toEqual(draftOf(SPEC).dedupe);
  });

  it("one card: no card switch, the source field as it always was", async () => {
    const el = await render();
    expect(el.querySelector('[role="radiogroup"]')).toBeNull();
    expect(el.querySelector("#tm-c1-source")!.getAttribute("aria-label")).toBe("Source of ref_id");
    expect(el.querySelector("#tm-c1-source")!.getAttribute("aria-required")).toBe("true");
  });

  it("two cards: Sources from switches the card whose sources show and change; a card like the first says so", async () => {
    const start = withCard(draftOf(SPEC), "q1", "q2");
    const el = await render({ cards: CARDS, start });
    const radios = [...el.querySelectorAll<HTMLElement>('[role="radiogroup"][aria-label="Sources from"] [role="radio"]')];
    expect(radios.map((r) => r.textContent)).toEqual(["Host codes", "DWH codes"]);
    expect(el.textContent).not.toContain("has the same source as");
    await click(radios[1]);
    expect(el.textContent).toContain("DWH codes has the same source as Host codes for every column");
    expect(el.querySelector("#tm-c1-source")!.getAttribute("aria-label")).toBe("Source in DWH codes of ref_id");
    // its own tested columns feed the picker
    const select = el.querySelector<HTMLSelectElement>("#tm-c1-source")!;
    expect([...select.options].map((o) => o.value)).toContain("TLBDS1");
    await act(async () => { select.value = "TLBDS1"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(exprIn(seen.last.rows[0]!, "q2")).toBe("row.TLBDS1");
    expect(exprIn(seen.last.rows[0]!, "q1")).toBe("row.TLBF15");
    expect(el.textContent).toContain("Differs from Host codes");
    expect(el.textContent).not.toContain("has the same source as");
  });

  it("a blocked save shows the card a required column has no source in, and the error names it", async () => {
    const start = withCard(draftOf(SPEC), "q1", "q2");
    start.rows[0] = { ...start.rows[0]!, exprs: { q1: "row.TLBF15", q2: "" } };
    const el = await render({ cards: CARDS, start, check: true });
    await act(async () => root!.render(h(Harness, { cards: CARDS, start, check: true, reveal: 1, onDraft: record })));
    await act(tick);
    const on = el.querySelector('[role="radiogroup"] [aria-checked="true"]')!;
    expect(on.textContent).toBe("DWH codes");
    expect(el.textContent).toContain("A required column needs a source in every query card: pick one in DWH codes.");
  });

  it("a reader with two cards can switch cards and reads each card's sources as text", async () => {
    const start = withCard(draftOf(SPEC), "q1", "q2");
    start.rows[0] = { ...start.rows[0]!, exprs: { q1: "row.TLBF15", q2: "row.TLBDS1" } };
    const el = await render({ cards: CARDS, start, readOnly: true });
    expect(el.querySelectorAll("input, select")).toHaveLength(0);
    expect(el.textContent).toContain("From TLBF15");
    await click(el.querySelectorAll<HTMLElement>('[role="radio"]')[1]);
    expect(el.textContent).toContain("From TLBDS1");
  });

  it("a file feed's source offers the file's own values (file.*), one per option; a host feed's doesn't", async () => {
    const start = draftOf({ ...SPEC, queries: [{ id: FILE_CARD.id, name: FILE_CARD.name, query: "", mapping: [{ column: "ref_id", expr: "row.col_01" }] }] } as unknown as ImportFeedSpec);
    const el = await render({ start, kind: "file", cards: [FILE_CARD], queryColumns: { file: ["col_01", "col_02"] } });
    const select = el.querySelector<HTMLSelectElement>("#tm-c3-source")!;
    const group = [...select.querySelectorAll("optgroup")].find((g) => g.label === "The file itself")!;
    expect([...group.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["File date (file.date)", "File name (file.name)", "Zip member (file.member)", "Report date (file.reportDate)"]);
    const member = [...select.options].find((o) => o.textContent === "Zip member (file.member)")!;
    await act(async () => { select.value = member.value; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(exprIn(seen.last.rows[2]!, "file")).toBe("file.member");
    expect(select.value).toBe(member.value);

    act(() => root?.unmount());
    const host = await render();
    expect(host.querySelector("#tm-c3-source optgroup")).toBeNull();
    expect(host.querySelector("#tm-c3-source")!.textContent).not.toContain("file.");
  });

  it("a file feed's column named like a file value (file_date) without a source is offered it", async () => {
    const start = draftOf({ ...SPEC, queries: [{ id: FILE_CARD.id, name: FILE_CARD.name, query: "", mapping: [] }] } as unknown as ImportFeedSpec);
    const el = await render({ start, kind: "file", cards: [FILE_CARD], queryColumns: { file: ["col_01"] } });
    await click(button(el, /^Add column$/));
    const input = el.querySelector<HTMLTextAreaElement>("#tm-c4-name")!;
    expect(button(el, /^Use File date/)).toBeUndefined();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "file_date");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(el.querySelector("#tm-c4-source-note")!.textContent).toContain("Its name reads like a value of the file itself");
    await click(button(el, /^Use File date \(file\.date\)$/));
    expect(exprIn(seen.last.rows[3]!, "file")).toBe("file.date");
    expect(button(el, /^Use File date/)).toBeUndefined();
  });
});
