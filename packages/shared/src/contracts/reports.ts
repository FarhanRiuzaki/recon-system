import { z } from "zod";
import { RESULT_STATUSES } from "../results";
import { DATE_PATTERNS, FILTER_OPS, REPORT_COLUMNS_MAX, REPORT_DATASETS, REPORT_FILE_STATUSES, REPORT_FORMATS, REPORT_GROUPS_MAX, REPORT_HEADER_LINES_MAX, REPORT_KINDS, REPORT_LOOKUPS_MAX, REPORT_MODES, REPORT_NAME_MAX, REPORT_SEND_STATUSES, REPORT_TOTALS, REPORT_VERSION_STATUSES, folderProblem } from "../reports";
import { HOST_KEY_FINGERPRINT } from "../import-files";
import { KEY_NO, LOOKUP_COLUMNS_MAX, LOOKUP_ENGINES, LOOKUP_IDENT, LOOKUP_KEY_TYPES, LOOKUP_KEYS_MAX, LOOKUP_NAME, LOOKUP_TIMEOUT_MAX_SECONDS, LOOKUP_TIMEOUT_MIN_SECONDS } from "../lookups";
import { ConnectionOptions } from "./sources";
import { fileConnectionFields, fileConnectionRules, fileSecrets } from "./imports";
import { REPORT_DATABASE_SORTS, REPORT_DESTINATION_SORTS, REPORT_FILE_SORTS, REPORT_SEND_SORTS, REPORT_SORTS, REPORT_TEMPLATE_SORTS } from "../paging";
import { ListQuery, sortParam } from "./common";
import { filterSelection } from "./filter-selection";

export { REPORT_FILE_SORTS, REPORT_TEMPLATE_SORTS };

const day = z.iso.date();
/** A field of the data: `a:<field>` / `b:<field>` (a side's source record: core field or `attrs.<name>`), `recon:<field>`, `recap:<field>`. */
export const REPORT_REF = /^(a|b|item):[a-z][a-z0-9_.]*$|^recon:[A-Za-z_]+$|^recap:[a-z_]+$|^lookup:[a-z][a-z0-9_]{0,31}\.[a-z][a-z0-9_]{0,62}$/;
const ref = z.string().regex(REPORT_REF, "Pick a field of the data.");
/** v1's column key (a v1 stored spec still carries it). */
const columnKey = z.string().regex(/^(a|b):[a-z][a-z0-9_.]*$|^recon:[A-Za-z]+$/, "Pick a column of the recon's results.");

/** v1 settings (spec 2026-11-25 "Draft: Wizard"): read only to convert a stored v1 version (report-spec.ts fromV1). */
export const ReportSpecV1 = z.strictObject({
  kind: z.enum(REPORT_KINDS),
  rows: z.strictObject({ statuses: z.array(z.enum(RESULT_STATUSES)), side: z.enum(["a", "b", "both"]), reasons: z.array(z.string().max(80)).max(50) }),
  columns: z.array(z.strictObject({ key: columnKey, header: z.string().max(80) })),
  groups: z.array(columnKey), totals: z.array(z.strictObject({ fn: z.enum(REPORT_TOTALS), column: columnKey.optional() })),
  output: z.strictObject({ format: z.enum(["csv", "xlsx", "pdf"]), fileName: z.string(), masking: z.enum(["masked", "full"]), title: z.string().optional(), subtitle: z.string().optional() }),
  when: z.strictObject({ afterRun: z.boolean(), onRequest: z.boolean() }), official: z.boolean(),
});
export type ReportSpecV1 = z.infer<typeof ReportSpecV1>;

