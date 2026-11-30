import { RECON_CATEGORIES_MAX } from "@starterkit/shared/recon";
import { describe, expect, it } from "vitest";
import { reconCategoryOptions } from "./queries";
import { categoryDeleteBlock, categoryFilterOptions, categoryValueLabel, groupByCategory, noCategoryReason, orderChanged, UNCATEGORIZED_LABEL } from "./recon-categories";

const BILLER = { id: "c1", name: "Biller" }, BANK = { id: "c2", name: "Bank" };

describe("the Category filter", () => {
  it("lists the categories in the catalog's order, then Uncategorized (none)", () => {
    expect(categoryFilterOptions([BILLER, BANK])).toEqual([{ value: "c1", label: "Biller" }, { value: "c2", label: "Bank" }, { value: "none", label: UNCATEGORIZED_LABEL }]);
  });
  it("names a chip by the category, Uncategorized, or a neutral name for one deleted meanwhile", () => {
    expect([categoryValueLabel([BILLER], "c1"), categoryValueLabel([BILLER], "none"), categoryValueLabel([BILLER], "gone"), categoryValueLabel(undefined, "c1")])
      .toEqual(["Biller", "Uncategorized", "A recon category", "A recon category"]);
  });
});

describe("groupByCategory (the Operation result recon picker)", () => {
  const r = (id: string, category: typeof BILLER | null) => ({ id, category });
  it("groups in the catalog's order, Uncategorized last, keeping the recons' own order inside a group", () => {
    const g = groupByCategory([r("a", null), r("b", BANK), r("c", BILLER), r("d", BANK)], [BILLER, BANK]);
    expect(g.map((x) => [x.label, x.items.map((i) => i.id)])).toEqual([["Biller", ["c"]], ["Bank", ["b", "d"]], ["Uncategorized", ["a"]]]);
  });
  it("no recon with a category: one group without a heading; none at all: no group", () => {
    expect(groupByCategory([r("a", null)], [BILLER])).toEqual([{ label: null, items: [r("a", null)] }]);
    expect(groupByCategory([], [BILLER])).toEqual([]);
  });
});

describe("orderChanged (Reorder recon categories → Save order)", () => {
  it("the same order has nothing to save; any move has", () => {
    expect(orderChanged(["a", "b", "c"], ["a", "b", "c"])).toBe(false);
    expect(orderChanged(["a", "b", "c"], ["a", "c", "b"])).toBe(true);
    expect(orderChanged(["a", "b"], ["a"])).toBe(true);
  });
});

describe("noCategoryReason (Create recon with an empty catalog)", () => {
  it("no reason while loading or once a category exists; a manager creates the first, anyone else is told who does", () => {
    expect(noCategoryReason(undefined, true)).toBeNull();
    expect(noCategoryReason(2, false)).toBeNull();
    expect(noCategoryReason(0, true)).toBe("Create a recon category first: every recon needs one.");
    expect(noCategoryReason(0, false)).toMatch(/^Every recon needs a recon category, and none exists yet\. Someone who manages recon categories/);
  });
});

describe("categoryDeleteBlock (Delete recon category in the ⋯ menu)", () => {
  it("an unused category can go; a used one says how many of the viewer's recons, or that other spaces use it", () => {
    expect(categoryDeleteBlock({ inUse: false, reconCount: 0 })).toBeNull();
    expect(categoryDeleteBlock({ inUse: true, reconCount: 1 })).toBe("1 recon uses this category. Set another category on it first.");
    expect(categoryDeleteBlock({ inUse: true, reconCount: 3 })).toBe("3 recons use this category. Set another category on them first.");
    expect(categoryDeleteBlock({ inUse: true, reconCount: 0 })).toMatch(/spaces you can't open/);
  });
});

describe("the pickers' catalog read", () => {
  it("one page holds the whole catalog: the page size is the catalog's cap, in the catalog's order", () => {
    expect(reconCategoryOptions.url).toBe(`/api/recon-categories?pageSize=${RECON_CATEGORIES_MAX}&sort=position`);
  });
});
