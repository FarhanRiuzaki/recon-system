// Rows to load (owner, 8 Dec): a file feed's rules on its mapped rows. MERCHTXNR's QR rows have no auth code and only
// its card rows are reconciled; SCM5420H_01 prints many transaction codes, the recons read one; BIN lists come next.
// Two lists: `keepOnly` (a row is loaded only when every rule holds) and `leaveOut` (a row is left out when any rule
// holds). Each rule is a column of the feed's table, a condition and its values. A row not loaded is left out before
// validation and the dedupe key, so rows the feed doesn't keep can neither clash on the key nor fail a required
// column; a date read again marks such a row loaded before as deleted, as any row the file no longer gives.
// Pure and zod-free: the API's run and preview, the contract and the screen share it.
import type { ColumnType } from "./imports";

export const ROW_RULE_OPS = [
  "empty", "not_empty", "in", "not_in", "starts_with", "not_starts_with", "ends_with", "not_ends_with", "contains", "not_contains",
  "gt", "gte", "lt", "lte", "between",
] as const;
export type RowRuleOp = (typeof ROW_RULE_OPS)[number];
export type RowRule = { column: string; when: RowRuleOp; values?: string[] };
export type RowRules = { keepOnly?: readonly RowRule[] | undefined; leaveOut?: readonly RowRule[] | undefined };
/** At most this many rules in each list. */
export const ROW_RULES_MAX = 20;
/** At most this many values in one rule (a list of BINs, of codes), each at most ROW_RULE_VALUE_MAX characters. */
export const ROW_RULE_VALUES_MAX = 500;
export const ROW_RULE_VALUE_MAX = 100;

/** How a column's values compare: numbers and dates in order, anything else as text (trimmed, in any case). */
export type RuleColumnKind = "text" | "number" | "date";
export const ruleKindOf = (type: ColumnType | undefined): RuleColumnKind =>
  type === "numeric" || type === "integer" || type === "bigint" ? "number" : type === "date" ? "date" : "text";

/** How many values a condition takes: none, a list (any of them), one, or two (from, to). */
export const OP_VALUES: Record<RowRuleOp, "none" | "list" | "one" | "two"> = {
  empty: "none", not_empty: "none", in: "list", not_in: "list", starts_with: "list", not_starts_with: "list", ends_with: "list", not_ends_with: "list",
  contains: "list", not_contains: "list", gt: "one", gte: "one", lt: "one", lte: "one", between: "two",
};
/** The conditions that compare in order: a number or a date column's only. */
export const ORDERED_OPS: readonly RowRuleOp[] = ["gt", "gte", "lt", "lte", "between"];
/** The conditions a column of `kind` offers, in the order the screen lists them. */
export const opsFor = (kind: RuleColumnKind): RowRuleOp[] => ROW_RULE_OPS.filter((o) => kind !== "text" || !ORDERED_OPS.includes(o));

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const NUMBER = /^[-+]?(\d+(\.\d*)?|\.\d+)$/;
/** A value as its column compares it: a number, a YYYY-MM-DD date, or null when it isn't one. */
function ordered(v: string, kind: RuleColumnKind): number | string | null {
  const t = v.trim();
  if (kind === "number") return NUMBER.test(t) ? Number(t) : null;
  if (kind === "date") return ISO_DATE.test(t.slice(0, 10)) ? t.slice(0, 10) : null;
  return null;
}

/** Why a rule's values don't fit its condition (how many, empty or too long ones), whatever its column; or null. */
export function ruleShapeProblem(r: RowRule): string | null {
  const shape = OP_VALUES[r.when];
  const values = r.values ?? [];
  if (shape === "none") return values.length ? `${r.column}: ${OP_LABEL[r.when]} takes no value.` : null;
  if (!values.length) return `${r.column}: give ${shape === "list" ? "at least one value" : shape === "one" ? "a value" : "the first and the last value"}.`;
  if (shape === "one" && values.length !== 1) return `${r.column}: ${OP_LABEL[r.when]} takes one value.`;
  if (shape === "two" && values.length !== 2) return `${r.column}: between takes two values, the first and the last.`;
  if (values.length > ROW_RULE_VALUES_MAX) return `${r.column}: at most ${ROW_RULE_VALUES_MAX} values.`;
  if (values.some((v) => !v.trim())) return `${r.column}: a value is empty.`;
  if (values.some((v) => v.trim().length > ROW_RULE_VALUE_MAX)) return `${r.column}: a value is at most ${ROW_RULE_VALUE_MAX} characters.`;
  return null;
}

/** Why a rule can't be kept for a column of `kind` (its condition and values), or null. */
export function ruleProblem(r: RowRule, kind: RuleColumnKind): string | null {
  if (ORDERED_OPS.includes(r.when) && kind === "text") return `${r.column}: ${OP_LABEL[r.when]} compares numbers or dates, and ${r.column} is text.`;
  const shape = ruleShapeProblem(r);
  if (shape) return shape;
  if (ORDERED_OPS.includes(r.when)) {
    const values = r.values!;
    const bad = values.find((v) => ordered(v, kind) === null);
    if (bad !== undefined) return `${r.column}: ${bad.trim()} isn't ${kind === "number" ? "a number" : "a date (YYYY-MM-DD)"}.`;
    if (r.when === "between" && ordered(values[0]!, kind)! > ordered(values[1]!, kind)!) return `${r.column}: between runs from the smaller value to the larger one.`;
  }
  return null;
}

