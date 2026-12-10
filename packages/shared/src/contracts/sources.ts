import { z } from "zod";
import { SOURCE_SORTS, SOURCE_VERSION_SORTS } from "../paging";
import {
  AMOUNT_UNITS, ATTR_NAME, CONNECT_TIMEOUT_DEFAULT, CONNECT_TIMEOUT_MAX, LOOKBACK_IDS_MAX, READ_EVERY_MAX, betweenOfHours, CONNECTION_FIELDS, currencyCode, dateFormatProblem, DB_ENGINES, DB_TABLE_NAME, FIELD_TYPES, FILE_ENCODINGS, HEALTH_DEADLINE, REVIEW_COMMENT_MAX, SNAPSHOT_STATUSES, SOURCE_CODE, SOURCE_FILE_STATUSES, SOURCE_HEALTH,
  SOURCE_KINDS, SOURCE_NAME_MAX, SOURCE_STATE_FILTERS, SOURCE_STATUSES, VERSION_STATUSES, WATERMARK_ID_COLUMNS_MAX,
} from "../sources";
import { LOOKUP_COLUMNS_MAX, LOOKUP_ENGINES, LOOKUP_IDENT, LOOKUP_KEY_TYPES, LOOKUP_KEYS_MAX, LOOKUP_NAME, LOOKUP_TABLE_COLUMN, LOOKUP_TIMEOUT_MAX_SECONDS, LOOKUP_TIMEOUT_MIN_SECONDS, LOOKUPS_MAX, formColumns, keysPlaceholders, lookupFieldOf } from "../lookups";
import { ListQuery, sortParam } from "./common";
import { categorySelection } from "./recon-categories";

export { SOURCE_SORTS, SOURCE_VERSION_SORTS };

const name = z.string().trim().min(1).max(128);
const cel = z.string().trim().min(1).max(2000);
const query = z.string().trim().min(1).max(20_000);
const realDate = (d: string) => { const t = Date.parse(`${d}T00:00:00Z`); return !Number.isNaN(t) && new Date(t).toISOString().startsWith(d); };
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(realDate, "Not a real date");

/** Where a value comes from: a declared field (or derived value) by name, or a CEL expression (checked in Task 3's preview). */
export const ValueRef = z.union([z.strictObject({ field: name }), z.strictObject({ cel })]);
export type ValueRef = z.infer<typeof ValueRef>;

/** `tz` is a time zone name the runtime knows (not Intl.supportedValuesOf: Bun's list lacks Etc/UTC). */
const isTimeZone = (tz: string) => {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
};

/** One column of the source as declared: its logical type and how to parse it (spec §7 step 2). */
export const FieldSpec = z.strictObject({
  name,
  type: z.enum(FIELD_TYPES),
  format: z.strictObject({
    date: z.string().min(1).max(64).optional(),
    decimalSeparator: z.enum([".", ","]).optional(),
    thousandSeparator: z.enum([",", ".", " ", "'"]).optional(),
    scale: z.number().int().min(0).max(18).optional(),
    timezone: z.string().min(1).max(64).refine(isTimeZone, "Unknown time zone. Use a name such as Asia/Jakarta").optional(),
  }).optional(),
  nullable: z.boolean(),
  trim: z.boolean(),
  case: z.enum(["upper", "lower"]).optional(),
});
export type FieldSpec = z.infer<typeof FieldSpec>;

/**
 * The amount and how the source writes it (spec §8): `major` = whole currency units (1500.00 IDR → 150000 minor,
 * scaled per row by the ISO 4217 exponent of the row's currency), `minor` = minor units as they are (150000).
 * Left out (specs saved before the unit existed): an integer field is minor, a decimal field or a CEL value as before
 * (amountUnit in ../sources) — the same amounts as then for IDR and USD.
 */
const unit = z.enum(AMOUNT_UNITS).optional();
export const AmountRef = z.union([z.strictObject({ field: name, unit }), z.strictObject({ cel, unit })]);
export type AmountRef = z.infer<typeof AmountRef>;

/** Fields to the core record (spec §8); every core value but business_date is optional; the rest go to attrs. */
const Mapping = z.strictObject({
  amount_minor: AmountRef.optional(),
  currency: ValueRef.optional(),
  direction: ValueRef.optional(),
  event_time: ValueRef.optional(),
  business_date: ValueRef,
  ext_ref: ValueRef.optional(),
  account_ref: ValueRef.optional(),
  /** Stored names: `a-z`, `0-9` and `_`, starting with a letter (ATTR_NAME); each column or derived value under one name. */
  attrs: z.record(z.string().regex(ATTR_NAME, "Use a-z, 0-9 and _, starting with a letter, up to 63 characters"), ValueRef).default({}),
  /** Attributes holding customer data (a name, an ID number): reports mask them unless an official one shows them in full. */
  customer: z.array(z.string().regex(ATTR_NAME)).max(200).optional(),
}).superRefine((m, c) => {
  for (const n of m.customer ?? []) if (!(n in m.attrs)) c.addIssue({ code: "custom", message: "Mark only an extra attribute of this source as customer data.", path: ["customer"] });
});

/** A time of day as the schedule keeps it: HH:MM, 24 hours (as a recon's run window). */
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a time as HH:MM, such as 04:30.");
/**
 * When a pulled or folder source is read (ReadWhen in ../sources): every N minutes (1–READ_EVERY_MAX), only between two
 * times when set. A copy stored before 9 Dec with whole `hours` reads as the same slots (betweenOfHours).
 */
const ReadWhenSchema = z.preprocess(
  (v) => {
    if (!v || typeof v !== "object" || !("hours" in v) || "between" in v) return v;
    const { hours, ...rest } = v as { hours: unknown; every_minutes?: unknown };
    const h = hours as { from?: unknown; to?: unknown } | null;
    if (!h || typeof h.from !== "number" || typeof h.to !== "number") return v;
    return { ...rest, between: betweenOfHours({ from: h.from, to: h.to }, typeof rest.every_minutes === "number" ? rest.every_minutes : 1) };
  },
  z.strictObject({
    every_minutes: z.number().int().min(1, "Read at least every minute").max(READ_EVERY_MAX, `Read at least once a day: ${READ_EVERY_MAX} minutes at most`).optional(),
    between: z.strictObject({ from: clock, to: clock }).optional(),
  }),
);
/**
 * The watermark and its id columns. A spec stored before composite ids names one `id_column`: read as `id_columns: [it]`
 * (migration 0066 rewrote the stored versions; this keeps any other stored copy readable).
 */
const Watermark = z.preprocess(
  (v) => {
    if (!v || typeof v !== "object" || !("id_column" in v) || "id_columns" in v) return v;
    const { id_column, ...rest } = v as { id_column: unknown };
    return { ...rest, id_columns: [id_column] };
  },
  z.strictObject({ column: name, id_columns: z.array(name).min(1).max(WATERMARK_ID_COLUMNS_MAX) }).superRefine((w, ctx) => {
    w.id_columns.forEach((c, i) => { if (w.id_columns.indexOf(c) !== i) ctx.addIssue({ code: "custom", message: `Id column "${c}" is picked twice`, path: ["id_columns", i] }); });
  }),
);
/**
 * A DB table or SELECT pulled by keyset `(column, id_columns…) > (watermark, ids…)`, `chunk` rows at a time. The first
 * page of a pull starts back from the last watermark: `lookback_seconds` for a date or time watermark (a date-only one
 * at least a day, checked against the source's column type), `lookback_ids` for an integer one (left out: 1,000).
 */