const short = (n: number) => z.string().max(n);
export const ColumnContent = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("field"), ref, fallback: ref.optional() }),
  z.strictObject({ kind: z.literal("formula"), cel: z.string().trim().min(1, "Write the formula.").max(1000, "A formula is at most 1,000 characters.") }),
  z.strictObject({ kind: z.literal("text"), text: short(200) }),
  z.strictObject({ kind: z.literal("rownum") }),
]);
export type ColumnContent = z.infer<typeof ColumnContent>;
export const ColumnFormat = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("number"), decimals: z.number().int().min(0).max(4), thousands: z.enum([".", ",", "none"]), negative: z.enum(["minus", "paren", "trailing"]), prefix: short(10), suffix: short(10) }),
  z.strictObject({ kind: z.literal("date"), pattern: z.enum(DATE_PATTERNS) }),
  z.strictObject({ kind: z.literal("text"), case: z.enum(["as_is", "upper", "lower"]) }),
  z.strictObject({ kind: z.literal("auto") }),
]);
export type ColumnFormat = z.infer<typeof ColumnFormat>;
export const ColumnLayout = z.strictObject({
  align: z.enum(["l", "c", "r"]), width: z.number().int().min(1).max(200), pad: z.enum([" ", "0"]),
  /** Text only: the cell is its value as long as it is, not cut and not filled (owner, 11 Dec). Left out = `width`. */
  fit: z.boolean().optional(),
  /** Text only: the column header's own width. Left out = as the data (`width`, or as long as it is under `fit`). */
  headerWidth: z.number().int().min(1).max(200).optional(),
});
export type ColumnLayout = z.infer<typeof ColumnLayout>;
export const ReportColumn = z.strictObject({
  id: z.string().regex(/^c[0-9a-z]{1,12}$/), header: short(80), content: ColumnContent, format: ColumnFormat, layout: ColumnLayout,
  highlight: z.strictObject({ when: z.enum(["not_zero", "negative", "empty", "equals"]), value: short(80).optional(), style: z.enum(["red", "bold"]) }).optional(),
  /** A status field's cell: in words ("Matched late", when absent) or the code a system reads (`matched_late`). */
  statusAs: z.enum(["words", "code"]).optional(),
});
export type ReportColumn = z.infer<typeof ReportColumn>;
export const HeaderLine = z.strictObject({
  label: short(80),
  value: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("text"), text: short(200) }), z.strictObject({ kind: z.literal("field"), ref }), z.strictObject({ kind: z.literal("count") }), z.strictObject({ kind: z.literal("sum"), ref })]),
});
export type HeaderLine = z.infer<typeof HeaderLine>;

const lookupIdent = z.string().regex(LOOKUP_IDENT, "Use a-z, 0-9 and _ in lower case, starting with a letter");
const LOOKUP_SECONDS = `Enter ${LOOKUP_TIMEOUT_MIN_SECONDS} to ${LOOKUP_TIMEOUT_MAX_SECONDS} seconds.`;
/**
 * A lookup of a report design (DEC-072 stage 4, owner 11 Dec): another database asked per row, as a source's lookup
 * is. `keys` are the row's values sent, in order: `as` names the column of `:keys`, `ref` the field of the data it is
 * read from, `type` how it is sent (text when left out). `query` is one SELECT reading `:keys` and answering `k._k`
 * (bound as parameters, never spliced; checked SELECT-only at every save and again before every run). Its `columns`
 * become the fields `lookup:<name>.<column>`; those in `customer` are customer data (masked in a masked file). A row
 * without a match keeps its place with these fields empty; of several answer rows for one key the first is used.
 * `database` = a report database of the space. `timeoutSeconds`: how long one batch may take (left out = 60 s).
 */
export const ReportLookup = z.strictObject({
  name: z.string().regex(LOOKUP_NAME, "Use a-z, 0-9 and _ in lower case, starting with a letter, up to 32 characters"),
  database: z.uuid("Pick the database it reads."),
  keys: z.array(z.strictObject({ as: lookupIdent, ref, type: z.enum(LOOKUP_KEY_TYPES).optional() })).min(1, "Add the key it matches on.").max(LOOKUP_KEYS_MAX),
  query: z.string().trim().min(1, "Write the query.").max(20_000),
  columns: z.array(lookupIdent).min(1, "Name the columns it brings.").max(LOOKUP_COLUMNS_MAX),
  customer: z.array(lookupIdent).max(LOOKUP_COLUMNS_MAX),
  timeoutSeconds: z.number().int(LOOKUP_SECONDS).min(LOOKUP_TIMEOUT_MIN_SECONDS, LOOKUP_SECONDS).max(LOOKUP_TIMEOUT_MAX_SECONDS, LOOKUP_SECONDS).optional(),
});
export type ReportLookup = z.infer<typeof ReportLookup>;

