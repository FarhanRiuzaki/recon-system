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
  it("read-only reads every column back as text, never as a control", async () => {
    const el = await render({ readOnly: true });
    expect(el.querySelectorAll("input, select, button")).toHaveLength(0);
    expect(el.textContent).toContain("stg_kai_host");
    expect(el.textContent).toContain("numeric(18,2)");
    expect(el.textContent).toContain("Dedupe key 1, trimmed, any case");
    expect(el.textContent).toContain("Dedupe key: ref_id (trimmed, any case), amount");
  });

  it("an open column labels every control where it can be seen, the check boxes included", async () => {
    const el = await render();
    await click(button(el, /Edit\s*ref_id/));
    const labels = [...el.querySelectorAll("label")].map((l) => [l.textContent, l.getAttribute("for")]);
    for (const text of ["Name*", "Type", "Length (optional)", "Source*", "Allowed values (optional)", "Required", "In the dedupe key", "Trimmed, any case"]) {
      const at = labels.find(([t]) => t === text);
      expect(at, text).toBeTruthy();
      expect(el.querySelector(`#${CSS.escape(at![1]!)}`), text).toBeTruthy();
    }
  });

  it("a removed column leaves the dedupe key, and focus moves to the column now in its place", async () => {
    const el = await render();
    await click(button(el, /^Remove ref_id$/));
    expect(seen.last.rows.map((r) => r.name)).toEqual(["amount", "remark"]);
    expect(seen.last.dedupe).toEqual([{ id: "c2", normalize: false }]);
    expect(document.activeElement?.closest("li")?.getAttribute("data-row")).toBe("c2");
    await click(button(el, /^Remove remark$/));
    expect(document.activeElement?.closest("li")?.getAttribute("data-row")).toBe("c2");
  });

  it("renaming a column keeps it in the dedupe key", async () => {
    const el = await render();
    await click(button(el, /Edit\s*ref_id/));
    const input = el.querySelector<HTMLInputElement>("#tm-c1-name")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "reference");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(seen.last.dedupe[0]).toEqual({ id: "c1", normalize: true });
    expect(el.textContent).toContain("Dedupe key: reference (trimmed, any case), amount");
  });

  it("Add column opens the new column with focus in its name; a blocked save opens problems and focuses the first", async () => {
    const el = await render({ check: true });
    await click(button(el, /^Add column$/));
    expect(document.activeElement?.id).toBe("tm-c4-name");
    expect(el.querySelector("#tm-c4-name")?.getAttribute("aria-invalid")).toBe("true");
    (document.activeElement as HTMLElement).blur();
    await act(async () => root!.render(h(Harness, { check: true, reveal: 1, onDraft: record })));
    await act(tick);
    expect(document.activeElement?.getAttribute("aria-invalid")).toBe("true");
  });

  it("a created table keeps its columns: only the source of a column changes", async () => {
    const el = await render({ fixed: true });
    expect(button(el, /^Remove/)).toBeUndefined();
    expect(button(el, /^Add column$/)).toBeUndefined();
    await click(button(el, /Edit\s*amount/));
    expect(el.querySelector("#tm-c2-name")).toBeNull();
    expect(el.querySelector("#tm-c2-source")).toBeTruthy();
    expect(el.querySelector<HTMLInputElement>("#tm-name")?.readOnly).toBe(true);
  });

  it("one card: no card switch, the source field as it always was", async () => {
    const el = await render();
    expect(el.querySelector('[role="radiogroup"]')).toBeNull();
    await click(button(el, /Edit\s*ref_id/));
    expect(el.querySelector('label[for="tm-c1-source"]')!.textContent).toBe("Source*");
  });

  it("two cards: Sources from switches the card whose sources show and change; a card like the first says so", async () => {
    const start = withCard(draftOf(SPEC), "q1", "q2");
    const el = await render({ cards: CARDS, start });
    const radios = [...el.querySelectorAll<HTMLElement>('[role="radiogroup"][aria-label="Sources from"] [role="radio"]')];
    expect(radios.map((r) => r.textContent)).toEqual(["Host codes", "DWH codes"]);
    expect(el.textContent).not.toContain("has the same source as");
    await click(radios[1]);
    expect(el.textContent).toContain("DWH codes has the same source as Host codes for every column");
    await click(button(el, /Edit\s*ref_id/));
    expect(el.querySelector('label[for="tm-c1-source"]')!.textContent).toBe("Source in DWH codes*");
    // its own tested columns feed the picker
    const select = el.querySelector<HTMLSelectElement>("#tm-c1-source")!;
    expect([...select.options].map((o) => o.value)).toContain("TLBDS1");
    await act(async () => { select.value = "TLBDS1"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(exprIn(seen.last.rows[0]!, "q2")).toBe("row.TLBDS1");
    expect(exprIn(seen.last.rows[0]!, "q1")).toBe("row.TLBF15");
    expect(el.textContent).toContain("differs from Host codes");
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
    await click(button(el, /Edit\s*remark/));
    const select = el.querySelector<HTMLSelectElement>("#tm-c3-source")!;
    const group = [...select.querySelectorAll("optgroup")].find((g) => g.label === "The file itself")!;
    expect([...group.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["File date (file.date)", "File name (file.name)", "Zip member (file.member)", "Report date (file.reportDate)"]);
    const member = [...select.options].find((o) => o.textContent === "Zip member (file.member)")!;
    await act(async () => { select.value = member.value; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(exprIn(seen.last.rows[2]!, "file")).toBe("file.member");
    expect(select.value).toBe(member.value);
    expect(el.textContent).toContain("Source: Zip member file.member");
    act(() => root?.unmount());
    const host = await render();
    await click(button(host, /Edit\s*remark/));
    expect(host.querySelector("#tm-c3-source optgroup")).toBeNull();
    expect(host.querySelector("#tm-c3-source")!.textContent).not.toContain("file.");
  });

  it("a file feed's column named like a file value (file_date) without a source is offered it", async () => {
    const start = draftOf({ ...SPEC, queries: [{ id: FILE_CARD.id, name: FILE_CARD.name, query: "", mapping: [] }] } as unknown as ImportFeedSpec);
    const el = await render({ start, kind: "file", cards: [FILE_CARD], queryColumns: { file: ["col_01"] } });
    await click(button(el, /^Add column$/));
    const input = el.querySelector<HTMLInputElement>("#tm-c4-name")!;
    expect(button(el, /^Use File date/)).toBeUndefined();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "file_date");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(el.querySelector("#tm-c4-source-note")!.textContent).toContain("Its name reads like a value of the file itself");
    await click(button(el, /^Use File date \(file\.date\)$/));
    expect(exprIn(seen.last.rows[3]!, "file")).toBe("file.date");
    expect(button(el, /^Use File date/)).toBeUndefined();
  });
});
