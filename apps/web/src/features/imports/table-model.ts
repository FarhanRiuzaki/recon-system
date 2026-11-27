// The table and mapping editor's draft (Import feed, Table and mapping tab; the New feed wizard reuses it): one row per
// column of the new staging table with a stable id, the dedupe key by row id (so a rename or a remove keeps it right),
// the code rules; conversions to and from the feed spec, edits and the checks the API makes, as values. Pure: no React.
import type { ImportCodeRules, ImportColumn, ImportFeedSpec, ImportTable } from "@starterkit/shared/contracts/imports";
import { COLUMN_NAME, type ColumnType, HOST_BILLER_COLUMNS, HOST_BILLER_DEDUPE, HOST_BILLER_MAPPING, STG_TABLE_NAME, SYSTEM_COLUMNS } from "@starterkit/shared/imports";

export type CodeRule = ImportCodeRules["rules"][number];
/** One column of the new table and where its value comes from: a query column (`row.X`) or an expression; "" = empty. */
export type ColumnRow = { id: string; name: string; type: ColumnType; size: string; required: boolean; allowed: string; expr: string };
/** The dedupe key in its order, by row id; `normalize` = compared trimmed, in any case. */
export type DedupePart = { id: string; normalize: boolean };
export type TableDraft = { name: string; rows: ColumnRow[]; dedupe: DedupePart[]; rules: CodeRule[] };
/** What the draft saves as: the spec's `table`, `mapping` and `codeRules` (null = not defined). */
export type TableValue = { table: ImportTable | null; mapping: { column: string; expr: string }[] | null; codeRules: ImportCodeRules | null };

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

export const EMPTY_DRAFT: TableDraft = { name: "", rows: [], dedupe: [], rules: [] };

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

const rowOf = (id: string, c: Pick<ImportColumn, "name" | "type" | "length" | "precision" | "scale" | "required" | "allowed">, expr: string): ColumnRow =>
  ({ id, name: c.name, type: c.type, size: sizeOf(c), required: c.required, allowed: c.allowed?.join(", ") ?? "", expr });

function dedupeOf(rows: readonly ColumnRow[], key: readonly { column: string; normalize: boolean }[]): DedupePart[] {
  return key.flatMap((d) => {
    const r = rows.find((x) => x.name === d.column);
    return r ? [{ id: r.id, normalize: d.normalize }] : [];
  });
}

/** The draft of a saved spec; `rules` when the spec has no code rules yet (read from its query). */
export function draftOf(spec: Pick<ImportFeedSpec, "table" | "mapping" | "codeRules">, rules: CodeRule[] = []): TableDraft {
  const t = spec.table;
  const rows = (t?.columns ?? []).map((c, i) => rowOf(`c${i + 1}`, c, spec.mapping?.find((m) => m.column === c.name)?.expr ?? ""));
  return { name: t?.name ?? "", rows, dedupe: dedupeOf(rows, t?.dedupe ?? []), rules: spec.codeRules?.rules ?? rules };
}

/** A draft with neither a name nor a column defines no table (only code rules, maybe). */
export const hasTable = (d: TableDraft) => d.rows.length > 0 || d.name.trim() !== "";

/** The draft as the spec saves it. */
export function valueOf(d: TableDraft): TableValue {
  const codeRules = d.rules.length ? { column: CODE_COLUMN, rules: d.rules } : null;
  if (!hasTable(d)) return { table: null, mapping: null, codeRules };
  const nameOf = (id: string) => d.rows.find((r) => r.id === id)?.name.trim() ?? "";
  return {
    table: { name: d.name.trim(), columns: d.rows.map(columnOf), dedupe: d.dedupe.map((k) => ({ column: nameOf(k.id), normalize: k.normalize })) },
    mapping: d.rows.map((r) => ({ column: r.name.trim(), expr: r.expr })),
    codeRules,
  };
}

/** The feed's spec with the draft in it: a draft that defines no table leaves `table` and `mapping` out. */
export function specWith(spec: ImportFeedSpec, d: TableDraft): ImportFeedSpec {
  const v = valueOf(d);
  const { table: _t, mapping: _m, codeRules: _c, ...rest } = spec;
  return { ...rest, ...(v.table ? { table: v.table, mapping: v.mapping ?? [] } : {}), codeRules: v.codeRules };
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
  ({ ...d, rows: [...d.rows, { id: nextId(d.rows), name: "", type: "varchar", size: "", required: false, allowed: "", expr: "" }] });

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

/** One column per query column, named in lower case, as text, taken as it is. */
export function fromQuery(d: TableDraft, columns: readonly string[]): TableDraft {
  return { ...d, rows: columns.map((c, i) => ({ id: `c${i + 1}`, name: c.toLowerCase(), type: "varchar", size: "", required: false, allowed: "", expr: readColumn(c) })), dedupe: [] };
}

/** The host-biller table layout, its mapping and its dedupe key. */
export function hostLayout(d: TableDraft): TableDraft {
  const rows = HOST_BILLER_COLUMNS.map((c, i) => rowOf(`c${i + 1}`, c, HOST_BILLER_MAPPING.find((m) => m.column === c.name)?.expr ?? ""));
  return { ...d, rows, dedupe: dedupeOf(rows, HOST_BILLER_DEDUPE) };
}

export const cleared = (d: TableDraft): TableDraft => ({ ...d, rows: [], dedupe: [] });

// ---- Checks (the API's, spec-check.ts and the contract, said where they can be fixed).

/** Problems by field key: `name`, `columns`, `dedupe`, and `<rowId>-name|size|source|allowed`. Empty = fine. */
export type DraftErrors = Partial<Record<string, string>>;

export function tableNameProblem(name: string): string | null {
  const n = name.trim();
  if (!n) return "Give the table a name, such as stg_kai_host.";
  return STG_TABLE_NAME.test(n) ? null : "Use stg_, the biller and _host, in lower case letters, digits and _, such as stg_kai_host (at most 63 characters).";
}

export function columnNameProblem(name: string, others: readonly string[]): string | null {
  const n = name.trim();
  if (!n) return "Give the column a name.";
  if (!COLUMN_NAME.test(n)) return "Use lower case letters, digits and _, starting with a letter (at most 63 characters).";
  if ((SYSTEM_COLUMNS as readonly string[]).includes(n)) return `Every table gets ${n} on its own: use another name.`;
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

/** Every problem that keeps the draft from saving, keyed by the field that fixes it. A draft without a table has none. */
export function validateDraft(d: TableDraft): DraftErrors {
  const e: DraftErrors = {};
  if (!hasTable(d)) return e;
  const name = tableNameProblem(d.name);
  if (name) e.name = name;
  if (!d.rows.length) e.columns = "Add at least one column, or start from the query's columns or the host-biller layout.";
  else if (d.rows.length > COLUMNS_MAX) e.columns = `Use at most ${COLUMNS_MAX} columns.`;
  d.rows.forEach((r, i) => {
    const n = columnNameProblem(r.name, d.rows.slice(0, i).map((x) => x.name.trim()));
    if (n) e[`${r.id}-name`] = n;
    const s = sizeProblem(r.type, r.size);
    if (s) e[`${r.id}-size`] = s;
    if (r.required && !r.expr.trim()) e[`${r.id}-source`] = "A required column needs a source: pick a query column or write an expression.";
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

/** The size field's label and note per kind of size. */
export const SIZE_LABEL = { length: "Length", "required-length": "Length", digits: "Digits, decimals" } as const;
export const SIZE_NOTE = { length: "Leave it empty for any length.", "required-length": "Such as 1.", digits: "Such as 18,2. Leave it empty for any number." } as const;