/** A report template version's design (spec 2026-11-26 "Spec v2"): free columns, optional sections, one design to every format. */
export const ReportSpec = z.strictObject({
  v: z.literal(2),
  dataset: z.enum(REPORT_DATASETS),
  rows: z.strictObject({ filters: z.array(z.strictObject({ ref, op: z.enum(FILTER_OPS), value: z.array(short(120)).max(50) })).max(20) }),
  columns: z.array(ReportColumn).max(REPORT_COLUMNS_MAX, `A report has at most ${REPORT_COLUMNS_MAX} columns.`),
  groups: z.array(ref).max(REPORT_GROUPS_MAX, `Group by at most ${REPORT_GROUPS_MAX} fields.`),
  /** One line per group (its fields, its totals), no detail rows: a summary by any field (owner 26 Nov). */
  summaryOnly: z.boolean().default(false),
  totals: z.strictObject({ on: z.boolean(), perGroup: z.boolean(), columns: z.record(z.string(), z.enum(["sum", "count"])) }),
  sections: z.strictObject({
    title: z.strictObject({ on: z.boolean(), text: short(200) }),
    header: z.strictObject({ on: z.boolean(), lines: z.array(HeaderLine).max(REPORT_HEADER_LINES_MAX) }),
    columnHeaders: z.boolean(),
    footer: z.strictObject({ on: z.boolean(), stamp: z.boolean(), pageNumbers: z.boolean(), text: short(200) }),
  }),
  output: z.strictObject({
    format: z.enum(REPORT_FORMATS), fileName: z.string().trim().min(1, "Name the file.").max(150),
    masking: z.enum(["masked", "full"]),
    csv: z.strictObject({ delimiter: z.enum([",", ";", "\t", "|"]), quote: z.enum(["auto", "all"]) }),
    lineEnding: z.enum(["crlf", "lf"]), encoding: z.enum(["utf8", "ascii"]), groupLines: z.boolean(),
    /** Text only: a separator put between the fixed-width columns (owner, 11 Dec). Left out = none, as before. */
    txt: z.strictObject({ separator: z.enum(["|", ";", ",", "\t"]) }).optional(),
  }),
  /** Other databases asked per row (DEC-072 stage 4). Left out = none, so a design saved before reads as it did. */
  lookups: z.array(ReportLookup).max(REPORT_LOOKUPS_MAX, `A design has at most ${REPORT_LOOKUPS_MAX} lookups.`).optional(),
}).superRefine((s, c) => {
  const lookups = s.lookups ?? [];
  if (lookups.length && s.dataset === "recap") c.addIssue({ code: "custom", message: "The daily recap has no rows to look up. Remove the lookups, or read results or items.", path: ["lookups"] });
  const declared = new Set<string>();
  lookups.forEach((l, i) => {
    if (lookups.findIndex((x) => x.name === l.name) !== i) c.addIssue({ code: "custom", message: `Lookup "${l.name}" is named twice.`, path: ["lookups", i, "name"] });
    l.keys.forEach((k, j) => {
      if (k.ref.startsWith("lookup:")) c.addIssue({ code: "custom", message: "A key reads a field of the row itself, not of a lookup.", path: ["lookups", i, "keys", j, "ref"] });
      if (k.as === KEY_NO || l.keys.findIndex((x) => x.as === k.as) !== j) c.addIssue({ code: "custom", message: k.as === KEY_NO ? `${KEY_NO} is the key row's number: name the key another way.` : `Key "${k.as}" is named twice.`, path: ["lookups", i, "keys", j, "as"] });
    });
    l.columns.forEach((col, j) => {
      if (col === KEY_NO || l.columns.indexOf(col) !== j) c.addIssue({ code: "custom", message: col === KEY_NO ? `${KEY_NO} is the key row's number, not a column to bring.` : `Column "${col}" is named twice.`, path: ["lookups", i, "columns", j] });
      declared.add(`lookup:${l.name}.${col}`);
    });
    l.customer.forEach((col, j) => { if (!l.columns.includes(col)) c.addIssue({ code: "custom", message: `"${col}" is not a column this lookup brings.`, path: ["lookups", i, "customer", j] }); });
  });
  // a field of a lookup the design doesn't have (removed, renamed): said where it is read
  const gone = (r: string | undefined) => !!r && r.startsWith("lookup:") && !declared.has(r);
  const GONE = "This reads a lookup column the design no longer has.";
  s.columns.forEach((col, i) => { if (col.content.kind === "field" && (gone(col.content.ref) || gone(col.content.fallback))) c.addIssue({ code: "custom", message: GONE, path: ["columns", i, "content"] }); });
  s.rows.filters.forEach((f, i) => { if (gone(f.ref)) c.addIssue({ code: "custom", message: GONE, path: ["rows", "filters", i, "ref"] }); });
  s.groups.forEach((g, i) => { if (gone(g)) c.addIssue({ code: "custom", message: GONE, path: ["groups", i] }); });
  s.sections.header.lines.forEach((l, i) => { if ((l.value.kind === "field" || l.value.kind === "sum") && gone(l.value.ref)) c.addIssue({ code: "custom", message: GONE, path: ["sections", "header", "lines", i] }); });
  if (s.summaryOnly && !s.groups.length) c.addIssue({ code: "custom", message: "Group by at least one field for a summary.", path: ["summaryOnly"] });
  const ids = new Set<string>();
  s.columns.forEach((col, i) => { if (ids.has(col.id)) c.addIssue({ code: "custom", message: "Two columns have one id.", path: ["columns", i, "id"] }); ids.add(col.id); });
  for (const k of Object.keys(s.totals.columns)) if (!ids.has(k)) c.addIssue({ code: "custom", message: "A total names a column that isn't in the report.", path: ["totals", "columns", k] });
});
export type ReportSpec = z.infer<typeof ReportSpec>;