const DbWatermarkInput = z.strictObject({
  kind: z.literal("db_watermark"),
  table: name.optional(),
  query: query.optional(),
  watermark: Watermark,
  lookback_seconds: z.number().int().min(0).max(7 * 86_400).optional(),
  lookback_ids: z.number().int().min(0).max(LOOKBACK_IDS_MAX).optional(),
  chunk: z.number().int().min(1).max(100_000),
  when: ReadWhenSchema.optional(),
});
/** A whole position per business date: `query` takes the `:business_date` parameter; `schedule` is a cron (Asia/Jakarta). */
const DbSnapshotInput = z.strictObject({ kind: z.literal("db_snapshot"), query, schedule: z.string().trim().min(1).max(100) });
/** Rows dropped before the header or data, and at the end (totals, footers); absent = none (an old spec keeps its hash). */
const skips = { skip_top: z.number().int().min(0).max(1000).optional(), skip_bottom: z.number().int().min(0).max(1000).optional() };
/** A fixed-length column: its first character (1-based) and how many characters it takes. */
const FixedColumn = z.strictObject({ start: z.number().int().min(1).max(100_000), length: z.number().int().min(1).max(10_000) });
/**
 * Several kinds of line in one file (a header line with the transactions under it, a trailer): told apart by a marker
 * (the first `length` characters, or the cell at `index`). Each type has its cell count; a fixed-length type its own
 * positions. Each detail line is one row, carrying the columns of the last header line above it.
 */
export const RecordTypes = z.strictObject({
  marker: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("prefix"), length: z.number().int().min(1).max(10) }),
    z.strictObject({ kind: z.literal("column"), index: z.number().int().min(0).max(499) }),
  ]),
  types: z.array(z.strictObject({
    code: z.string().min(1).max(20),
    role: z.enum(["header", "detail", "skip"]),
    count: z.number().int().min(1).max(500),
    columns: z.array(FixedColumn).min(1).max(500).optional(),
  })).min(2).max(10),
}).refine((r) => r.types.filter((x) => x.role === "detail").length === 1, { message: "Mark exactly one record type as the detail", path: ["types"] })
  .refine((r) => r.types.filter((x) => x.role === "header").length <= 1, { message: "Mark at most one record type as the header", path: ["types"] })
  .refine((r) => new Set(r.types.map((x) => x.code)).size === r.types.length, { message: "Each record type needs its own code", path: ["types"] });
export type RecordTypes = z.infer<typeof RecordTypes>;

const ExcelSheet = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("first") }),
  z.strictObject({ kind: z.literal("name"), name: z.string().min(1).max(31) }),
  z.strictObject({ kind: z.literal("pattern"), pattern: z.string().min(1).max(64) }),
]);

/**
 * How a file is read (the file reader, DEC-058): delimited text, fixed-length text, or an Excel workbook; record types on
 * the text kinds. The new keys are optional and nothing is defaulted into the spec, so a stored delimited spec hashes as before.
 */
export const FileFormat = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("delimited"), delimiter: z.string().length(1), quote: z.string().length(1).nullable().default('"'), header: z.boolean(), encoding: z.enum(FILE_ENCODINGS), ...skips, records: RecordTypes.optional() }),
  z.strictObject({ kind: z.literal("fixed_width"), encoding: z.enum(FILE_ENCODINGS), header: z.boolean(), ...skips, columns: z.array(FixedColumn).min(1).max(500), records: RecordTypes.optional() }),
  z.strictObject({ kind: z.literal("excel"), sheet: ExcelSheet, header: z.boolean(), ...skips }),
]).superRefine((f, ctx) => {
  if (f.kind === "delimited" && f.quote === f.delimiter) ctx.addIssue({ code: "custom", message: "The quote character can't be the delimiter", path: ["quote"] });
  if (f.kind === "excel" || !f.records) return;
  for (const [i, t] of f.records.types.entries()) {
    if (f.kind === "fixed_width" && !t.columns) ctx.addIssue({ code: "custom", message: "Set the positions of this record type's columns", path: ["records", "types", i, "columns"] });
    if (f.kind === "delimited" && t.columns) ctx.addIssue({ code: "custom", message: "A delimited record type has no positions", path: ["records", "types", i, "columns"] });
  }
});
export type FileFormat = z.infer<typeof FileFormat>;

/** POST …/sources/detect (JSON): read the newest complete file of an Inbox files folder; a picked file is the raw body. */
export const DetectBody = z.strictObject({ inbox: z.strictObject({ path: z.string().trim().min(1).max(1024), pattern: z.string().trim().min(1).max(255) }) });
export type DetectBody = z.infer<typeof DetectBody>;

/** What a row of the detected sample is under the proposed rule. */
export const DETECT_ROW_ROLES = ["skipped", "header", "detail", "record_header", "trailer", "quarantined"] as const;
/**
 * POST …/sources/detect: how the sample is read (a proposed format with its column names, a preview of its first rows
 * and the skipped end, `confidence` low when a call was close), or that the file type isn't supported. Nothing is stored
 * but a picked file, kept for 24 h as `sampleId` for the preview.
 */
export const DetectDto = z.discriminatedUnion("supported", [
  z.object({
    supported: z.literal(true), sampleId: z.string(), fileName: z.string(), format: FileFormat, columns: z.array(z.string()),
    /** none: no rule fits (the manual form opens with a starting guess); low: a close call (settings open for review). */
    confidence: z.enum(["high", "low", "none"]), notes: z.array(z.string()),
    rows: z.array(z.object({ line: z.number().int(), role: z.enum(DETECT_ROW_ROLES), cells: z.array(z.string()) })),
  }),
  z.object({ supported: z.literal(false), fileName: z.string(), type: z.string(), reason: z.string() }),
]);
export type DetectDto = z.infer<typeof DetectDto>;

/** Files matching `pattern` in folder `path`, complete after `seconds` without change or once a marker file lands. */
const inboxPath = z.string().trim().min(1).max(1024);
const inboxPattern = z.string().trim().min(1).max(255);
const FileInboxInput = z.strictObject({
  kind: z.literal("file_inbox"),
  path: inboxPath,
  pattern: inboxPattern,
  completion: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("stable_seconds"), seconds: z.number().int().min(1).max(86_400) }),
    z.strictObject({ kind: z.literal("marker_file") }),
  ]),
  format: FileFormat,
  when: ReadWhenSchema.optional(),
});

/**
 * A source version's `spec` (spec §7, §8): its fields, the mapping to the core record, CEL-derived values, the natural
 * key, whether rows change after arrival, the business-day calendar (a `calendars` code) and, under `input`, how data
 * arrives for the source's kind. Names a mapping or key uses must be declared fields or derived values.
 */
/** A value a condition compares with: text as typed, or for a date column `today`, `today-1`, `today+7` (Asia/Jakarta). */
const condValue = z.string().trim().min(1).max(200);
/** `today`, `today-N` or `today+N`: a day relative to the day the rows arrive (a snapshot's own date). */
export const RELATIVE_DAY = /^today(?:([+-])(\d{1,4}))?$/;
/**
 * A condition every loaded row meets (owner, 21 Nov: the source loads a clean data mart, such as only the successful
 * rows, or dates from today on). A row that fails one is left out: not stored, not quarantined, counted.
 */
export const SourceCondition = z.union([
  z.strictObject({ field: name, op: z.enum(["eq", "ne"]), value: condValue }),
  z.strictObject({ field: name, op: z.enum(["in", "not_in"]), values: z.array(condValue).min(1).max(100) }),
  z.strictObject({ field: name, op: z.enum(["is_null", "not_null"]) }),
  z.strictObject({ field: name, op: z.enum(["gt", "gte", "lt", "lte"]), value: condValue }),
]);
export type SourceCondition = z.infer<typeof SourceCondition>;


