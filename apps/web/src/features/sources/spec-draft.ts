// What the source wizard and the version page compute from a spec, without React: the columns of a text sample, the
// field type a database column starts as, the field an API error names, and a version's changes against another.
// The API checks every spec again (refines, CEL, kind, calendar); this only shapes what the user edits and reads.
import type { FieldSpec, LookupConnectionDto, SourceColumnsDto, SourceCondition, SourceLookup, SourceSpec, ValueRef } from "@starterkit/shared/contracts/sources";
import { LOOKUP_TIMEOUT_DEFAULT_SECONDS } from "@starterkit/shared/lookups";
import { amountUnit, type AmountUnit, ATTR_NAME, type DbEngine, type FIELD_TYPES } from "@starterkit/shared/sources";
import { APP_TIME_ZONE_LABEL, formatNumber } from "@starterkit/ui/lib/format";
import { lookbackText, readWhenValue, scheduleText, specWatermarkKind, type WatermarkKind } from "./source-text";

export type FieldType = (typeof FIELD_TYPES)[number];
export const TYPE_LABEL: Record<FieldType, string> = {
  string: "Text", integer: "Whole number", decimal: "Decimal", date: "Date", datetime: "Date and time", boolean: "Yes or no",
};
/** The expression a business date taken from the file name is (CEL variable `file_date`). */
export const FILE_DATE = { cel: "file_date" } satisfies ValueRef;
/** A business date for rows that carry none: the day they arrive (a snapshot's own date; CEL variable `arrived_date`). */
export const ARRIVED_DATE = { cel: "arrived_date" } satisfies ValueRef;

const colName = (i: number, n: number) => `col_${String(i + 1).padStart(Math.max(2, String(n).length), "0")}`;

/** The cells of one line split on `delimiter`, a `quote` character (null = none) keeping delimiters inside it. */
function cells(line: string, delimiter: string, quote: string | null): string[] {
  const out: string[] = [];
  let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote && ch === quote) {
      if (quoted && line[i + 1] === quote) { cur += ch; i++; } else quoted = !quoted;
    } else if (ch === delimiter && !quoted) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * The column names of a text sample: its header's names (trimmed; an empty or repeated one becomes col_NN) or, without a
 * header, col_01 … col_N from the first line. An empty sample has none.
 */
export function sampleColumns(sample: string, delimiter: string, quote: string | null, header: boolean): string[] {
  const first = sample.replace(/^﻿/, "").split(/\r?\n/).find((l) => l.trim() !== "");
  if (first === undefined) return [];
  const row = cells(first, delimiter, quote);
  if (!header) return row.map((_, i) => colName(i, row.length));
  const seen = new Set<string>();
  return row.map((c, i) => {
    const name = c.trim();
    const pick = name && !seen.has(name) ? name : colName(i, row.length);
    seen.add(pick);
    return pick;
  });
}

/** At most `max` bytes of a sample, cut at a line end (the preview's body holds the spec too, under the 64 KB limit). */
export function sampleHead(sample: string, max = 32 * 1024): { text: string; cut: boolean } {
  const bytes = new TextEncoder().encode(sample);
  if (bytes.length <= max) return { text: sample, cut: false };
  const head = new TextDecoder().decode(bytes.slice(0, max));
  const end = head.lastIndexOf("\n");
  return { text: end > 0 ? head.slice(0, end + 1) : head, cut: true };
}

/**
 * The field type a database column starts as (the user corrects it): whole numbers, decimals with their scale, dates,
 * timestamps and booleans; anything else text. `note` = why the user may want to change it: SQL Server sends float and
 * real in scientific notation, so they start as text.
 */