export const ReportTemplateDto = z.object({
  id: z.uuid(), configId: z.uuid(), recon: z.object({ code: z.string(), name: z.string() }), name: z.string(), dataset: z.enum(REPORT_DATASETS),
  format: z.enum(REPORT_FORMATS), status: z.enum(["draft", "active", "retired"]),
  activeVersion: z.number().int().nullable(), draftVersionId: z.uuid().nullable(), lastFileAt: z.string().nullable(), retiredAt: z.string().nullable(),
  /** Whether a report uses it: then it can be retired, not deleted. */
  inUse: z.boolean(),
});
export type ReportTemplateDto = z.infer<typeof ReportTemplateDto>;

export const ReportVersionDto = z.object({
  id: z.uuid(), templateId: z.uuid(), version: z.number().int(), status: z.enum(REPORT_VERSION_STATUSES), spec: ReportSpec,
  madeBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  /** `decidedAt`: when it became active. */
  updatedAt: z.string(), decidedAt: z.string().nullable(),
});
export type ReportVersionDto = z.infer<typeof ReportVersionDto>;

export const ReportFileDto = z.object({
  id: z.uuid(), reportId: z.uuid(), report: z.string(), templateId: z.uuid(), template: z.string(), version: z.number().int(), configId: z.uuid(), recon: z.string(),
  from: day, to: day, format: z.enum(REPORT_FORMATS), status: z.enum(REPORT_FILE_STATUSES), progress: z.number().int().min(0).max(100),
  final: z.boolean(), dates: z.array(z.object({ date: day, final: z.boolean() })), rows: z.number().int().nullable(), size: z.number().int().nullable(),
  masking: z.enum(["masked", "full"]), fileName: z.string(), fileVersion: z.number().int(),
  /** Who asked for it (stage 3 adds the file made when its date is signed off). */
  /** Who asked for it; `signoff` = made by the app when its date was signed off (an Automatic report). */
  madeBy: z.discriminatedUnion("kind", [z.object({ kind: z.literal("user"), userId: z.uuid(), name: z.string() }), z.object({ kind: z.literal("signoff") })]),
  error: z.string().nullable(), madeAt: z.string(), readyAt: z.string().nullable(),
});
export type ReportFileDto = z.infer<typeof ReportFileDto>;

