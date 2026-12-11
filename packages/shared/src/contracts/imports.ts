import { z } from "zod";
import {
  ATTENTION_ACTIONS, ATTENTION_KINDS, BATCH_PREFIX, RUN_DATES_MAX, RUN_PLANS, CHECK_RESULTS, COLUMN_NAME, COLUMN_TYPES, DATE_STATES, DB_TARGETS, HISTORY_SOURCE, HISTORY_STATUSES,
  RUN_STATUSES, RUN_TIME, QUERY_CARD_ID, QUERY_CARD_NAME_MAX, QUERY_CARDS_MAX, SCHEDULER_STATES, STG_TABLE_NAME,
} from "../imports";
import { parseCron } from "../cron";
import {
  FEED_KINDS, FILE_COLUMN_NAME, FILE_COLUMNS_MAX, FILE_DUE_DAYS_MAX, FILE_DUE_DAYS_MIN, FILE_ENGINES, FILE_PATH_MAX, FILE_READY_SECONDS_MAX, HOST_KEY_FINGERPRINT, locationProblem, STG_FILE_TABLE_NAME,
} from "../import-files";
import { IMPORT_CHECK_SORTS, IMPORT_FEED_SORTS, IMPORT_HISTORY_SORTS, IMPORT_MONITOR_FEED_SORTS, IMPORT_MONITOR_RECON_SORTS, IMPORT_RUN_SORTS } from "../paging";
import { ListQuery, sortParam } from "./common";
import { filterSelection } from "./filter-selection";
import { categorySelection, ReconCategoryRef } from "./recon-categories";
import { reportRowNames } from "../import-report";
import { ROW_RULE_OPS, ROW_RULE_VALUE_MAX, ROW_RULE_VALUES_MAX, ROW_RULES_MAX, ruleShapeProblem } from "../import-row-rules";
import { ImportReportCheckDto, ImportReportFormat, ImportReportTotalsResult } from "./import-report";
import { ImportFilePackage, ImportZipDto, ImportZipMemberName, ImportZipPassword, ImportZipReadMemberDto } from "./import-zip";
import { DetectDto, FileFormat } from "./sources";

export { IMPORT_CHECK_SORTS, IMPORT_FEED_SORTS, IMPORT_HISTORY_SORTS, IMPORT_MONITOR_FEED_SORTS, IMPORT_MONITOR_RECON_SORTS, IMPORT_RUN_SORTS };

const realDate = (d: string) => { const t = Date.parse(`${d}T00:00:00Z`); return !Number.isNaN(t) && new Date(t).toISOString().startsWith(d); };
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(realDate, "Not a real date");
const runTime = z.string().regex(RUN_TIME, "Use HH:MM, 24-hour.");
/** A five-field cron in the app time zone, read as the screen reads it (`parseCron`), runs at least 5 minutes apart. */
const cronText = z.string().max(100).superRefine((v, c) => {
  const r = parseCron(v);
  if (typeof r === "string") c.addIssue({ code: "custom", message: r });
});
/** A column of the DWH query's result (as the query names it). */
const sourceColumn = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);

export const ImportDateState = z.enum(DATE_STATES);
export const ImportSchedulerState = z.enum(SCHEDULER_STATES);
export const ImportCheckResult = z.enum(CHECK_RESULTS);
export const ImportRunStatus = z.enum(RUN_STATUSES);
export const ImportHistoryStatus = z.enum(HISTORY_STATUSES);
export const ImportTrigger = z.enum(["schedule", "manual"]);

/** One column of a target table (the system columns are added on their own). */
export const ImportColumn = z.strictObject({
  name: z.string().regex(COLUMN_NAME),
  type: z.enum(COLUMN_TYPES),
  /** varchar / char length; varchar without one is unbounded. */
  length: z.number().int().min(1).max(10_485_760).optional(),
  precision: z.number().int().min(1).max(38).optional(),
  scale: z.number().int().min(0).max(38).optional(),
  required: z.boolean(),
  /** The only values the column takes (a CHECK constraint), e.g. D and C. */
  allowed: z.array(z.string().min(1).max(100)).min(1).max(50).optional(),
});
export type ImportColumn = z.infer<typeof ImportColumn>;

/**
 * The dedupe key, also the table's unique index ux_<name>_dedupe; `normalize` = compared as upper(btrim(column)). It is
 * the transaction's identity (spec 2026-11-30 §8): a date read again is compared row by row on it, so a column a source
 * may correct (an amount) doesn't belong in it.
 */
export const ImportDedupeKey = z.array(z.strictObject({ column: z.string().regex(COLUMN_NAME), normalize: z.boolean() })).min(1).max(8)
  .refine((k) => new Set(k.map((d) => d.column)).size === k.length, "Each column once in the dedupe key.");
export type ImportDedupeKey = z.infer<typeof ImportDedupeKey>;

const tableNamed = (name: RegExp) => z.strictObject({
  name: z.string().regex(name),
  columns: z.array(ImportColumn).min(1).max(200),
  dedupe: ImportDedupeKey,
});
/** A host feed's table (`stg_<biller>_host`). */
export const ImportTable = tableNamed(STG_TABLE_NAME);
export type ImportTable = z.infer<typeof ImportTable>;
/** A file feed's table: any `stg_<name>` (the billers' `stg_kai_biller` among them). */
export const ImportFileTable = tableNamed(STG_FILE_TABLE_NAME);

/** Per value of the code column: where the row came from, its transaction type ("" = take it from the row) and whether its mapping was checked. */
export const ImportCodeRules = z.strictObject({
  column: sourceColumn,
  rules: z.array(z.strictObject({
    code: z.string().min(1).max(40),
    sourceType: z.string().max(40),
    transactionType: z.string().max(100),
    verified: z.boolean(),
  })).max(200),
});
export type ImportCodeRules = z.infer<typeof ImportCodeRules>;

/**
 * One rule of a file feed's rows to load (import-row-rules.ts): a column of its table, a condition and its values (a
 * list for "is one of", "starts with" …; one for "is at least" …; two for "is between"; none for "is empty").
 */
export const ImportRowRule = z.strictObject({
  column: z.string().regex(COLUMN_NAME),
  when: z.enum(ROW_RULE_OPS),
  values: z.array(z.string().max(ROW_RULE_VALUE_MAX)).max(ROW_RULE_VALUES_MAX).optional(),
}).superRefine((r, ctx) => {
  // the shape of its values; the column's kind (numbers, dates) is checked on save, against the table
  const p = ruleShapeProblem(r);
  if (p) ctx.addIssue({ code: "custom", message: p });
});
export type ImportRowRule = z.infer<typeof ImportRowRule>;
export const ImportRowRules = z.array(ImportRowRule).max(ROW_RULES_MAX);

