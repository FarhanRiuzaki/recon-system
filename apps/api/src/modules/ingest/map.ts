// A parsed row to the core record (spec §7 steps 2–5, §8): every declared field is typed (coerce.ts), derived values
// run in declared order (cel.ts), then the mapping fills business_date, bday_index, the optional core values and attrs.
// Pure: the business-day calendar and the file name come in as arguments. A bad row gets a reason per column, all of
// them, never the first only.
//
// row_hash = SHA-256 (hex) of the raw row as JSON with its keys sorted (so column order never changes it): the
// dedup key of immutable sources (spec §8). natural_key = the key_fields values joined by U+001F (rendered as in attrs;
// null when the source declares no key fields); a row with an empty or NULL key field is quarantined, so two such rows
// never share a key. A database row's SQL NULL arrives as null, never "" (connectors/): typed it is null like an empty
// cell, but the hash keeps null, so the hash never mistakes NULL for "".
//
// Amount and currency (spec §8): the currency (" idr ", "360" → IDR; unknown → quarantined) comes from its column or the
// spec's fixed `currency`; the amount is read in its unit (amountUnit: declared, else as before the unit existed) and
// scaled per row by that currency's ISO 4217 exponent. A spec saved before both existed and mapping no currency keeps
// the old reading: a decimal field's own scale is its minor unit.
//
// The amount's sign has one source (Plan 3): with direction mapped, the direction ("debit"/"credit", read from the
// codes in directionOf; an empty or unknown one next to an amount is quarantined) and the amount is stored unsigned.
// Direction from a column: a negative amount is quarantined. Direction from CEL (spec §7: often from the amount's own
// sign): the amount's magnitude is stored, and a negative amount on a credit is quarantined. Without direction, the
// amount keeps its own sign. signedAmount gives the signed value the engine uses.
import { RELATIVE_DAY, type FieldSpec, type SourceCondition, type SourceSpec, type ValueRef } from "@starterkit/shared/contracts/sources";
import { amountUnit, CURRENCY_EXPONENT, currencyCode, DIRECTION_HINT, directionOf, toMinor } from "@starterkit/shared/sources";
import { lookupField } from "@starterkit/shared/lookups";
import { celCompiler, type Compiled, compileDerive, runCompiled, runDerive } from "./cel";
import { coerce, DEFAULT_SCALE, DEFAULT_TIMEZONE, formatScaled, localDate, type Value } from "./coerce";

export type Calendar = { bdayIndex(date: string): number };
export type CalendarData = { weekend: number[]; holidays: string[] };
/**
 * `arrivedDate`: the business date of the pull, file or snapshot the row came in (CEL `arrived_date`), for a source
 * whose rows carry no date (owner, 21 Nov); a snapshot's own date, else today in Asia/Jakarta when left out.
 */
export type MapContext = { calendar: Calendar; fileName?: string; arrivedDate?: string; lookup?: LookupValues };
/**
 * A row's lookup values (spec 2026-12-01): per lookup of the spec, its columns' values (text, SQL NULL as null), or null
 * when it found no match; `lookup.<name>.<column>` to the conditions and the mapping. A lookup left out reads as none.
 */
export type LookupValues = Record<string, Record<string, string | null> | null>;
export type CoreRecord = {
  business_date: string;
  bday_index: number;
  amount_minor: bigint | null;
  /** The amount as read, before its unit and currency scaled it, as plain decimal text ("25517.79"); for the preview. */
  amount_text: string | null;
  currency: string | null;
  direction: string | null;
  event_time: string | null;
  ext_ref: string | null;
  account_ref: string | null;
  attrs: Record<string, string | boolean | null>;
  row_hash: string;
  natural_key: string | null;
};
/** `left`: the source's conditions (spec.keep) leave the row out: neither a record nor quarantined, only counted. */
export type MapResult = { ok: true; record: CoreRecord } | { ok: false; reasons: Record<string, string>; left?: true };

