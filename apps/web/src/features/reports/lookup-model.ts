// A report design's lookups (DEC-072 stage 4) in the designer, pure: a lookup as a form and its checks (as the API's
// contract makes them; the SELECT itself is checked by the API at every save and run), the fields a lookup gives the
// Data pane, and the design with a lookup added, changed or removed: what read a column that is gone goes with it,
// so the design never names a field it no longer has.
import type { ReportLookup, ReportSpec } from "@starterkit/shared/contracts/reports";
import {
  KEY_NO, keysPlaceholders, LOOKUP_COLUMNS_MAX, LOOKUP_IDENT, LOOKUP_KEY_TYPES, type LookupKeyType, LOOKUP_KEYS_MAX, LOOKUP_NAME, LOOKUP_TIMEOUT_DEFAULT_SECONDS, lookupTimeoutProblem,
} from "@starterkit/shared/lookups";
import { lookupRef, lookupRefOf } from "@starterkit/shared/reports";
import { removeColumn } from "./spec-model";

export type KeyDraft = { id: string; ref: string; as: string; type: LookupKeyType };
export type LookupDraft = { name: string; database: string; keys: KeyDraft[]; query: string; columns: string; customer: string[]; timeoutSeconds: string };
export type LookupErrors = Partial<Record<"name" | "database" | "keys" | "query" | "columns" | "timeoutSeconds", string>>;
export { LOOKUP_KEY_TYPES };

let seq = 0;
const nextId = () => `k${++seq}`;
export const newKey = (): KeyDraft => ({ id: nextId(), ref: "", as: "", type: "text" });
/** A field's name as a key's: `a:ext_ref` → ext_ref, `a:attrs.member` → member (a-z, 0-9 and _). */
export const keyNameOf = (ref: string): string => (ref.split(":").pop() ?? "").split(".").pop()!.toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^[^a-z]+/, "").slice(0, 63);
/** The columns as typed (commas or spaces between), in lower case, each once. */
export const columnsOf = (text: string): string[] => [...new Set(text.split(/[\s,]+/).map((c) => c.trim().toLowerCase()).filter(Boolean))];

export const lookupDraftOf = (l?: ReportLookup | null): LookupDraft => ({
  name: l?.name ?? "", database: l?.database ?? "", keys: l ? l.keys.map((k) => ({ id: nextId(), ref: k.ref, as: k.as, type: k.type ?? "text" })) : [newKey()],
  query: l?.query ?? "", columns: l?.columns.join(", ") ?? "", customer: l ? [...l.customer] : [], timeoutSeconds: String(l?.timeoutSeconds ?? LOOKUP_TIMEOUT_DEFAULT_SECONDS),
});

/** A query to start from: the keys joined to a table the person names, bringing the columns typed so far. */
export function starterQuery(d: LookupDraft): string {
  const keys = d.keys.filter((k) => k.as);
  const cols = columnsOf(d.columns);
  const on = keys.length ? keys.map((k) => `t.${k.as} = k.${k.as}`).join(" AND ") : "t.<column> = k.<key>";
  return `SELECT k.${KEY_NO}${cols.map((c) => `, t.${c} AS ${c}`).join("")}\nFROM :keys k\nJOIN <table> t ON ${on}`;
}

/** Why the lookup can't be kept as typed; `taken` = the names of the design's other lookups. */
export function lookupProblems(d: LookupDraft, taken: readonly string[]): LookupErrors {
  const e: LookupErrors = {};
  if (!LOOKUP_NAME.test(d.name)) e.name = d.name ? "Use a-z, 0-9 and _ in lower case, starting with a letter, up to 32 characters." : "Name the lookup.";
  else if (taken.includes(d.name)) e.name = "Another lookup of this design has that name.";
  if (!d.database) e.database = "Pick the database it reads.";
  if (!d.keys.length) e.keys = "Add the key it matches on.";
  else if (d.keys.length > LOOKUP_KEYS_MAX) e.keys = `A lookup matches on at most ${LOOKUP_KEYS_MAX} keys.`;
  else if (d.keys.some((k) => !k.ref)) e.keys = "Pick the field each key reads.";
  else if (d.keys.some((k) => !LOOKUP_IDENT.test(k.as) || k.as === KEY_NO)) e.keys = `Name each key with a-z, 0-9 and _ in lower case, starting with a letter (not ${KEY_NO}).`;
  else if (new Set(d.keys.map((k) => k.as)).size !== d.keys.length) e.keys = "Two keys have one name.";
  const cols = columnsOf(d.columns);
  if (!cols.length) e.columns = "Name the columns it brings.";
  else if (cols.length > LOOKUP_COLUMNS_MAX) e.columns = `A lookup brings at most ${LOOKUP_COLUMNS_MAX} columns.`;
  else if (cols.some((c) => !LOOKUP_IDENT.test(c) || c === KEY_NO)) e.columns = `Use column names of a-z, 0-9 and _ in lower case, starting with a letter (not ${KEY_NO}).`;
  if (!d.query.trim()) e.query = "Write the query.";
  else if (keysPlaceholders(d.query) !== 1) e.query = keysPlaceholders(d.query) ? "Name :keys once in the query." : "The query reads the keys from :keys, such as FROM :keys k JOIN ….";
  else if (!new RegExp(`\\b${KEY_NO}\\b`).test(d.query)) e.query = `The query must answer k.${KEY_NO}, the number of each key row: SELECT k.${KEY_NO}, ….`;
  const seconds = Number(d.timeoutSeconds);
  if (!/^\d+$/.test(d.timeoutSeconds.trim()) || lookupTimeoutProblem(seconds)) e.timeoutSeconds = lookupTimeoutProblem(/^\d+$/.test(d.timeoutSeconds.trim()) ? seconds : NaN) ?? undefined;
  return e;
}

