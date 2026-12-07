// The table and mapping editor's draft (Import feed, Table and mapping tab; the New feed wizard reuses it): one row per
// column of the new staging table with a stable id and its source in each query card, the dedupe key by row id (so a
// rename or a remove keeps it right), the code rules; conversions to and from the feed spec, edits and the checks the
// API makes, as values. Pure: no React.
//
// Query cards (owner 27 Nov): the table's columns are one list; each column's source is per card (`exprs` by card id),
// written to each card's `mapping`. A card the draft has no source for reads as empty; a card added takes the first
// card's sources (only what its rows read differently needs editing).
//
// A file feed (spec 2026-12-01) has one mapping: the draft has one card, FILE_CARD, and the file's columns as sources.
import type { ImportCodeRules, ImportColumn, ImportDbFeedSpec, ImportFileFeedSpec, ImportFileRead, ImportMapping, ImportQueryCard, ImportTable } from "@starterkit/shared/contracts/imports";
import type { ImportReportColumn } from "@starterkit/shared/contracts/import-report";
import { BILLER_DEDUPE, BILLER_FILE_PRESETS, type BillerKey, type FeedKind, FILE_MAPPING_VALUES, type FileMappingKey, SOURCE_MEMBER, STG_FILE_TABLE_NAME } from "@starterkit/shared/import-files";
import { COLUMN_NAME, type ColumnType, HOST_BILLER_COLUMNS, HOST_BILLER_DEDUPE, HOST_BILLER_MAPPING, STG_TABLE_NAME, SYSTEM_COLUMNS } from "@starterkit/shared/imports";

export type CodeRule = ImportCodeRules["rules"][number];
/**
 * One column of the new table and where its value comes from in each query card (by card id): a query column (`row.X`)
 * or an expression; "" or no entry = empty.
 */
export type ColumnRow = { id: string; name: string; type: ColumnType; size: string; required: boolean; allowed: string; exprs: Readonly<Record<string, string>> };
/** The dedupe key in its order, by row id; `normalize` = compared trimmed, in any case. */
export type DedupePart = { id: string; normalize: boolean };
export type TableDraft = { name: string; rows: ColumnRow[]; dedupe: DedupePart[]; rules: CodeRule[] };
/** A query card as the table and mapping know it: its id (the key of a row's `exprs`) and its name. */
export type CardRef = { id: string; name: string };
/** What the draft saves as: the spec's `table`, each card's `mapping` by card id, and `codeRules` (null = not defined). */
export type TableValue = { table: ImportTable | null; mappings: Record<string, ImportMapping> | null; codeRules: ImportCodeRules | null };

/** The code column of a host query (the DWH's transaction code). */
export const CODE_COLUMN = "TLBTCD";
export const COLUMNS_MAX = 200;
export const DEDUPE_MAX = 8;
const LENGTH_MAX = 10_485_760;
const DIGITS_MAX = 38;
const ALLOWED_MAX = 50;
const ALLOWED_LENGTH_MAX = 100;

/** The columns every table gets on its own, in words. */
export const SYSTEM_COLUMNS_TEXT = `${SYSTEM_COLUMNS.slice(0, -1).join(", ")} and ${SYSTEM_COLUMNS.at(-1)}`;

/** A dedupe key read back: "date, ref_id (trimmed, any case), ref_number". */
export const dedupeText = (dedupe: ImportTable["dedupe"]): string =>
  dedupe.map((d) => (d.normalize ? `${d.column} (trimmed, any case)` : d.column)).join(", ");

/**
 * The key's columns a source may correct (spec 2026-11-30 §8): a number (an amount) or a time. In the key, a corrected
 * value reads as a new transaction and the old one as gone, instead of one row changed.
 */
export function correctableKeyColumns(t: Pick<ImportTable, "columns">, dedupe: ImportTable["dedupe"]): string[] {
  const kinds = new Set<ColumnType>(["numeric", "integer", "bigint", "time", "timestamptz"]);
  return dedupe.filter((d) => kinds.has(t.columns.find((c) => c.name === d.column)?.type ?? "varchar")).map((d) => d.column);
}