/** A target column's source in one query card: a CEL expression over `row`, `code` and `out`; "" = NULL. */
export const ImportMapping = z.array(z.strictObject({ column: z.string().regex(COLUMN_NAME), expr: z.string().max(1000) })).max(200);
export type ImportMapping = z.infer<typeof ImportMapping>;

/**
 * One query card (owner 27 Nov): a SELECT for one MIS date over a group of transaction codes the owner decided read
 * alike, and how its rows fill the feed's one table. Every card of a feed loads into the same table, as one batch per
 * MIS date; a code belongs to one card only (else its rows would load twice). `id` is stable (q1, q2 …).
 */
export const ImportQueryCard = z.strictObject({
  id: z.string().regex(QUERY_CARD_ID),
  name: z.string().trim().min(1, "Name the query.").max(QUERY_CARD_NAME_MAX),
  /** One SELECT for one MIS date, with :julian_mis_date and/or :mis_date. */
  query: z.string().min(1, "Write the query.").max(20_000),
  mapping: ImportMapping.optional(),
});
export type ImportQueryCard = z.infer<typeof ImportQueryCard>;

/**
 * A host feed's settings (spec §4–§6). Everything after `due` may be missing while the scheduler is off (the monitor needs
 * only the history source, prefix, start date and due); turning the scheduler on needs all of it.
 */
export const ImportDbFeedSpec = z.strictObject({
  kind: z.literal("db_host"),
  historySource: z.string().regex(HISTORY_SOURCE),
  batchPrefix: z.string().regex(BATCH_PREFIX),
  startDate: isoDate,
  /** MIS date D is due on D + 1 at `time`, plus `graceMinutes`. */
  due: z.strictObject({ time: runTime, graceMinutes: z.number().int().min(0).max(720) }),
  /** The query cards, read in this order; their rows load together as one batch per MIS date. */
  queries: z.array(ImportQueryCard).min(1).max(QUERY_CARDS_MAX).optional(),
  /** Any row = the source is loaded for that date (one for the feed, whatever its cards). */
  readinessQuery: z.string().min(1).max(20_000).optional(),
  table: ImportTable.optional(),
  codeRules: ImportCodeRules.nullable().optional(),
  /** When it runs: one or more crons (Asia/Jakarta); a run still going after `maxMinutes` counts as stuck. */
  schedule: z.strictObject({ crons: z.array(cronText).min(1).max(5), maxMinutes: z.number().int().min(5).max(240) }).optional(),
  /** host: an IMPORTED date is final until a Rerun. */
  revision: z.literal("none").optional(),
});
export type ImportDbFeedSpec = z.infer<typeof ImportDbFeedSpec>;

/**
 * Where one File date's file is (file feeds, spec 2026-12-01 §5): a path whose date tokens ({yyyyMMdd}, {ddMMyy} …) take
 * the File date, the date written in the file's name (owner, 1 Dec: a file feed's batch is keyed by it), with `*` for an
 * unknown part of the file name; one file per date. Ready when its size held over `readySeconds` (0 = one look).
 */
export const ImportFileLocation = z.strictObject({
  path: z.string().trim().min(1).max(FILE_PATH_MAX).superRefine((v, c) => {
    const why = locationProblem(v);
    if (why) c.addIssue({ code: "custom", message: why });
  }),
  readySeconds: z.number().int().min(0).max(FILE_READY_SECONDS_MAX),
  /** The file is a zip (stage 3, spec §6): which members the feed reads, whether it needs the zip's password. */
  package: ImportFilePackage.optional(),
});
export type ImportFileLocation = z.infer<typeof ImportFileLocation>;

const readColumns = z.array(z.string().regex(FILE_COLUMN_NAME)).min(1).max(FILE_COLUMNS_MAX)
  .refine((c) => new Set(c).size === c.length, "Give each column its own name.");
/** Delimited or fixed-width text (the Sources file reader) and its columns' names, in order. */
export const ImportTextRead = z.strictObject({
  format: FileFormat.refine((f) => f.kind !== "excel", "A file feed reads delimited or fixed-width text files, or print reports."),
  columns: readColumns,
});
/** A print report (stage 2, spec 2026-12-01 §7) and the names its row has (columns, split parts, context values: reportRowNames). */
export const ImportReportRead = z.strictObject({ format: ImportReportFormat, columns: readColumns }).superRefine((r, ctx) => {
  if (reportRowNames(r.format).join("\u0000") !== r.columns.join("\u0000")) ctx.addIssue({ code: "custom", message: "The columns are the report's row names, in order.", path: ["columns"] });
});
/** How a file is read and its columns' names, in order: text (delimited, fixed width) or a print report. */
export const ImportFileRead = z.union([ImportTextRead, ImportReportRead]);
export type ImportFileRead = z.infer<typeof ImportFileRead>;

/**
 * A file feed's settings (spec 2026-12-01 §3): the shared part (history source, start date, due, table, schedule) with
 * where its file is and how it is read, and one mapping over `row` (the file's columns as text). Its server is the
 * feed's own connection (import_connections scope feed). Everything after `due` may be missing while the scheduler is off.
 */
export const ImportFileFeedSpec = z.strictObject({
  kind: z.literal("file"),
  historySource: z.string().regex(HISTORY_SOURCE),
  startDate: isoDate,
  /**
   * File date D is due `days` days after D (FILE_DUE_DAYS_MIN 0 to FILE_DUE_DAYS_MAX) at `time`, plus `graceMinutes` (the
   * billers' file of D arrives on D + 1: days 1; 0 = on D itself, and the feed's dates then run up to today: latestBatchDate).
   */
  due: z.strictObject({ time: runTime, graceMinutes: z.number().int().min(0).max(720), days: z.number().int().min(FILE_DUE_DAYS_MIN).max(FILE_DUE_DAYS_MAX) }),
  location: ImportFileLocation.optional(),
  read: ImportFileRead.optional(),
  table: ImportFileTable.optional(),
  mapping: ImportMapping.optional(),
  /** Rows to load (excludedBy, under Table and mapping): a mapped row is loaded only when every rule here holds … */
  keepOnly: ImportRowRules.optional(),
  /** … and no rule here does. */
  leaveOut: ImportRowRules.optional(),
  schedule: z.strictObject({ crons: z.array(cronText).min(1).max(5), maxMinutes: z.number().int().min(5).max(240) }).optional(),
});
export type ImportFileFeedSpec = z.infer<typeof ImportFileFeedSpec>;