export function fieldTypeOf(engine: DbEngine, native: string): { type: FieldType; scale?: number; note?: string } {
  const t = native.toLowerCase().trim();
  const num = /^(?:numeric|decimal|number)\s*\(\s*(\d+)\s*(?:,\s*(-?\d+)\s*)?\)/.exec(t);
  if (num) {
    const scale = Number(num[2] ?? 0);
    return scale > 0 ? { type: "decimal", scale: Math.min(scale, 18) } : { type: "integer" };
  }
  if (/^(?:big|small|tiny|medium)?int(?:eger)?\b|^int[248]\b|^(?:big|small)?serial\b/.test(t)) return { type: "integer" };
  if (/^(?:small)?money\b/.test(t)) return { type: "decimal", scale: 4 };
  if (/^(?:float|real|double|binary_float|binary_double)\b/.test(t)) {
    return engine === "mssql" ? { type: "string", note: "SQL Server sends float and real in scientific notation (1.5E+2). Keep it as text, or cast it to decimal in a custom SELECT." } : { type: "string" };
  }
  if (/^date$/.test(t)) return { type: "date" };
  if (/^(?:timestamp|datetime|datetime2|datetimeoffset|smalldatetime)\b/.test(t)) return { type: "datetime" };
  if (/^(?:bool|boolean|bit)$/.test(t)) return { type: "boolean" };
  return { type: "string" };
}

/** A database table's columns as the fields they start as: the detected type, empty allowed when the column allows NULL. */
export function fieldsOfColumns(engine: DbEngine, columns: SourceColumnsDto["columns"]): FieldSpec[] {
  return columns.map((c) => {
    const t = fieldTypeOf(engine, c.type);
    return { name: c.name, type: t.type, nullable: c.nullable ?? true, trim: t.type === "string", ...(t.scale !== undefined ? { format: { scale: t.scale } } : {}) };
  });
}

/**
 * `next` fields merged into `kept`: a field of the same name keeps the user's settings, a new one comes in as detected,
 * one that is gone is dropped (a pull of a column the source lacks fails). Order follows `next`.
 */
export function mergeFields(kept: readonly FieldSpec[], next: readonly FieldSpec[]): FieldSpec[] {
  const by = new Map(kept.map((f) => [f.name, f]));
  return next.map((f) => by.get(f.name) ?? f);
}

/**
 * The field an API error names ("Check mapping.amount_minor: …", "Check the expression at derive.net: …"), as its
 * path and the reason after it; null for an error that names no field.
 */
export function fieldError(message: string): { path: string; reason: string } | null {
  const m = /^Check (?:the expression at )?((?:fields|mapping|derive|key_fields|deleted_when|keep|input|health|mutable|calendar|currency|lookups)(?:\.[^:\s]+)*): ([\s\S]+)$/.exec(message);
  return m ? { path: m[1]!, reason: m[2]! } : null;
}

const PATH_LABEL: Record<string, string> = {
  "input.watermark.column": "Watermark column", "input.watermark.id_columns": "Id columns", "input.lookback_seconds": "Look back", "input.lookback_ids": "Look back", "input.table": "Table", "input.query": "SELECT",
  "input.schedule": "Schedule", "input.path": "Folder", "input.pattern": "File name pattern", currency: "Currency", key_fields: "Match key", deleted_when: "Deleted rows", "deleted_when.field": "Deleted rows",
  "mapping.business_date": "Business date", "mapping.amount_minor": "Amount", "mapping.currency": "Currency", "mapping.direction": "Direction",
  "mapping.event_time": "Event time", "mapping.ext_ref": "Reference", "mapping.account_ref": "Account",
};
/**
 * A refused spec's reason as a sentence a person can act on: a short reason ("Required.", "Pick one of …") says which
 * setting it is about ("Watermark column: required."); a written one stands as it is.
 */
