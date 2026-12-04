// The Report format of Import file feeds (docs/superpowers/specs/2026-12-01-import-file-feeds-design.md §7, §8): how a
// mainframe print report is read, stored in the feed's spec as data (page keys, line shapes, column spans, labels,
// value rules, the totals check), never code; what detect proposes on a sample; what the totals check found.
import { z } from "zod";
import { FILE_COLUMN_NAME } from "../import-files";
import {
  REPORT_CODES_MAX, REPORT_COLUMNS_MAX, REPORT_CONTEXT_MAX, REPORT_DATE_FORMS, REPORT_FIGURES_MAX, REPORT_KINDS_MAX, REPORT_LINES_MAX, REPORT_PICK_PARTS_MAX, REPORT_PICK_SEP_MAX,
  REPORT_SHAPE_MAX, REPORT_UNCLASSIFIED_MAX, REPORT_VALUE_TYPES,
  REPORT_WIDTH_MAX, reportRowNames,
} from "../import-report";
import { FILE_ENCODINGS } from "../sources";
import { ImportZipDto, ImportZipMemberName } from "./import-zip";

const name = z.string().regex(FILE_COLUMN_NAME, "A name can't hold a quote, a backslash or a control character.");
const key = z.string().max(REPORT_WIDTH_MAX);
const kindId = z.string().regex(/^k\d{1,2}$/);
/** How a value is read: a number (thousands separators, signs, `.00`), a date in the confirmed form, a time, or text; `split` = a composite value's rest ("-360") under another name. */
const valueRule = {
  type: z.enum(REPORT_VALUE_TYPES),
  date: z.enum(REPORT_DATE_FORMS).optional(),
  decimal: z.enum([".", ","]).optional(),
  split: z.strictObject({ name }).optional(),
};

/**
 * One column of the loaded kind's row. A columns layout reads characters [start, end) of the record's line `line` (0 =
 * the lead line; end null = to the end of the line); a labels layout reads the value of `label` ("TRAN DTE", a repeat
 * "CONV RTE #2"). `fillDown`: blank = the value above (a column printed once per group). `pick` (a labels layout's, owner
 * 4 Dec): the value cut at `sep` and parts [from, to) of it kept, joined by `sep` again (to null = every part from
 * `from` on): "5-07" split by "-" is { from 0, to 1 } "5" and { from 1, to null } "07".
 */
export const ImportReportPick = z.strictObject({
  sep: z.string().min(1).max(REPORT_PICK_SEP_MAX),
  from: z.number().int().min(0).max(REPORT_PICK_PARTS_MAX - 1),
  to: z.number().int().min(1).max(REPORT_PICK_PARTS_MAX).nullable(),
}).refine((p) => p.to === null || p.to > p.from, { message: "A part's end comes after its start." });
export type ImportReportPick = z.infer<typeof ImportReportPick>;

export const ImportReportColumn = z.strictObject({
  name,
  line: z.number().int().min(0).max(REPORT_LINES_MAX - 1).optional(),
  start: z.number().int().min(0).max(REPORT_WIDTH_MAX).optional(),
  end: z.number().int().min(1).max(REPORT_WIDTH_MAX).nullable().optional(),
  label: z.string().min(1).max(80).optional(),
  fillDown: z.boolean().optional(),
  pick: ImportReportPick.optional(),
  ...valueRule,
});
export type ImportReportColumn = z.infer<typeof ImportReportColumn>;

/** A value printed above the rows (`ISSUER`, `REP DATE`, a page title at `hdr2_0`) carried onto every row below it. */
export const ImportReportContext = z.strictObject({ from: z.string().min(1).max(80), name, ...valueRule });
export type ImportReportContext = z.infer<typeof ImportReportContext>;

const Shape = z.array(z.number().int().min(0).max(2 * REPORT_WIDTH_MAX)).max(REPORT_SHAPE_MAX);
/**
 * A record kind the report prints (one table of it). `pages`: the page header shapes that print it; `titles`: its column
 * titles (a page header not seen at setup still finds its kind by them); a columns layout's `lines`: each record line's
 * shapes (token positions); a labels layout's `lead`: the label a record starts with.
 */
export const ImportReportKind = z.strictObject({
  id: kindId,
  title: z.string().max(200),
  layout: z.enum(["columns", "labels"]),
  pages: z.array(key).max(20),
  titles: z.array(key).max(10),
  lines: z.array(z.strictObject({ shapes: z.array(Shape).min(1).max(4) })).max(REPORT_LINES_MAX),
  lead: z.string().max(80).optional(),
});
export type ImportReportKind = z.infer<typeof ImportReportKind>;

/**
 * One figure of a total line: the number(s) at `at` (1-based, in reading order; two are added up) against the rows read
 * since the last such line (`section`) or in the file: their count, or the sum of `column`; ×`scale` (100: the file
 * prints minor units); `where`: only rows whose `column` holds one of `values` (a code filter).
 */