/** A feed's settings, by what it reads: `db_host` (the DWH) or `file` (an FTP / SFTP server). */
export const ImportFeedSpec = z.discriminatedUnion("kind", [ImportDbFeedSpec, ImportFileFeedSpec]);
export type ImportFeedSpec = z.infer<typeof ImportFeedSpec>;

export const ImportFeedBody = z.strictObject({ name: z.string().trim().min(1).max(100), spec: ImportFeedSpec });
export type ImportFeedBody = z.infer<typeof ImportFeedBody>;
/** PATCH: the fields sent replace the feed's (a spec is replaced whole). */
export const ImportFeedPatchBody = ImportFeedBody.partial();
export type ImportFeedPatchBody = z.infer<typeof ImportFeedPatchBody>;

export const ImportTableState = z.enum(["missing", "created", "adopted"]);

export const ImportFeedDto = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(FEED_KINDS),
  spec: ImportFeedSpec,
  schedulerOn: z.boolean(),
  tableState: ImportTableState,
  /** What still keeps the scheduler from going on, as sentences; empty = complete. */
  missing: z.array(z.string()),
  updatedAt: z.string(),
});
export type ImportFeedDto = z.infer<typeof ImportFeedDto>;

export const ImportFeedRowDto = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(FEED_KINDS),
  historySource: z.string(),
  table: z.string().nullable(),
  schedulerOn: z.boolean(),
  crons: z.array(z.string()),
  complete: z.boolean(),
  updatedAt: z.string(),
});
export type ImportFeedRowDto = z.infer<typeof ImportFeedRowDto>;

export const ImportFeedListQuery = ListQuery.extend({ sort: sortParam(IMPORT_FEED_SORTS) });
export type ImportFeedListQuery = z.infer<typeof ImportFeedListQuery>;

/** One execution of a feed's job (also when it found no date to do). */
export const ImportRunDto = z.object({
  id: z.string(),
  feedId: z.string(),
  trigger: ImportTrigger,
  /** The run time it was scheduled for; null for a manual run. */
  scheduledFor: z.string().nullable(),
  startedAt: z.string(),
  heartbeatAt: z.string(),
  finishedAt: z.string().nullable(),
  status: ImportRunStatus,
  dates: z.number().int(),
  message: z.string().nullable(),
  by: z.object({ id: z.string(), name: z.string() }).nullable(),
  /**
   * Connection attempts refused before the run connected (spec §6.9: kept even when a retry got in), per database: the
   * staging database (pg_hba refusals, retried statement by statement) and the DWH (a refused login, retried on a fresh
   * connection). 0 normally; the log shows "connected after N refused attempts".
   */
  refused: z.object({ staging: z.number().int(), dwh: z.number().int(), file: z.number().int() }),
  /** The job it ran (POST …/run answers it), so the screen that asked follows exactly this run; null for a run before it was kept. */
  jobId: z.string().nullable(),
});
export type ImportRunDto = z.infer<typeof ImportRunDto>;

/** One look at one MIS date of a feed. */
export const ImportCheckDto = z.object({
  id: z.string(),
  date: z.string(),
  at: z.string(),
  trigger: ImportTrigger,
  result: ImportCheckResult,
  rows: z.number().int().nullable(),
  inserted: z.number().int().nullable(),
  /** Rows of the earlier versions deleted and loaded again (the replacing engine, before spec 2026-11-30 §8); null since. */
  replaced: z.number().int().nullable(),
  /**
   * A revision's counts (spec 2026-11-30 §8; null for a first load and before it): rows whose values changed (updated
   * in place, a deleted one brought back included), rows the source no longer has (marked deleted), rows the same.
   */
  updated: z.number().int().nullable(),
  deleted: z.number().int().nullable(),
  unchanged: z.number().int().nullable(),
  historyId: z.string().nullable(),
  message: z.string().nullable(),
  by: z.object({ id: z.string(), name: z.string() }).nullable(),
  /** A file feed's file as this check read it (its name, bytes and SHA-256); null for a host feed or a file not read. */
  file: z.object({ name: z.string(), size: z.number().int(), hash: z.string() }).nullable(),
  /** A report's own totals as this check compared them (spec 2026-12-01 §8); null when it has no totals check or wasn't read. */
  totals: ImportReportTotalsResult.nullable(),
  /** A report's own date as its header prints it (YYYY-MM-DD): information only; null otherwise. */
  reportDate: z.string().nullable(),
  /** A package's members this check read (spec 2026-12-01 §6), each with its bytes, rows and own totals, the first ZIP_MEMBERS_KEPT; null for a plain file. */
  members: z.array(ImportZipReadMemberDto).nullable(),
  /** How many members it read in all (more than `members` lists past ZIP_MEMBERS_KEPT); null for a plain file. */
  membersTotal: z.number().int().nullable(),
  /**
   * The dates its rows held (information only, owner 2 Dec): each `date` column of the feed's table, in table order, with
   * its earliest and latest value among the rows mapped (a File date's file may hold the day before: "transactions 1 Dec");
   * a column with no value is left out. Null when no rows were mapped (not ready, failed before mapping, before 2 Dec).
   */
  dates: z.array(z.object({ column: z.string(), from: z.string(), to: z.string() })).nullable(),
});
export type ImportCheckDto = z.infer<typeof ImportCheckDto>;

