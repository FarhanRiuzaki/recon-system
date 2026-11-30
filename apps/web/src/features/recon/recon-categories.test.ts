import { validateAll } from "@starterkit/ui/lib/validate";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ReconRowDto } from "@starterkit/shared/contracts/recon";
import { categoryColumns } from "./categories-page";
import { categoryInput } from "./category-dialog";
import { CATEGORY_NOTE, categoryPanelState } from "./category-panel";
import { categoryNote, NEW_RECON_SCHEMA } from "./new-recon";
import { reconColumns } from "./recon-columns";
import { BY_CATEGORY, setCategoryScope } from "./recons-page";
import { setCategoryResult } from "./set-category-dialog";
import { MAKER_REASON } from "./use-recons";

describe("the new recon wizard's Category (DEC-067: required for a new recon)", () => {
  const values = { name: "KAI", code: "kai", category: "", a: "s1", b: "s2" };
  it("is required, with the field's own message, in the wizard's validation", () => {
    expect(validateAll(values, NEW_RECON_SCHEMA).category).toBe("Pick a recon category.");
    expect(validateAll({ ...values, category: "c1" }, NEW_RECON_SCHEMA).category).toBeUndefined();
  });
  it("its note says what it is for; with an empty catalog, who creates the first one", () => {
    expect(categoryNote(3, false)).toMatch(/without approval/);
    expect(categoryNote(undefined, false)).toBe(categoryNote(3, false)); // still loading: the usual note
    expect(categoryNote(0, true)).toBe("No recon category exists yet. Create the first one here.");
    expect(categoryNote(0, false)).toMatch(/^No recon category exists yet\. Ask a Superadmin/);
  });
});

describe("Create / edit recon category", () => {
  it("trims the name and description and says what to fix", () => {
    expect(categoryInput("  Biller ", " Bill payment recons ")).toEqual({ name: "Biller", description: "Bill payment recons" });
    expect(() => categoryInput("   ", "")).toThrow("Enter a name for the recon category.");
    expect(() => categoryInput("x".repeat(61), "")).toThrow(/at most 60/);
    expect(() => categoryInput("Biller", "x".repeat(301))).toThrow(/at most 300/);
  });
});

describe("a recon's Category on its Configuration", () => {
  it("says the change applies at once, without a version or approval", () => {
    expect(CATEGORY_NOTE).toMatch(/applies at once: no new version, no approval/);
  });
  it("a config maker changes it; anyone else reads it with the reason; none = Uncategorized", () => {
    expect(categoryPanelState({ id: "c1", name: "Biller" }, true)).toEqual({ text: "Biller", uncategorized: false, reason: null });
    expect(categoryPanelState(null, false)).toEqual({ text: "Uncategorized", uncategorized: true, reason: MAKER_REASON });
  });
});

describe("the recons list's Category (DEC-067)", () => {
  const row: ReconRowDto = { id: "r1", spaceId: "s", code: "kai", name: "KAI", status: "active", publishedVersion: 1, draftStatus: null, category: { id: "c1", name: "Biller" }, createdAt: "2026-11-01T00:00:00.000Z" };
  const cell = (r: ReconRowDto) => renderToStaticMarkup(createElement("div", null, reconColumns("s", null).find((c) => c.key === "category")!.cell(r)));
  it("a sortable column with the category's name, or Uncategorized", () => {
    expect(reconColumns("s", null).find((c) => c.key === "category")?.sortable).toBe(true);
    expect(cell(row)).toContain("Biller");
    expect(cell({ ...row, category: null })).toContain("Uncategorized");
  });
  it("a config maker's checkbox column leads for Set category", () => {
    const cols = reconColumns("s", null, { has: () => false, toggle: () => {}, all: { checked: false, count: 1, toggle: () => {} } });
    expect([cols[0]?.key, cols[0]?.mobile]).toEqual(["select", "lead"]);
  });
  it("Set category takes the ticked rows, or every match with the list's search and filters", () => {
    expect(setCategoryScope({ q: "", category: "" }, ["a", "b"], false, 40)).toEqual({ ids: ["a", "b"], count: 2 });
    expect(setCategoryScope({ q: "kai", category: "none" }, ["a"], true, 40)).toEqual({ ids: [], count: 40, filter: { q: "kai", category: ["none"] } });
    expect(setCategoryScope({ q: "", category: "" }, ["a"], true, 40)).toEqual({ ids: [], count: 40, filter: {} });
  });
  it("By category is the API's category sort, so the URL and a saved view keep it", () => {
    expect(BY_CATEGORY).toBe("category");
  });
  it("its result toast says how many were set and why any were skipped", () => {
    expect(setCategoryResult({ done: ["a", "b", "c"], skipped: [] }, "Payments")).toEqual({ text: "Set Payments on 3 recons.", failed: false });
    expect(setCategoryResult({ done: ["a"], skipped: [{ id: "x", code: "not_found" }] }, "Biller"))
      .toEqual({ text: "Set Biller on 1 recon, 1 skipped", description: "Skipped: no longer in this space.", failed: false });
    expect(setCategoryResult({ done: [], skipped: [{ id: "x", code: "not_found" }] }, "Biller").failed).toBe(true);
  });
});

describe("the Recon categories page's table", () => {
  it("order, the category (the phone card's title, always shown), description and the viewer's recon count; order and name sort", () => {
    const cols = categoryColumns();
    expect(cols.map((c) => c.key)).toEqual(["position", "name", "description", "recons"]);
    expect(cols.filter((c) => c.sortable).map((c) => c.key)).toEqual(["position", "name"]);
    expect(cols.filter((c) => c.mobile === "title").map((c) => c.key)).toEqual(["name"]);
    expect(cols.find((c) => c.key === "recons")?.help).toMatch(/spaces you can open/);
  });
});