export const ImportReportFigure = z.strictObject({
  name: z.string().trim().min(1).max(60),
  at: z.array(z.number().int().min(1).max(60)).min(1).max(2),
  measure: z.enum(["count", "sum"]),
  column: name.optional(),
  scale: z.union([z.literal(1), z.literal(100)]),
  where: z.strictObject({ column: name, values: z.array(z.string().trim().min(1).max(60)).min(1).max(REPORT_CODES_MAX) }).optional(),
});
export type ImportReportFigure = z.infer<typeof ImportReportFigure>;

/** The file's own totals (§8): which total line (its label: the first line up to its first digit) and its figures. */
export const ImportReportTotals = z.strictObject({
  match: z.string().trim().min(1).max(120),
  scope: z.enum(["section", "file"]),
  figures: z.array(ImportReportFigure).min(1).max(REPORT_FIGURES_MAX),
});
export type ImportReportTotals = z.infer<typeof ImportReportTotals>;

/**
 * A print report's reading (§7.1). `asa`: the first character of each line is carriage control; `page`: the line that
 * starts a page (its key; null = one page) and the keys each line of the page header may have; `skip`: lines left out
 * (column titles); `contextLines`, `headerFree`: where context values are printed; `kinds`: every record kind (so their
 * lines are known), `load` the one this feed loads, `columns` its row; `context`: the context values each row carries;
 * `totals`: the file's totals check (null = off); `unclassified`: lines that may fit no layout before the file fails
 * (null: one in a thousand of its non-blank lines, at most 50, or none without a totals check: unclassifiedAllowed);
 * `decimal`: the report's decimal mark (its values and total lines), "." unless detect found ",".
 */
export const ImportReportFormat = z.strictObject({
  kind: z.literal("report"),
  encoding: z.enum(FILE_ENCODINGS),
  asa: z.boolean(),
  page: z.strictObject({ start: key.nullable(), header: z.array(z.array(key).max(40)).max(40) }),
  skip: z.array(key).max(300),
  contextLines: z.array(key).max(REPORT_CONTEXT_MAX),
  headerFree: z.array(z.string().regex(/^hdr\d{1,2}_\d{1,2}$/)).max(REPORT_CONTEXT_MAX),
  kinds: z.array(ImportReportKind).min(1).max(REPORT_KINDS_MAX),
  load: kindId,
  columns: z.array(ImportReportColumn).min(1).max(REPORT_COLUMNS_MAX),
  context: z.array(ImportReportContext).max(REPORT_CONTEXT_MAX),
  totals: ImportReportTotals.nullable(),
  unclassified: z.number().int().min(0).max(REPORT_UNCLASSIFIED_MAX).nullable(),
  decimal: z.enum([".", ","]).optional(),
  /** The context value that is the report's own date (`REP DATE`, `Tanggal Laporan`): kept on each check, information only. */
  reportDate: name.optional(),
}).superRefine((f, ctx) => {
  const kind = f.kinds.find((k) => k.id === f.load);
  if (new Set(f.kinds.map((k) => k.id)).size !== f.kinds.length) ctx.addIssue({ code: "custom", message: "Each record kind once.", path: ["kinds"] });
  // a label block's start is its lead label: without one, two blocks with no ruler between them would read as one record
  f.kinds.forEach((k, i) => { if (k.layout === "labels" && !k.lead) ctx.addIssue({ code: "custom", message: `${k.title || k.id}: say which label starts a record.`, path: ["kinds", i, "lead"] }); });
  if (!kind) { ctx.addIssue({ code: "custom", message: "Pick the record kind the feed loads.", path: ["load"] }); return; }
  f.columns.forEach((c, i) => {
    if (kind.layout === "labels" && c.label === undefined) ctx.addIssue({ code: "custom", message: `${c.name}: say which label it reads.`, path: ["columns", i, "label"] });
    if (kind.layout === "columns") {
      if (c.start === undefined || c.line === undefined) ctx.addIssue({ code: "custom", message: `${c.name}: say where on the line it is.`, path: ["columns", i, "start"] });
      else if (c.line >= kind.lines.length) ctx.addIssue({ code: "custom", message: `${c.name}: its record has ${kind.lines.length} line${kind.lines.length === 1 ? "" : "s"}.`, path: ["columns", i, "line"] });
      else if (c.end !== undefined && c.end !== null && c.end <= c.start) ctx.addIssue({ code: "custom", message: `${c.name}: its end is before its start.`, path: ["columns", i, "end"] });
    }
  });
  for (const [i, c] of [...f.columns, ...f.context].entries()) {
    if (c.type === "date" && !c.date) ctx.addIssue({ code: "custom", message: `${c.name}: confirm how its dates are printed.`, path: [i < f.columns.length ? "columns" : "context", i < f.columns.length ? i : i - f.columns.length, "date"] });
  }
  const names = reportRowNames(f);
  if (new Set(names).size !== names.length) ctx.addIssue({ code: "custom", message: "Give each column and context value its own name.", path: ["columns"] });
  const known = new Set(names);
  if (f.reportDate !== undefined && !f.context.some((c) => c.name === f.reportDate && c.type === "date")) {
    ctx.addIssue({ code: "custom", message: "The report date is one of the context values read as a date.", path: ["reportDate"] });
  }
  f.totals?.figures.forEach((g, i) => {
    if (g.measure === "sum" && (!g.column || !known.has(g.column))) ctx.addIssue({ code: "custom", message: `${g.name}: pick the column it adds up.`, path: ["totals", "figures", i, "column"] });
    if (g.where && !known.has(g.where.column)) ctx.addIssue({ code: "custom", message: `${g.name}: the code filter's column isn't one of the row's.`, path: ["totals", "figures", i, "where"] });
  });
});
export type ImportReportFormat = z.infer<typeof ImportReportFormat>;