export const EMPTY_DRAFT: TableDraft = { name: "", rows: [], dedupe: [], rules: [] };

/** A feed without query cards yet maps as its one card to come. */
export const FIRST_CARD: CardRef = { id: "q1", name: "Query 1" };

/** A card's name to show: its own, or "Query N" by its place while it has none. */
export const cardLabel = (c: { name: string }, i: number) => c.name.trim() || `Query ${i + 1}`;

/** The query cards of a spec as the table and mapping know them; one card to come when it has none. */
export function cardRefs(spec: Pick<ImportDbFeedSpec, "queries">): CardRef[] {
  return spec.queries?.length ? spec.queries.map((q, i) => ({ id: q.id, name: cardLabel(q, i) })) : [FIRST_CARD];
}

/** A row's source in card `card` ("" = empty). */
export const exprIn = (r: Pick<ColumnRow, "exprs">, card: string): string => r.exprs[card] ?? "";

/** Names in words: "Query 2", "Query 1 and Query 3", "A, B and C". */
export function namesText(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** Which size a type takes: a length (char needs one), digits and decimals, or none. */
export function sizeKind(type: ColumnType): "length" | "required-length" | "digits" | null {
  return type === "varchar" ? "length" : type === "char" ? "required-length" : type === "numeric" ? "digits" : null;
}

/** Types whose sizes read alike (a length, or digits and decimals): a size typed for one stays for the other. */
export const sameSize = (a: ColumnType, b: ColumnType) => {
  const f = (t: ColumnType) => (sizeKind(t) === "digits" ? "digits" : sizeKind(t) ? "length" : null);
  return f(a) === f(b);
};

/** A column's size as the editor writes it: "40", "18,2", "18" or "". */
export function sizeOf(c: Pick<ImportColumn, "type" | "length" | "precision" | "scale">): string {
  if (c.type === "numeric") return c.precision ? (c.scale === undefined ? String(c.precision) : `${c.precision},${c.scale}`) : "";
  return (c.type === "varchar" || c.type === "char") && c.length ? String(c.length) : "";
}

/** The type as SQL reads it: varchar(40), numeric(18,2), date. */
export function typeText(r: Pick<ColumnRow, "type" | "size">): string {
  const s = sizeKind(r.type) ? r.size.replace(/\s+/g, "") : "";
  return s ? `${r.type}(${s})` : r.type;
}

const allowedOf = (text: string) => text.split(",").map((x) => x.trim()).filter(Boolean);

/** A row as the contract's column (the size parsed; a size the row can't take is left out). */
export function columnOf(r: ColumnRow): ImportColumn {
  const [p, s] = r.size.split(",").map((x) => Number(x.trim()));
  const kind = sizeKind(r.type);
  // a scale only when one is written, so a saved numeric(18) reads back the same
  const size = !r.size.trim() || !kind ? {} : kind === "digits" ? { precision: p, ...(s === undefined ? {} : { scale: s }) } : { length: p };
  const allowed = allowedOf(r.allowed);
  return { name: r.name.trim(), type: r.type, ...size, required: r.required, ...(allowed.length ? { allowed } : {}) };
}

/** The next free row id (`c<n>`): ids come from the rows, so the server and the browser render the same ones. */
export function nextId(rows: readonly { id: string }[]): string {
  return `c${rows.reduce((n, r) => Math.max(n, Number(r.id.slice(1)) || 0), 0) + 1}`;
}

const rowOf = (id: string, c: Pick<ImportColumn, "name" | "type" | "length" | "precision" | "scale" | "required" | "allowed">, exprs: Record<string, string>): ColumnRow =>
  ({ id, name: c.name, type: c.type, size: sizeOf(c), required: c.required, allowed: c.allowed?.join(", ") ?? "", exprs });

/** The same source in every card. */
const everyCard = (cards: readonly string[], expr: string) => Object.fromEntries(cards.map((id) => [id, expr]));

function dedupeOf(rows: readonly ColumnRow[], key: readonly { column: string; normalize: boolean }[]): DedupePart[] {
  return key.flatMap((d) => {
    const r = rows.find((x) => x.name === d.column);
    return r ? [{ id: r.id, normalize: d.normalize }] : [];
  });
}

/**
 * The draft of a saved spec; `rules` when the spec has no code rules yet (read from its queries). A card without a
 * mapping yet starts with the first mapped card's sources (as a card added on screen does): saving keeps them.
 */
export function draftOf(spec: Pick<ImportDbFeedSpec, "table" | "queries" | "codeRules">, rules: CodeRule[] = []): TableDraft {
  const t = spec.table;
  const cards = spec.queries ?? [];
  const first = cards.find((q) => q.mapping)?.mapping;
  const rows = (t?.columns ?? []).map((c, i) => rowOf(`c${i + 1}`, c,
    Object.fromEntries(cards.map((q) => [q.id, (q.mapping ?? first)?.find((m) => m.column === c.name)?.expr ?? ""]))));
  return { name: t?.name ?? "", rows, dedupe: dedupeOf(rows, t?.dedupe ?? []), rules: spec.codeRules?.rules ?? rules };
}

/** A file feed's one source: its file. */
export const FILE_CARD: CardRef = { id: "file", name: "File" };

/** A file feed's draft: its table and its one mapping (no code rules). */
export const fileDraftOf = (spec: Pick<ImportFileFeedSpec, "table" | "mapping">): TableDraft =>
  draftOf({ table: spec.table, queries: [{ id: FILE_CARD.id, name: FILE_CARD.name, query: "", ...(spec.mapping ? { mapping: spec.mapping } : {}) }], codeRules: null });

/** A file feed's spec with the draft in it: its table and mapping, or neither when the draft defines no table. */
export function fileSpecWithDraft(spec: ImportFileFeedSpec, d: TableDraft): ImportFileFeedSpec {
  const v = valueOf({ ...d, rules: [] }, [FILE_CARD]);
  const { table: _t, mapping: _m, ...rest } = spec;
  return { ...rest, ...(v.table ? { table: v.table, mapping: v.mappings![FILE_CARD.id]! } : {}) };
}

/** What a file feed's spec holds of the draft, and what the draft would save, in one shape. */
export const fileSaved = (spec: Pick<ImportFileFeedSpec, "table" | "mapping">) => ({ table: spec.table ?? null, mapping: spec.table ? (spec.mapping ?? null) : null });
export const fileDrafted = (d: TableDraft) => {
  const v = valueOf({ ...d, rules: [] }, [FILE_CARD]);
  return { table: v.table, mapping: v.table ? v.mappings![FILE_CARD.id]! : null };
};

/** A draft with neither a name nor a column defines no table (only code rules, maybe). */
export const hasTable = (d: TableDraft) => d.rows.length > 0 || d.name.trim() !== "";

/** One card's mapping: every column with its source in that card. */
export const mappingOf = (d: TableDraft, card: string): ImportMapping => d.rows.map((r) => ({ column: r.name.trim(), expr: exprIn(r, card) }));

/** The draft as the spec saves it, for the feed's `cards`. */
export function valueOf(d: TableDraft, cards: readonly CardRef[] = [FIRST_CARD]): TableValue {
  const codeRules = d.rules.length ? { column: CODE_COLUMN, rules: d.rules } : null;
  if (!hasTable(d)) return { table: null, mappings: null, codeRules };
  const nameOf = (id: string) => d.rows.find((r) => r.id === id)?.name.trim() ?? "";
  return {
    table: { name: d.name.trim(), columns: d.rows.map(columnOf), dedupe: d.dedupe.map((k) => ({ column: nameOf(k.id), normalize: k.normalize })) },
    mappings: Object.fromEntries(cards.map((c) => [c.id, mappingOf(d, c.id)])),
    codeRules,
  };
}

type Comparable = { table: ImportTable | null; mappings: Record<string, ImportMapping | null> | null; codeRules: ImportCodeRules | null };

/**
 * What a saved spec holds of the draft's parts, and what the draft would save into it, in one shape (a card without a
 * mapping: null; no cards: no mappings, as `specWith` keeps none): equal (canonicalJson) = nothing to save.
 */
export function savedValue(spec: Pick<ImportDbFeedSpec, "table" | "queries" | "codeRules">): Comparable {
  const cards = spec.queries ?? [];
  return {
    table: spec.table ?? null,
    mappings: spec.table && cards.length ? Object.fromEntries(cards.map((q) => [q.id, q.mapping ?? null])) : null,
    codeRules: spec.codeRules ?? null,
  };
}
export function draftValue(spec: Pick<ImportDbFeedSpec, "queries">, d: TableDraft): Comparable {
  const v = valueOf(d, cardRefs(spec));
  return spec.queries?.length ? v : { ...v, mappings: null };
}

/**
 * The feed's spec with the draft in it: each query card takes its mapping; a draft that defines no table leaves
 * `table` and every card's `mapping` out. A spec without query cards keeps no mapping (it belongs to a card).
 */
export function specWith(spec: ImportDbFeedSpec, d: TableDraft): ImportDbFeedSpec {
  const v = valueOf(d, cardRefs(spec));
  const { table: _t, codeRules: _c, queries, ...rest } = spec;
  const cards = queries?.map(({ mapping: _m, ...q }): ImportQueryCard => (v.mappings?.[q.id] ? { ...q, mapping: v.mappings[q.id] } : q));
  return { ...rest, ...(cards ? { queries: cards } : {}), ...(v.table ? { table: v.table } : {}), codeRules: v.codeRules };
}

// ---- Edits (each returns the next draft; the dedupe key follows its rows by id).

export function editRow(d: TableDraft, id: string, patch: Partial<Omit<ColumnRow, "id">>): TableDraft {
  return {
    ...d,
    rows: d.rows.map((r) => {
      if (r.id !== id) return r;
      const next = { ...r, ...patch };
      // a type without a size drops the one typed for the type before
      if (patch.type && !sameSize(patch.type, r.type)) next.size = "";
      return next;
    }),
  };
}

export const addRow = (d: TableDraft): TableDraft =>
  ({ ...d, rows: [...d.rows, { id: nextId(d.rows), name: "", type: "varchar", size: "", required: false, allowed: "", exprs: {} }] });

/** A column's source in one card. */
export const setSource = (d: TableDraft, id: string, card: string, expr: string): TableDraft =>
  editRow(d, id, { exprs: { ...(d.rows.find((r) => r.id === id)?.exprs ?? {}), [card]: expr } });

/** A card added: every column takes the source it has in card `from` (only what reads differently needs editing). */
export const withCard = (d: TableDraft, from: string, card: string): TableDraft =>
  ({ ...d, rows: d.rows.map((r) => ({ ...r, exprs: { ...r.exprs, [card]: exprIn(r, from) } })) });

/** A card removed: its sources go with it. */
export const withoutCard = (d: TableDraft, card: string): TableDraft =>
  ({ ...d, rows: d.rows.map((r) => ({ ...r, exprs: Object.fromEntries(Object.entries(r.exprs).filter(([k]) => k !== card)) })) });

/** Card `card` has the source card `of` has for every column (a card added that wasn't changed yet). */
export const sameSources = (d: TableDraft, card: string, of: string): boolean =>
  d.rows.length > 0 && d.rows.every((r) => exprIn(r, card).trim() === exprIn(r, of).trim());

export const removeRow = (d: TableDraft, id: string): TableDraft =>
  ({ ...d, rows: d.rows.filter((r) => r.id !== id), dedupe: d.dedupe.filter((k) => k.id !== id) });

/** In the dedupe key or out of it (added last). */
export const toggleDedupe = (d: TableDraft, id: string): TableDraft =>
  ({ ...d, dedupe: d.dedupe.some((k) => k.id === id) ? d.dedupe.filter((k) => k.id !== id) : [...d.dedupe, { id, normalize: false }] });

export const toggleNormalize = (d: TableDraft, id: string): TableDraft =>
  ({ ...d, dedupe: d.dedupe.map((k) => (k.id === id ? { ...k, normalize: !k.normalize } : k)) });

export const editRule = (d: TableDraft, code: string, patch: Partial<Omit<CodeRule, "code">>): TableDraft =>
  ({ ...d, rules: d.rules.map((r) => (r.code === code ? { ...r, ...patch } : r)) });

// ---- Starts (each replaces the columns and the dedupe key; the name and the code rules stay).

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** The query column an expression reads as it is (`row.X`), or null. */
export const queryColumnOf = (expr: string) => /^row\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(expr.trim())?.[1] ?? null;
/** The expression that reads query column `c` as it is. */
export const readColumn = (c: string) => (IDENT.test(c) ? `row.${c}` : `row[${JSON.stringify(c)}]`);

/** The file value an expression reads as it is (`file.date`: a file feed's, owner 2 Dec), or null. */
export function fileValueOf(expr: string): FileMappingKey | null {
  const key = /^file\.([A-Za-z]+)$/.exec(expr.trim())?.[1];
  return FILE_MAPPING_VALUES.find((v) => v.key === key)?.key ?? null;
}

/** Column names that say which file value they hold, in lower case without separators. */
const FILE_VALUE_NAMES: Record<string, FileMappingKey> = {
  filedate: "date", datefile: "date", tglfile: "date", tanggalfile: "date",
  filename: "name", namafile: "name", sourcefile: "name", srcfile: "name",
  zipmember: "member", membername: "member", member: "member",
  reportdate: "reportDate", tglreport: "reportDate", tanggalreport: "reportDate",
};
/** The file value a column named `name` likely holds (file_date: the File date), to suggest when it has no source yet; else null. */
export const suggestedFileValue = (name: string): FileMappingKey | null => FILE_VALUE_NAMES[name.toLowerCase().replace(/[^a-z]/g, "")] ?? null;

/**
 * The mapping after one of the file's columns was renamed (`before` → `after`, the same columns with one name changed):
 * every source that reads the old name as it is reads the new one. Nothing moves when more than one name changed (another
 * sample, not a rename), or when the move would read another column: the old name still names one, or the new one two.
 */
export function withRenamedSource(d: TableDraft, before: readonly string[], after: readonly string[]): TableDraft {
  if (before.length !== after.length) return d;
  const changed = before.flatMap((n, i) => (n !== after[i] ? [i] : []));
  if (changed.length !== 1) return d;
  const was = before[changed[0]!]!, now = after[changed[0]!]!;
  // an emptied name moves too (to row[""]), so the name typed next picks the sources up again
  if (after.includes(was) || after.filter((n) => n === now).length !== 1) return d;
  const from = readColumn(was), to = readColumn(now);
  let moved = false;
  const rows = d.rows.map((r) => {
    if (!Object.values(r.exprs).some((e) => e.trim() === from)) return r;
    moved = true;
    return { ...r, exprs: Object.fromEntries(Object.entries(r.exprs).map(([k, e]) => [k, e.trim() === from ? to : e])) };
  });
  return moved ? { ...d, rows } : d;
}

/**
 * One column per query column, named in lower case, taken as it is, the same way in every card of `cards`; its type is
 * the one `types` gives it (a print report's value rules: readTypes), else text (varchar).
 */
export function fromQuery(d: TableDraft, columns: readonly string[], cards: readonly string[] = [FIRST_CARD.id], types: Readonly<Record<string, ColumnType>> = {}): TableDraft {
  return { ...d, rows: columns.map((c, i) => ({ id: `c${i + 1}`, name: c.toLowerCase(), type: types[c] ?? "varchar", size: types[c] === "numeric" ? READ_NUMBER_SIZE : "", required: false, allowed: "", exprs: everyCard(cards, readColumn(c)) })), dedupe: [] };
}

/**
 * A number read from a report starts as numeric(18,2): an amount's size (a numeric without one is checked as a whole
 * number, rules.ts validateRow), changed on the column when the file holds more decimals (Test the mapping says so).
 */
export const READ_NUMBER_SIZE = "18,2";

const READ_TYPE = { text: "varchar", number: "numeric", date: "date", time: "time" } as const satisfies Record<ImportReportColumn["type"], ColumnType>;

/**
 * The table type each column of a file's reading takes when the table starts from the file's columns (owner, 7 Dec: a
 * date read as a date is a date column, not varchar): a print report's value rules, number = numeric (sized
 * READ_NUMBER_SIZE by fromQuery), date, time, text = varchar; a split value's rest is text. A delimited or fixed-width reading
 * has no types: every column stays varchar.
 */
export function readTypes(read: ImportFileRead | null | undefined): Record<string, ColumnType> {
  if (read?.format.kind !== "report") return {};
  const out: Record<string, ColumnType> = {};
  for (const c of read.format.columns) {
    out[c.name] = READ_TYPE[c.type];
    if (c.split) out[c.split.name] = "varchar";
  }
  for (const c of read.format.context) out[c.name] = READ_TYPE[c.type];
  return out;
}

/** The host-biller table layout, its mapping (in every card of `cards`) and its dedupe key. */
export function hostLayout(d: TableDraft, cards: readonly string[] = [FIRST_CARD.id]): TableDraft {
  const rows = HOST_BILLER_COLUMNS.map((c, i) => rowOf(`c${i + 1}`, c, everyCard(cards, HOST_BILLER_MAPPING.find((m) => m.column === c.name)?.expr ?? "")));
  return { ...d, rows, dedupe: dedupeOf(rows, HOST_BILLER_DEDUPE) };
}

export const cleared = (d: TableDraft): TableDraft => ({ ...d, rows: [], dedupe: [] });

/** A biller's table layout as import-biller loads it (its columns, mapping from the file's columns, dedupe key), and its table name when none is set. */
export function billerLayout(d: TableDraft, key: BillerKey): TableDraft {
  const p = BILLER_FILE_PRESETS[key];
  const rows = p.tableColumns.map((c, i) => rowOf(`c${i + 1}`, c, { [FILE_CARD.id]: p.mapping.find((m) => m.column === c.name)?.expr ?? "" }));
  return { ...d, name: d.name.trim() || p.table, rows, dedupe: dedupeOf(rows, BILLER_DEDUPE) };
}

// ---- Checks (the API's, spec-check.ts and the contract, said where they can be fixed).

/** Problems by field key: `name`, `columns`, `dedupe`, and `<rowId>-name|size|source|allowed`. Empty = fine. */
export type DraftErrors = Partial<Record<string, string>>;

export function tableNameProblem(name: string, kind: FeedKind = "db_host"): string | null {
  const n = name.trim();
  if (kind === "file") {
    if (!n) return "Give the table a name, such as stg_kai_biller.";
    return STG_FILE_TABLE_NAME.test(n) ? null : "Use stg_ and a name in lower case letters, digits and _, such as stg_kai_biller (at most 63 characters).";
  }
  if (!n) return "Give the table a name, such as stg_kai_host.";
  return STG_TABLE_NAME.test(n) ? null : "Use stg_, the biller and _host, in lower case letters, digits and _, such as stg_kai_host (at most 63 characters).";
}

export function columnNameProblem(name: string, others: readonly string[]): string | null {
  const n = name.trim();
  if (!n) return "Give the column a name.";
  if (!COLUMN_NAME.test(n)) return "Use lower case letters, digits and _, starting with a letter (at most 63 characters).";
  if ((SYSTEM_COLUMNS as readonly string[]).includes(n)) return `Every table gets ${n} on its own: use another name.`;
  if (n === SOURCE_MEMBER) return `A zip package's table gets ${n} on its own: use another name.`;
  return others.includes(n) ? "Another column has this name." : null;
}

export function sizeProblem(type: ColumnType, size: string): string | null {
  const s = size.replace(/\s+/g, "");
  const kind = sizeKind(type);
  if (!kind) return null;
  if (kind === "digits") {
    if (!s) return null;
    const m = /^(\d+)(?:,(\d+))?$/.exec(s);
    if (!m || Number(m[1]) < 1 || Number(m[1]) > DIGITS_MAX) return `Use digits and decimals, such as 18,2 (at most ${DIGITS_MAX} digits), or leave it empty.`;
    return Number(m[2] ?? 0) > Number(m[1]) ? "Use no more decimals than digits." : null;
  }
  if (!s) return kind === "required-length" ? "Give a char column its length, such as 1." : null;
  return /^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= LENGTH_MAX ? null : `Use a whole number from 1 to ${LENGTH_MAX.toLocaleString("en-US")}${kind === "length" ? ", or leave it empty" : ""}.`;
}

export function allowedProblem(text: string): string | null {
  const values = allowedOf(text);
  return values.length > ALLOWED_MAX || values.some((v) => v.length > ALLOWED_LENGTH_MAX)
    ? `Use at most ${ALLOWED_MAX} values of up to ${ALLOWED_LENGTH_MAX} characters each.` : null;
}

/** The cards where a column has no source. */
export const cardsWithoutSource = (r: ColumnRow, cards: readonly CardRef[]): CardRef[] => cards.filter((c) => !exprIn(r, c.id).trim());

/**
 * The card to show after a blocked save: one a required column has no source in, unless the card `shown` is one;
 * null when the card shown is fine to stay on.
 */
export function cardToFix(d: TableDraft, cards: readonly CardRef[], shown: string): string | null {
  const missing = d.rows.filter((r) => r.required).flatMap((r) => cardsWithoutSource(r, cards));
  return missing.length && !missing.some((c) => c.id === shown) ? missing[0]!.id : null;
}

/**
 * Every problem that keeps the draft from saving, keyed by the field that fixes it. A draft without a table has none.
 * A required column needs a source in every card of `cards`; with more than one card, the problem names the cards.
 */
export function validateDraft(d: TableDraft, cards: readonly CardRef[] = [FIRST_CARD], kind: FeedKind = "db_host"): DraftErrors {
  const e: DraftErrors = {};
  if (!hasTable(d)) return e;
  const name = tableNameProblem(d.name, kind);
  if (name) e.name = name;
  if (!d.rows.length) e.columns = kind === "file" ? "Add at least one column, or start from the file's columns or a biller's layout." : "Add at least one column, or start from the query's columns or the host-biller layout.";
  else if (d.rows.length > COLUMNS_MAX) e.columns = `Use at most ${COLUMNS_MAX} columns.`;
  d.rows.forEach((r, i) => {
    const n = columnNameProblem(r.name, d.rows.slice(0, i).map((x) => x.name.trim()));
    if (n) e[`${r.id}-name`] = n;
    const s = sizeProblem(r.type, r.size);
    if (s) e[`${r.id}-size`] = s;
    const missing = r.required ? cardsWithoutSource(r, cards) : [];
    if (missing.length) {
      e[`${r.id}-source`] = cards.length === 1 ? `A required column needs a source: pick a ${kind === "file" ? "column of the file" : "query column"} or write an expression.`
        : `A required column needs a source in every query card: pick one in ${namesText(missing.map((c) => c.name))}.`;
    }
    const a = allowedProblem(r.allowed);
    if (a) e[`${r.id}-allowed`] = a;
  });
  if (d.rows.length && !d.dedupe.length) e.dedupe = "Put at least one column in the dedupe key.";
  else if (d.dedupe.length > DEDUPE_MAX) e.dedupe = `Use at most ${DEDUPE_MAX} columns in the dedupe key.`;
  return e;
}

/** The row a field key belongs to, or null for a table-wide one. */
export const rowIdOf = (key: string): string | null => /^(c\d+)-/.exec(key)?.[1] ?? null;

const FIELD_WORD = { name: "name", size: "size", source: "source", allowed: "allowed values" } as const;
/** What each problem's key names in an ErrorSummary: "Table name", "ref_id, size", "Column 3, name". */
export function errorLabels(d: TableDraft): Record<string, string> {
  const out: Record<string, string> = { name: "Table name", columns: "Columns", dedupe: "Dedupe key" };
  d.rows.forEach((r, i) => {
    const col = r.name.trim() || `Column ${i + 1}`;
    for (const [f, w] of Object.entries(FIELD_WORD)) out[`${r.id}-${f}`] = `${col}, ${w}`;
  });
  return out;
}

/** The size field's name per kind of size (what each takes: the Type header's ⓘ). */
export const SIZE_LABEL = { length: "Length", "required-length": "Length", digits: "Digits, decimals" } as const;