export function fieldMessage(e: { path: string; reason: string }, fields: readonly FieldSpec[] = []): string {
  if (!/^(Required|Pick one of)\b/.test(e.reason)) return e.reason;
  const col = /^fields\.(\d+)\.(\w+)/.exec(e.path), cond = /^keep\.(\d+)/.exec(e.path);
  const label = PATH_LABEL[e.path] ?? (col ? `${fields[Number(col[1])]?.name ?? `Column ${Number(col[1]) + 1}`}, ${col[2]}` : cond ? `Condition ${Number(cond[1]) + 1}` : e.path);
  return `${label}: ${e.reason.charAt(0).toLowerCase()}${e.reason.slice(1)}`;
}

const refText = (r: ValueRef | undefined): string | null => (!r ? null : "field" in r ? r.field : r.cel === FILE_DATE.cel ? "the file name's date" : r.cel === ARRIVED_DATE.cel ? "the day it arrives" : `expression ${r.cel}`);
/** A field as the diff reads it: "Decimal, 2 places, never empty". */
export function fieldText(f: FieldSpec): string {
  const fmt = f.format;
  return [
    TYPE_LABEL[f.type],
    f.type === "decimal" ? `${fmt?.scale ?? 2} places` : null,
    fmt?.date ? `format ${fmt.date}` : null,
    fmt?.timezone ? fmt.timezone : null,
    fmt?.decimalSeparator && fmt.decimalSeparator !== "." ? `decimal separator ${fmt.decimalSeparator}` : null,
    fmt?.thousandSeparator ? `thousands separator ${fmt.thousandSeparator === " " ? "space" : fmt.thousandSeparator}` : null,
    f.nullable ? null : "never empty",
  ].filter(Boolean).join(", ");
}

export type DiffRow = { key: string; label: string; before: string | null; after: string | null };
/** The amount units as the wizard and the version diff name them. */
export const UNIT_LABEL: Record<AmountUnit, string> = { major: "Currency units", minor: "Minor units" };
const CORE = { business_date: "Business date", amount_minor: "Amount", currency: "Currency", direction: "Direction", event_time: "Event time", ext_ref: "Reference", account_ref: "Account" } as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What `after` changes against `before` (the published version; null = none yet), one row per field, mapping, derived
 * value or setting that differs; `before`/`after` null = not there. Unchanged parts make no row. `engine` = the source's
 * (Oracle's DATE holds a time, which changes a look back's default).
 */