/** One row of import_file_history (staging), whoever wrote it (this engine or import-host). */
export const ImportHistoryDto = z.object({
  id: z.string(),
  fileName: z.string(),
  fileDate: z.string().nullable(),
  status: ImportHistoryStatus,
  fileSize: z.number().int(),
  fileHash: z.string(),
  totalRows: z.number().int().nullable(),
  insertedRows: z.number().int().nullable(),
  duplicateInFile: z.number().int().nullable(),
  alreadyInDb: z.number().int().nullable(),
  replacedRows: z.number().int().nullable(),
  previousId: z.string().nullable(),
  errorMessage: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type ImportHistoryDto = z.infer<typeof ImportHistoryDto>;

export const ImportRunListQuery = ListQuery.extend({ sort: sortParam(IMPORT_RUN_SORTS), status: ImportRunStatus.optional() });
export type ImportRunListQuery = z.infer<typeof ImportRunListQuery>;
export const ImportCheckListQuery = ListQuery.extend({ sort: sortParam(IMPORT_CHECK_SORTS), date: isoDate.optional() });
export type ImportCheckListQuery = z.infer<typeof ImportCheckListQuery>;
export const ImportHistoryListQuery = ListQuery.extend({ sort: sortParam(IMPORT_HISTORY_SORTS), date: isoDate.optional(), status: ImportHistoryStatus.optional() });
export type ImportHistoryListQuery = z.infer<typeof ImportHistoryListQuery>;

export const ImportSchedulerDto = z.object({
  state: ImportSchedulerState,
  /** For `lock_left`: the MIS date whose batch is held (Release frees it). */
  lockDate: z.string().nullable(),
  lastRun: ImportRunDto.nullable(),
  nextRun: z.string().nullable(),
  message: z.string().nullable(),
  /**
   * Since when the state holds, for a bad one: a lock's last write, a stuck run's start, the missed run time, the first
   * of the failed runs in a row (connection_failing, last_run_failed; within the last 26 hours); null otherwise.
   */
  since: z.string().nullable(),
  /** For `stuck`: the run Release closes. */
  runId: z.string().nullable(),
});
export type ImportSchedulerDto = z.infer<typeof ImportSchedulerDto>;

/** GET /api/imports/issues: the Monitoring badge. */
export const ImportIssuesDto = z.object({ count: z.number().int() });
export type ImportIssuesDto = z.infer<typeof ImportIssuesDto>;

// ---- Monitoring by exception (DEC-067, spec 2026-11-30 §6). Each feed is watched up to its latest date
// (latestBatchDate): yesterday in Asia/Jakarta (D-1), or today for a file feed due on its own File date (due.days 0).
// A feed's recons are derived, never stored: the feed's table → the sources whose published version reads it → the
// published recons using those sources, read only in the spaces the caller may open (a Superadmin: every space).

export const ImportDbTarget = z.enum(DB_TARGETS);
export const ImportAttentionKind = z.enum(ATTENTION_KINDS);
export const ImportAttentionAction = z.enum(ATTENTION_ACTIONS);

/**
 * Where a feed sits for the caller: Recon category › Recon › Feed. The first recon the caller may see (by the catalog's
 * order, then name; `category` null = Uncategorized), `moreRecons` = how many other recons the caller may see read it;
 * `recon` null = none the caller may see (no recon or category of another space is ever named). `feed` null for an item
 * that isn't about one feed (the worker, a database).
 */
export const ImportFeedPath = z.object({
  category: z.string().nullable(),
  recon: z.string().nullable(),
  moreRecons: z.number().int(),
  feed: z.string().nullable(),
});
export type ImportFeedPath = z.infer<typeof ImportFeedPath>;

/** One Needs attention item; the list is worst first (ATTENTION_KINDS order, then the oldest `since`, then the feed). */
export const ImportAttentionDto = z.object({
  kind: ImportAttentionKind,
  feed: z.object({ id: z.string(), name: z.string() }).nullable(),
  path: ImportFeedPath,
  /** The MIS dates it is about, oldest first (missing, failed, lock_left, late); [] otherwise. */
  dates: z.array(z.string()),
  /** Since when (an instant): the oldest missing date's due time, the oldest failure, the run's start …; null when unknown. */
  since: z.string().nullable(),
  /** One sentence for the screen (the error or the scheduler's message, the refusal count …). */
  message: z.string(),
  action: ImportAttentionAction,
  /** For `stuck`: the run to release. */
  runId: z.string().nullable(),
  /** For `refusals`: the database. */
  target: ImportDbTarget.nullable(),
});
export type ImportAttentionDto = z.infer<typeof ImportAttentionDto>;

/** Connection attempts and refusals of one database over a window. */
export const ImportConnectionWindow = z.object({ attempts: z.number().int(), refused: z.number().int() });
export type ImportConnectionWindow = z.infer<typeof ImportConnectionWindow>;

/**
 * One database's connection health (spec §6.9), from what import runs and source pulls recorded (import_runs.refused_*,
 * source_pulls.refused). `attempts` = refused attempts + connections asked for: one per import run (staging), one per
 * MIS date a run read (DWH), one per source pull whose connection names this host and database. Pool reuse means a
 * connection asked for may not have opened a new one, so the share refused is a floor of the true rate, never inflated.
 * `lastRefusedAt` = the start of the latest run or pull that met a refusal. `often`: the last hour's share is at least
 * REFUSAL_ALERT_SHARE with at least REFUSAL_ALERT_MIN_ATTEMPTS attempts (also a Needs attention item).
 */
export const ImportConnectionHealthDto = z.object({
  target: ImportDbTarget,
  /** Host and database names only (never the login); null when not configured. */
  host: z.string().nullable(),
  database: z.string().nullable(),
  lastHour: ImportConnectionWindow,
  day: ImportConnectionWindow,
  week: ImportConnectionWindow,
  lastRefusedAt: z.string().nullable(),
  often: z.boolean(),
});
export type ImportConnectionHealthDto = z.infer<typeof ImportConnectionHealthDto>;

/** GET /api/imports/monitoring: is there anything to do? */
export const ImportMonitoringDto = z.object({
  now: z.string(),
  /**
   * The date the summary counts when every feed's latest date is the same (D-1, or today when every feed is due on its own
   * File date); null when they differ: each feed is then counted at its own latest date (yesterday's, today's).
   */
  date: z.string().nullable(),
  workerAlive: z.boolean(),
  /** Every feed (whatever the caller's spaces: feeds are global). */
  feeds: z.number().int(),
  /** Each feed's latest date over every feed that had started by then, by state (every state present, 0 when none). */
  summary: z.record(ImportDateState, z.number().int()),
  /** Needs attention, worst first; the badge (GET /api/imports/issues) is its length. */
  attention: z.array(ImportAttentionDto),
  /** Staging, then the DWH. */
  connections: z.array(ImportConnectionHealthDto),
});
export type ImportMonitoringDto = z.infer<typeof ImportMonitoringDto>;

/**
 * A feed's punctuality over the last PUNCTUALITY_DAYS MIS dates (from its start date): `counted` = dates that arrived or
 * are past due (a date not due yet and not loaded isn't judged), `onTime` = arrived by the due time (a missing date counts
 * as not on time), `share` = onTime / counted (null when nothing is counted); `medianMinutes` = the median arrival over
 * the arrived dates, in minutes after 00:00 Asia/Jakarta on D + 1 (may pass 1440 for a date arriving a day later), null
 * when none arrived.
 */
export const ImportPunctualityDto = z.object({
  counted: z.number().int(),
  onTime: z.number().int(),
  share: z.number().nullable(),
  medianMinutes: z.number().int().nullable(),
});
export type ImportPunctualityDto = z.infer<typeof ImportPunctualityDto>;

/** A feed in Monitoring (the recons table's expanded rows, its sections, the feed page). */
export const ImportMonitorFeedDto = z.object({
  id: z.string(),
  name: z.string(),
  /** What it reads: its batch date is a MIS date (db_host) or a File date (file). */
  kind: z.enum(FEED_KINDS),
  historySource: z.string(),
  /** The staging table it loads (what sources are matched on); null before one is defined. */
  table: z.string().nullable(),
  schedulerOn: z.boolean(),
  scheduler: ImportSchedulerDto,
  /** Its latest date (latestBatchDate: D-1, or today when due on its own File date): its state, when it arrived (the first import), its due time. */
  current: z.object({ date: z.string(), state: ImportDateState.nullable(), at: z.string().nullable(), due: z.string() }),
  /** The last MONITOR_DAYS batch dates, oldest first, ending at its latest date; `state` null before the feed's start date. */
  strip: z.array(z.object({ date: z.string(), state: ImportDateState.nullable() })),
  /** When its newest arrived date arrived (within PUNCTUALITY_DAYS); null when none. */
  lastArrivalAt: z.string().nullable(),
  punctuality: ImportPunctualityDto,
});
export type ImportMonitorFeedDto = z.infer<typeof ImportMonitorFeedDto>;

/**
 * One recon the caller may see that reads one or more feeds. `state` = its worst feed's D-1 state
 * (DATE_STATES_WORST_FIRST); `ready` = every feed's D-1 arrived (imported or late). Feeds by name.
 */
export const ImportMonitorReconDto = z.object({
  id: z.string(),
  name: z.string(),
  space: z.object({ id: z.string(), name: z.string() }),
  category: ReconCategoryRef.nullable(),
  /** The category's place in the catalog (null = Uncategorized, listed last): the web draws a group header on a change. */
  categoryPosition: z.number().int().nullable(),
  state: ImportDateState,
  ready: z.boolean(),
  feeds: z.array(ImportMonitorFeedDto),
});
export type ImportMonitorReconDto = z.infer<typeof ImportMonitorReconDto>;

/** The feeds' filters shared by the recons list and its sections: `q` (a recon, category or feed name), D-1 state, scheduler. */
const monitorFilters = {
  q: z.string().max(200).optional(),
  /** A recon matches when one of its feeds' D-1 state is selected; a feed in a section, when its own is. */
  state: filterSelection(ImportDateState).optional(),
  /** As `state`, on the scheduler's state. */
  scheduler: filterSelection(ImportSchedulerState).optional(),
};
/**
 * GET /api/imports/monitoring/recons (and /facets): pages over recons (one row per recon the caller may see that reads a
 * feed), so a page holds whole recons with all their feeds; `category` = ids and/or "none" (Uncategorized).
 */
export const ImportMonitorReconQuery = ListQuery.extend({ ...monitorFilters, sort: sortParam(IMPORT_MONITOR_RECON_SORTS), category: categorySelection().optional() });
export type ImportMonitorReconQuery = z.infer<typeof ImportMonitorReconQuery>;

/**
 * GET /api/imports/monitoring/by-feed (and /facets): Monitoring by feed, one row per feed (every feed, also those in no
 * recon the caller may see); `q` matches a feed, recon or category name; `category` = ids and/or "none": a feed matches
 * when one of its recons the caller may see is in it (a feed in no such recon matches no category).
 */
export const ImportMonitorFeedQuery = ListQuery.extend({ ...monitorFilters, sort: sortParam(IMPORT_MONITOR_FEED_SORTS), category: categorySelection().optional() });
export type ImportMonitorFeedQuery = z.infer<typeof ImportMonitorFeedQuery>;

/** GET /api/imports/monitoring/feeds: the two sections outside the recons table, with the table's search and filters. */
export const ImportMonitorSectionQuery = z.object(monitorFilters);
export type ImportMonitorSectionQuery = z.infer<typeof ImportMonitorSectionQuery>;

/**
 * The feeds outside the recons table: `hidden` = read by a published source, but by no recon the caller may see
 * ("Not in a recon you can see": none exists, or it is in a space the caller can't open); `unread` = no published source
 * of any space reads its table yet (or it has no table). Each by name; feeds are few (bounded by the feed catalog).
 */
export const ImportMonitorSectionsDto = z.object({ hidden: z.array(ImportMonitorFeedDto), unread: z.array(ImportMonitorFeedDto) });
export type ImportMonitorSectionsDto = z.infer<typeof ImportMonitorSectionsDto>;

/**
 * A row of Monitoring by feed: the feed (ImportMonitorFeedDto), the recons the caller may see that read it (by category
 * order, then name) and why there are none: `reach` = `recons` (it has some), `hidden` (a published source reads it but
 * no recon the caller may see uses it), `unread` (no published source reads its table yet).
 */
export const ImportMonitorFeedRowDto = ImportMonitorFeedDto.extend({
  recons: z.array(z.object({ id: z.string(), name: z.string(), space: z.object({ id: z.string(), name: z.string() }), category: ReconCategoryRef.nullable() })),
  reach: z.enum(["recons", "hidden", "unread"]),
});
export type ImportMonitorFeedRowDto = z.infer<typeof ImportMonitorFeedRowDto>;

/** GET /api/imports/monitoring/feeds/{feedId}: `month` YYYY-MM, default the month of the feed's latest date. */
export const ImportFeedMonitorQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() });
export type ImportFeedMonitorQuery = z.infer<typeof ImportFeedMonitorQuery>;