/** Whether a rule holds for a row's value (NULL = ""). A number or date condition never holds for an empty value or one that isn't a number or date. */
export function ruleHolds(r: RowRule, value: string | null | undefined, kind: RuleColumnKind): boolean {
  const raw = (value ?? "").trim();
  const values = r.values ?? [];
  if (ORDERED_OPS.includes(r.when)) {
    const v = ordered(raw, kind);
    if (v === null) return false;
    const [a, b] = values.map((x) => ordered(x, kind));
    if (a === null || a === undefined) return false;
    switch (r.when) {
      case "gt": return v > a;
      case "gte": return v >= a;
      case "lt": return v < a;
      case "lte": return v <= a;
      default: return b !== null && b !== undefined && v >= a && v <= b;
    }
  }
  const v = raw.toUpperCase();
  const list = values.map((x) => x.trim().toUpperCase());
  switch (r.when) {
    case "empty": return v === "";
    case "not_empty": return v !== "";
    case "in": return list.includes(v);
    case "not_in": return !list.includes(v);
    case "starts_with": return v !== "" && list.some((x) => v.startsWith(x));
    case "not_starts_with": return !(v !== "" && list.some((x) => v.startsWith(x)));
    case "ends_with": return v !== "" && list.some((x) => v.endsWith(x));
    case "not_ends_with": return !(v !== "" && list.some((x) => v.endsWith(x)));
    case "contains": return v !== "" && list.some((x) => v.includes(x));
    default: return !(v !== "" && list.some((x) => v.includes(x)));
  }
}

/** A condition's words, as the screen's select names it. */
export const OP_LABEL: Record<RowRuleOp, string> = {
  empty: "is empty", not_empty: "is not empty", in: "is one of", not_in: "is not one of", starts_with: "starts with", not_starts_with: "doesn't start with",
  ends_with: "ends with", not_ends_with: "doesn't end with", contains: "contains", not_contains: "doesn't contain",
  gt: "is greater than", gte: "is at least", lt: "is less than", lte: "is at most", between: "is between",
};
/** The words of a condition that doesn't hold (a keep rule that left a row out). */
const NOT_LABEL: Record<RowRuleOp, string> = {
  empty: "is not empty", not_empty: "is empty", in: "is not one of", not_in: "is one of", starts_with: "doesn't start with", not_starts_with: "starts with",
  ends_with: "doesn't end with", not_ends_with: "ends with", contains: "doesn't contain", not_contains: "contains",
  gt: "is not greater than", gte: "is not at least", lt: "is not less than", lte: "is not at most", between: "is not between",
};
const listText = (values: readonly string[]) => {
  const v = values.map((x) => x.trim());
  return v.length > 3 ? `${v.slice(0, 3).join(", ")} and ${v.length - 3} more` : v.length > 1 ? `${v.slice(0, -1).join(", ")} or ${v.at(-1)}` : (v[0] ?? "");
};
/** A rule in words ("tran_cde is one of 1005 or 1006"); `holds` false: as a keep rule that left a row out says it. */
export function ruleText(r: RowRule, holds = true): string {
  const words = (holds ? OP_LABEL : NOT_LABEL)[r.when];
  const values = r.values ?? [];
  const shape = OP_VALUES[r.when];
  const tail = shape === "none" ? "" : shape === "two" ? ` ${values[0]?.trim()} and ${values[1]?.trim()}` : ` ${listText(values)}`;
  return `${r.column} ${words}${tail}`;
}

/**
 * Why a mapped row isn't loaded (a keep rule that doesn't hold, in its words: "tran_cde is not one of 1005"; or a
 * leave-out rule that holds: "auth_code is empty"), or null when it is loaded. `kinds`: each table column's kind.
 */
export function excludedBy(values: Readonly<Record<string, string | null | undefined>>, rules: RowRules | undefined, kinds: Readonly<Record<string, RuleColumnKind>>): string | null {
  for (const r of rules?.keepOnly ?? []) if (!ruleHolds(r, values[r.column], kinds[r.column] ?? "text")) return ruleText(r, false);
  for (const r of rules?.leaveOut ?? []) if (ruleHolds(r, values[r.column], kinds[r.column] ?? "text")) return ruleText(r);
  return null;
}
/** Whether the spec has any rule (the preview maps every row only then, to count what they keep out). */
export const hasRowRules = (rules: RowRules | undefined): boolean => !!(rules?.keepOnly?.length || rules?.leaveOut?.length);
/** Each table column's kind, from its type. */
export const ruleKinds = (columns: readonly { name: string; type: ColumnType }[]): Record<string, RuleColumnKind> =>
  Object.fromEntries(columns.map((c) => [c.name, ruleKindOf(c.type)]));