export function specDiff(before: SourceSpec | null, after: SourceSpec, engine: DbEngine | null = null, servers: LookupServers = new Map()): DiffRow[] {
  const rows: DiffRow[] = [];
  const push = (key: string, label: string, b: string | null, a: string | null) => { if (b !== a) rows.push({ key, label, before: b, after: a }); };
  const bf = new Map((before?.fields ?? []).map((f) => [f.name, f]));
  const af = new Map(after.fields.map((f) => [f.name, f]));
  for (const name of new Set([...af.keys(), ...bf.keys()])) {
    const b = bf.get(name), a = af.get(name);
    push(`field:${name}`, name, b ? fieldText(b) : null, a ? fieldText(a) : null);
  }
  for (const k of Object.keys(CORE) as (keyof typeof CORE)[]) push(`mapping:${k}`, CORE[k], refText(before?.mapping[k]), refText(after.mapping[k]));
  const unit = (x: SourceSpec | null) => { const u = x ? amountUnit(x) : null; return u ? UNIT_LABEL[u] : null; };
  push("mapping:amount_unit", "Amount unit", unit(before), unit(after));
  push("currency", "Currency for every row", before?.currency ?? null, after.currency ?? null);
  const ba = before?.mapping.attrs ?? {}, aa = after.mapping.attrs;
  for (const k of new Set([...Object.keys(aa), ...Object.keys(ba)])) push(`attrs:${k}`, `Stored as ${k}`, refText(ba[k]), refText(aa[k]));
  const bd = before?.derive ?? {}, ad = after.derive;
  for (const k of new Set([...Object.keys(ad), ...Object.keys(bd)])) push(`derive:${k}`, k, bd[k] ?? null, ad[k] ?? null);
  push("key_fields", "Match key", before ? before.key_fields.join(", ") || "none" : null, after.key_fields.join(", ") || "none");
  push("mutable", "Rows change after arrival", before ? (before.mutable ? "yes" : "no") : null, after.mutable ? "yes" : "no");
  // only for rows that can change (a source whose rows never change has no deleted rows to say)
  if (after.mutable || before?.mutable) push("deleted_when", "Deleted rows", before ? deletedText(before) : null, deletedText(after));
  push("calendar", "Calendar", before?.calendar ?? null, after.calendar);
  push("keep", "Rows to load", before ? keepText(before) : null, keepText(after));
  const bi = new Map((before ? inputRows(before.input, specWatermarkKind(before, engine)) : []).map((r) => [r.key, r]));
  const ai = new Map(inputRows(after.input, specWatermarkKind(after, engine)).map((r) => [r.key, r]));
  for (const k of new Set([...ai.keys(), ...bi.keys()])) push(`input:${k}`, (ai.get(k) ?? bi.get(k))!.label, bi.get(k)?.value ?? null, ai.get(k)?.value ?? null);
  if (!same(before?.health ?? null, after.health ?? null)) push("health", "Health", healthText(before?.health), healthText(after.health));
  // the lookups in one line (their names, or "No lookups"), then each lookup's parts that differ
  const names = (x: SourceSpec) => (x.lookups?.length ? x.lookups.map((l) => `${l.name}${l.required ? "" : " (optional)"}`).join(", ") : "No lookups");
  push("lookups", "Lookups", before ? names(before) : null, names(after));
  const bl = new Map((before?.lookups ?? []).map((l) => [l.name, l])), al = new Map((after.lookups ?? []).map((l) => [l.name, l]));
  for (const n of new Set([...al.keys(), ...bl.keys()])) {
    const b = bl.get(n), a = al.get(n);
    for (const r of lookupRows(a ?? b!, servers)) {
      const was = b ? lookupRows(b, servers).find((x) => x.key === r.key)?.value ?? null : null;
      const now = a ? lookupRows(a, servers).find((x) => x.key === r.key)?.value ?? null : null;
      push(`lookup:${n}:${r.key}`, `Lookup ${n}: ${r.label.toLowerCase()}`, was, now);
    }
  }
  return rows;
}

/** A lookup connection's server as the screens name it ("recon_ro@dwh:1433/dwh, SQL Server"), by connection id. */
export type LookupServers = ReadonlyMap<string, string>;
/** The servers of a source's lookup connections, by id (never the password: the API never answers it). */
export const lookupServers = (list: readonly LookupConnectionDto[] | undefined): LookupServers =>
  new Map((list ?? []).map((c) => {
    const engine = c.engine === "mssql" ? "SQL Server" : "PostgreSQL";
    // the server only to a source admin or config checker; any other role reads the engine
    return [c.id, c.server ? `${c.server.user}@${c.server.host}:${c.server.port}/${c.server.database}, ${engine}` : `A ${engine} database`];
  }));
/**
 * A lookup in the words of the review step and the version diff, one row per part: where it asks, the keys it sends,
 * the query, the columns it brings, what happens without a match, its query timeout (60 s when left out, so a version
 * that never set it shows no change against one that set 60) and its Ready when check.
 */