const lookupIdent = z.string().regex(LOOKUP_IDENT, "Use a-z, 0-9 and _ in lower case, starting with a letter");
/**
 * A lookup of a source version (spec 2026-12-01 §3): another database asked per row by a key of the row's values. `keys`
 * are the values sent, in order: each `as` names its column of `:keys`, `from` is a CEL expression over the row after
 * the computed columns (`row.auth_code`), `type` how it is sent (text when left out). `query` is one SELECT reading
 * `:keys` (bound as parameters, never spliced; its column `_k` numbers the key rows): it answers at most one row per key,
 * carrying `k._k` back so each answer row finds its row, and the `columns` it brings become `lookup.<name>.<column>` for
 * the conditions and the mapping. `required`: a row without a
 * match is skipped (counted); else its columns read empty. `connection` = the lookup connection of this source it
 * queries. `timeoutSeconds`: how long one batch of its query may take (5–300 s; left out = 60 s, LOOKUP_TIMEOUT_DEFAULT_SECONDS,
 * and nothing is written in, so a spec saved before it hashes as it did); Test on the sample waits at most
 * LOOKUP_TEST_SECONDS. `form`: what the form mode wrote the query from (kept to go back to the form while the query is
 * still its). `ready` (owner, 9 Dec: don't pull before the lookup's data is there): one SELECT on the same connection,
 * written in full with its own dates (owner, 10 Dec: no parameter, so nobody reads it as the mapping's business date);
 * before each pull of a watermark source it is run, and no row means the pull waits (nothing read, the cursor stays,
 * the next pull checks again). Left out = no check. A check saved before 10 Dec may still name `:business_date`: it
 * keeps being bound to yesterday, Asia/Jakarta.
 */
export const SourceLookup = z.strictObject({
  name: z.string().regex(LOOKUP_NAME, "Use a-z, 0-9 and _ in lower case, starting with a letter, up to 32 characters"),
  connection: z.uuid(),
  keys: z.array(z.strictObject({ as: lookupIdent, from: cel, type: z.enum(LOOKUP_KEY_TYPES).optional() })).min(1).max(LOOKUP_KEYS_MAX),
  query,
  columns: z.array(lookupIdent).max(LOOKUP_COLUMNS_MAX),
  required: z.boolean(),
  timeoutSeconds: z.number().int(`Enter ${LOOKUP_TIMEOUT_MIN_SECONDS} to ${LOOKUP_TIMEOUT_MAX_SECONDS} seconds.`)
    .min(LOOKUP_TIMEOUT_MIN_SECONDS, `Enter ${LOOKUP_TIMEOUT_MIN_SECONDS} to ${LOOKUP_TIMEOUT_MAX_SECONDS} seconds.`)
    .max(LOOKUP_TIMEOUT_MAX_SECONDS, `Enter ${LOOKUP_TIMEOUT_MIN_SECONDS} to ${LOOKUP_TIMEOUT_MAX_SECONDS} seconds.`).optional(),
  ready: query.optional(),
  form: z.strictObject({
    table: z.string().regex(DB_TABLE_NAME, "Use table or schema.table: letters, digits and _"),
    match: z.array(z.string().regex(LOOKUP_TABLE_COLUMN, "Use a column name: letters, digits and _")).min(1).max(LOOKUP_KEYS_MAX),
    columns: z.array(z.string().regex(LOOKUP_TABLE_COLUMN, "Use a column name: letters, digits and _")).max(LOOKUP_COLUMNS_MAX),
    where: z.string().trim().max(2000).optional(),
    pick: z.enum(["one", "max"]),
  }).optional(),
}).superRefine((l, ctx) => {
  const issue = (message: string, path: PropertyKey[]) => ctx.addIssue({ code: "custom", message, path });
  l.keys.forEach((k, i) => { if (l.keys.findIndex((x) => x.as === k.as) !== i) issue(`Key "${k.as}" is named twice`, ["keys", i, "as"]); });
  l.columns.forEach((c, i) => {
    if (l.columns.indexOf(c) !== i) issue(`Column "${c}" is listed twice`, ["columns", i]);
    else if (l.keys.some((k) => k.as === c)) issue(`"${c}" is a key: the answer carries it already, so bring other columns`, ["columns", i]);
  });
  const n = keysPlaceholders(l.query);
  if (n !== 1) issue(n ? "Name :keys once in the query" : "The query reads the keys from :keys, such as FROM :keys k JOIN …", ["query"]);
  if (l.form) {
    if (l.form.match.length !== l.keys.length) issue("Pick the table column each key matches", ["form", "match"]);
    if (formColumns(l.form).join() !== l.columns.join()) issue("The columns differ from the ones the form brings", ["columns"]);
  }
});
export type SourceLookup = z.infer<typeof SourceLookup>;