/** `today`, `today-N`, `today+N` → that day from `today`; any other text as typed. */
function relDay(value: string, today: string): string {
  const m = RELATIVE_DAY.exec(value.trim());
  if (!m) return value.trim();
  const n = m[2] ? Number(m[2]) * (m[1] === "-" ? -1 : 1) : 0;
  return new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
/** A typed value and a condition's value as two comparable things, or null when the value can't be read as the column's type. */
function comparable(v: Exclude<Value, null>, value: string, f: FieldSpec | undefined, today: string): [number | bigint | string, number | bigint | string] | null {
  const type = f?.type ?? "string";
  if (type === "integer" || type === "decimal") {
    const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(value.replace(/,/g, "").trim());
    if (!m || typeof v !== "bigint") return null;
    const scale = type === "decimal" ? f?.format?.scale ?? DEFAULT_SCALE : 0;
    const frac = (m[3] ?? "").padEnd(scale, "0");
    if (frac.length > scale) return null;
    return [v, BigInt(`${m[1]}${m[2]}${frac}`)];
  }
  if (type === "date") { const d = relDay(value, today); return ISO_DATE.test(d) ? [String(v), d] : null; }
  if (type === "datetime") {
    const d = relDay(value, today);
    // a day alone is its start in Asia/Jakarta
    const t = Date.parse(ISO_DATE.test(d) ? `${d}T00:00:00+07:00` : d);
    return Number.isNaN(t) ? null : [Date.parse(String(v)), t];
  }
  return [String(v).trim().toLowerCase(), value.trim().toLowerCase()];
}
/** Whether `v` (the column's typed value) meets condition `c`: an empty value meets only is empty, is not, none of. */
export function holds(c: SourceCondition, v: Value | undefined, f: FieldSpec | undefined, today: string): boolean {
  const empty = v === null || v === undefined || v === "";
  if (c.op === "is_null") return empty;
  if (c.op === "not_null") return !empty;
  if (empty) return c.op === "ne" || c.op === "not_in";
  const is = (value: string) => { const p = comparable(v, value, f, today); return p !== null && p[0] === p[1]; };
  if (c.op === "eq") return is(c.value);
  if (c.op === "ne") return !is(c.value);
  if (c.op === "in") return c.values.some(is);
  if (c.op === "not_in") return !c.values.some(is);
  const p = comparable(v, (c as { value: string }).value, f, today);
  if (!p) return false;
  const [a, b] = p;
  return c.op === "gt" ? a > b : c.op === "gte" ? a >= b : c.op === "lt" ? a < b : a <= b;
}

const DAY = 86_400_000;
const dayOf = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / DAY);
const isoWeekday = (day: number) => (((day + 3) % 7) + 7) % 7 + 1; // 1970-01-01 (day 0) was a Thursday

/**
 * bday_index = the number of business days since 1970-01-01 up to and including the date; a weekend day or holiday
 * has the index of the business day before it. Two business days apart = indexes apart by 2.
 */
export function makeCalendar(c: CalendarData): Calendar {
  const off = new Set(c.weekend);
  const holidays = [...new Set(c.holidays.map(dayOf))].filter((d) => d >= 1 && !off.has(isoWeekday(d))).sort((a, b) => a - b);
  const memo = new Map<string, number>();
  return {
    bdayIndex(date) {
      let v = memo.get(date);
      if (v === undefined) {
        const d = dayOf(date);
        let weekend = Math.floor(d / 7) * off.size;
        for (let k = Math.floor(d / 7) * 7 + 1; k <= d; k++) if (off.has(isoWeekday(k))) weekend++;
        v = d - weekend - holidays.filter((h) => h <= d).length;
        if (memo.size > 50_000) memo.clear();
        memo.set(date, v);
      }
      return v;
    },
  };
}

const realIso = (iso: string) => { const t = Date.parse(`${iso}T00:00:00Z`); return !Number.isNaN(t) && new Date(t).toISOString().startsWith(iso); };

/** The date in a file name as yyyymmdd (act20261102.txt → 2026-11-02), or null when there is no real date. */
export function fileDateOf(name: string): string | null {
  for (const m of name.matchAll(/(?<!\d)(\d{4})(\d{2})(\d{2})(?!\d)/g)) {
    const iso = `${m[1]}-${m[2]}-${m[3]}`;
    if (realIso(iso)) return iso;
  }
  return null;
}

