// The Lookups step's model (spec docs/superpowers/specs/2026-12-01-source-lookups-design.md §3, §6), without React: a
// new lookup, the form mode writing its SQL, renaming and removing one with everything that reads its values, and what
// stops Next. The API checks every lookup again at the save (its connection, SELECT only).
import type { SourceLookup, SourceSpec, ValueRef } from "@starterkit/shared/contracts/sources";
import {
  formColumns, keysPlaceholders, LOOKUP_IDENT, LOOKUP_KEYS_MAX, LOOKUP_NAME, LOOKUP_TABLE_COLUMN, lookupField, lookupFieldOf, type LookupForm, lookupFormSql, LOOKUPS_MAX,
} from "@starterkit/shared/lookups";
import { ATTR_NAME, DB_TABLE_NAME } from "@starterkit/shared/sources";
import { ctl } from "./model";

/** The columns and computed columns a key may be read from, as `row.<name>` (CEL over the row after the computed columns). */
export const rowFields = (s: SourceSpec): string[] => [...s.fields.map((f) => f.name), ...Object.keys(s.derive)];
/** A row value as a key's `from`; a name CEL can't read with a dot goes through brackets. */
export const rowRef = (name: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? `row.${name}` : `row[${JSON.stringify(name)}]`);
/** The row value a key's `from` names, or null when it is an expression of its own. */
export function rowOf(from: string): string | null {
  const m = /^row\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(from) ?? /^row\["((?:[^"\\]|\\.)*)"\]$/.exec(from);
  return m ? (m[1]!.includes("\\") ? (JSON.parse(`"${m[1]}"`) as string) : m[1]!) : null;
}
/** A key's `as` name from a column name: lower case, a-z, 0-9 and _. */
export const identOf = (name: string, fallback = "key") => {
  const s = name.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^[^a-z]+/, "").slice(0, 63);
  return LOOKUP_IDENT.test(s) ? s : fallback;
};

/** A lookup's SQL written again from its form (the keys or the form changed); columns follow the form. */
export function withForm(l: SourceLookup, form: LookupForm): SourceLookup {
  const match = l.keys.map((k, i) => form.match[i] ?? k.as);
  const f = { ...form, match };
  return { ...l, form: f, query: lookupFormSql(f, l.keys.map((k) => k.as)), columns: formColumns(f) };
}

/** A new lookup for `s`: named after how many there are, keyed by its first text column, in the form mode. */
export function newLookup(s: SourceSpec): SourceLookup {
  const taken = new Set((s.lookups ?? []).map((l) => l.name));
  let n = (s.lookups?.length ?? 0) + 1;
  while (taken.has(`lookup_${n}`)) n++;
  const first = s.fields.find((f) => f.type === "string") ?? s.fields[0];
  const as = identOf(first?.name ?? "key");
  const base: SourceLookup = { name: `lookup_${n}`, connection: "", keys: [{ as, from: rowRef(first?.name ?? "key") }], query: "", columns: [], required: true };
  return withForm(base, { table: "", match: [first?.name ?? as], columns: [], pick: "one" });
}

/** Every field name of the spec's mapping and conditions that reads lookup `name`. */
const reads = (field: string, name: string) => lookupFieldOf(field)?.name === name;
const refReads = (r: ValueRef | undefined, name: string) => !!r && ("field" in r ? reads(r.field, name) : r.cel.includes(`lookup.${name}.`));