export const SourceSpec = z.strictObject({
  fields: z.array(FieldSpec).min(1).max(500),
  mapping: Mapping,
  derive: z.record(name, cel).default({}),
  key_fields: z.array(name).max(20),
  mutable: z.boolean(),
  /**
   * Rows that can change (`mutable`): the date or time column whose value says the row was deleted at the source (stg
   * tables: `deleted_at`). A row read with a value there voids the current record of its match key and adds none (a
   * deleted row whose key has no record stores nothing; only its key is read, never the mapping or the conditions);
   * read again empty, the row is stored as a new version. Left out = rows are never deleted at the source.
   */
  deleted_when: z.strictObject({ field: name }).optional(),
  /** Rows to load: every condition must hold (none = every row). */
  keep: z.array(SourceCondition).max(20).optional(),
  /**
   * Other databases asked per row (spec 2026-12-01): each lookup's columns are `lookup.<name>.<column>` to the
   * conditions and the mapping. Left out = none (a spec saved before lookups hashes as it did).
   */
  lookups: z.array(SourceLookup).max(LOOKUPS_MAX).optional(),
  /**
   * The currency of every row when the source has no currency column (ISO code). Optional (owner, 21 Nov): an amount
   * with no currency is read at its own decimal places, as written.
   */
  currency: z.string().refine((c) => currencyCode(c) === c, "Use an ISO currency code the product knows, such as IDR").optional(),
  calendar: z.string().trim().min(1).max(64),
  input: z.discriminatedUnion("kind", [DbWatermarkInput, DbSnapshotInput, FileInboxInput]),
  /**
   * The inputs of the source's health until the recon configs own them (Plan 3, which may tighten them): `graceMinutes`
   * for a pulled source's lag, `deadline` (HH:MM, Asia/Jakarta) by which a date's snapshot or file is due. Left out =
   * that rule doesn't judge the source.
   */
  health: z.strictObject({
    graceMinutes: z.number().int().min(1).max(1440).optional(),
    deadline: z.string().regex(HEALTH_DEADLINE, "Use HH:MM, 00:00–23:59").optional(),
  }).optional(),
}).superRefine((s, ctx) => {
  const issue = (message: string, path: PropertyKey[]) => ctx.addIssue({ code: "custom", message, path });
  const fields = new Set<string>();
  s.fields.forEach((f, i) => (fields.has(f.name) ? issue(`Field "${f.name}" is declared twice`, ["fields", i, "name"]) : fields.add(f.name)));
  s.fields.forEach((f, i) => {
    const why = (f.type === "date" || f.type === "datetime") && f.format?.date !== undefined ? dateFormatProblem(f.format.date) : null;
    if (why) issue(why, ["fields", i, "format", "date"]);
  });
  for (const d of Object.keys(s.derive)) if (fields.has(d)) issue(`Computed column "${d}" has a source column's name`, ["derive", d]);
  const amount = s.mapping.amount_minor;
  if (amount && "field" in amount) {
    const f = s.fields.find((x) => x.name === amount.field);
    if (f && f.type !== "integer" && f.type !== "decimal") issue(`The amount needs an integer or a decimal column; "${f.name}" is ${f.type}`, ["mapping", "amount_minor"]);
  }
  if (s.mapping.currency && s.currency !== undefined) issue("This source has a currency column; leave the currency of every row empty", ["currency"]);
  (s.lookups ?? []).forEach((l, i) => { if (s.lookups!.findIndex((x) => x.name === l.name) !== i) issue(`Lookup "${l.name}" is named twice`, ["lookups", i, "name"]); });
  /** A lookup column the spec declares (`lookup.<name>.<column>`). */
  const lookedUp = (n: string) => { const f = lookupFieldOf(n); return !!f && !!s.lookups?.some((l) => l.name === f.name && l.columns.includes(f.column)); };
  const known = (n: string) => fields.has(n) || Object.hasOwn(s.derive, n) || lookedUp(n);
  const { attrs, customer: _customer, ...core } = s.mapping;
  const refs: [PropertyKey[], ValueRef | undefined][] = [
    ...Object.entries(core).map(([k, r]): [PropertyKey[], ValueRef | undefined] => [["mapping", k], r]),
    ...Object.entries(attrs).map(([k, r]): [PropertyKey[], ValueRef] => [["mapping", "attrs", k], r]),
  ];
  for (const [path, r] of refs) if (r && "field" in r && !known(r.field)) issue(`"${r.field}" is not a column or computed column`, path);
  s.key_fields.forEach((k, i) => (fields.has(k) || Object.hasOwn(s.derive, k)) || issue(`"${k}" is not a column or computed column`, ["key_fields", i]));
  if (s.mutable && !s.key_fields.length) issue("A mutable source needs key fields", ["key_fields"]);
  if (s.deleted_when) {
    const f = s.deleted_when.field;
    if (!s.mutable) issue("A deleted row can only void a row that can change: turn on \"Rows can change after they arrive\", or clear the deleted-row column.", ["deleted_when"]);
    else if (!fields.has(f)) issue(`"${f}" is not a column of this source: pick a column read from the source`, ["deleted_when", "field"]);
    else if (s.key_fields.includes(f)) issue(`"${f}" is part of the match key: a deleted row keeps its key, so pick a column outside it`, ["deleted_when", "field"]);
    else {
      // a flag (0/N/false) or a code would read as deleted on every row: only a date or time, empty until the deletion
      const type = s.fields.find((x) => x.name === f)!.type;
      if (type !== "date" && type !== "datetime") issue(`"${f}" is ${type}: pick a date or time column that stays empty until the row is deleted, such as deleted_at`, ["deleted_when", "field"]);
    }
  }
  (s.keep ?? []).forEach((c, i) => {
    if (!known(c.field)) return issue(`"${c.field}" is not a column or computed column`, ["keep", i, "field"]);
    const type = s.fields.find((f) => f.name === c.field)?.type ?? "string"; // a computed column or a lookup's is text
    if ((c.op === "gt" || c.op === "gte" || c.op === "lt" || c.op === "lte") && !["integer", "decimal", "date", "datetime"].includes(type)) {
      issue(`Greater or less than compares numbers and dates; "${c.field}" is ${type}`, ["keep", i, "op"]);
    }
    if ("value" in c && RELATIVE_DAY.test(c.value) && type !== "date" && type !== "datetime") issue(`"${c.value}" is a day; "${c.field}" is ${type}`, ["keep", i, "value"]);
  });
  // rows that can change may have conditions and required lookups (owner, 2 Dec): a row read again that no longer passes
  // them voids its key's record, as a row deleted at the source does (ingest service.ts writeLines)
  // a lookup never moves a row's date: the business date comes from the row itself
  const bd = s.mapping.business_date;
  if (("field" in bd && bd.field.startsWith("lookup.")) || ("cel" in bd && /\blookup\b/.test(bd.cel))) {
    issue("The business date comes from the row itself, never from a lookup", ["mapping", "business_date"]);
  }
  if (s.mutable && s.input.kind === "db_snapshot") issue("A snapshot source is replaced whole per business date, so it can't be mutable", ["mutable"]);
  if (s.input.kind === "db_watermark") {
    const i = s.input;
    if ((i.table === undefined) === (i.query === undefined)) issue("Give either a table or a query", ["input"]);
    if (i.lookback_seconds !== undefined && i.lookback_ids !== undefined) issue("Look back in seconds (a date or time watermark) or in ids (an integer watermark), not both", ["input", "lookback_ids"]);
    // the declared type of the watermark field tells its kind here; the source's own column type is checked when read
    const wmType = s.fields.find((f) => f.name === i.watermark.column)?.type;
    if (wmType === "integer" && i.lookback_seconds !== undefined) issue("An integer watermark looks back a number of ids: set the look back in ids, not seconds", ["input", "lookback_seconds"]);
    if ((wmType === "date" || wmType === "datetime") && i.lookback_ids !== undefined) issue("A date or time watermark looks back in seconds, not ids", ["input", "lookback_ids"]);
  }
  if (s.input.kind === "db_snapshot" && !/:business_date\b/.test(s.input.query)) issue("The snapshot query needs the :business_date parameter", ["input", "query"]);
});
export type SourceSpec = z.infer<typeof SourceSpec>;


export const ConnectionOptions = z.strictObject({
  tls: z.boolean().default(false),
  connectTimeoutSeconds: z.number().int().min(1).max(CONNECT_TIMEOUT_MAX).default(CONNECT_TIMEOUT_DEFAULT),
});

/**
 * PUT /api/spaces/{spaceId}/sources/{sourceId}/connection: replaces the whole credential. host, port, database, user and
 * password are stored encrypted; the password is never answered, the rest only to a source admin (SourceConnectionDto).
 * `options` is stored as is and answered.
 */
export const SetConnectionBody = z.strictObject({
  engine: z.enum(DB_ENGINES),
  host: z.string().trim().min(1).max(255),
  port: z.number().int().min(1).max(65_535),
  database: z.string().trim().min(1).max(128),
  user: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(1024),
  options: ConnectionOptions.prefault({}),
});
export type SetConnectionBody = z.infer<typeof SetConnectionBody>;

/**
 * POST /api/spaces/{spaceId}/sources: the source, and in the same transaction a database source's `connection` (its
 * credential stored as by PUT …/connection) and, with `draft`, its first draft version (no spec yet). Nothing is made
 * when any part is refused (a taken code is 409 before anything exists).
 */
export const CreateSourceBody = z.strictObject({
  code: z.string().trim().toLowerCase().regex(SOURCE_CODE),
  name: z.string().trim().min(1).max(SOURCE_NAME_MAX),
  kind: z.enum(SOURCE_KINDS),
  connection: SetConnectionBody.optional(),
  draft: z.boolean().optional(),
});
export type CreateSourceBody = z.infer<typeof CreateSourceBody>;

/**
 * POST /api/spaces/{spaceId}/sources/{sourceId}/duplicate (owner, 7 Dec): a new source of the same kind under its own
 * code and name, with a copy of the source's connection, of the lookup connections its spec names, and a first draft
 * holding that spec (the published version's, else the open draft's), to edit and submit like any draft.
 */
export const DuplicateSourceBody = z.strictObject({
  code: z.string().trim().toLowerCase().regex(SOURCE_CODE),
  name: z.string().trim().min(1).max(SOURCE_NAME_MAX),
});
export type DuplicateSourceBody = z.infer<typeof DuplicateSourceBody>;

/**
 * PATCH /api/spaces/{spaceId}/sources/{sourceId} (owner, 8 Dec: tidy names before the recons are made): a new name, a
 * new code, or both. The name can always change; the code only while no recon reads the source and it isn't shared.
 */
export const RenameSourceBody = z.strictObject({
  code: z.string().trim().toLowerCase().regex(SOURCE_CODE).optional(),
  name: z.string().trim().min(1).max(SOURCE_NAME_MAX).optional(),
}).refine((b) => b.code !== undefined || b.name !== undefined, "Give a new name or a new code.");
export type RenameSourceBody = z.infer<typeof RenameSourceBody>;