type Prepared = {
  fields: FieldSpec[]; derive: [string, Compiled][]; cel: Map<string, Compiled>;
  /** Each lookup's keys: their `as` name and compiled `from` (over the row after derive). */
  keys: { name: string; keys: { as: string; from: Compiled }[] }[];
};
const prepared = new WeakMap<SourceSpec, Prepared>();

/**
 * The mapping's expressions read what derive reads and, as `lookup.<name>.<column>`, the row's lookup values (a map:
 * a lookup without a match reads its columns as null). Derive and a lookup's keys run before the lookups, so they don't.
 */
const compileMapping = celCompiler([["row", "map"], ["file_name", "string"], ["file_date", "string"], ["arrived_date", "string"], ["lookup", "map"]]);

/** Every CEL expression of a spec with its path and its compiler: derive, the lookups' keys (row only), the mapping (lookups too). */
const celExprs = (spec: SourceSpec): [string, string, (e: string) => Compiled | { error: string }][] => {
  const { attrs, customer: _customer, ...core } = spec.mapping;
  const refs: [string, ValueRef | undefined][] = [...Object.entries(core), ...Object.entries(attrs).map(([k, r]): [string, ValueRef] => [`attrs.${k}`, r])];
  return [
    ...Object.entries(spec.derive).map(([k, e]): [string, string, typeof compileDerive] => [`derive.${k}`, e, compileDerive]),
    ...(spec.lookups ?? []).flatMap((l, i) => l.keys.map((k, j): [string, string, typeof compileDerive] => [`lookups.${i}.keys.${j}.from`, k.from, compileDerive])),
    ...refs.flatMap(([k, r]): [string, string, typeof compileMapping][] => (r && "cel" in r ? [[`mapping.${k}`, r.cel, compileMapping]] : [])),
  ];
};

/** The first CEL expression of a spec that can't be used: "derive.net: <why>", or null. Run when a spec is saved. */
export function specCelError(spec: SourceSpec): string | null {
  for (const [path, expr, compile] of celExprs(spec)) {
    const c = compile(expr);
    if ("error" in c) return `${path}: ${c.error}`;
  }
  return null;
}

function prepare(spec: SourceSpec): Prepared {
  let p = prepared.get(spec);
  if (!p) {
    const must = (e: string, compile: (e: string) => Compiled | { error: string } = compileDerive) => {
      const c = compile(e);
      if ("error" in c) throw new Error(`Invalid CEL in the spec: ${c.error}`);
      return c;
    };
    const { attrs, customer: _customer, ...core } = spec.mapping;
    const mapping = [...Object.values(core), ...Object.values(attrs)].flatMap((r) => (r && "cel" in r ? [r.cel] : []));
    p = {
      fields: spec.fields, derive: Object.entries(spec.derive).map(([k, e]) => [k, must(e)]), cel: new Map(mapping.map((e) => [e, must(e, compileMapping)])),
      keys: (spec.lookups ?? []).map((l) => ({ name: l.name, keys: l.keys.map((k) => ({ as: k.as, from: must(k.from) })) })),
    };
    prepared.set(spec, p);
  }
  return p;
}

/** A value as it is stored in attrs and the natural key: decimals as plain decimal text, integers as text. */
function render(v: Value, f?: FieldSpec): string | boolean | null {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  return f?.type === "decimal" ? formatScaled(v, f.format?.scale ?? DEFAULT_SCALE) : v.toString();
}
const cleanText = (raw: string, f: FieldSpec) => {
  const t = f.trim ? raw.trim() : raw;
  return f.case === "upper" ? t.toUpperCase() : f.case === "lower" ? t.toLowerCase() : t;
};
const sha256 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
const INT64_MAX = 9223372036854775807n;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A row's first steps (toRecord and lookupKeysOf share them): every declared field typed, the conditions on columns,
 * the computed columns in order. `left`: a column's condition leaves it out; `reasons`: a column can't be typed (the
 * computed ones not run then); else the typed values and the row as expressions read it, `reasons` holding the
 * computed columns that failed.
 */