export const CreateReportTemplateBody = z.strictObject({ configId: z.uuid(), name: z.string().trim().min(1, "Name the report.").max(REPORT_NAME_MAX) });
export type CreateReportTemplateBody = z.infer<typeof CreateReportTemplateBody>;
/** PATCH …/templates/:id: the design's name, at any time (owner 11 Dec). */
export const RenameReportTemplateBody = z.strictObject({ name: z.string().trim().min(1, "Name the report.").max(REPORT_NAME_MAX) });
export type RenameReportTemplateBody = z.infer<typeof RenameReportTemplateBody>;
export const SaveReportVersionBody = z.strictObject({ name: z.string().trim().min(1, "Name the report.").max(REPORT_NAME_MAX).optional(), spec: ReportSpec });
export type SaveReportVersionBody = z.infer<typeof SaveReportVersionBody>;
export const GenerateReportBody = z.strictObject({ reportId: z.uuid(), from: day, to: day });
export type GenerateReportBody = z.infer<typeof GenerateReportBody>;
/** A field of the designer's Data pane (spec v2 "Designer UX"): its ref, label, type and whether it is customer data. */
export const ReportFieldDto = z.object({ ref: z.string(), label: z.string(), type: z.enum(["text", "number", "date", "status"]), customer: z.boolean() });
export type ReportFieldDto = z.infer<typeof ReportFieldDto>;
export const ReportFieldsDto = z.object({ groups: z.array(z.object({ label: z.string(), fields: z.array(ReportFieldDto) })) });
export type ReportFieldsDto = z.infer<typeof ReportFieldsDto>;
export const ReportFieldsQuery = z.object({ dataset: z.enum(REPORT_DATASETS) });
export type ReportFieldsQuery = z.infer<typeof ReportFieldsQuery>;
export const ReportPreviewBody = z.strictObject({ date: day });
export const ReportDraftPreviewBody = z.strictObject({ date: day, spec: ReportSpec });
export type ReportDraftPreviewBody = z.infer<typeof ReportDraftPreviewBody>;
export type ReportPreviewBody = z.infer<typeof ReportPreviewBody>;
export const TestReportBody = z.strictObject({ from: day, to: day });
export type TestReportBody = z.infer<typeof TestReportBody>;

export const ReportTemplateListQuery = ListQuery.extend({ sort: sortParam(REPORT_TEMPLATE_SORTS).optional(), recon: z.uuid().optional(), status: filterSelection(z.enum(["draft", "active", "retired"])).optional() });
export type ReportTemplateListQuery = z.infer<typeof ReportTemplateListQuery>;
export const ReportFileListQuery = ListQuery.extend({
  sort: sortParam(REPORT_FILE_SORTS).optional(), report: z.uuid().optional(),
  final: filterSelection(z.enum(["final", "not_final"])).optional(), status: filterSelection(z.enum(REPORT_FILE_STATUSES)).optional(),
});
export type ReportFileListQuery = z.infer<typeof ReportFileListQuery>;

/**
 * A report (owner 11 Dec 2026, DEC-072): a design put to use under a name. Its files are its history; a person asks
 * for one by its dates (Manual), or the app makes and sends one at each sign-off (Automatic). `last` = its newest file, `files` = how many were made (a removed one counts).
 */