/** PATCH /api/spaces/{spaceId}/sources/{sourceId}/versions/{versionId}: the draft's whole spec. */
export const UpdateSourceVersionBody = z.strictObject({ spec: SourceSpec });
export type UpdateSourceVersionBody = z.infer<typeof UpdateSourceVersionBody>;


/**
 * POST …/versions/{versionId}/preview. A file source: a text sample of its file (up to 64 KB, the body limit) and its
 * name, for a business date taken from the name. A database source: nothing, or the business date a snapshot query
 * takes (default: today in Asia/Jakarta); up to 200 rows are pulled through the stored connection. `spec` = unsaved
 * edits to preview instead of the version's saved spec, checked exactly like a save (nothing is stored).
 */
/**
 * `lookups`: run the spec's lookups on the sample ("Test on the sample", spec 2026-12-01 §6), counted against the
 * connection tests' 20 a minute per user; left out, a spec's lookups don't run (their columns read empty, none skips a
 * row), so the live preview never asks the other database.
 */
const lookupsRun = z.boolean().optional();
export const PreviewSourceBody = z.union([
  z.strictObject({ sample: z.string().min(1).max(64 * 1024), fileName: z.string().trim().min(1).max(255).optional(), spec: SourceSpec.optional(), lookups: lookupsRun }),
  /** `fresh`: pull the rows again instead of the sample read in the last 2 minutes (Preview again). */
  z.strictObject({ businessDate: isoDate.optional(), spec: SourceSpec.optional(), fresh: z.boolean().optional(), lookups: lookupsRun }),
  /** A sample detection kept (`…/sources/detect`): a picked file's id, or `inbox:` + the Inbox files file it read. */
  z.strictObject({ sampleId: z.string().min(1).max(2048), spec: SourceSpec.optional(), lookups: lookupsRun }),
]);
export type PreviewSourceBody = z.infer<typeof PreviewSourceBody>;

/**
 * POST …/versions/{versionId}/count (Count all rows, owner 3 Dec): `spec` = unsaved edits (checked like a save, a source
 * admin's or config maker's); `businessDate`: a snapshot query's date (default today), or for a watermark source the one
 * business date whose rows are counted (left out: every date).
 */
export const SourceCountBody = z.strictObject({ spec: SourceSpec.optional(), businessDate: isoDate.optional() });
export type SourceCountBody = z.infer<typeof SourceCountBody>;

/** POST …/versions/{versionId}/reject: why, for the maker. */
export const RejectSourceVersionBody = z.strictObject({ comment: z.string().trim().min(1).max(REVIEW_COMMENT_MAX) });
export type RejectSourceVersionBody = z.infer<typeof RejectSourceVersionBody>;

/** GET …/connection/columns: the table to read, `table` or `schema.table` as the source's catalog spells it. */
export const SourceColumnsQuery = z.object({ table: z.string().regex(DB_TABLE_NAME) });
export type SourceColumnsQuery = z.infer<typeof SourceColumnsQuery>;

/**
 * POST …/connection/columns: the result columns of a SELECT (a snapshot query takes `:business_date`, bound to
 * `businessDate`, default today in Asia/Jakarta). Nothing runs past describing it.
 */
export const QueryColumnsBody = z.strictObject({ query, businessDate: isoDate.optional() });
export type QueryColumnsBody = z.infer<typeof QueryColumnsBody>;

/**
 * A column of a source table: its native type as the engine names it; `nullable` null when the engine doesn't say (a
 * SELECT's columns). `unique`: alone a primary or unique key; `indexed`: leads an index; both null for a SELECT's columns.
 */
export const SourceColumnDto = z.object({ name: z.string(), type: z.string(), nullable: z.boolean().nullable(), unique: z.boolean().nullable(), indexed: z.boolean().nullable() });
/** `table` null = the columns of a SELECT. */
export const SourceColumnsDto = z.object({ table: z.string().nullable(), columns: z.array(SourceColumnDto) });
export type SourceColumnsDto = z.infer<typeof SourceColumnsDto>;

/**
 * A connection as typed for a test or a catalog list, never stored: as PUT …/connection, but `database` may be empty
 * (PostgreSQL connects to `postgres`, SQL Server to `master`, MySQL to none; Oracle needs its service name) and, on an
 * existing source, `password` may be left out only when engine, host, port, database and user equal the stored ones
 * (else 400: the stored password never goes to other settings).
 */
export const TypedConnection = SetConnectionBody.extend({ database: z.string().trim().max(128), password: z.string().max(1024).optional() });
export type TypedConnection = z.infer<typeof TypedConnection>;

/**
 * POST /api/spaces/{spaceId}/sources/{sourceId}/lookup-connections: a new connection for one lookup of the source (spec
 * 2026-12-01 §5; one per lookup, never shared). Stored as a source's connection is: host, port, database, user and
 * password encrypted together, never answered but the password. `from`: a connection of this source whose password is
 * used when `password` is left out, only for the same engine, host, port, database and user (REC-F2a: a stored password
 * never goes to other settings; else 400). The account should be read-only: the app sends only checked SELECTs, in a
 * read-only transaction on PostgreSQL; SQL Server is sent nothing but the checked SELECT.
 */
export const LookupConnectionBody = z.strictObject({
  engine: z.enum(LOOKUP_ENGINES),
  host: z.string().trim().min(1).max(255),
  port: z.number().int().min(1).max(65_535),
  database: z.string().trim().min(1).max(128),
  user: z.string().trim().min(1).max(128),
  password: z.string().max(1024).optional(),
  options: ConnectionOptions.prefault({}),
  from: z.uuid().optional(),
});
export type LookupConnectionBody = z.infer<typeof LookupConnectionBody>;
/** A lookup connection as answered: its engine and options; its server to a source admin or config checker; never the password. */
export const LookupConnectionDto = z.object({
  id: z.string(), engine: z.enum(LOOKUP_ENGINES), options: ConnectionOptions,
  /** The server it reads: a source admin's and a config checker's (who approves it) only; absent for any other role. */
  server: z.object({ host: z.string(), port: z.number().int(), database: z.string(), user: z.string() }).optional(), createdAt: z.string(),
});
export type LookupConnectionDto = z.infer<typeof LookupConnectionDto>;

/**
 * POST …/connection/test: the values being typed, never stored. A file inbox source: the folder and pattern (both, or
 * neither: then those of the spec being worked on), inside INBOX_ROOTS. A database source: a whole `connection` to try,
 * or `{}` for the stored one.
 */
export const TestConnectionBody = z.strictObject({ path: inboxPath.optional(), pattern: inboxPattern.optional(), connection: TypedConnection.optional() })
  .refine((b) => (b.path === undefined) === (b.pattern === undefined), { message: "Send the folder and the pattern together" })
  .refine((b) => !(b.connection && b.path !== undefined), { message: "Send a folder or a connection, not both" });
export type TestConnectionBody = z.infer<typeof TestConnectionBody>;

/** POST /api/spaces/{spaceId}/sources/connection-test: a new source's typed folder or connection, tried before it exists. */
export const NewSourceTestBody = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("file_inbox"), path: inboxPath, pattern: inboxPattern }),
  z.strictObject({ kind: z.enum(["db_watermark", "db_snapshot"]), connection: TypedConnection }),
]);
export type NewSourceTestBody = z.infer<typeof NewSourceTestBody>;

const catalogName = z.string().min(1).max(128);
/**
 * POST …/sources/catalog (a new source: `connection` required) and POST …/{sourceId}/connection/catalog (`connection`
 * typed, or left out for the stored one): what the source database lists for this login. `databases`: the databases it
 * can open (Oracle: the schemas it can read in). `tables`: a page of the tables and views it can SELECT in the connected
 * database (Oracle: in `schema`, else every schema), `q` contained in the name or the schema, after `after`. `columns`:
 * one table's columns, as GET …/connection/columns.
 */
