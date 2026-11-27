// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { CodeRulesEditor, rulesChip } from "./table-code-rules";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RULES = [
  { code: "4624", sourceType: "HOST", transactionType: "KAI", verified: true },
  { code: "8000", sourceType: "DWH", transactionType: "", verified: false },
];
let root: Root | null = null;
async function render(props: Parameters<typeof CodeRulesEditor>[0]) {
  const el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  await act(async () => root!.render(h(CodeRulesEditor, props)));
  return el;
}
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe("code rules", () => {
  it("the panel's chip says how many codes still fail their date", () => {
    expect(rulesChip([])).toBeNull();
    expect(rulesChip(RULES)).toEqual({ health: "degraded", label: "1 of 2 not verified" });
    expect(rulesChip([RULES[0]!])).toEqual({ health: "healthy", label: "All verified" });
  });

  it("editing: each control has a visible label, Verified included", async () => {
    const seen: unknown[] = [];
    const el = await render({ rules: RULES, onChange: (code, patch) => seen.push([code, patch]), onReadAgain: () => seen.push("again") });
    const labels = [...el.querySelectorAll("label")].map((l) => l.textContent);
    expect(labels.filter((l) => l === "Verified")).toHaveLength(2);
    expect(labels.filter((l) => l === "Source type")).toHaveLength(2);
    await act(async () => el.querySelector<HTMLElement>("#tm-rule-8000-verified")!.click());
    await act(async () => [...el.querySelectorAll("button")].find((b) => b.textContent === "Read codes from the query again")!.click());
    expect(seen).toEqual([["8000", { verified: true }], "again"]);
  });

  it("read-only: text and a status per code, no control", async () => {
    const el = await render({ rules: RULES, onChange: () => {}, readOnly: true, onReadAgain: () => {} });
    expect(el.querySelectorAll("input, button")).toHaveLength(0);
    expect(el.textContent).toContain("HOST · KAI");
    expect(el.textContent).toContain("DWH · Transaction type from the row's provider");
    expect(el.textContent).toContain("Not verified");
  });
});
