import { describe, expect, it } from "vitest";
import { excludedBy, hasRowRules, opsFor, ruleHolds, ruleKindOf, ruleKinds, ruleProblem, ruleText, type RowRule } from "./import-row-rules";

const r = (column: string, when: RowRule["when"], values?: string[]): RowRule => ({ column, when, ...(values ? { values } : {}) });

describe("rows to load: a rule's condition (owner, 8 Dec)", () => {
  it("empty and not empty: NULL, missing and spaces are empty", () => {
    for (const v of [null, undefined, "", "  "]) expect(ruleHolds(r("a", "empty"), v, "text")).toBe(true);
    expect(ruleHolds(r("a", "empty"), "012345", "text")).toBe(false);
    expect(ruleHolds(r("a", "not_empty"), " x ", "text")).toBe(true);
  });
  it("one of / not one of compare trimmed, in any case", () => {
    expect(ruleHolds(r("c", "in", ["1005", "1006"]), " 1005 ", "text")).toBe(true);
    expect(ruleHolds(r("c", "in", ["rc"]), "RC", "text")).toBe(true);
    expect(ruleHolds(r("c", "in", ["1005"]), "3913", "text")).toBe(false);
    expect(ruleHolds(r("c", "not_in", ["1005"]), "3913", "text")).toBe(true);
    expect(ruleHolds(r("c", "not_in", ["1005"]), null, "text")).toBe(true);
  });
  it("starts with any of several BINs, of any length; an empty value starts with none", () => {
    const bins = r("card", "starts_with", ["512345", "47843910"]);
    expect(ruleHolds(bins, "5123450000001234", "text")).toBe(true);
    expect(ruleHolds(bins, "4784391012345678", "text")).toBe(true);
    expect(ruleHolds(bins, "4784390012345678", "text")).toBe(false);
    expect(ruleHolds(bins, "", "text")).toBe(false);
    expect(ruleHolds(r("card", "not_starts_with", ["512345"]), "4111", "text")).toBe(true);
  });
  it("ends with and contains, and their opposites", () => {
    expect(ruleHolds(r("card", "ends_with", ["0000"]), "41110000", "text")).toBe(true);
    expect(ruleHolds(r("card", "not_ends_with", ["0000"]), "41110001", "text")).toBe(true);
    expect(ruleHolds(r("desc", "contains", ["fee"]), "PAYMENT FEE VIA MANDIRI", "text")).toBe(true);
    expect(ruleHolds(r("desc", "not_contains", ["fee"]), "VISA SALES", "text")).toBe(true);
  });
  it("numbers compare as numbers, dates as dates; an empty or unreadable value never holds", () => {
    expect(ruleHolds(r("amt", "gte", ["10000"]), "10000.00", "number")).toBe(true);
    expect(ruleHolds(r("amt", "gt", ["10000"]), "9999.99", "number")).toBe(false);
    expect(ruleHolds(r("amt", "lt", ["100"]), "99", "number")).toBe(true);
    expect(ruleHolds(r("amt", "lte", ["100"]), "100", "number")).toBe(true);
    expect(ruleHolds(r("amt", "between", ["1000", "5000000"]), "250000", "number")).toBe(true);
    expect(ruleHolds(r("amt", "between", ["1000", "5000000"]), "999", "number")).toBe(false);
    expect(ruleHolds(r("tran", "gte", ["2026-12-01"]), "2026-12-01", "date")).toBe(true);
    expect(ruleHolds(r("tran", "lt", ["2026-12-01"]), "2026-11-30", "date")).toBe(true);
    for (const v of [null, "", "abc"]) expect(ruleHolds(r("amt", "gt", ["0"]), v, "number")).toBe(false);
  });
});

describe("rows to load: which rows a feed loads", () => {
  const kinds = { tran_cde: "text", auth_code: "text", amt: "number" } as const;
  const rules = { keepOnly: [r("tran_cde", "in", ["1005"])], leaveOut: [r("auth_code", "empty")] };
  it("a row is loaded when every keep rule holds and no leave-out rule does; the reason names the rule", () => {
    expect(excludedBy({ tran_cde: "1005", auth_code: "123456" }, rules, kinds)).toBeNull();
    expect(excludedBy({ tran_cde: "3913", auth_code: "123456" }, rules, kinds)).toBe("tran_cde is not one of 1005");
    expect(excludedBy({ tran_cde: "1005", auth_code: null }, rules, kinds)).toBe("auth_code is empty");
    expect(excludedBy({ tran_cde: "1005" }, undefined, kinds)).toBeNull();
    expect(excludedBy({ tran_cde: "1005" }, {}, kinds)).toBeNull();
  });
  it("hasRowRules and the column kinds", () => {
    expect([hasRowRules(undefined), hasRowRules({ keepOnly: [] }), hasRowRules(rules)]).toEqual([false, false, true]);
    expect(ruleKinds([{ name: "amt", type: "numeric" }, { name: "tran", type: "date" }, { name: "card", type: "varchar" }])).toEqual({ amt: "number", tran: "date", card: "text" });
    expect([ruleKindOf("bigint"), ruleKindOf("integer"), ruleKindOf("timestamptz"), ruleKindOf(undefined)]).toEqual(["number", "number", "text", "text"]);
    expect(opsFor("text")).not.toContain("gt");
    expect(opsFor("number")).toContain("between");
  });
});

describe("rows to load: a rule's words and problems", () => {
  it("names its values, three at most, and says the opposite for a keep rule that doesn't hold", () => {
    expect(ruleText(r("tran_cde", "in", ["1005", "1006"]))).toBe("tran_cde is one of 1005 or 1006");
    expect(ruleText(r("card", "starts_with", ["1", "2", "3", "4", "5"]))).toBe("card starts with 1, 2, 3 and 2 more");
    expect(ruleText(r("amt", "between", ["1000", "5000"]), false)).toBe("amt is not between 1000 and 5000");
    expect(ruleText(r("auth_code", "empty"))).toBe("auth_code is empty");
  });
  it("refuses an order condition on text, missing or extra values, a value that isn't a number or date, and a between backwards", () => {
    expect(ruleProblem(r("card", "gt", ["1"]), "text")).toBe("card: is greater than compares numbers or dates, and card is text.");
    expect(ruleProblem(r("a", "empty", ["x"]), "text")).toBe("a: is empty takes no value.");
    expect(ruleProblem(r("c", "in"), "text")).toBe("c: give at least one value.");
    expect(ruleProblem(r("amt", "gte", ["1", "2"]), "number")).toBe("amt: is at least takes one value.");
    expect(ruleProblem(r("amt", "between", ["1"]), "number")).toBe("amt: between takes two values, the first and the last.");
    expect(ruleProblem(r("amt", "gte", ["1,000"]), "number")).toBe("amt: 1,000 isn't a number.");
    expect(ruleProblem(r("tran", "gte", ["01-12-2026"]), "date")).toBe("tran: 01-12-2026 isn't a date (YYYY-MM-DD).");
    expect(ruleProblem(r("amt", "between", ["5000", "1000"]), "number")).toBe("amt: between runs from the smaller value to the larger one.");
    expect(ruleProblem(r("c", "in", ["1005", " "]), "text")).toBe("c: a value is empty.");
    expect(ruleProblem(r("c", "in", ["1005"]), "text")).toBeNull();
    expect(ruleProblem(r("amt", "between", ["1000", "5000"]), "number")).toBeNull();
  });
});