/** One day of a feed's month calendar; `state` null before the feed's start date or after its latest date. */
export const ImportCalendarDayDto = z.object({
  date: z.string(),
  state: ImportDateState.nullable(),
  rows: z.number().int().nullable(),
  at: z.string().nullable(),
  message: z.string().nullable(),
});
export type ImportCalendarDayDto = z.infer<typeof ImportCalendarDayDto>;

/** The feed page's monitoring part: the feed, its recons the caller may see, its month calendar. */
export const ImportFeedMonitorDto = z.object({
  now: z.string(),
  /** The feed's latest date (latestBatchDate): the newest day of its calendar. */
  date: z.string(),
  feed: ImportMonitorFeedDto,
  /** The recons the caller may see that read it (by category order, then name). */
  recons: z.array(z.object({ id: z.string(), name: z.string(), space: z.object({ id: z.string(), name: z.string() }), category: ReconCategoryRef.nullable() })),
  /** A published source reads it but no recon above does ("Not in a recon you can see"). */
  hidden: z.boolean(),
  /** Why its dates can't run by hand yet (setup not complete, no host connection), or null. */
  runBlocked: z.string().nullable(),
  month: z.string(),
  /** Every day of `month`, first to last. */
  days: z.array(ImportCalendarDayDto),
});
export type ImportFeedMonitorDto = z.infer<typeof ImportFeedMonitorDto>;

