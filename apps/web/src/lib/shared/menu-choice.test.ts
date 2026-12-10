import { describe, expect, it } from "vitest";
import { selectionState } from "@starterkit/shared/filter-selection";
import { MANY, menuChoice, menuPick } from "./menu-choice";

const OPTIONS = [{ value: "a", label: "Cards" }, { value: "b", label: "Transfers" }];

describe("menuChoice: a multi-value filter as one toolbar menu", () => {
  it("nothing picked reads as the any entry, listed first", () => {
    expect(menuChoice("", OPTIONS, "Any", "categories")).toEqual({ value: "", options: [{ value: "", label: "Any" }, ...OPTIONS] });
  });
  it("one value picked is the menu's value", () => {
    expect(menuChoice(selectionState(["b"]), OPTIONS, "Any", "categories").value).toBe("b");
  });
  it("several values (an older link or saved view) show as their count, in an entry of their own", () => {
    const m = menuChoice(selectionState(["a", "b"]), OPTIONS, "Any", "categories");
    expect([m.value, m.options.at(-1)]).toEqual([MANY, { value: MANY, label: "2 categories" }]);
  });
});

describe("menuPick: what a pick writes", () => {
  it("one value, none for any, and nothing for the several entry", () => {
    expect([menuPick("a"), menuPick(""), menuPick(MANY)]).toEqual([selectionState(["a"]), "", null]);
  });
});