type Staged = {
  kind: "ok"; p: Prepared; typed: Record<string, Value>; row: Record<string, string>; byName: Map<string, FieldSpec>; reasons: Record<string, string>;
  vars: () => DeriveVarsLike; fileDate: string | null; leaves: (ready: (n: string) => boolean) => boolean; keep: SourceCondition[];
};
type DeriveVarsLike = { row: Record<string, string>; file_name: string; file_date: string; arrived_date: string };
function stage(raw: Record<string, string | null>, spec: SourceSpec, ctx: MapContext): { kind: "left" } | { kind: "bad"; reasons: Record<string, string> } | Staged {
  const p = prepare(spec);
  const reasons: Record<string, string> = {};
  const typed: Record<string, Value> = {};
  const byName = new Map<string, FieldSpec>(p.fields.map((f) => [f.name, f]));
  const row: Record<string, string> = {};
  for (const f of p.fields) {
    const text = raw[f.name] ?? "";
    const r = coerce(text, f);
    if (r.ok) { typed[f.name] = r.value; row[f.name] = cleanText(text, f); } else reasons[f.name] = r.reason;
  }
  // ponytail: a pull or file is dated the day it is mapped, so a row mapped after midnight lands on the next day; a
  // source that needs the day before uses a snapshot (dated by its run) or a date column
  const arrived = ctx.arrivedDate ?? localDate(new Date().toISOString(), DEFAULT_TIMEZONE);
  // the source's conditions (owner, 21 Nov: load a clean data mart): a row they leave out is never a record, nor
  // quarantined for a column it fails, whatever else it holds; a column's condition first, a computed column's after it,
  // a lookup's last (once the row has its lookup values)
  const keep = spec.keep ?? [];
  const leaves = (ready: (n: string) => boolean) => keep.some((c) => ready(c.field) && !holds(c, typed[c.field], byName.get(c.field), arrived));
  if (keep.length && leaves((n) => byName.has(n) && !(n in reasons))) return { kind: "left" };
  if (Object.keys(reasons).length) return { kind: "bad", reasons };

  const fileDate = ctx.fileName ? fileDateOf(ctx.fileName) : null;
  const vars = () => ({ row, file_name: ctx.fileName ?? "", file_date: fileDate ?? "", arrived_date: arrived });
  for (const [name, c] of p.derive) {
    const r = runDerive(c, vars());
    if (!r.ok) { reasons[name] = `${name}: ${r.reason}`; continue; }
    const s = typeof r.value === "string" ? r.value : String(r.value);
    typed[name] = s;
    row[name] = s;
  }
  return { kind: "ok", p, typed, row, byName, reasons, vars, fileDate, leaves, keep };
}

/**
 * The key values a row sends to each lookup of the spec (spec 2026-12-01 §3: each key's `from` over the row after the
 * computed columns): null when the row never reaches the lookups (a condition on a column or a computed column leaves
 * it out, or a column or computed column can't be read: toRecord says which); `reasons` when a key can't be made (the
 * row is quarantined). A lookup with an empty key value gets null: it is not asked, and reads as no match.
 */
export function lookupKeysOf(raw: Record<string, string | null>, spec: SourceSpec, ctx: MapContext):
  null | { reasons: Record<string, string> } | { keys: Record<string, string[] | null> } {
  const st = stage(raw, spec, ctx);
  if (st.kind !== "ok" || Object.keys(st.reasons).length) return null;
  if (st.keep.length && st.leaves((n) => !st.byName.has(n) && n in st.typed)) return null;
  const reasons: Record<string, string> = {};
  const keys: Record<string, string[] | null> = {};
  for (const l of st.p.keys) {
    const vals: string[] = [];
    let empty = false;
    for (const k of l.keys) {
      const r = runDerive(k.from, st.vars());
      const v = !r.ok ? null : r.value === null || r.value === undefined ? "" : typeof r.value === "string" ? r.value : String(r.value);
      if (!r.ok) reasons[`lookup.${l.name}`] = `lookup.${l.name}: key ${k.as}: ${r.reason}`;
      else if (v === "") empty = true;
      else vals.push(v!);
    }
    keys[l.name] = empty ? null : vals;
  }
  return Object.keys(reasons).length ? { reasons } : { keys };
}

