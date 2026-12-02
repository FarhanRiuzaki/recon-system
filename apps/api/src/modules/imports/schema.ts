import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { jsonb } from "../../kernel/columns";

// The Import section (DEC-066). Global tables (no space): staging is one shared database. Ids are UUIDv7 made by the app.
// updated_by / user_id have no foreign key: a deleted user's rows keep who made them. The stg_* tables and
// import_file_history live in the staging database (staging/), not here.

/** A feed: one kind of rows loaded per MIS date into one staging table, under one import_file_history source. */
export const importFeeds = pgTable("import_feeds", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind").notNull().default("db_host"),
  /** ImportFeedSpec (contracts/imports.ts); may be incomplete while the scheduler is off. */
  spec: jsonb("spec").notNull(),
  schedulerOn: boolean("scheduler_on").notNull().default(false),
  /** When the scheduler was last turned on or off: a run time before it can't be missed. */
  schedulerChangedAt: timestamp("scheduler_changed_at", { withTimezone: true }),
  /** Whether the target table was created from the screen or an existing one adopted. */
  tableState: text("table_state").notNull().default("missing"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid("updated_by"),
}, (t) => [
  uniqueIndex("import_feeds_name_key").on(sql`lower(${t.name})`),
  // one feed per history source: two feeds on one source would share its dates and its PROCESSING lock
  uniqueIndex("import_feeds_history_source_key").on(sql`(${t.spec} ->> 'historySource')`),
  // one feed per staging table: the table has one writer (spec 2026-11-30 §8), so a revision's stamps never go back
  uniqueIndex("import_feeds_table_key").on(sql`(${t.spec} #>> '{table,name}')`),
  // db_host: the DWH through the host connection; file: an FTP / SFTP file through the feed's own connection
  check("import_feeds_kind_check", sql`${t.kind} in ('db_host', 'file')`),
  check("import_feeds_table_state_check", sql`${t.tableState} in ('missing', 'created', 'adopted')`),
]);

/**
 * A connection a feed reads its source through (spec §4.1). `host`: the one DWH connection every host feed shares (at
 * most one row, partial unique index), engine mssql. `feed`: one file feed's own FTP or SFTP server, never shared (spec
 * 2026-12-01 §4). `options` holds what the form shows (host, port, database or user, TLS, timeouts; an SFTP server's
 * pinned host key); `secret_enc` = encryptSecret(the password, or a file server's JSON secret), never answered.
 */
export const importConnections = pgTable("import_connections", {
  id: uuid("id").primaryKey(),
  scope: text("scope").notNull(),
  feedId: uuid("feed_id").references(() => importFeeds.id, { onDelete: "cascade" }),
  engine: text("engine").notNull(),
  options: jsonb("options").notNull(),
  secretEnc: text("secret_enc").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid("updated_by"),
}, (t) => [
  uniqueIndex("import_connections_host_key").on(t.scope).where(sql`${t.scope} = 'host'`),
  uniqueIndex("import_connections_feed_key").on(t.feedId),
  check("import_connections_scope_check", sql`(${t.scope} = 'host' and ${t.feedId} is null) or (${t.scope} = 'feed' and ${t.feedId} is not null)`),
  check("import_connections_engine_check", sql`${t.engine} in ('mssql', 'ftp', 'sftp')`),
]);