export const SourceCatalogBody = z.discriminatedUnion("list", [
  z.strictObject({ list: z.literal("databases"), connection: TypedConnection.optional() }),
  z.strictObject({
    list: z.literal("tables"), connection: TypedConnection.optional(), schema: catalogName.optional(), q: z.string().max(128).optional(),
    after: z.strictObject({ schema: catalogName, name: catalogName }).optional(),
  }),
  z.strictObject({ list: z.literal("columns"), connection: TypedConnection.optional(), table: z.string().regex(DB_TABLE_NAME) }),
  // "Check query" in the wizard: the columns a SELECT gives, before the source is saved (no rows read)
  z.strictObject({ list: z.literal("query"), connection: TypedConnection.optional(), query, businessDate: isoDate.optional() }),
]);
export type SourceCatalogBody = z.infer<typeof SourceCatalogBody>;

/** A table or view in the catalog list: its schema (MySQL: the database), name, kind and number of columns. */
export const CatalogTableDto = z.object({ schema: z.string(), name: z.string(), kind: z.enum(["table", "view"]), columns: z.number().int() });
/**
 * The answer to a catalog list, by `list`: database names (500 at most, `truncated` past that); a page of 50 tables
 * (`total` counted up to 10,000, `totalCapped` past it; `next` = the `after` of the next page, null on the last); or a
 * table's columns.
 */
export const SourceCatalogDto = z.discriminatedUnion("list", [
  z.object({ list: z.literal("databases"), items: z.array(z.string()), truncated: z.boolean() }),
  z.object({ list: z.literal("tables"), items: z.array(CatalogTableDto), total: z.number().int(), totalCapped: z.boolean(), next: z.object({ schema: z.string(), name: z.string() }).nullable() }),
  z.object({ list: z.literal("columns"), table: z.string(), columns: z.array(SourceColumnDto) }),
  z.object({ list: z.literal("query"), columns: z.array(SourceColumnDto) }),
]);
export type SourceCatalogDto = z.infer<typeof SourceCatalogDto>;

/**
 * POST …/connection/test: whether the stored connection (or a file source's folder) works now. `message` is one fixed
 * sentence per outcome; `code` is the driver's error code when it failed (ORA-01017, 28P01 …), never its text; `field`
 * the connection field the failure points at (null: none, or a folder); `version` the server's short version on a pass
 * ("18.6", "19c"), else null.
 */
export const ConnectionTestDto = z.object({
  ok: z.boolean(), message: z.string(), code: z.string().nullable(), field: z.enum(CONNECTION_FIELDS).nullable(), version: z.string().nullable(),
});
export type ConnectionTestDto = z.infer<typeof ConnectionTestDto>;

/**
 * GET /api/spaces/{spaceId}/sources (and …/sources/facets): `q` matches the code or the name; `state` one SOURCE_STATE_FILTERS state; `category` = the
 * sources a published recon of this space reads whose Recon category is one of these ids, or "none" (an Uncategorized
 * recon), any of them; `recon` = the sources that recon's published version reads (owner, 10 Dec).
 */
export const SourceListQuery = ListQuery.extend({ sort: sortParam(SOURCE_SORTS), state: z.enum(SOURCE_STATE_FILTERS).optional(), category: categorySelection().optional(), recon: z.uuid().optional() });
/** GET …/sources/summary: how many sources the space reads in each SOURCE_STATE_FILTERS state. */
export const SourceSummaryDto = z.object({ healthy: z.number().int(), attention: z.number().int(), paused: z.number().int(), draft: z.number().int() });
export type SourceSummaryDto = z.infer<typeof SourceSummaryDto>;
export type SourceListQuery = z.infer<typeof SourceListQuery>;

/** The connection as answered: never the credential. */
/**
 * A source's connection as answered: engine and options; for a source admin of the owner space also the server it
 * reads (`server`: host, port, database, user; owner, 21 Nov: Change shows what is stored). The password never.
 */
export const SourceConnectionDto = z.object({
  engine: z.enum(DB_ENGINES), options: ConnectionOptions, updatedAt: z.string(),
  server: z.object({ host: z.string(), port: z.number().int(), database: z.string(), user: z.string() }).optional(),
});
export type SourceConnectionDto = z.infer<typeof SourceConnectionDto>;

/** A space a source is shared to (read-only there). */
export const SourceShareDto = z.object({ spaceId: z.string(), code: z.string(), name: z.string() });
export type SourceShareDto = z.infer<typeof SourceShareDto>;

/**
 * `makerId` = who last wrote the spec (or drafted it), for display; `contributorIds` = everyone who created, edited or
 * submitted it, none of whom may approve or reject it.
 */