/** The business date a mapped value `r` (of field `r.f`, or an expression's) gives, or why it gives none. */
function dateOfValue(r: { v: Value | number; f?: FieldSpec }, ref: ValueRef, fileDate: string | null): { date: string } | { why: string } {
  if (r.f?.type === "datetime" && typeof r.v === "string") {
    try { return { date: localDate(r.v, r.f.format?.timezone ?? DEFAULT_TIMEZONE) }; } catch { return { why: `unknown time zone "${r.f.format?.timezone}"` }; }
  }
  if (typeof r.v === "string" && ISO_DATE.test(r.v) && realIso(r.v)) return { date: r.v };
  // an ISO date and time from an expression (a JSON value): its date in Asia/Jakarta
  if (typeof r.v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(r.v) && !Number.isNaN(Date.parse(r.v))) return { date: localDate(new Date(r.v).toISOString(), DEFAULT_TIMEZONE) };
  if (r.v === "" && "cel" in ref && ref.cel.includes("file_date") && !fileDate) return { why: "the file name has no date (yyyymmdd)" };
  return { why: r.v === null || r.v === "" ? "is empty" : `not a date (${JSON.stringify(String(r.v))})` };
}

const keepless = new WeakMap<SourceSpec, SourceSpec>();
/**
 * The business date the mapping gives raw row `raw` (Count all rows, limited to one date), before any lookup (a business
 * date never comes from one): null when the row has none (a column it can't read, a computed column that failed, a
 * value that isn't a date), whatever the conditions (Rows to load) say.
 */
export function businessDateOf(raw: Record<string, string | null>, spec: SourceSpec, ctx: MapContext): string | null {
  const ref = spec.mapping.business_date;
  // a column: read on its own, so a row that fails on another column (quarantined later) still has its date
  const col = "field" in ref ? spec.fields.find((f) => f.name === ref.field) : undefined;
  if (col) {
    const c = coerce(raw[col.name] ?? "", col);
    if (!c.ok) return null;
    const d = dateOfValue({ v: c.value, f: col }, ref, ctx.fileName ? fileDateOf(ctx.fileName) : null);
    return "date" in d ? d.date : null;
  }
  // an expression or a computed column: over the row after its computed columns, the spec without its conditions (one
  // per spec, so its expressions compile once): a row they leave out still has its date
  let free = keepless.get(spec);
  if (!free) { free = { ...spec, keep: [] }; keepless.set(spec, free); }
  const st = stage(raw, free, { ...ctx, lookup: undefined });
  if (st.kind !== "ok") return null;
  let r: { v: Value | number; f?: FieldSpec };
  if ("field" in ref) {
    if (ref.field in st.reasons) return null;
    r = { v: st.typed[ref.field] ?? null, f: st.byName.get(ref.field) };
  } else {
    const out = runCompiled(st.p.cel.get(ref.cel)!, { ...st.vars(), lookup: {} });
    if (!out.ok) return null;
    const v = out.value;
    if (typeof v !== "string" && typeof v !== "bigint" && typeof v !== "boolean" && typeof v !== "number") return null;
    r = { v };
  }
  const d = dateOfValue(r, ref, st.fileDate);
  return "date" in d ? d.date : null;
}

