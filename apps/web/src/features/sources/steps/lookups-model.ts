// The Lookups step's model (spec docs/superpowers/specs/2026-12-01-source-lookups-design.md §3, §6), without React: a
// new lookup, the form mode writing its SQL, renaming and removing one with everything that reads its values, and what
// stops Next. The API checks every lookup again at the save (its connection, SELECT only).
import type { SourceLookup, SourcePreviewDto, SourceSpec, ValueRef } from "@starterkit/shared/contracts/sources";
import {
  formColumns, KEY_NO, keysPlaceholders, LOOKUP_IDENT, LOOKUP_KEYS_MAX, LOOKUP_NAME, LOOKUP_TABLE_COLUMN, LOOKUP_TIMEOUT_DEFAULT_SECONDS, lookupField, lookupFieldOf, type LookupForm, lookupFormSql,
  type LookupKeyType, LOOKUPS_MAX, lookupTimeoutProblem,
} from "@starterkit/shared/lookups";
import { formatNumber } from "@starterkit/ui/lib/format";
import { lookupSqlOutline } from "@starterkit/shared/lookup-sql";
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

/**
 * Characters a copy and paste brings that nobody sees: every space (no-break and the other Unicode ones included), line
 * breaks, tabs, and the zero-width ones (zero-width space and joiners, word joiner, byte-order mark, soft hyphen).
 */
const HIDDEN = /[\s\u00AD\u180E\u200B-\u200F\u2060-\u2064\uFEFF]/gu;
/** A name as typed, as the lookup keeps it: every hidden character dropped, lower case (a key's `as`, a column, the lookup's name). */
export const normIdent = (v: string) => v.replace(HIDDEN, "").toLowerCase();
/**
 * A query as pasted, made plain for both engines: Unicode spaces become plain spaces and zero-width characters go (a
 * database reads either as part of a name: k.auth_code followed by a zero-width space is another column). Text in
 * quotes is made plain too: such characters never belong in a lookup's SQL.
 */
export const plainSql = (q: string) => q.replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/gu, " ").replace(/[\u00AD\u180E\u200B-\u200D\u2060-\u2064\uFEFF]/gu, "");
/** Why `_k` can't be typed: the app numbers the key rows itself. */
export const KEY_NO_REASON = `${KEY_NO} is added by the app; leave it out.`;
const IDENT_REASON = "Use a-z, 0-9 and _ in lower case, starting with a letter.";
const NAME_REASON = "Use a-z, 0-9 and _ in lower case, starting with a letter, up to 32 characters.";
/** Why `v` can't name a key or a column (the contract's rule, lookupIdent), or null. */
export function identProblem(v: string): string | null {
  if (v === KEY_NO) return KEY_NO_REASON;
  if (LOOKUP_IDENT.test(v)) return null;
  // a character nobody sees is named where it is ("auth_code⎵" has a hidden character at the end)
  const at = [...v].findIndex((c) => !/[!-~]/.test(c) && !/\p{L}|\p{N}/u.test(c));
  if (at >= 0) {
    const chars = [...v];
    const shown = chars.map((c, i) => (i === at ? "⎵" : c)).join("");
    const where = at === chars.length - 1 ? "at the end" : at === 0 ? "at the start" : `after "${chars.slice(0, at).join("")}"`;
    return `"${shown}" has ${chars[at] === " " ? "a space" : "a hidden character"} ${where}. Type the name again: ${IDENT_REASON.charAt(0).toLowerCase()}${IDENT_REASON.slice(1)}`;
  }
  return IDENT_REASON;
}

/** The key type a field of type `t` is sent as: dates as dates, numbers as numbers, the rest (a time too) as text. */
const KEY_TYPE: Partial<Record<SourceSpec["fields"][number]["type"], LookupKeyType>> = { date: "date", integer: "integer", decimal: "decimal" };
/** A key `as` read from the row's field or computed column of that name (any case), its type following the field's; else no row value yet. */
export function keyFromRow(s: SourceSpec, as: string): SourceLookup["keys"][number] {
  const names = rowFields(s);
  const name = names.find((n) => n === as) ?? names.find((n) => n.toLowerCase() === as);
  if (name === undefined) return { as, from: "" };
  const type = KEY_TYPE[s.fields.find((f) => f.name === name)?.type ?? "string"];
  return { as, from: rowRef(name), ...(type ? { type } : {}) };
}

/**
 * `s` with lookup `i`'s keys and columns read from its SQL (SQL mode; the form writes both itself): every `k.<name>` is a
 * key (one already there keeps its row value and type; a new one reads the row's field of that name), the SELECT list's
 * names but `_k` and the keys are its columns. A query that names no key yet keeps the keys; one with an item without a
 * name keeps the columns typed beside it. The stored values of a column that went are dropped (they would refuse the save).
 */