export const SourceVersionDto = z.object({
  id: z.string(),
  version: z.number().int(),
  status: z.enum(VERSION_STATUSES),
  spec: SourceSpec.nullable(),
  specHash: z.string().nullable(),
  makerId: z.string().nullable(),
  contributorIds: z.array(z.string()),
  /** Who sent it to review last, and when (kept through a reject until the next submit). */
  submitterId: z.string().nullable(),
  submittedAt: z.string().nullable(),
  checkerId: z.string().nullable(),
  reviewComment: z.string().nullable(),
  publishedAt: z.string().nullable(),
  /** What the spec means for its rows, never blocking a save ("Negative amounts are quarantined because direction comes from a column."). */
  warnings: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SourceVersionDto = z.infer<typeof SourceVersionDto>;

/** A user as a version names them; `name` null = the user was deleted (the version keeps the id). */
const VersionPerson = z.object({ id: z.string(), name: z.string().nullable() });

/** GET …/versions/{versionId}: the version and the names of the people it names (maker, contributors, submitter, checker). */
export const SourceVersionDetailDto = SourceVersionDto.extend({ people: z.array(VersionPerson) });
export type SourceVersionDetailDto = z.infer<typeof SourceVersionDetailDto>;

/** GET …/sources/{sourceId}/versions: newest version first unless `sort` says otherwise. */
export const SourceVersionListQuery = ListQuery.omit({ q: true }).extend({ sort: sortParam(SOURCE_VERSION_SORTS) });
export type SourceVersionListQuery = z.infer<typeof SourceVersionListQuery>;

/** A row of the versions list: who made, sent and checked it; no spec (the version page reads it). */
export const SourceVersionRowDto = z.object({
  id: z.string(),
  version: z.number().int(),
  status: z.enum(VERSION_STATUSES),
  maker: VersionPerson.nullable(),
  submitter: VersionPerson.nullable(),
  checker: VersionPerson.nullable(),
  reviewComment: z.string().nullable(),
  submittedAt: z.string().nullable(),
  publishedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SourceVersionRowDto = z.infer<typeof SourceVersionRowDto>;

/**
 * A source's health for the business date in progress (sourceHealth, apps/api/src/modules/ingest/health.ts): `reason`
 * = why it isn't healthy; `missingDate` = the business date whose snapshot or file hasn't arrived (a source delivered
 * per date, still active), else null; `lastError` = the last pull, file or snapshot failure, kept until one succeeds.
 */
export const SourceHealthDto = z.object({
  state: z.enum(SOURCE_HEALTH),
  businessDate: z.string(),
  lagSeconds: z.number().int().nullable(),
  completeThrough: z.string().nullable(),
  reason: z.string().nullable(),
  missingDate: z.string().nullable(),
  lastError: z.string().nullable(),
  /** The last read that succeeded (a pull, a scan of the folder, a snapshot). */
  lastReadAt: z.string().nullable(),
});
export type SourceHealthDto = z.infer<typeof SourceHealthDto>;

/**
 * A row of GET /api/spaces/{spaceId}/sources: `shared` = owned by another space and shared to this one (read-only),
 * `owner` = that space. `health` null = no published version yet (nothing ingests). `rowsToday` = records that count
 * for the health's business date; `quarantinedToday` = lines quarantined for it (null through a share: the quarantine
 * stays with the owner).
 */
export const SourceRowDto = z.object({
  id: z.string(),
  spaceId: z.string(),
  code: z.string(),
  name: z.string(),
  kind: z.enum(SOURCE_KINDS),
  status: z.enum(SOURCE_STATUSES),
  shared: z.boolean(),
  publishedVersion: z.number().int().nullable(),
  owner: z.object({ spaceId: z.string(), name: z.string() }).nullable(),
  health: SourceHealthDto.nullable(),
  rowsToday: z.number().int().nullable(),
  quarantinedToday: z.number().int().nullable(),
  /** The database engine (null for a file inbox, or through a share). */
  engine: z.enum(DB_ENGINES).nullable(),
  /** Where it connects, user@host:port/database: a source admin of the owner space only, else null. */
  server: z.string().nullable(),
  /** What it reads: the table, "Own SELECT", or the folder and file name pattern (the published version's). */
  reads: z.string().nullable(),
  /** How many published recons read it (the owner space's view counts every space's). */
  usedByCount: z.number().int(),
  /** A version waiting: a draft, or one in review. */
  pending: z.object({ version: z.number().int(), status: z.enum(["draft", "in_review"]) }).nullable(),
  /**
   * Records per business date, the 7 dates up to its health's business date (the one `rowsToday` counts), oldest first:
   * the list's trend (owner, 22 Nov). Empty before its first publish.
   */
  recent: z.array(z.number().int()),
  /** Its last watermark pull (its own space only; null for another kind, through a share or before any). */
  lastPull: z.object({
    at: z.string(), status: z.enum(["new", "nothing_new", "failed", "paused", "waiting"]), added: z.number().int(), leftOut: z.number().int(),
    quarantined: z.number().int(), error: z.string().nullable(),
  }).nullable(),
  /**
   * Its last arrival (owner, 9 Dec, as Monitoring's for a feed): its newest business date that became complete and
   * when; null before any.
   */
  lastArrival: z.object({ date: z.string(), at: z.string() }).nullable(),
  /** When it reads next (null while paused or before its first publish). */
  nextRunAt: z.string().nullable(),
  /**
   * How often it reads, the published version's (owner, 8 Dec: the list says the schedule): a snapshot's cron, else a
   * pull or folder check every `every` minutes from `between.from` through `between.to` (HH:MM; null = all day),
   * Asia/Jakarta; null before its first publish.
   */
  schedule: z.union([
    z.strictObject({ cron: z.string() }),
    z.strictObject({ every: z.number().int(), between: z.strictObject({ from: z.string(), to: z.string() }).nullable() }),
  ]).nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SourceRowDto = z.infer<typeof SourceRowDto>;

/**
 * GET /api/spaces/{spaceId}/sources/{sourceId}: the source with its published version and open draft (draft or in
 * review). Through a share: the published version only (connection null, no shares, no draft).
 */
export const SourceDto = SourceRowDto.extend({
  /** The health with the inputs it was judged on (the published spec's `health`; null = not set). */
  health: SourceHealthDto.extend({ graceMinutes: z.number().int().nullable(), deadline: z.string().nullable() }).nullable(),
  /** The next scheduled run (Asia/Jakarta cron of the source); null while paused or without a published version. */
  nextRunAt: z.string().nullable(),
  /** Why a paused source stopped, per column of its table: what the version expects, what was found, the effect. */
  drift: z.object({
    checkedAt: z.string(),
    columns: z.array(z.object({ column: z.string(), expected: z.string(), found: z.string().nullable(), effect: z.string() })),
  }).nullable(),
  /** Records and quarantined lines per business date, the 14 dates up to the one in progress ([] without a published version). */
  days: z.array(z.object({ date: z.string(), records: z.number().int(), quarantined: z.number().int() })),
  /** The published recons that read this source, with the fields each reads (the owner space only; [] through a share). */
  usedBy: z.array(z.object({ id: z.string(), spaceId: z.string(), name: z.string(), fields: z.array(z.string()) })),
  connection: SourceConnectionDto.nullable(),
  /** The lookup connections the open draft and the published version name (the owner space only; [] through a share). */
  lookupConnections: z.array(LookupConnectionDto),
  shares: z.array(SourceShareDto),
  published: SourceVersionDto.nullable(),
  draft: SourceVersionDto.nullable(),
});
export type SourceDto = z.infer<typeof SourceDto>;

/** A guessed column of the sample: `format` = the date format it was read in (yyyyMMdd, yyyy-MM-dd) or null; `emptyPct` = share of empty cells, 0–100 with one decimal. */
export const PreviewColumnDto = z.object({ name: z.string(), type: z.enum(FIELD_TYPES), format: z.string().nullable(), examples: z.array(z.string()), emptyPct: z.number() });
/**
 * A row as it would enter `record`: `amountMinor` is whole minor units as text (never a float); `amountText` the amount
 * as read before its unit and currency scaled it, plain decimal text ("25517.79"), for the wizard's example.
 */
export const PreviewRecordDto = z.object({
  line: z.number().int(),
  businessDate: z.string(),
  bdayIndex: z.number().int(),
  amountMinor: z.string().nullable(),
  amountText: z.string().nullable(),
  currency: z.string().nullable(),
  direction: z.string().nullable(),
  eventTime: z.string().nullable(),
  extRef: z.string().nullable(),
  accountRef: z.string().nullable(),
  attrs: z.record(z.string(), z.union([z.string(), z.boolean(), z.null()])),
  naturalKey: z.string().nullable(),
  rowHash: z.string(),
});
/** A line that would be quarantined: its cells and a reason per column (`_row` when the whole line is at fault). */
export const PreviewQuarantineDto = z.object({ line: z.number().int(), cells: z.array(z.string()), reasons: z.record(z.string(), z.string()) });
/** The preview: counts over the whole sample, the first 100 records and quarantined lines, and the column guesses from its first 200 lines. */
export const SourcePreviewDto = z.object({
  lines: z.number().int(),
  ok: z.number().int(),
  /** Rows the source's conditions left out (keep). */
  skipped: z.number().int(),
  quarantined: z.number().int(),
  /** Rows read as deleted at the source (the spec's `deleted_when`): no record, they void their key's. */
  deleted: z.number().int(),
  columns: z.array(PreviewColumnDto),
  records: z.array(PreviewRecordDto),
  quarantine: z.array(PreviewQuarantineDto),
  /**
   * The spec's lookups run on the sample (absent for a spec without lookups): rows a required lookup found no match for
   * (`skipped`), per lookup the distinct keys sent and how many matched, and the first rows with their lookup values and
   * what became of them (`kept` a record, `skipped` by a lookup, `left_out` by the conditions, `quarantined`).
   */
  lookups: z.object({
    skipped: z.number().int(),
    each: z.array(z.object({ name: z.string(), sent: z.number().int(), matched: z.number().int() })),
    rows: z.array(z.object({
      line: z.number().int(),
      outcome: z.enum(["kept", "skipped", "left_out", "quarantined"]),
      /** The lookup that skipped it (`skipped` only). */
      by: z.string().nullable(),
      /** Per lookup: its column values, or null without a match (or no key sent: an empty key value). */
      values: z.record(z.string(), z.record(z.string(), z.string().nullable()).nullable()),
    })),
  }).optional(),
});
export type SourcePreviewDto = z.infer<typeof SourcePreviewDto>;

/**
 * How a database source's rows narrow over all its data (Count all rows): the rows of the table it reads (`table`, null
 * when the query's table can't be told: `tableNote` says why), after the source's query (`query`; null in table mode,
 * where it is the table), of the one business date asked (`dated`, a watermark source only), then what became of
 * them, in the pipeline's order: deleted at the source, left out by Rows to load before the lookups, skipped by each
 * lookup in order, left out by Rows to load on lookup values, quarantined, kept. Each row is counted once.
 */
export const SourceFunnelDto = z.object({
  table: z.object({ name: z.string(), rows: z.number().int() }).nullable(),
  tableNote: z.string().nullable(),
  query: z.number().int().nullable(),
  dated: z.object({ date: z.string(), rows: z.number().int() }).nullable(),
  deleted: z.number().int(),
  leftBefore: z.number().int(),
  lookups: z.array(z.object({ name: z.string(), skipped: z.number().int() })),
  leftAfter: z.number().int(),
  quarantined: z.number().int(),
  kept: z.number().int(),
});
export type SourceFunnelDto = z.infer<typeof SourceFunnelDto>;

/**
 * A count of a version's rows: queued, running (`rowsDone` of `rowsTotal` read), done (`funnel`) or failed (`error`,
 * the database's own words for a refused query); `businessDate` as asked; kept COUNT_KEEP_HOURS.
 */
export const SourceCountDto = z.object({
  id: z.string(),
  status: z.enum(["queued", "running", "done", "failed"]),
  businessDate: z.string().nullable(),
  rowsDone: z.number().int(),
  rowsTotal: z.number().int().nullable(),
  funnel: SourceFunnelDto.nullable(),
  error: z.string().nullable(),
  startedBy: z.string().nullable(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type SourceCountDto = z.infer<typeof SourceCountDto>;
/** GET …/versions/{versionId}/count: the version's latest count, and the last one done before it while it isn't. */
export const SourceCountStateDto = z.object({ latest: SourceCountDto.nullable(), previous: SourceCountDto.nullable() });
export type SourceCountStateDto = z.infer<typeof SourceCountStateDto>;

/** GET …/sources/{sourceId}/files, /snapshots, /quarantine: newest first; `q` is not read. */
export const IngestListQuery = ListQuery.omit({ q: true, sort: true });
export type IngestListQuery = z.infer<typeof IngestListQuery>;

/**
 * GET …/sources/{sourceId}/records: the source's current records, newest business date first (owner, 21 Nov: see and
 * find what a source stored). `q`: the start of a reference or an account (as stored, case kept); `businessDate`: that
 * date only.
 */
export const RecordListQuery = ListQuery.omit({ sort: true }).extend({ businessDate: isoDate.optional() });
export type RecordListQuery = z.infer<typeof RecordListQuery>;
/**
 * One watermark pull (GET …/pulls, newest first): how it ended and what it brought; `rolledBackAt` when a rollback
 * removed what it wrote; `rollback` what Pull history offers on it: `available`, `pending` (a rollback asked for covers
 * it and hasn't run yet), `unknown_start` (a pull before rollback existed: where it started isn't known), null when
 * there is nothing to roll back.
 */
export const SourcePullDto = z.object({
  id: z.string(),
  startedAt: z.string(),
  finishedAt: z.string(),
  status: z.enum(["new", "nothing_new", "failed", "paused", "waiting"]),
  rows: z.number().int(),
  added: z.number().int(),
  quarantined: z.number().int(),
  leftOut: z.number().int(),
  /** Rows read deleted at the source (the spec's `deleted_when`) that voided a current record. */
  deleted: z.number().int(),
  watermark: z.string().nullable(),
  error: z.string().nullable(),
  rolledBackAt: z.string().nullable(),
  rollback: z.enum(["available", "pending", "unknown_start"]).nullable(),
  /** Connection attempts the source database refused before the pull connected (kept even when a retry got in); 0 normally. */
  refused: z.number().int(),
  /** Rows left out because a required lookup found no match for them (spec 2026-12-01 §4). */
  lookupSkipped: z.number().int(),
});
export type SourcePullDto = z.infer<typeof SourcePullDto>;
/** A stored record: its recon fields, its stored columns and where it came from (a file by name, a pull, a snapshot). */
export const SourceRecordDto = z.object({
  id: z.string(),
  businessDate: z.string(),
  amountMinor: z.string().nullable(),
  currency: z.string().nullable(),
  direction: z.string().nullable(),
  eventTime: z.string().nullable(),
  extRef: z.string().nullable(),
  accountRef: z.string().nullable(),
  naturalKey: z.string().nullable(),
  attrs: z.record(z.string(), z.union([z.string(), z.boolean(), z.null()])),
  origin: z.object({ kind: z.enum(["file", "pull", "snapshot"]), file: z.string().nullable() }),
  createdAt: z.string(),
});
export type SourceRecordDto = z.infer<typeof SourceRecordDto>;

/**
 * A file the inbox picked up. `version` = its place among the ingested files of the same name (1 = first); `reason` =
 * why it was rejected or failed. `rowsNew` = records it added; `rowsOk` − `rowsNew` were stored already.
 */
export const SourceFileDto = z.object({
  id: z.string(),
  name: z.string(),
  sha256: z.string(),
  size: z.number().int(),
  status: z.enum(SOURCE_FILE_STATUSES),
  reason: z.string().nullable(),
  version: z.number().int().nullable(),
  versionOf: z.string().nullable(),
  businessDate: z.string().nullable(),
  rowsTotal: z.number().int(),
  rowsOk: z.number().int(),
  rowsNew: z.number().int(),
  rowsQuarantined: z.number().int(),
  /** Rows of the file read deleted at the source (the spec's `deleted_when`) that voided a current record. */
  rowsDeleted: z.number().int(),
  /** Rows left out because a required lookup found no match for them (spec 2026-12-01 §4). */
  lookupSkipped: z.number().int(),
  receivedAt: z.string(),
});
export type SourceFileDto = z.infer<typeof SourceFileDto>;

/** A snapshot of one business date: at most one active per date; `error` = why it failed. */
export const SourceSnapshotDto = z.object({
  id: z.string(),
  businessDate: z.string(),
  status: z.enum(SNAPSHOT_STATUSES),
  rows: z.number().int(),
  error: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  /** The business date is closed: pulling it again needs a rerun request (Plan 5; none is closed before it). */
  closed: z.boolean(),
});
export type SourceSnapshotDto = z.infer<typeof SourceSnapshotDto>;

/**
 * A quarantined line: where it came from (`file` = the file's name and version when it came in a file), its raw text
 * and a reason per column (`_row` when the whole line is at fault).
 */
export const QuarantineRowDto = z.object({
  id: z.string(),
  origin: z.enum(["file", "pull", "snapshot"]),
  originId: z.string(),
  file: z.object({ name: z.string(), version: z.number().int().nullable() }).nullable(),
  line: z.number().int(),
  raw: z.string(),
  reasons: z.record(z.string(), z.string()),
  businessDate: z.string().nullable(),
  createdAt: z.string(),
});
export type QuarantineRowDto = z.infer<typeof QuarantineRowDto>;

/** POST …/sources/{sourceId}/run: a snapshot source takes the business date to pull (required); others send `{}`. */
export const RunSourceBody = z.strictObject({ businessDate: isoDate.optional() });
export type RunSourceBody = z.infer<typeof RunSourceBody>;
/** `queued` false: a run of the same source (and date) was already waiting, and this one joined it. */
export const RunSourceDto = z.object({ queued: z.boolean() });
export type RunSourceDto = z.infer<typeof RunSourceDto>;
/**
 * POST …/sources/{sourceId}/pulls/{pullId}/rollback (no body): the rollback waits for the source's next pull, queued
 * with it; `pulls` = how many pulls that stored rows it covers (the pull named and those after it).
 */
export const RollbackPullDto = z.object({ pulls: z.number().int() });
export type RollbackPullDto = z.infer<typeof RollbackPullDto>;