/** `s` without lookup `name`, and without the conditions and stored values that read it (they would refuse the save). */
export function removeLookup(s: SourceSpec, name: string): SourceSpec {
  const { attrs, ...core } = s.mapping;
  const keptCore = Object.fromEntries(Object.entries(core).filter(([k, r]) => k === "business_date" || k === "customer" || !refReads(r as ValueRef | undefined, name)));
  const keptAttrs = Object.fromEntries(Object.entries(attrs).filter(([, r]) => !refReads(r, name)));
  const lookups = (s.lookups ?? []).filter((l) => l.name !== name);
  const keep = s.keep?.filter((c) => !reads(c.field, name));
  const next: SourceSpec = { ...s, mapping: { ...(keptCore as unknown as SourceSpec["mapping"]), attrs: keptAttrs, customer: s.mapping.customer?.filter((c) => c in keptAttrs) }, keep };
  if (!next.mapping.customer) delete next.mapping.customer;
  if (lookups.length) next.lookups = lookups; else delete next.lookups;
  return next;
}

/** `s` with lookup `from` named `to`, its values read under the new name wherever they were. */
export function renameLookup(s: SourceSpec, from: string, to: string): SourceSpec {
  const re = (f: string) => (reads(f, from) ? lookupField(to, lookupFieldOf(f)!.column) : f);
  const ref = (r: ValueRef): ValueRef => ("field" in r ? { ...r, field: re(r.field) } : { ...r, cel: r.cel.replaceAll(`lookup.${from}.`, `lookup.${to}.`) });
  const { attrs, ...core } = s.mapping;
  return {
    ...s,
    lookups: (s.lookups ?? []).map((l) => (l.name === from ? { ...l, name: to } : l)),
    keep: s.keep?.map((c) => ({ ...c, field: re(c.field) })),
    mapping: {
      ...(Object.fromEntries(Object.entries(core).map(([k, r]) => [k, r && typeof r === "object" && !Array.isArray(r) ? ref(r as ValueRef) : r])) as unknown as SourceSpec["mapping"]),
      attrs: Object.fromEntries(Object.entries(attrs).map(([k, r]) => [k, ref(r)])),
    },
  };
}

/** The attribute a lookup column is stored under when "Store with each record" is on: `<lookup>_<column>`. */
export function attrFor(name: string, column: string): string {
  const s = `${name}_${column}`.slice(0, 63);
  return ATTR_NAME.test(s) ? s : column;
}
/** The attribute that stores lookup `name`'s column `column` now (any name), or null. */
export const storedAs = (s: SourceSpec, name: string, column: string) =>
  Object.entries(s.mapping.attrs).find(([, r]) => "field" in r && r.field === lookupField(name, column))?.[0] ?? null;
/** `s` with that column stored (under attrFor) or not. */
export function storeColumn(s: SourceSpec, name: string, column: string, on: boolean): SourceSpec {
  const now = storedAs(s, name, column);
  const attrs = { ...s.mapping.attrs };
  if (!on && now) delete attrs[now];
  if (on && !now) attrs[attrFor(name, column)] = { field: lookupField(name, column) };
  return { ...s, mapping: { ...s.mapping, attrs } };
}

/** The lookup fields a condition or the mapping may read: `lookup.<name>.<column>` of every declared column. */
export const lookupFields = (s: Pick<SourceSpec, "lookups">): string[] => (s.lookups ?? []).flatMap((l) => l.columns.map((c) => lookupField(l.name, c)));

/**
 * What stops Next on the Lookups step, each on its control: a name, a connection not saved yet, a key, the form's table
 * and matched columns, a query without :keys. None without lookups (the step is optional).
 */