export const ReportDto = z.object({
  id: z.uuid(), name: z.string(), templateId: z.uuid(), template: z.string(), templateStatus: z.enum(["draft", "active", "retired"]),
  configId: z.uuid(), recon: z.string(), format: z.enum(REPORT_FORMATS), masking: z.enum(["masked", "full"]),
  files: z.number().int(), last: z.object({ at: z.string(), by: z.string(), status: z.enum(REPORT_FILE_STATUSES) }).nullable(),
  /** Manual, or Automatic: made and sent to `destination` (a connection of the space, into `folder`) when a date is signed off. */
  delivery: z.object({ mode: z.enum(REPORT_MODES), destinationId: z.uuid().nullable(), destination: z.string().nullable(), folder: z.string() }),
  /** Files whose newest send failed and wasn't sent again since (the report's alert). */
  sendsFailed: z.number().int(),
  createdAt: z.string(), updatedAt: z.string(),
});
export type ReportDto = z.infer<typeof ReportDto>;
const reportName = z.string().trim().min(1, "Name the report.").max(REPORT_NAME_MAX);
export const CreateReportBody = z.strictObject({ templateId: z.uuid(), name: reportName });
export type CreateReportBody = z.infer<typeof CreateReportBody>;
export const RenameReportBody = z.strictObject({ name: reportName });
export type RenameReportBody = z.infer<typeof RenameReportBody>;
/** `delivery=failed`: only the reports with a file that couldn't be made at sign-off or sent. */
export const ReportListQuery = ListQuery.extend({ sort: sortParam(REPORT_SORTS).optional(), recon: z.uuid().optional(), template: z.uuid().optional(), delivery: z.enum(["failed"]).optional() });
export type ReportListQuery = z.infer<typeof ReportListQuery>;
/** GET …/reports/items/:id/dates: each date of a range, whether the recon ran for it and whether it is signed off. */
export const ReportDatesQuery = z.object({ from: day, to: day });
export type ReportDatesQuery = z.infer<typeof ReportDatesQuery>;
export const ReportDatesDto = z.object({ dates: z.array(z.object({ date: day, ran: z.boolean(), final: z.boolean() })) });
export type ReportDatesDto = z.infer<typeof ReportDatesDto>;

// ---- Delivery (DEC-072 stage 3): the space's servers, a report's delivery, and the sends.

const folder = z.string().trim().superRefine((v, ctx) => { const why = folderProblem(v); if (why) ctx.addIssue({ code: "custom", message: why }); });

/**
 * POST / PATCH …/reports/destinations: a server of the space that reports are sent to (FTP or SFTP). The first save
 * needs its secret; left out later, the stored one stays (only for the same server and user). An SFTP server needs
 * `hostKey`: the fingerprint Test connection showed, confirmed by the user.
 */
export const ReportDestinationBody = z.strictObject({
  name: z.string().trim().min(1, "Name the connection.").max(REPORT_NAME_MAX),
  ...fileConnectionFields, ...fileSecrets, hostKey: z.string().regex(HOST_KEY_FINGERPRINT).nullable(),
}).superRefine((c, ctx) => {
  fileConnectionRules(c, ctx);
  if (c.engine === "sftp" && !c.hostKey) ctx.addIssue({ code: "custom", message: "Test the connection and confirm the server's host key.", path: ["hostKey"] });
});
export type ReportDestinationBody = z.infer<typeof ReportDestinationBody>;

/** POST …/reports/destinations/test: a server as typed (`id` = the saved one whose secret serves when none is typed); `folder` is looked at too. */
export const ReportDestinationTestBody = z.strictObject({
  id: z.uuid().optional(), ...fileConnectionFields, ...fileSecrets, hostKey: z.string().regex(HOST_KEY_FINGERPRINT).nullable().optional(), folder: folder.optional(),
}).superRefine(fileConnectionRules);
export type ReportDestinationTestBody = z.infer<typeof ReportDestinationTestBody>;
export const ReportDestinationTestDto = z.object({ ok: z.boolean(), message: z.string(), code: z.string().nullable(), hostKey: z.string().nullable(), hostKeyChanged: z.boolean() });
export type ReportDestinationTestDto = z.infer<typeof ReportDestinationTestDto>;

export const ReportDestinationDto = z.object({
  id: z.uuid(), name: z.string(), ...fileConnectionFields, hostKey: z.string().nullable(),
  /** How many reports send to it (it can't be deleted while one does). */
  reports: z.number().int(), updatedAt: z.string(),
});
export type ReportDestinationDto = z.infer<typeof ReportDestinationDto>;
export const ReportDestinationListQuery = ListQuery.extend({ sort: sortParam(REPORT_DESTINATION_SORTS).optional() });
export type ReportDestinationListQuery = z.infer<typeof ReportDestinationListQuery>;