/** GET /api/imports/feeds/{feedId}/dates/{date}: one cell opened. */
export const ImportDateDto = z.object({
  date: z.string(),
  state: ImportDateState,
  checks: z.array(ImportCheckDto),
  versions: z.array(ImportHistoryDto),
});
export type ImportDateDto = z.infer<typeof ImportDateDto>;

// ---- The host connection (spec §4.1): one DWH connection every host feed reads through. The password is stored
// encrypted and never answered; the rest is shown on the form.

const connectionFields = {
  engine: z.literal("mssql"),
  host: z.string().trim().min(1).max(255),
  port: z.number().int().min(1).max(65535),
  database: z.string().trim().min(1).max(128),
  user: z.string().trim().min(1).max(128),
  tls: z.boolean(),
  connectTimeoutSeconds: z.number().int().min(1).max(120),
  statementTimeoutSeconds: z.number().int().min(1).max(3600),
};
/** PUT /api/imports/connections/host: the password is required the first time; left out, the stored one stays. */
export const ImportConnectionBody = z.strictObject({ ...connectionFields, password: z.string().min(1).max(512).optional() });
export type ImportConnectionBody = z.infer<typeof ImportConnectionBody>;
/** POST /api/imports/connections/test: a connection as typed; no password = the stored host connection's. */
export const ImportConnectionTestBody = ImportConnectionBody;
export type ImportConnectionTestBody = z.infer<typeof ImportConnectionTestBody>;

export const ImportConnectionDto = z.object({
  id: z.string(),
  scope: z.enum(["host", "feed"]),
  ...connectionFields,
  /** Host feeds reading through it. */
  usedBy: z.number().int(),
  updatedAt: z.string(),
});
export type ImportConnectionDto = z.infer<typeof ImportConnectionDto>;

/** A connection test: `ok`, one fixed sentence, the driver's code (never its text), the server's version when it answered. */
export const ImportConnectionTestDto = z.object({ ok: z.boolean(), message: z.string(), code: z.string().nullable(), version: z.string().nullable() });
export type ImportConnectionTestDto = z.infer<typeof ImportConnectionTestDto>;

// ---- Preview (spec §4.2 Source and Mapping tabs): one MIS date of one query card read from the DWH as a run would read it.

/** POST /api/imports/feeds/{feedId}/preview: the saved feed on `date`. */
/** `queryId`: the card to read (its rows, and mapped through its mapping); the first card when left out. */
export const ImportPreviewBody = z.strictObject({ date: isoDate, queryId: z.string().regex(QUERY_CARD_ID).optional() });
/**
 * POST /api/imports/feeds/{feedId}/file-preview (import.manage: a file's rows hold card numbers in full, spec 2026-12-01
 * §10): a file feed's date read through its saved server; `spec` = its spec as edited, not saved yet.
 */
export const ImportFilePreviewBody = z.strictObject({ date: isoDate, spec: z.lazy(() => ImportFileFeedSpec).optional(), zipPassword: ImportZipPassword.optional() });
export type ImportPreviewBody = z.infer<typeof ImportPreviewBody>;
export type ImportFilePreviewBody = z.infer<typeof ImportFilePreviewBody>;
/** POST /api/imports/feeds/preview: a feed's spec as edited (not saved) on `date`. */
/** A file feed's spec reads its server as typed in `connection` (its secret included: the feed isn't saved yet). */
export const ImportPreviewSpecBody = z.strictObject({
  date: isoDate, spec: ImportFeedSpec, queryId: z.string().regex(QUERY_CARD_ID).optional(), connection: z.lazy(() => ImportFileConnectionTyped).optional(),
});
export type ImportPreviewSpecBody = z.infer<typeof ImportPreviewSpecBody>;

export const ImportPreviewDto = z.object({
  /** false: the readiness query found no row (the DWH hasn't loaded that date): nothing else was read. */
  ready: z.boolean(),
  columns: z.array(z.string()),
  /** The first PREVIEW_ROWS rows as the query gives them (text). */
  rows: z.array(z.record(z.string(), z.string().nullable())),
  /** Rows the query gave (counted up to PREVIEW_COUNT_CAP: `capped`). */
  total: z.number().int(),
  capped: z.boolean(),
  /**
   * The content hash of the card's rows (over every row; null when capped): the one a run records for this date when
   * the feed has one card. A batch of several cards hashes them together (apps/api/src/modules/imports/hash.ts).
   */
  hash: z.string().nullable(),
  /** The first PREVIEW_ROWS rows mapped, with each one's problems (none without a mapping and table). */
  mapped: z.array(z.object({ values: z.record(z.string(), z.string().nullable()).nullable(), errors: z.array(z.string()) })),
  /** Rows the code rules keep out, grouped by reason, over every row read (a file feed: lines the format can't read). */
  unmapped: z.array(z.object({ reason: z.string(), rows: z.number().int() })),
  /** A file feed: the rows its rows to load keep out, grouped by reason, over every row read (not among `mapped`). */
  leftOut: z.array(z.object({ reason: z.string(), rows: z.number().int() })).optional(),
  /** A file feed: the file read (its path on the server, bytes, whether it was the copy kept from a run), else null. */
  file: z.object({ path: z.string(), size: z.number().int(), kept: z.boolean() }).nullable().optional(),
  /** A file feed that couldn't read the date (no file yet, several files): why; null otherwise. */
  note: z.string().nullable().optional(),
  /** A report (spec 2026-12-01 §7.3, §8): its totals check and why it doesn't read like its format, over what was read; null otherwise. */
  report: ImportReportCheckDto.nullable().optional(),
  /** A package (spec 2026-12-01 §6): the members read, each with its bytes, rows and own totals; null for a plain file. */
  members: z.array(ImportZipReadMemberDto).nullable().optional(),
  /** A package: the members the pattern picks in all (a preview reads only the first few). */
  membersTotal: z.number().int().nullable().optional(),
});
export type ImportPreviewDto = z.infer<typeof ImportPreviewDto>;

// ---- The target table (spec §4.4).