/** How a key is sent, as the rows say it (text, the default, says nothing); kept here so a version page loads no more. */
const KEY_TYPE: Record<string, string> = { integer: "whole number", decimal: "decimal number", date: "date" };
export function lookupRows(l: SourceLookup, servers: LookupServers = new Map()): InputRow[] {
  return [
    { key: "connection", label: "Connection", value: servers.get(l.connection) ?? "A connection of this source" },
    { key: "keys", label: "Keys", value: l.keys.map((k) => `${k.as} = ${k.from}${k.type && KEY_TYPE[k.type] ? ` (${KEY_TYPE[k.type]})` : ""}`).join("; ") },
    { key: "query", label: "Query", value: l.query },
    { key: "columns", label: "Brings", value: l.columns.length ? l.columns.join(", ") : "No column: only whether a row matches" },
    { key: "required", label: "Without a match", value: l.required ? "The row is skipped" : "The row is kept, its lookup values empty" },
    { key: "timeout", label: "Query timeout", value: `${formatNumber(l.timeoutSeconds ?? LOOKUP_TIMEOUT_DEFAULT_SECONDS)} s a batch` },
    { key: "ready", label: "Ready when", value: l.ready ?? "Not checked: each pull reads at once" },
  ];
}

/** "Deleted rows" in words: the column whose value means the row was deleted at the source, or that rows never are. */
export const deletedText = (s: SourceSpec): string => (s.mutable && s.deleted_when ? `Deleted when ${s.deleted_when.field} has a value` : "Never deleted");

/** A setting of how a source is read: its key in the spec's input, its label and its value in words. */
export type InputRow = { key: string; label: string; value: string };
/**
 * How a source is read, one row per setting, in the words every screen uses (the review step, the Configuration tab
 * and the version diff): a file inbox's folder, pattern, format, completion and when to read; a snapshot's query and
 * schedule; a watermark pull's table or query, watermark, id columns, when to read, look back and rows per page.
 * `kind` = the watermark's kind (its look back's default).
 */
export function inputRows(i: SourceSpec["input"], kind: WatermarkKind | null): InputRow[] {
  const when = { key: "when", label: "When to read", value: readWhenValue(i.kind === "db_snapshot" ? undefined : i.when) };
  if (i.kind === "file_inbox") {
    const f = i.format;
    return [
      { key: "path", label: "Folder", value: i.path }, { key: "pattern", label: "File name pattern", value: i.pattern },
      { key: "format", label: "File format", value: f.kind === "delimited" ? `Delimited by ${f.delimiter === "\t" ? "tab" : f.delimiter}, ${f.header ? "first row is a header" : "no header"}, ${f.encoding}` : f.kind === "fixed_width" ? `Fixed length, ${f.columns.length} columns, ${f.header ? "first row is a header" : "no header"}, ${f.encoding}` : `Excel, ${f.header ? "first row is a header" : "no header"}` },
      { key: "completion", label: "File is complete when", value: i.completion.kind === "stable_seconds" ? `Size unchanged for ${i.completion.seconds} s` : "A .done file with the same name arrives" },
      when,
    ];
  }
  if (i.kind === "db_snapshot") return [{ key: "query", label: "Query", value: i.query }, { key: "schedule", label: "Schedule", value: scheduleText(i.schedule) }];
  return [
    i.table !== undefined ? { key: "table", label: "Table", value: i.table } : { key: "query", label: "Query", value: i.query ?? "" },
    { key: "watermark", label: "Watermark column", value: i.watermark.column },
    { key: "id_columns", label: i.watermark.id_columns.length > 1 ? "Id columns" : "Id column", value: i.watermark.id_columns.join(", ") },
    when,
    { key: "lookback", label: "Look back", value: lookbackText(i, kind) },
    { key: "chunk", label: "Rows per page", value: formatNumber(i.chunk) },
  ];
}