export function lookupProblems(s: SourceSpec): { id: string; reason: string }[] {
  const out: { id: string; reason: string }[] = [];
  const list = s.lookups ?? [];
  if (list.length > LOOKUPS_MAX) out.push({ id: "src-lookups", reason: `A source takes ${LOOKUPS_MAX} lookups at most.` });
  list.forEach((l, i) => {
    const at = (p: string) => ctl(`lookups.${i}.${p}`);
    if (!LOOKUP_NAME.test(l.name)) out.push({ id: at("name"), reason: "Use a-z, 0-9 and _ in lower case, starting with a letter, up to 32 characters." });
    else if (list.findIndex((x) => x.name === l.name) !== i) out.push({ id: at("name"), reason: "Another lookup has this name. Use a different one." });
    if (!l.connection) out.push({ id: at("connection"), reason: "Save the connection this lookup asks: test it, then use it." });
    if (!l.keys.length || l.keys.length > LOOKUP_KEYS_MAX) out.push({ id: at("keys"), reason: `Send 1 to ${LOOKUP_KEYS_MAX} key values.` });
    l.keys.forEach((k, j) => {
      if (!LOOKUP_IDENT.test(k.as)) out.push({ id: at(`keys.${j}.as`), reason: "Use a-z, 0-9 and _ in lower case, starting with a letter." });
      else if (l.keys.findIndex((x) => x.as === k.as) !== j) out.push({ id: at(`keys.${j}.as`), reason: "Two keys have this name. Use a different one." });
      if (!k.from.trim()) out.push({ id: at(`keys.${j}.from`), reason: "Pick the column this key is read from." });
    });
    if (l.form) {
      if (!DB_TABLE_NAME.test(l.form.table)) out.push({ id: at("form.table"), reason: "Enter the table as table or schema.table." });
      l.form.match.forEach((m, j) => { if (!LOOKUP_TABLE_COLUMN.test(m)) out.push({ id: at(`form.match.${j}`), reason: "Enter the table's column this key matches." }); });
      l.form.columns.forEach((c, j) => { if (!LOOKUP_TABLE_COLUMN.test(c)) out.push({ id: at(`form.columns`), reason: `"${c}" isn't a column name: letters, digits and _ (${j + 1}).` }); });
    } else {
      const n = keysPlaceholders(l.query);
      if (n !== 1) out.push({ id: at("query"), reason: n ? "Name :keys once in the query." : "Read the keys from :keys, such as FROM :keys k JOIN …." });
      else if (!/(^|[^A-Za-z0-9_])_k\b/.test(l.query)) out.push({ id: at("query"), reason: "Answer k._k, the number of each key row, so each answer row finds its row: SELECT k._k, …." });
      l.columns.forEach((c) => { if (!LOOKUP_IDENT.test(c)) out.push({ id: at("columns"), reason: `"${c}" isn't a column name the lookup can bring: a-z, 0-9 and _ in lower case.` }); });
    }
  });
  return out;
}

/** What a lookup column can fill: nothing, an attribute stored with each record, or a core field (the mapping). */
export const LOOKUP_USES = [
  ["", "Not used"], ["attr", "Stored with each record"], ["ext_ref", "Reference"], ["account_ref", "Account"], ["event_time", "Event time"], ["direction", "Direction"], ["currency", "Currency"],
] as const;
export type LookupUse = (typeof LOOKUP_USES)[number][0];
type CoreUse = Exclude<LookupUse, "" | "attr">;
const CORE_USES = LOOKUP_USES.map(([u]) => u).filter((u): u is CoreUse => u !== "" && u !== "attr");

/** What lookup `name`'s column `column` fills now: a core field, an attribute, or nothing. */
export function lookupUseOf(s: SourceSpec, name: string, column: string): LookupUse {
  const f = lookupField(name, column);
  const core = CORE_USES.find((k) => { const r = s.mapping[k]; return !!r && "field" in r && r.field === f; });
  return core ?? (storedAs(s, name, column) ? "attr" : "");
}
/** `s` with that column filling `use` only: a core field it takes over (from whatever filled it), or an attribute. */
export function setUse(s: SourceSpec, name: string, column: string, use: LookupUse): SourceSpec {
  const f = lookupField(name, column);
  let next = storeColumn(s, name, column, use === "attr");
  const mapping = { ...next.mapping } as Record<string, unknown>;
  for (const k of CORE_USES) { const r = mapping[k] as ValueRef | undefined; if (r && "field" in r && r.field === f && k !== use) delete mapping[k]; }
  if (use !== "" && use !== "attr") mapping[use] = { field: f };
  next = { ...next, mapping: mapping as SourceSpec["mapping"] };
  return next;
}