/** GET /api/imports/feeds/{feedId}/table/ddl: the statements Create would run. */
export const ImportTableDdlDto = z.object({ sql: z.string() });
export type ImportTableDdlDto = z.infer<typeof ImportTableDdlDto>;
/** POST …/table/adopt: whether the existing table matches the feed's definition, and how it differs. */
export const ImportAdoptDto = z.object({ matches: z.boolean(), differences: z.array(z.string()), feed: ImportFeedDto });
export type ImportAdoptDto = z.infer<typeof ImportAdoptDto>;
/**
 * GET …/table/status: whether the table exists in staging and is prepared for revisions (it has `deleted_at`, so a date
 * read again can mark the rows the source no longer has as deleted); `revisions` null while it doesn't exist.
 */
export const ImportTableStatusDto = z.object({
  table: z.string().nullable(), exists: z.boolean(), revisions: z.boolean().nullable(),
  /** A package feed's table: whether it has the system column source_member (Prepare for zip members adds it), null while the table doesn't exist; left out for any other feed. */
  members: z.boolean().nullable().optional(),
});
export type ImportTableStatusDto = z.infer<typeof ImportTableStatusDto>;
/** PUT …/table/dedupe: the new dedupe key of a created or adopted table (its columns, each once). */
export const ImportDedupeBody = z.strictObject({ dedupe: ImportDedupeKey });
export type ImportDedupeBody = z.infer<typeof ImportDedupeBody>;
/**
 * PUT …/table/dedupe: `changed` = the rows already there (deleted ones too) stay unique under the new key and its index
 * replaced the old one; else `clashes` (at most KEY_CLASHES_MAX: a key the new index would see twice, its rows and their
 * MIS dates) and nothing changed.
 */
export const ImportDedupeDto = z.object({
  changed: z.boolean(),
  clashes: z.array(z.object({ key: z.array(z.string().nullable()), rows: z.number().int(), dates: z.array(z.string()) })),
  feed: ImportFeedDto,
});
export type ImportDedupeDto = z.infer<typeof ImportDedupeDto>;
/** POST …/table/columns: one column added to the table and the feed (nullable: the table may have rows). */
export const ImportAddColumnBody = z.strictObject({ column: ImportColumn.refine((c) => !c.required, "A column added later is optional (the table may have rows).") });
export type ImportAddColumnBody = z.infer<typeof ImportAddColumnBody>;

// ---- Scheduler and manual actions (spec §5, §8.2).

/** POST /api/imports/feeds/{feedId}/scheduler. */
export const ImportSchedulerBody = z.strictObject({ on: z.boolean() });
export type ImportSchedulerBody = z.infer<typeof ImportSchedulerBody>;
/**
 * POST …/run: one run, now, of exactly these MIS dates (any of them, in any order; at most RUN_DATES_MAX; each from the
 * feed's first MIS date to its latest date, WIB: yesterday, or today for a file feed due on its own File date). Whatever each date's state: not loaded = loaded, FAILED = read again,
 * IMPORTED or RERUN = revised (read again and compared on the dedupe key: changed rows updated, new ones added, missing
 * ones marked deleted). A date signed off in a recon runs too: each source reading the table keeps its own signed-off
 * business dates final. `dryRun`: each date read, checked and compared, nothing written.
 */
export const ImportRunBody = z.strictObject({
  dates: z.array(isoDate).min(1).max(RUN_DATES_MAX).refine((d) => new Set(d).size === d.length, "Each date once."),
  dryRun: z.boolean().default(false),
});
export type ImportRunBody = z.infer<typeof ImportRunBody>;
/** The run queued: its job, its dates (oldest first) and what it does with each (RUN_PLANS). */
export const ImportRunStartedDto = z.object({
  jobId: z.string(),
  dates: z.array(z.string()),
  dryRun: z.boolean(),
  plan: z.array(z.object({ date: z.string(), plan: z.enum(RUN_PLANS) })),
});
export type ImportRunStartedDto = z.infer<typeof ImportRunStartedDto>;
/** GET …/run-plan: the dates of a run to come, comma separated (as POST …/run takes them, 1 to RUN_DATES_MAX). */
export const ImportRunPlanQuery = z.object({
  dates: z.string().regex(new RegExp(`^\\d{4}-\\d{2}-\\d{2}(,\\d{4}-\\d{2}-\\d{2}){0,${RUN_DATES_MAX - 1}}$`), "Dates as YYYY-MM-DD, comma separated, at most 62.")
    .refine((v) => v.split(",").every(realDate), "Not a real date"),
});
export type ImportRunPlanQuery = z.infer<typeof ImportRunPlanQuery>;
/** What a run of these dates would do now (each date's plan from history, oldest first), and why the feed can't run yet, or null. */
export const ImportRunPlanDto = z.object({
  dates: z.array(z.string()),
  plan: z.array(z.object({ date: z.string(), plan: z.enum(RUN_PLANS) })),
  blocked: z.string().nullable(),
});
export type ImportRunPlanDto = z.infer<typeof ImportRunPlanDto>;
/** POST …/rerun and …/retry: one MIS date. */
export const ImportDateBody = z.strictObject({ date: isoDate });
export type ImportDateBody = z.infer<typeof ImportDateBody>;
/** POST …/release: a stuck run (its id) or a lock left on a MIS date. */
export const ImportReleaseBody = z.union([z.strictObject({ runId: z.uuid() }), z.strictObject({ date: isoDate })]);
export type ImportReleaseBody = z.infer<typeof ImportReleaseBody>;
export const ImportActionDto = z.object({ done: z.boolean(), message: z.string() });
export type ImportActionDto = z.infer<typeof ImportActionDto>;

// ---- A file feed's server (spec 2026-12-01 §4): one connection per feed, FTP or SFTP. Its password or private key is
// encrypted with DATA_ENCRYPTION_KEY and never answered; an SFTP server's host key is pinned when the user confirms it.

export const fileConnectionFields = {
  engine: z.enum(FILE_ENGINES),
  host: z.string().trim().min(1).max(255),
  port: z.number().int().min(1).max(65535),
  user: z.string().trim().min(1).max(128),
  /** FTP: explicit TLS (FTPS, AUTH TLS); off sends the password unencrypted. SFTP is always encrypted: false. */
  tls: z.boolean(),
  /** How the user proves who they are: a password, or (SFTP) a private key. */
  auth: z.enum(["password", "key"]),
  connectTimeoutSeconds: z.number().int().min(1).max(120),
};
export const fileSecrets = {
  password: z.string().min(1).max(512).optional(),
  /** An SFTP private key (OpenSSH or PEM). */
  privateKey: z.string().min(1).max(16_384).optional(),
  /** The private key's passphrase, when it has one. */
  passphrase: z.string().min(1).max(512).optional(),
};
export const fileConnectionRules = (c: { engine: string; auth: string; tls: boolean; privateKey?: string; passphrase?: string; hostKey?: string | null }, ctx: z.RefinementCtx) => {
  if (c.engine === "ftp" && c.auth === "key") ctx.addIssue({ code: "custom", message: "An FTP server takes a password, not a key.", path: ["auth"] });
  if (c.engine === "sftp" && c.tls) ctx.addIssue({ code: "custom", message: "SFTP is always encrypted: leave TLS off.", path: ["tls"] });
  if (c.engine === "ftp" && c.hostKey) ctx.addIssue({ code: "custom", message: "Only an SFTP server has a host key.", path: ["hostKey"] });
  if (c.auth === "password" && (c.privateKey || c.passphrase)) ctx.addIssue({ code: "custom", message: "A key belongs to key sign-in.", path: ["privateKey"] });
};