type Op = SourceCondition["op"];
/** How a condition compares a column, by its type: as text, a number or a day. */
export type CondKind = "text" | "number" | "day";
export const condKindOf = (t: FieldSpec["type"] | undefined): CondKind => (t === "integer" || t === "decimal" ? "number" : t === "date" || t === "datetime" ? "day" : "text");
/** What each comparison reads as, by the column's kind (a date is after or before, a number greater or less). */
const OP_LABEL: Record<Op, string | Record<CondKind, string>> = {
  eq: "is", ne: "is not", in: "is one of", not_in: "is none of", is_null: "is empty", not_null: "is not empty",
  gt: { number: "is greater than", day: "is after", text: "" }, gte: { number: "is at least", day: "is on or after", text: "" },
  lt: { number: "is less than", day: "is before", text: "" }, lte: { number: "is at most", day: "is on or before", text: "" },
};
export const opLabel = (op: Op, kind: CondKind) => { const l = OP_LABEL[op]; return typeof l === "string" ? l : l[kind]; };
/** A condition as a sentence: "status is one of Successful, Accepted", "value_date is on or after today-1". */
export function conditionText(c: SourceCondition, s: Pick<SourceSpec, "fields">): string {
  const kind = condKindOf(s.fields.find((f) => f.name === c.field)?.type);
  const value = "values" in c ? c.values.join(", ") : "value" in c ? c.value : "";
  return `${c.field} ${opLabel(c.op, kind)}${value ? ` ${value}` : ""}`;
}
/** Rows to load: the conditions, or every row. */
export const keepText = (s: Pick<SourceSpec, "fields" | "keep">) => (s.keep?.length ? s.keep.map((c) => conditionText(c, s)).join("; ") : "Every row");
const healthText = (h: SourceSpec["health"]) => (!h ? null : [h.graceMinutes ? `grace ${h.graceMinutes} min` : null, h.deadline ? `deadline ${h.deadline} ${APP_TIME_ZONE_LABEL}` : null].filter(Boolean).join(", ") || null);

/**
 * Why `me` can't approve (or reject) version `v` here, or null (designer's final copy, 20 Nov 2026): not waiting any
 * more, submitted it, worked on it without submitting, or holds no config checker role in the space. The API answers
 * the same cases 409 self_approval / invalid_state and 403; this only says why before the press.
 */
export function reviewReason(v: { status: string; submitterId: string | null; makerId: string | null; contributorIds: string[] }, me: string, checker: boolean, act: "approve" | "reject", superadmin = false): string | null {
  if (v.status !== "in_review") return `This version is no longer waiting for approval.`;
  if (superadmin) return null; // a Superadmin decides anything, their own too (owner rule, 22 Nov)
  if (v.submitterId === me) return `You submitted this version. Another config checker ${act}s it.`;
  if (v.makerId === me || v.contributorIds.includes(me)) return `You worked on this version. A config checker who didn't work on it ${act}s it.`;
  if (!checker) return `Only a config checker of this space ${act}s source versions.`;
  return null;
}

const NUMERIC = /^[+-]?\d+([.,]\d+)?$/;
/**
 * Whether a sample's first line looks like column names: no cell of it is a number, a later line has a number where it
 * has text (so it is no data line of an all-text file). The wizard then suggests "First row is a header".
 */
export function looksLikeHeader(sample: string, delimiter: string, quote: string | null): boolean {
  const [a, b] = sample.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "").slice(0, 2).map((l) => cells(l, delimiter, quote).map((c) => c.trim()));
  if (!a || !b) return false;
  return a.every((c) => c !== "" && !NUMERIC.test(c)) && b.some((c, i) => NUMERIC.test(c) && !NUMERIC.test(a[i] ?? ""));
}

type Entry = { action: string; actor: { name: string }; before: unknown; after: unknown };
const field = (o: unknown, k: string): unknown => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined);
/**
 * One sentence per entry of a source's activity (designer review 03): who did what to which version, never a hash or a
 * raw before/after; a check's comment is quoted.
 */