/** PUT …/reports/items/{id}/delivery: Manual, or Automatic with the connection and the folder its files go to. */
export const ReportDeliveryBody = z.strictObject({ mode: z.enum(REPORT_MODES), destinationId: z.uuid().nullable(), folder })
  .superRefine((b, ctx) => { if (b.mode === "automatic" && !b.destinationId) ctx.addIssue({ code: "custom", message: "Pick the connection the report is sent to.", path: ["destinationId"] }); });
export type ReportDeliveryBody = z.infer<typeof ReportDeliveryBody>;

/** One send of a file to a server: every try of it is this row (`attempts`); a Send again is a new row. */
export const ReportSendDto = z.object({
  id: z.uuid(), reportId: z.uuid(), fileId: z.uuid(), fileName: z.string(), from: day, to: day,
  /** The connection's name and the path on it, as they were when sent. */
  destination: z.string(), path: z.string(),
  status: z.enum(REPORT_SEND_STATUSES), attempts: z.number().int(),
  /** Why it failed, or why the last try did while it waits for the next (`nextTryAt`). */
  error: z.string().nullable(), nextTryAt: z.string().nullable(),
  by: z.discriminatedUnion("kind", [z.object({ kind: z.literal("user"), name: z.string() }), z.object({ kind: z.literal("signoff") })]),
  at: z.string(), sentAt: z.string().nullable(),
});
export type ReportSendDto = z.infer<typeof ReportSendDto>;
export const ReportSendListQuery = ListQuery.extend({ sort: sortParam(REPORT_SEND_SORTS).optional(), report: z.uuid().optional(), status: filterSelection(z.enum(REPORT_SEND_STATUSES)).optional() });
export type ReportSendListQuery = z.infer<typeof ReportSendListQuery>;
/** POST …/reports/files/{id}/send: send a Final file again, to the report's connection or another of the space. */
export const SendReportFileBody = z.strictObject({ destinationId: z.uuid().optional(), folder: folder.optional() });
export type SendReportFileBody = z.infer<typeof SendReportFileBody>;

// ---- Report databases (DEC-072 stage 4): the databases of a space its report designs may look values up in.
const dbFields = {
  engine: z.enum(LOOKUP_ENGINES), host: z.string().trim().min(1, "Enter the server's name or address.").max(255), port: z.number().int().min(1).max(65_535),
  database: z.string().trim().min(1, "Enter the database.").max(128), user: z.string().trim().min(1, "Enter the user.").max(128),
  /** Left out on a change = the stored one, for the same engine, host, port, database and user only. */
  password: z.string().max(1024).optional(), options: ConnectionOptions.prefault({}),
};
/** POST / PATCH …/reports/databases: a database under a name. Stored encrypted; the password is never answered. */
export const ReportDatabaseBody = z.strictObject({ name: z.string().trim().min(1, "Name the database.").max(REPORT_NAME_MAX), ...dbFields });
export type ReportDatabaseBody = z.infer<typeof ReportDatabaseBody>;
/** POST …/reports/databases/test: the values as typed, tried (SELECT 1), nothing stored; `id` lets the stored password serve. */
export const ReportDatabaseTestBody = z.strictObject({ id: z.uuid().optional(), ...dbFields });
export type ReportDatabaseTestBody = z.infer<typeof ReportDatabaseTestBody>;
/** `server`: only for who may connect the space to a database or see a lookup's server; a designer picks by name. `designs` = designs whose draft or active version reads it. */
export const ReportDatabaseDto = z.object({
  id: z.uuid(), name: z.string(), engine: z.enum(LOOKUP_ENGINES), options: ConnectionOptions,
  server: z.object({ host: z.string(), port: z.number().int(), database: z.string(), user: z.string() }).optional(),
  designs: z.number().int(), updatedAt: z.string(),
});
export type ReportDatabaseDto = z.infer<typeof ReportDatabaseDto>;
export const ReportDatabaseListQuery = ListQuery.extend({ sort: sortParam(REPORT_DATABASE_SORTS).optional() });
export type ReportDatabaseListQuery = z.infer<typeof ReportDatabaseListQuery>;