export function toRecord(raw: Record<string, string | null>, spec: SourceSpec, ctx: MapContext): MapResult {
  const st = stage(raw, spec, ctx);
  if (st.kind === "left") return { ok: false, reasons: {}, left: true };
  if (st.kind === "bad") return { ok: false, reasons: st.reasons };
  const { p, typed, byName, reasons, fileDate, leaves, keep } = st;
  // the row's lookup values as fields (text; none without a match), read by the conditions and the mapping
  const lookup: Record<string, Record<string, string | null>> = {};
  for (const l of spec.lookups ?? []) {
    const got = ctx.lookup?.[l.name] ?? null;
    lookup[l.name] = Object.fromEntries(l.columns.map((c) => [c, got?.[c] ?? null]));
    for (const c of l.columns) typed[lookupField(l.name, c)] = got?.[c] ?? null;
  }
  const vars = () => ({ ...st.vars(), lookup });
  if (keep.length && leaves((n) => !byName.has(n) && n in typed)) return { ok: false, reasons: {}, left: true };
  for (const k of spec.key_fields) if (typed[k] === null || typed[k] === "" || typed[k] === undefined) reasons[k] = `${k} is required (a key field)`;
  if (Object.keys(reasons).length) return { ok: false, reasons };

  /** The value a mapping ref points to (a CEL result keeps bigint/boolean/string), or a reason. */
  const resolve = (key: string, ref: ValueRef): { v: Value | number; f?: FieldSpec } | string => {
    if ("field" in ref) return { v: typed[ref.field] ?? null, f: byName.get(ref.field) };
    const r = runCompiled(p.cel.get(ref.cel)!, vars());
    if (!r.ok) return `${key}: ${r.reason}`;
    const v = r.value;
    // null only from an expression reading lookup values (an optional lookup without a match, a NULL in its answer):
    // a row value is never null, so any other null is a fault of the expression, quarantined as it always was
    if (v === null && spec.lookups?.length && /\blookup\b/.test(ref.cel)) return { v: null };
    return typeof v === "string" || typeof v === "bigint" || typeof v === "boolean" || typeof v === "number" ? { v } : `${key}: the expression has no value`;
  };
  const fail = (key: string, why: string) => { reasons[key] = `${key}: ${why}`; return null; };
  const str = (key: string, ref?: ValueRef): string | null => {
    if (!ref) return null;
    const r = resolve(key, ref);
    if (typeof r === "string") return fail(key, r.slice(key.length + 2));
    return r.v === null ? null : String(typeof r.v === "number" ? r.v : render(r.v as Value, r.f));
  };

  const m = spec.mapping;
  let business_date = "";
  {
    const r = resolve("business_date", m.business_date);
    if (typeof r === "string") reasons.business_date = r;
    else {
      const d = dateOfValue(r, m.business_date, fileDate);
      if ("date" in d) business_date = d.date; else fail("business_date", d.why);
    }
  }

  let currency: string | null = spec.currency ?? null;
  const ccyKey = m.currency && "field" in m.currency ? m.currency.field : "currency";
  if (m.currency) {
    const c = str("currency", m.currency);
    currency = c === null ? null : currencyCode(c);
    if (c !== null && !currency) reasons[ccyKey] = `${ccyKey}: ${JSON.stringify(c)} is not a currency code`;
  }
  let amount_minor: bigint | null = null, amount_text: string | null = null;
  if (m.amount_minor) {
    const ref = m.amount_minor;
    const key = "field" in ref ? ref.field : "amount_minor";
    const r = resolve("amount_minor", ref);
    const no = (why: string, v: unknown) => { reasons[key] = `${key}: ${why} (${JSON.stringify("field" in ref ? raw[key] ?? "" : String(v))})`; };
    // the amount as a bigint at `scale` places: a decimal field's value, an integer, or a CEL int or decimal text
    let n: bigint | null = null, scale = 0;
    if (typeof r === "string") reasons[key] = r;
    else if (typeof r.v === "bigint") { n = r.v; scale = r.f?.type === "decimal" ? r.f.format?.scale ?? DEFAULT_SCALE : 0; }
    else if (typeof r.v === "string" && /^[+-]?\d+(\.\d+)?$/.test(r.v)) { const [i, f = ""] = r.v.split("."); n = BigInt(i! + f); scale = f.length; }
    else if (r.v !== null) no("not a number", r.v);
    if (n !== null) amount_text = formatScaled(n, scale);
    if (n !== null && !reasons[ccyKey]) {
      const unit = amountUnit(spec)!;
      // a spec saved before currencies existed maps none: the field's own scale is its minor unit, as it was then
      const legacy = !m.currency && spec.currency === undefined;
      if (unit === "major" && !currency && !legacy) no("no currency on this row to scale it by", n);
      else {
        const x = toMinor(n, scale, unit, currency ? CURRENCY_EXPONENT[currency]! : scale, currency ?? "");
        if ("why" in x) no(x.why, typeof r === "string" ? n : r.v);
        else if (x.v > INT64_MAX || x.v < -INT64_MAX - 1n) no("out of range for a bigint column", n);
        else amount_minor = x.v;
      }
    }
  }
  let event_time: string | null = null;
  if (m.event_time) {
    const r = resolve("event_time", m.event_time);
    if (typeof r === "string") reasons.event_time = r;
    else if (typeof r.v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(r.v) && !Number.isNaN(Date.parse(r.v))) event_time = new Date(r.v).toISOString();
    else if (r.v !== null) fail("event_time", `not a date-time (${JSON.stringify(String(r.v))})`);
  }
  let direction = str("direction", m.direction);
  const dirKey = m.direction && "field" in m.direction ? m.direction.field : "direction";
  if (m.direction && !reasons[dirKey] && !reasons.direction) {
    const d = direction === null ? null : directionOf(direction);
    if (direction !== null && !d) reasons[dirKey] = `${dirKey}: ${JSON.stringify(direction)} is not a debit or a credit (${DIRECTION_HINT})`;
    else if (d === null && amount_minor !== null) reasons[dirKey] = `${dirKey}: is empty; the amount's sign comes from it`;
    direction = d;
  }
  if (m.direction && amount_minor !== null && amount_minor < 0n) {
    const key = "field" in m.amount_minor! ? m.amount_minor.field : "amount_minor";
    const read = JSON.stringify("field" in m.amount_minor! ? raw[key] ?? "" : String(amount_minor));
    // a direction read from a column carries the sign, so the amount must be unsigned; one a CEL expression computes
    // (often from the amount's own sign) leaves the amount's magnitude, unless the sign says the opposite of it
    if ("field" in m.direction) reasons[key] = `${key}: negative, but direction is mapped; the sign comes from direction (${read})`;
    else if (direction === "credit") reasons[key] = `${key}: negative, but the row is a credit (${read})`;
    else amount_minor = -amount_minor;
  }
  const ext_ref = str("ext_ref", m.ext_ref), account_ref = str("account_ref", m.account_ref);
  const attrs: CoreRecord["attrs"] = {};
  for (const [k, ref] of Object.entries(m.attrs)) {
    const r = resolve(`attrs.${k}`, ref);
    if (typeof r === "string") reasons[`attrs.${k}`] = r;
    else attrs[k] = typeof r.v === "number" ? String(r.v) : render(r.v, r.f);
  }
  if (Object.keys(reasons).length) return { ok: false, reasons };

  const natural_key = spec.key_fields.length
    ? spec.key_fields.map((k) => String(render(typed[k]!, byName.get(k)))).join("\u001f") : null;
  const sorted = Object.fromEntries(Object.entries(raw).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return {
    ok: true,
    record: { business_date, bday_index: ctx.calendar.bdayIndex(business_date), amount_minor, amount_text, currency, direction, event_time, ext_ref, account_ref, attrs, row_hash: hashOf(sorted, spec, lookup), natural_key },
  };
}

/**
 * row_hash: the raw row (keys sorted), and for a mutable source with lookups its lookup values too (spec 2026-12-01),
 * so the same row read again with another answer (a value that changed, an optional lookup that now matches) is a new
 * version replacing the record. An immutable source keeps the raw row's hash: its records are never replaced, so another
 * answer on a re-read would only add the same transaction twice; its first answer stays, kept with its raw row.
 */
function hashOf(sorted: Record<string, string | null>, spec: SourceSpec, lookup: Record<string, Record<string, string | null>>): string {
  return sha256(spec.mutable && spec.lookups?.length ? JSON.stringify([sorted, (spec.lookups ?? []).map((l) => [l.name, lookup[l.name] ?? null])]) : JSON.stringify(sorted));
}

/**
 * The natural key of a row of a mutable source (the key fields typed, computed ones run), as toRecord writes it, or the
 * reasons a key field can't be read; null for a source without key fields. A row that no longer passes the source's
 * conditions or a required lookup voids its key's record with it (owner, 2 Dec), as a deleted row does.
 */
export function naturalKeyOf(raw: Record<string, string | null>, spec: SourceSpec, ctx: MapContext): null | { ok: true; natural_key: string; row_hash: string } | { ok: false; reasons: Record<string, string> } {
  return spec.key_fields.length ? keyOfRow(raw, spec, ctx) : null;
}

/**
 * A row deleted at the source (the spec's `deleted_when`, a date or time column of a mutable source): null when it
 * isn't (no such column, or the column is empty). A deleted row only voids its key's record, so only the marker and the
 * key are read (its key fields typed, computed ones run): never the mapping or the conditions, so a soft delete that
 * blanks the amount or the date still voids. `reasons` = the marker or a key field can't be read (quarantined, as a
 * record would be). `row_hash` as toRecord's.
 */
export function deletedRow(raw: Record<string, string | null>, spec: SourceSpec, ctx: MapContext):
  null | { ok: true; natural_key: string; row_hash: string } | { ok: false; reasons: Record<string, string> } {
  const marker = spec.mutable ? spec.deleted_when?.field : undefined;
  const mf = marker ? spec.fields.find((f) => f.name === marker) : undefined;
  if (!mf || !spec.key_fields.length) return null;
  const text = raw[mf.name] ?? "";
  if (!text.trim()) return null;
  const m = coerce(text, mf);
  if (!m.ok) return { ok: false, reasons: { [mf.name]: m.reason } };
  if (m.value === null) return null;
  return keyOfRow(raw, spec, ctx);
}

/** The natural key of `raw` (only its key fields typed, computed ones run) and its raw hash, or why a key field can't be read. */
function keyOfRow(raw: Record<string, string | null>, spec: SourceSpec, ctx: MapContext): { ok: true; natural_key: string; row_hash: string } | { ok: false; reasons: Record<string, string> } {
  const p = prepare(spec);
  const byName = new Map<string, FieldSpec>(p.fields.map((f) => [f.name, f]));
  const keys = new Set(spec.key_fields);
  const reasons: Record<string, string> = {};
  const typed: Record<string, Value> = {};
  const row: Record<string, string> = {};
  for (const f of p.fields) {
    const t = raw[f.name] ?? "";
    const r = coerce(t, f);
    if (r.ok) { typed[f.name] = r.value; row[f.name] = cleanText(t, f); } else if (keys.has(f.name)) reasons[f.name] = r.reason;
  }
  if (spec.key_fields.some((k) => Object.hasOwn(spec.derive, k))) {
    const fileDate = ctx.fileName ? fileDateOf(ctx.fileName) : null;
    const arrived = ctx.arrivedDate ?? localDate(new Date().toISOString(), DEFAULT_TIMEZONE);
    for (const [name, c] of p.derive) {
      const r = runDerive(c, { row, file_name: ctx.fileName ?? "", file_date: fileDate ?? "", arrived_date: arrived });
      if (!r.ok) { if (keys.has(name)) reasons[name] = `${name}: ${r.reason}`; continue; }
      const v = typeof r.value === "string" ? r.value : String(r.value);
      typed[name] = v;
      row[name] = v;
    }
  }
  for (const k of spec.key_fields) if (!reasons[k] && (typed[k] === null || typed[k] === "" || typed[k] === undefined)) reasons[k] = `${k} is required (a key field)`;
  if (Object.keys(reasons).length) return { ok: false, reasons };
  const sorted = Object.fromEntries(Object.entries(raw).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return {
    ok: true, row_hash: sha256(JSON.stringify(sorted)),
    natural_key: spec.key_fields.map((k) => String(render(typed[k]!, byName.get(k)))).join("\u001f"),
  };
}

/**
 * The amount with its sign (Plan 3: the engine's one rule): negated for a debit, else as stored; null without an
 * amount. The direction is read through directionOf, so a raw code stored before directions were normalised counts too.
 */
export const signedAmount = (r: { amount_minor: bigint | null; direction: string | null }): bigint | null =>
  r.amount_minor === null ? null : r.direction !== null && directionOf(r.direction) === "debit" ? -r.amount_minor : r.amount_minor;