/** What an entry did, without who ("Edited version 2.", "Set the connection. TLS turned off for core-db."); null for an action not known here. */
export function activityWhat(e: Entry): string | null {
  const v = field(e.after, "version");
  const what = ((): string | null => {
    switch (e.action) {
      case "source.create": return "created the source.";
      case "source.connection_set": {
        const off = field(field(e.after, "tlsOff"), "host");
        return `${e.before ? "replaced" : "set"} the connection.${typeof off === "string" ? ` TLS turned off for ${off}.` : ""}`;
      }
      case "source.lookup_connection_create": {
        const engine = field(e.after, "engine");
        return `added a lookup connection${engine === "mssql" ? " to SQL Server" : engine === "postgres" ? " to PostgreSQL" : ""}.`;
      }
      case "source.version_create": { const from = field(e.after, "from"); return `started version ${String(v)}${from ? ` from version ${String(from)}` : ""}.`; }
      case "source.version_update": return `edited version ${String(v)}.`;
      case "source.version_submit": return `submitted version ${String(v)}.`;
      case "source.version_approve": { const retired = field(e.after, "retired"); return `approved version ${String(v)}${retired ? `; version ${String(retired)} retired` : ""}.`; }
      case "source.version_reject": return `sent version ${String(v)} back: \u201c${String(field(e.after, "comment") ?? "")}\u201d`;
      case "source.share": return `shared the source with ${String(field(field(e.after, "space"), "name") ?? "another space")}.`;
      case "source.unshare": return `stopped sharing the source with ${String(field(field(e.before, "space"), "name") ?? "another space")}.`;
      case "source.run": { const d = field(e.after, "businessDate"); return d ? `pulled ${String(d)} again.` : "started a pull."; }
      default: return null;
    }
  })();
  return what && what.charAt(0).toUpperCase() + what.slice(1);
}

/** An entry as one sentence: "Ayu edited version 2." */
export function activitySentence(e: Entry): string {
  const who = e.actor.name || "Someone", what = activityWhat(e);
  return what ? `${who} ${what.charAt(0).toLowerCase()}${what.slice(1)}` : `${who}: ${e.action}.`;
}

/** "1 change", "3 changes". */
export const changes = (n: number) => `${n} ${n === 1 ? "change" : "changes"}`;

/** A column's stored name as it starts: its own name in lower case, other characters as `_`, a letter first (ATTR_NAME). */
export function attrNameOf(column: string): string {
  const s = column.toLowerCase().replace(/[^a-z0-9_]/g, "_");
  return (/^[a-z]/.test(s) ? s : `c_${s}`).slice(0, 63);
}

/** The name field `field` is stored under in attrs (`attrs.<name>`), or null when it isn't stored. */
export function storedName(s: SourceSpec, field: string): string | null {
  return Object.entries(s.mapping.attrs).find(([, r]) => "field" in r && r.field === field)?.[0] ?? null;
}

/** `s` with field `field` stored under `name` (null: not stored); the other names keep their place. */
export function storeAs(s: SourceSpec, field: string, name: string | null): SourceSpec {
  const old = storedName(s, field);
  const entries = Object.entries(s.mapping.attrs);
  const next = old === null
    ? (name === null ? entries : [...entries, [name, { field }] as [string, ValueRef]])
    : entries.flatMap(([k, r]): [string, ValueRef][] => (k === old ? (name === null ? [] : [[name, r]]) : [[k, r]]));
  // a customer-data mark follows its attribute's new name and goes when the attribute does
  const customer = s.mapping.customer?.flatMap((n) => (n === old ? (name === null ? [] : [name]) : [n]));
  return { ...s, mapping: { ...s.mapping, attrs: Object.fromEntries(next), ...(customer ? { customer } : {}) } };
}

/**
 * Why a stored name can't be saved, per field (in field order): not an identifier (ATTR_NAME), or the name of another
 * stored column too. Typing keeps the draft's own text in `typed` until it is valid, so a half-typed name is no key yet.
 */
export function storedNameProblem(name: string, field: string, s: SourceSpec): string | null {
  if (!ATTR_NAME.test(name)) return "Use a-z, 0-9 and _, starting with a letter, up to 63 characters.";
  const owner = s.mapping.attrs[name];
  if (owner && !("field" in owner && owner.field === field)) return `Another column is stored as ${name}. Use a different name.`;
  return null;
}