/** One execution of a feed's job, also when it found no date to do (so a missed run can be told from an idle one). */
export const importRuns = pgTable("import_runs", {
  id: uuid("id").primaryKey(),
  feedId: uuid("feed_id").notNull().references(() => importFeeds.id, { onDelete: "cascade" }),
  trigger: text("trigger").notNull(),
  /** The run time it was scheduled for; null for a manual run. */
  scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  /** Written every 30 s while running; an old one on a running row = stuck. */
  heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  status: text("status").notNull().default("running"),
  dates: integer("dates").notNull().default(0),
  message: text("message"),
  userId: uuid("user_id"),
  /**
   * Connection attempts refused before the run got in (spec 2026-11-30 §6.9), kept even when a retry succeeded: by the
   * staging database (pg_hba, retried per statement) and by the DWH (a refused login, retried on a fresh connection).
   */
  refusedStaging: integer("refused_staging").notNull().default(0),
  refusedDwh: integer("refused_dwh").notNull().default(0),
  /** Connection attempts the file feeds' FTP / SFTP servers refused or dropped (retried like the DWH's), spec 2026-12-01 §4. */
  refusedFile: integer("refused_file").notNull().default(0),
  /** The pg-boss job it ran (POST …/run answers it), so the screen that asked follows exactly this run; null before DEC-067. */
  jobId: text("job_id"),
}, (t) => [
  index("import_runs_feed_started").on(t.feedId, t.startedAt.desc()),
  index("import_runs_running").on(t.feedId).where(sql`${t.status} = 'running'`),
  check("import_runs_trigger_check", sql`${t.trigger} in ('schedule', 'manual')`),
  check("import_runs_status_check", sql`${t.status} in ('running', 'done', 'failed', 'crashed')`),
]);

/**
 * The worker's minute (queue imports.beat, a pg-boss cron): one row, `at` written every minute while a worker runs and
 * pg-boss's cron fires. An old `at` = no worker, or its scheduling is stuck: no feed's run can start either.
 */
export const importHeartbeat = pgTable("import_heartbeat", {
  key: text("key").primaryKey(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

/** One look at one MIS date of a feed: NOT READY included, which import_file_history never records. */
export const importChecks = pgTable("import_checks", {
  id: uuid("id").primaryKey(),
  feedId: uuid("feed_id").notNull().references(() => importFeeds.id, { onDelete: "cascade" }),
  runId: uuid("run_id"),
  fileDate: date("file_date").notNull(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  trigger: text("trigger").notNull(),
  result: text("result").notNull(),
  rows: integer("rows"),
  inserted: integer("inserted"),
  /** Rows of earlier versions deleted and loaded again: the replacing engine before spec 2026-11-30 §8 (null since). */
  replaced: integer("replaced"),
  /**
   * A revision's counts (spec 2026-11-30 §8), null for a first load: rows updated in place (a deleted one brought back
   * included), marked deleted (gone from the source), the same. import_file_history (import-host's table) has no column
   * for them: it keeps inserted_rows and, in replaced_rows, updated + deleted.
   */
  updated: integer("updated"),
  deleted: integer("deleted"),
  unchanged: integer("unchanged"),
  /** The import_file_history row it wrote or found (staging), when there is one. */
  historyId: uuid("history_id"),
  /** A file feed's file as this check read it: its name, bytes and SHA-256 (spec 2026-12-01 §5); null otherwise. */
  fileName: text("file_name"),
  fileSize: bigint("file_size", { mode: "number" }),
  fileHash: text("file_hash"),
  /** A report's own totals as this check compared them (spec 2026-12-01 §8: ImportReportTotalsResult); null otherwise. */
  totals: jsonb("totals"),
  /** A report's own date as its header prints it (`REP DATE`, `Tanggal Laporan`): information only, null otherwise. */
  reportDate: date("report_date"),
  /** A zip package's members this check read (spec 2026-12-01 §6): `{ list: ImportZipReadMemberDto[] (the first ZIP_MEMBERS_KEPT), total }`; null otherwise. */
  members: jsonb("members"),
  /** The dates its mapped rows held (information only, owner 2 Dec): `[{ column, from, to }]` per date column (rules.ts dateSpans); null when no rows were mapped. */
  dates: jsonb("dates"),
  message: text("message"),
  userId: uuid("user_id"),
}, (t) => [
  index("import_checks_feed_date").on(t.feedId, t.fileDate, t.at.desc()),
  index("import_checks_at").on(t.at),
  check("import_checks_trigger_check", sql`${t.trigger} in ('schedule', 'manual')`),
  check("import_checks_result_check", sql`${t.result} in ('not_ready', 'imported', 'skipped', 'failed', 'dry_run')`),
]);
