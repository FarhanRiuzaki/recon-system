import { z } from "zod";
import {
  BATCH_PREFIX, CHECK_RESULTS, COLUMN_NAME, COLUMN_TYPES, DATE_STATES, HISTORY_SOURCE, HISTORY_STATUSES, RUN_STATUSES, RUN_TIME,
  QUERY_CARD_ID, QUERY_CARD_NAME_MAX, QUERY_CARDS_MAX, SCHEDULER_STATES, STG_TABLE_NAME,
} from "../imports";
import { parseCron } from "../cron";
import { IMPORT_CHECK_SORTS, IMPORT_FEED_SORTS, IMPORT_HISTORY_SORTS, IMPORT_RUN_SORTS } from "../paging";
import { ListQuery, sortParam } from "./common";

export { IMPORT_CHECK_SORTS, IMPORT_FEED_SORTS, IMPORT_HISTORY_SORTS, IMPORT_RUN_SORTS };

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

export const ImportTable = z.strictObject({
  name: z.string().regex(STG_TABLE_NAME),
  columns: z.array(ImportColumn).min(1).max(200),
  /** The dedupe key, also the table's unique index ux_<name>_dedupe; `normalize` = compared as upper(btrim(column)). */
  dedupe: z.array(z.strictObject({ column: z.string().regex(COLUMN_NAME), normalize: z.boolean() })).min(1).max(8),
});
export type ImportTable = z.infer<typeof ImportTable>;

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
 * A feed's settings (spec §4–§6). Everything after `due` may be missing while the scheduler is off (the monitor needs
 * only the history source, prefix, start date and due); turning the scheduler on needs all of it.
 */
export const ImportFeedSpec = z.strictObject({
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
  kind: z.literal("db_host"),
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
  replaced: z.number().int().nullable(),
  historyId: z.string().nullable(),
  message: z.string().nullable(),
  by: z.object({ id: z.string(), name: z.string() }).nullable(),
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

/** GET /api/imports/monitor: the MONITOR_DAYS dates ending at `to` (default yesterday, Asia/Jakarta). */
export const ImportMonitorQuery = z.object({ to: isoDate.optional() });
export type ImportMonitorQuery = z.infer<typeof ImportMonitorQuery>;

export const ImportCellDto = z.object({
  date: z.string(),
  state: ImportDateState,
  /** Rows of the IMPORTED version; null when none. */
  rows: z.number().int().nullable(),
  /** When it was imported, or the last check. */
  at: z.string().nullable(),
  message: z.string().nullable(),
});
export type ImportCellDto = z.infer<typeof ImportCellDto>;

export const ImportSchedulerDto = z.object({
  state: ImportSchedulerState,
  /** For `lock_left`: the MIS date whose batch is held (Release frees it). */
  lockDate: z.string().nullable(),
  lastRun: ImportRunDto.nullable(),
  nextRun: z.string().nullable(),
  message: z.string().nullable(),
});
export type ImportSchedulerDto = z.infer<typeof ImportSchedulerDto>;

export const ImportMonitorDto = z.object({
  now: z.string(),
  workerAlive: z.boolean(),
  dates: z.array(z.string()),
  /** Today's cells (the newest date) by state, over every feed. */
  today: z.record(ImportDateState, z.number().int()),
  feeds: z.array(z.object({
    id: z.string(),
    name: z.string(),
    historySource: z.string(),
    schedulerOn: z.boolean(),
    scheduler: ImportSchedulerDto,
    cells: z.array(ImportCellDto),
  })),
});
export type ImportMonitorDto = z.infer<typeof ImportMonitorDto>;

/** GET /api/imports/issues: the Monitoring badge. */
export const ImportIssuesDto = z.object({ count: z.number().int() });
export type ImportIssuesDto = z.infer<typeof ImportIssuesDto>;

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
export type ImportPreviewBody = z.infer<typeof ImportPreviewBody>;
/** POST /api/imports/feeds/preview: a feed's spec as edited (not saved) on `date`. */
export const ImportPreviewSpecBody = z.strictObject({ date: isoDate, spec: ImportFeedSpec, queryId: z.string().regex(QUERY_CARD_ID).optional() });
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
  /** Rows the code rules keep out, grouped by reason, over every row read. */
  unmapped: z.array(z.object({ reason: z.string(), rows: z.number().int() })),
});
export type ImportPreviewDto = z.infer<typeof ImportPreviewDto>;

// ---- The target table (spec §4.4).

/** GET /api/imports/feeds/{feedId}/table/ddl: the statements Create would run. */
export const ImportTableDdlDto = z.object({ sql: z.string() });
export type ImportTableDdlDto = z.infer<typeof ImportTableDdlDto>;
/** POST …/table/adopt: whether the existing table matches the feed's definition, and how it differs. */
export const ImportAdoptDto = z.object({ matches: z.boolean(), differences: z.array(z.string()), feed: ImportFeedDto });
export type ImportAdoptDto = z.infer<typeof ImportAdoptDto>;
/** POST …/table/columns: one column added to the table and the feed (nullable: the table may have rows). */
export const ImportAddColumnBody = z.strictObject({ column: ImportColumn.refine((c) => !c.required, "A column added later is optional (the table may have rows).") });
export type ImportAddColumnBody = z.infer<typeof ImportAddColumnBody>;

// ---- Scheduler and manual actions (spec §5, §8.2).

/** POST /api/imports/feeds/{feedId}/scheduler. */
export const ImportSchedulerBody = z.strictObject({ on: z.boolean() });
export type ImportSchedulerBody = z.infer<typeof ImportSchedulerBody>;
/** POST …/run: the MIS dates from–to (at most 62), read again even when imported (`force`), or a dry run. */
export const ImportRunBody = z.strictObject({ from: isoDate, to: isoDate, dryRun: z.boolean().default(false), force: z.boolean().default(false) })
  .refine((b) => b.from <= b.to, "From must be on or before To.")
  .refine((b) => (Date.parse(b.to) - Date.parse(b.from)) / 86_400_000 < 62, "Run at most 62 dates at a time.");
export type ImportRunBody = z.infer<typeof ImportRunBody>;
export const ImportRunStartedDto = z.object({ jobId: z.string(), dates: z.array(z.string()) });
export type ImportRunStartedDto = z.infer<typeof ImportRunStartedDto>;
/** POST …/rerun and …/retry: one MIS date. */
export const ImportDateBody = z.strictObject({ date: isoDate });
export type ImportDateBody = z.infer<typeof ImportDateBody>;
/** POST …/release: a stuck run (its id) or a lock left on a MIS date. */
export const ImportReleaseBody = z.union([z.strictObject({ runId: z.uuid() }), z.strictObject({ date: isoDate })]);
export type ImportReleaseBody = z.infer<typeof ImportReleaseBody>;
export const ImportActionDto = z.object({ done: z.boolean(), message: z.string() });
export type ImportActionDto = z.infer<typeof ImportActionDto>;