export function lookupOf(d: LookupDraft): ReportLookup {
  const columns = columnsOf(d.columns);
  const seconds = Number(d.timeoutSeconds);
  return {
    name: d.name, database: d.database, keys: d.keys.map((k) => ({ as: k.as, ref: k.ref, ...(k.type !== "text" ? { type: k.type } : {}) })), query: d.query.trim(), columns,
    customer: d.customer.filter((c) => columns.includes(c)), ...(seconds !== LOOKUP_TIMEOUT_DEFAULT_SECONDS ? { timeoutSeconds: seconds } : {}),
  };
}

const words = (name: string) => { const s = name.replace(/_/g, " "); return s.charAt(0).toUpperCase() + s.slice(1); };
/** The Data pane's groups of the design's lookups: each column a text field, customer data when marked. */
export const lookupGroups = (spec: Pick<ReportSpec, "lookups">) => (spec.lookups ?? []).map((l) => ({
  label: `Lookup · ${l.name}`,
  fields: l.columns.map((c) => ({ ref: lookupRef(l.name, c), label: words(c), type: "text" as const, customer: l.customer.includes(c) })),
}));

/** The design without what reads a lookup column that `keep` no longer holds. */
function withoutGone(spec: ReportSpec, keep: (ref: string) => boolean): ReportSpec {
  const gone = (r: string | undefined) => !!r && !!lookupRefOf(r) && !keep(r);
  let s = spec;
  for (const c of spec.columns) if (c.content.kind === "field" && gone(c.content.ref)) s = removeColumn(s, c.id);
  return {
    ...s,
    columns: s.columns.map((c) => { if (c.content.kind !== "field" || !gone(c.content.fallback)) return c; const { fallback: _gone, ...content } = c.content; return { ...c, content }; }),
    rows: { ...s.rows, filters: s.rows.filters.filter((f) => !gone(f.ref)) },
    groups: s.groups.filter((g) => !gone(g)),
    sections: { ...s.sections, header: { ...s.sections.header, lines: s.sections.header.lines.filter((l) => !((l.value.kind === "field" || l.value.kind === "sum") && gone(l.value.ref))) } },
  };
}
const declared = (lookups: readonly ReportLookup[]) => { const all = new Set(lookups.flatMap((l) => l.columns.map((c) => lookupRef(l.name, c)))); return (r: string) => all.has(r); };
const withLookups = (spec: ReportSpec, lookups: ReportLookup[]): ReportSpec => {
  const { lookups: _was, ...rest } = withoutGone(spec, declared(lookups));
  return lookups.length ? { ...rest, lookups } : rest;
};

/** The design with `l` added, or in place of the lookup named `was`; what read a column `l` no longer brings is removed. */
export const putLookup = (spec: ReportSpec, l: ReportLookup, was?: string): ReportSpec =>
  withLookups(spec, was ? (spec.lookups ?? []).map((x) => (x.name === was ? l : x)) : [...(spec.lookups ?? []), l]);
/** The design without lookup `name` and without the columns, filters, groups and header lines that read it. */
export const removeLookup = (spec: ReportSpec, name: string): ReportSpec => withLookups(spec, (spec.lookups ?? []).filter((x) => x.name !== name));
/** How many columns, filters, groups and header lines of the design read lookup `name` (what its removal takes along). */
export function lookupUses(spec: ReportSpec, name: string): number {
  const mine = (r: string | undefined) => !!r && lookupRefOf(r)?.name === name;
  return spec.columns.filter((c) => c.content.kind === "field" && (mine(c.content.ref) || mine(c.content.fallback))).length + spec.rows.filters.filter((f) => mine(f.ref)).length
    + spec.groups.filter(mine).length + spec.sections.header.lines.filter((l) => (l.value.kind === "field" || l.value.kind === "sum") && mine(l.value.ref)).length;
}