export function syncLookup(s: SourceSpec, i: number): SourceSpec {
  const found = s.lookups?.[i];
  if (!found || found.form) return s;
  // a query pasted before it was made plain as typed (a stored draft) is made plain first
  const l = plainSql(found.query) === found.query ? found : { ...found, query: plainSql(found.query) };
  const o = lookupSqlOutline(l.query);
  const keys = o.keys.length ? o.keys.map((as) => l.keys.find((k) => k.as === as) ?? keyFromRow(s, as)) : l.keys;
  const isKey = new Set(keys.map((k) => k.as));
  let columns = l.columns;
  if (o.columns) {
    const named = o.columns.filter((c) => !isKey.has(c));
    columns = o.unnamed ? [...named, ...l.columns.filter((c) => !named.includes(c) && !isKey.has(c) && c !== KEY_NO)] : named;
  }
  if (l === found && JSON.stringify(keys) === JSON.stringify(l.keys) && columns.join() === l.columns.join()) return s;
  const gone = l.columns.filter((c) => !columns.includes(c));
  let next: SourceSpec = { ...s, lookups: s.lookups!.map((x, j) => (j === i ? { ...l, keys, columns } : x)) };
  for (const c of gone) next = setUse(next, l.name, c, "");
  return next;
}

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
 * What stops Next on the Lookups step, each on its control, by the contract's rules (SourceLookup) so the save never
 * refuses what passed here: a name (`typed`: the names as typed, by the name stored, while they aren't valid yet), a
 * connection not saved yet, a key, the form's table and matched columns, a query without :keys, a column. None without
 * lookups (the step is optional). One reason per control, the first.
 */
export function lookupProblems(s: SourceSpec, typed: Readonly<Record<string, string>> = {}): { id: string; reason: string }[] {
  const out: { id: string; reason: string }[] = [];
  const list = s.lookups ?? [];
  if (list.length > LOOKUPS_MAX) out.push({ id: "src-lookups", reason: `A source takes ${LOOKUPS_MAX} lookups at most.` });
  const names = list.map((l) => typed[l.name] ?? l.name);
  list.forEach((l, i) => {
    const at = (p: string) => ctl(`lookups.${i}.${p}`);
    const name = names[i]!;
    if (!LOOKUP_NAME.test(name)) out.push({ id: at("name"), reason: NAME_REASON });
    else if (names.indexOf(name) !== i) out.push({ id: at("name"), reason: "Another lookup has this name. Use a different one." });
    if (!l.connection) out.push({ id: at("connection"), reason: "Save the connection this lookup asks: test it, then use it." });
    if (!l.keys.length || l.keys.length > LOOKUP_KEYS_MAX) out.push({ id: at("keys"), reason: `Send 1 to ${LOOKUP_KEYS_MAX} key values.` });
    l.keys.forEach((k, j) => {
      const why = identProblem(k.as);
      if (why) out.push({ id: at(`keys.${j}.as`), reason: why });
      else if (l.keys.findIndex((x) => x.as === k.as) !== j) out.push({ id: at(`keys.${j}.as`), reason: "Two keys have this name. Use a different one." });
      if (!k.from.trim()) out.push({ id: at(`keys.${j}.from`), reason: "Choose the row value to send." });
    });
    if (l.timeoutSeconds !== undefined) {
      const why = lookupTimeoutProblem(l.timeoutSeconds);
      if (why) out.push({ id: at("timeoutSeconds"), reason: why });
    }
    const keyNames = new Set(l.keys.map((k) => k.as));
    /** Why the lookup can't bring column `c` (its `n`th), or null: the contract's ident, `_k`, a key, twice. */
    const columnProblem = (c: string, n: number, all: readonly string[]) => identProblem(c) ?? (all.indexOf(c) !== n ? `${c} is listed twice.` : keyNames.has(c) ? `${c} is a key: the answer carries it already, so bring other columns.` : null);
    if (l.form) {
      if (!DB_TABLE_NAME.test(l.form.table)) out.push({ id: at("form.table"), reason: "Enter the table as table or schema.table." });
      l.form.match.forEach((m, j) => { if (!LOOKUP_TABLE_COLUMN.test(m)) out.push({ id: at(`form.match.${j}`), reason: "Enter the table's column this key matches." }); });
      const lower = formColumns(l.form);
      l.form.columns.forEach((c, j) => {
        const why = !LOOKUP_TABLE_COLUMN.test(c) ? `${c} isn't a column name: letters, digits and _.` : columnProblem(lower[j]!, j, lower);
        if (why) out.push({ id: at("form.columns"), reason: why === IDENT_REASON ? `${c}: ${IDENT_REASON}` : why });
      });
    } else {
      const n = keysPlaceholders(l.query);
      if (n !== 1) out.push({ id: at("query"), reason: n ? "Name :keys once in the query." : "Read the keys from :keys, such as FROM :keys k JOIN …." });
      else if (!/(^|[^A-Za-z0-9_])_k\b/.test(l.query)) out.push({ id: at("query"), reason: "Answer k._k, the number of each key row, so each answer row finds its row: SELECT k._k, …." });
      l.columns.forEach((c, j) => {
        const why = columnProblem(c, j, l.columns);
        if (why) out.push({ id: at("columns"), reason: why === IDENT_REASON ? `${c}: ${IDENT_REASON}` : why });
      });
    }
  });
  return out.filter((p, i) => out.findIndex((x) => x.id === p.id) === i);
}

/** The words an error summary names a Lookups control by: "Lookup otorisasi, key 2 name". */
export function lookupErrorLabel(s: Pick<SourceSpec, "lookups">, id: string): string {
  const m = /^src-lookups-(\d+)-(.+)$/.exec(id);
  if (!m) return "Lookups";
  const i = Number(m[1]);
  const part = m[2]!;
  const key = /^keys-(\d+)-(as|from|type)$/.exec(part), match = /^form-match-(\d+)$/.exec(part);
  const what = key ? `key ${Number(key[1]) + 1} ${{ as: "(as)", from: "(row value)", type: "(type)" }[key[2] as "as" | "from" | "type"]}`
    : match ? `key ${Number(match[1]) + 1} table column`
      : ({ name: "name", connection: "connection", required: "without a match", query: "query", columns: "columns", keys: "keys", "form-table": "table", "form-columns": "columns", "form-where": "table rows", "form-pick": "several rows", timeoutSeconds: "query timeout" } as Record<string, string>)[part] ?? part;
  return `Lookup ${s.lookups?.[i]?.name ?? i + 1}, ${what}`;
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

/**
 * The query timeout as typed (whole seconds, digits only): the lookup with it, or without it when it is the default (a
 * spec keeps nothing it didn't need, so a version that never set it hashes as before). Empty = the default.
 */
export function withTimeout(l: SourceLookup, typed: string): SourceLookup {
  const { timeoutSeconds: _drop, ...rest } = l;
  const n = typed === "" ? LOOKUP_TIMEOUT_DEFAULT_SECONDS : Number(typed);
  return n === LOOKUP_TIMEOUT_DEFAULT_SECONDS ? rest : { ...rest, timeoutSeconds: n };
}

type LookupResult = NonNullable<SourcePreviewDto["lookups"]>;
/** A sample row's outcome after the lookups. */
export type SampleOutcome = LookupResult["rows"][number]["outcome"];

/**
 * What Test on the sample gave, in numbers and in one sentence (owner, 3 Dec: "how many rows passed"): every sample row
 * is kept, skipped by a lookup (no match), left out by the conditions, quarantined or read as deleted. The rows skipped
 * are named by their lookup when that is sure (one required lookup, or every skipped row listed), else "by a lookup".
 * The quarantine reasons are grouped with their counts, from the quarantined rows listed (the first 100).
 */
export function sampleTestSummary(spec: Pick<SourceSpec, "lookups">, r: SourcePreviewDto & { lookups: LookupResult }) {
  const lk = r.lookups;
  const required = (spec.lookups ?? []).filter((l) => l.required).map((l) => l.name);
  const listed = lk.rows.filter((x) => x.outcome === "skipped");
  let skippedBy: { name: string | null; count: number }[];
  if (!lk.skipped) skippedBy = [];
  else if (required.length === 1) skippedBy = [{ name: required[0]!, count: lk.skipped }];
  else if (listed.length === lk.skipped) {
    const by = new Map<string, number>();
    for (const x of listed) by.set(x.by ?? "", (by.get(x.by ?? "") ?? 0) + 1);
    skippedBy = [...by].map(([name, count]) => ({ name: name || null, count }));
  } else skippedBy = [{ name: null, count: lk.skipped }];
  const groups = new Map<string, number>();
  for (const q of r.quarantine) {
    for (const [k, v] of Object.entries(q.reasons)) {
      const text = k === "_row" || v.startsWith(k) ? v : `${k}: ${v}`;
      groups.set(text, (groups.get(text) ?? 0) + 1);
    }
  }
  const reasons = [...groups].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
  const parts = [
    `${formatNumber(r.ok)} kept`,
    ...skippedBy.map((x) => `${formatNumber(x.count)} skipped by ${x.name ?? "a lookup"} (no match)`),
    ...(r.skipped ? [`${formatNumber(r.skipped)} left out by the conditions`] : []),
    ...(r.quarantined ? [`${formatNumber(r.quarantined)} quarantined`] : []),
    ...(r.deleted ? [`${formatNumber(r.deleted)} deleted at the source`] : []),
  ];
  const counts: Record<SampleOutcome, number> = { kept: 0, skipped: 0, left_out: 0, quarantined: 0 };
  for (const x of lk.rows) counts[x.outcome]++;
  return {
    sentence: `${formatNumber(r.lines)} sample row${r.lines === 1 ? "" : "s"}: ${parts.join(", ")}`,
    skippedBy, reasons,
    /** The reasons come from the first quarantined rows only (the preview lists 100). */
    reasonsPartial: r.quarantine.length < r.quarantined,
    /** Rows listed per outcome (the row list's filter). */
    counts,
  };
}