/** What a totals check found: total lines compared, matching, not compared (a sample's cut), the first mismatch, one sentence. */
export const ImportReportTotalsResult = z.object({
  match: z.string(),
  scope: z.enum(["section", "file"]),
  checked: z.number().int(),
  matched: z.number().int(),
  skipped: z.number().int(),
  mismatch: z.object({ line: z.number().int(), names: z.array(z.string()), file: z.array(z.string()), read: z.array(z.string()), message: z.string() }).nullable(),
  message: z.string(),
});
export type ImportReportTotalsResult = z.infer<typeof ImportReportTotalsResult>;

/** A run's or a preview's report checks: the totals (null = off) and why the file doesn't read like its format (empty = fine). */
export const ImportReportCheckDto = z.object({
  totals: ImportReportTotalsResult.nullable(),
  /** The report's own date as printed in its header (YYYY-MM-DD), null without one. */
  reportDate: z.string().nullable(),
  problems: z.array(z.string()),
  lines: z.number().int(),
  unclassified: z.number().int(),
});
export type ImportReportCheckDto = z.infer<typeof ImportReportCheckDto>;

/** A record kind detect found: its rows in the sample, its row's columns, the totals check it suggests (or why none), dates to confirm, card number columns. */
export const ImportReportKindProposal = z.object({
  id: kindId,
  title: z.string(),
  layout: z.enum(["columns", "labels"]),
  rows: z.number().int(),
  columns: z.array(ImportReportColumn),
  totals: ImportReportTotals.nullable(),
  totalsNote: z.string(),
  /** Date columns whose form the sample leaves open (`26/10/03`: YY/MM/DD or DD/MM/YY): the forms it also fits, and why. */
  confirm: z.array(z.object({ name: z.string(), options: z.array(z.enum(REPORT_DATE_FORMS)), why: z.string() })),
  /** Columns holding card numbers (Luhn): shown in full here (import.manage), masked in every log line. */
  cards: z.array(z.string()),
});
export type ImportReportKindProposal = z.infer<typeof ImportReportKindProposal>;

/**
 * POST /api/imports/file-detect/report, …/feeds/{id}/detect/report and /api/imports/report-sample: a sample of a report
 * (its first and last lines: `tailFrom` = where the last ones start, `tailLine` = their first line's number in the file
 * when known; `complete` = the whole file) and how detect proposes to read it (null: it doesn't read as a report).
 */
export const ImportReportDetectDto = z.object({
  file: z.object({ name: z.string(), size: z.number().int(), path: z.string().nullable(), from: z.enum(["server", "kept", "upload"]) }),
  sample: z.object({ lines: z.array(z.string()), tailFrom: z.number().int().nullable(), tailLine: z.number().int().nullable(), complete: z.boolean() }),
  format: ImportReportFormat.nullable(),
  kinds: z.array(ImportReportKindProposal),
  context: z.array(ImportReportContext),
  notes: z.array(z.string()),
  /** A package: the zip, its members and the one read (spec 2026-12-01 §6); null for a plain file. */
  zip: ImportZipDto.nullable().optional(),
});
export type ImportReportDetectDto = z.infer<typeof ImportReportDetectDto>;

/** POST /api/imports/report-sample's query: the picked file's whole size, and `head` = its first bytes' length when only its head and tail are sent. */
export const ImportReportSampleQuery = z.object({
  size: z.string().regex(/^\d{1,13}$/, "Send the file's size in bytes."),
  head: z.string().regex(/^\d{1,9}$/, "Send the head's length in bytes.").optional(),
  /** A zip picked on the computer: the member to read (else the first one matching `pattern`, else the first readable one). */
  member: ImportZipMemberName.optional(),
  /** The feed's member pattern as resolved for the sample's File date: the members it matches are marked. */
  pattern: z.string().min(1).max(255).optional(),
});
export type ImportReportSampleQuery = z.infer<typeof ImportReportSampleQuery>;