/**
 * PUT /api/imports/feeds/{feedId}/connection: the feed's server. The first save needs its secret (the password, or the
 * private key); left out later, the stored one stays (a switch between password and key needs the new one). An SFTP
 * server needs `hostKey`: the fingerprint Test connection showed, confirmed by the user (pinned: a server answering
 * with another key is refused until a new one is confirmed).
 */
export const ImportFileConnectionBody = z.strictObject({
  ...fileConnectionFields, ...fileSecrets, hostKey: z.string().regex(HOST_KEY_FINGERPRINT).nullable(),
  /**
   * The zip's password (a package's, spec 2026-12-01 §6), stored encrypted with the server's secret: a string replaces it,
   * null removes it, left out it stays (but not past a change of engine, host, port or user: it goes only with them).
   */
  zipPassword: ImportZipPassword.nullable().optional(),
})
  .superRefine((c, ctx) => {
    fileConnectionRules(c, ctx);
    if (c.engine === "sftp" && !c.hostKey) ctx.addIssue({ code: "custom", message: "Test the connection and confirm the server's host key.", path: ["hostKey"] });
  });
export type ImportFileConnectionBody = z.infer<typeof ImportFileConnectionBody>;

/** A server as typed on a form (a test or an unsaved feed's preview): a missing secret = the feed's stored one; `hostKey` = the one expected, if any. */
export const ImportFileConnectionTyped = z.strictObject({ ...fileConnectionFields, ...fileSecrets, hostKey: z.string().regex(HOST_KEY_FINGERPRINT).nullable().optional(), zipPassword: ImportZipPassword.optional() })
  .superRefine(fileConnectionRules);
export type ImportFileConnectionTyped = z.infer<typeof ImportFileConnectionTyped>;

/** The location a test or a detect looks at: a path template, for one File date. */
const lookAt = { location: z.strictObject({ path: ImportFileLocation.shape.path, package: ImportFilePackage.optional() }).optional(), date: isoDate.optional() };

/**
 * POST /api/imports/feeds/{feedId}/connection/test (the feed's server, `connection` overriding what is typed) and
 * POST /api/imports/file-connections/test (a new feed's: `connection` with its secret): connects and lists the folder of
 * `location` on `date` (default yesterday, WIB); without a location, the home folder.
 */
export const ImportFileTestBody = z.strictObject({ connection: ImportFileConnectionTyped.optional(), ...lookAt });
export type ImportFileTestBody = z.infer<typeof ImportFileTestBody>;

export const ImportFileConnectionDto = z.object({
  id: z.string(),
  feedId: z.string(),
  ...fileConnectionFields,
  /** The pinned host key (SFTP), null for FTP. */
  hostKey: z.string().nullable(),
  /** Whether a zip password is stored with the server (never the password). */
  zipPassword: z.boolean(),
  updatedAt: z.string(),
});
export type ImportFileConnectionDto = z.infer<typeof ImportFileConnectionDto>;

/** A file on the server. */
export const ImportRemoteFileDto = z.object({ name: z.string(), size: z.number().int(), modifiedAt: z.string().nullable(), matches: z.boolean() });
export type ImportRemoteFileDto = z.infer<typeof ImportRemoteFileDto>;

/**
 * A file server test: `ok`, one fixed sentence, a code (never the server's text); the host key the server showed (SFTP)
 * and whether it differs from the one expected; the folder looked at (its files, matching ones first, at most
 * FILE_LIST_MAX: `truncated`), the file name pattern of `date` and the path it resolved to.
 */
export const ImportFileTestDto = z.object({
  ok: z.boolean(),
  message: z.string(),
  code: z.string().nullable(),
  hostKey: z.string().nullable(),
  hostKeyChanged: z.boolean(),
  folder: z.string().nullable(),
  pattern: z.string().nullable(),
  path: z.string().nullable(),
  files: z.array(ImportRemoteFileDto),
  truncated: z.boolean(),
});
export type ImportFileTestDto = z.infer<typeof ImportFileTestDto>;

/**
 * POST /api/imports/file-detect (a new feed: `connection` with its secret) and POST /api/imports/feeds/{feedId}/detect
 * (the feed's server): the date's file read as a sample (its first lines) and how the Sources file reader would read it.
 */
export const ImportFileDetectBody = z.strictObject({
  connection: ImportFileConnectionTyped.optional(), location: lookAt.location.unwrap(), date: isoDate,
  /** A package: the member to read (else the first one matching the pattern) and a zip password typed for this read. */
  member: ImportZipMemberName.optional(), zipPassword: ImportZipPassword.optional(),
});
export type ImportFileDetectBody = z.infer<typeof ImportFileDetectBody>;
/** The sample read: the file, and the reader's proposal (as the Sources wizard's detect, without a kept sample). */
export const ImportFileDetectDto = z.object({
  file: z.object({ path: z.string(), size: z.number().int() }),
  detect: z.discriminatedUnion("supported", [DetectDto.options[0].omit({ sampleId: true }), DetectDto.options[1]]),
  /** A package: the zip, its members and the one read (spec 2026-12-01 §6); null for a plain file. */
  zip: ImportZipDto.nullable().optional(),
});
export type ImportFileDetectDto = z.infer<typeof ImportFileDetectDto>;

/**
 * POST /api/imports/file-members (a new feed: `connection` with its secret) and POST /api/imports/feeds/{feedId}/members
 * (the feed's server, or the kept copy of a date already imported): a package's zip of `date` and its members (names,
 * sizes, times; which match the member pattern). Its central directory only: no member is read, no password needed.
 */
export const ImportFileMembersBody = z.strictObject({ connection: ImportFileConnectionTyped.optional(), location: lookAt.location.unwrap(), date: isoDate });
export type ImportFileMembersBody = z.infer<typeof ImportFileMembersBody>;
