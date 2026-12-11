import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, foreignKey, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { jsonb } from "../../kernel/columns";
import { reconConfigs } from "../recon/schema";

const stamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/** A recon's report template (the report generator, DEC-060); `retired_at` set = it makes no more files. */
export const reportTemplates = pgTable("report_templates", {
  id: uuid("id").primaryKey(),
  spaceId: uuid("space_id").notNull(),
  configId: uuid("config_id").notNull(),
  name: text("name").notNull(),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
  createdBy: uuid("created_by"),
  ...stamps,
}, (t) => [
  unique("report_templates_space_id_key").on(t.spaceId, t.id),
  index("report_templates_config_idx").on(t.spaceId, t.configId),
  foreignKey({ name: "report_templates_config_fkey", columns: [t.spaceId, t.configId], foreignColumns: [reconConfigs.spaceId, reconConfigs.id] }).onDelete("cascade"),
]);

/**
 * A template's version: draft → active at once when sent (no approval since 11 Dec 2026); an active one becomes
 * superseded when the next is active. At most one draft and one active per template. `contributor_ids` = who made,
 * edited or sent it. `checker_id` and `note` hold the approvals of versions decided before that date.
 */
export const reportVersions = pgTable("report_template_versions", {
  id: uuid("id").primaryKey(),
  spaceId: uuid("space_id").notNull(),
  templateId: uuid("template_id").notNull(),
  version: integer("version").notNull(),
  status: text("status").notNull(),
  spec: jsonb("spec").notNull(),
  makerId: uuid("maker_id"),
  contributorIds: uuid("contributor_ids").array().notNull().default(sql`'{}'`),
  submittedBy: uuid("submitted_by"),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  checkerId: uuid("checker_id"),
  note: text("note"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  ...stamps,
}, (t) => [
  unique("report_template_versions_version_key").on(t.spaceId, t.templateId, t.version),
  uniqueIndex("report_template_versions_open_key").on(t.spaceId, t.templateId).where(sql`${t.status} = 'draft'`),
  uniqueIndex("report_template_versions_active_key").on(t.spaceId, t.templateId).where(sql`${t.status} = 'active'`),
  foreignKey({ name: "report_template_versions_template_fkey", columns: [t.spaceId, t.templateId], foreignColumns: [reportTemplates.spaceId, reportTemplates.id] }).onDelete("cascade"),
  check("report_template_versions_status_check", sql`${t.status} in ('draft', 'active', 'superseded')`),
]);

/**
 * A server of the space that reports are sent to (DEC-072 stage 3): FTP or SFTP. `options` = host, port, user, TLS,
 * sign-in kind, timeout and the pinned SFTP host key; `secret_enc` = the password, or the private key and its
 * passphrase, as one JSON encrypted with DATA_ENCRYPTION_KEY (never answered nor logged).
 */
export const reportDestinations = pgTable("report_destinations", {
  id: uuid("id").primaryKey(),
  spaceId: uuid("space_id").notNull(),
  name: text("name").notNull(),
  engine: text("engine").notNull(),
  options: jsonb("options").notNull(),
  secretEnc: text("secret_enc").notNull(),
  updatedBy: uuid("updated_by"),
  ...stamps,
}, (t) => [
  unique("report_destinations_space_id_key").on(t.spaceId, t.id),
  unique("report_destinations_name_key").on(t.spaceId, t.name),
  check("report_destinations_engine_check", sql`${t.engine} in ('ftp', 'sftp')`),
]);

/**
 * A database of the space its report designs look values up in (DEC-072 stage 4): PostgreSQL or SQL Server, read
 * with checked SELECTs only. `secret_enc` = encryptSecret(JSON { host, port, database, user, password }), never
 * answered but the password-free server; `options` = TLS and the connect timeout. A design's lookup names it by id.
 */
export const reportDatabases = pgTable("report_databases", {
  id: uuid("id").primaryKey(),
  spaceId: uuid("space_id").notNull(),
  name: text("name").notNull(),
  engine: text("engine").notNull(),
  options: jsonb("options").notNull(),
  secretEnc: text("secret_enc").notNull(),
  updatedBy: uuid("updated_by"),
  ...stamps,
}, (t) => [
  unique("report_databases_space_id_key").on(t.spaceId, t.id),
  unique("report_databases_name_key").on(t.spaceId, t.name),
  check("report_databases_engine_check", sql`${t.engine} in ('postgres', 'mssql')`),
]);

/**
 * A report (owner 11 Dec 2026, DEC-072): a design put to use under a name. `mode` automatic = a file of each date is
 * made and sent to `destination_id` (into `folder`) when the date is signed off. Its files are its history, so it is
 * deleted only while it has none; a design a report uses can't be deleted either (on delete restrict).
 */
export const reports = pgTable("reports", {
  id: uuid("id").primaryKey(),
  spaceId: uuid("space_id").notNull(),
  templateId: uuid("template_id").notNull(),
  name: text("name").notNull(),
  mode: text("mode").notNull().default("manual"),
  destinationId: uuid("destination_id"),
  folder: text("folder").notNull().default(""),
  createdBy: uuid("created_by"),
  ...stamps,
}, (t) => [
  unique("reports_space_id_key").on(t.spaceId, t.id),
  index("reports_destination_idx").on(t.spaceId, t.destinationId),
  foreignKey({ name: "reports_destination_fkey", columns: [t.spaceId, t.destinationId], foreignColumns: [reportDestinations.spaceId, reportDestinations.id] }).onDelete("restrict"),
  check("reports_mode_check", sql`${t.mode} in ('manual', 'automatic') and (${t.mode} = 'manual' or ${t.destinationId} is not null)`),
  index("reports_template_idx").on(t.spaceId, t.templateId),
  foreignKey({ name: "reports_template_fkey", columns: [t.spaceId, t.templateId], foreignColumns: [reportTemplates.spaceId, reportTemplates.id] }).onDelete("restrict"),
]);

/**
 * A report file: asked for by a user (`asked_by`) for a report (`report_id`; a Test's sample has none); `dates` = each
 * business date and whether it was signed off when read (Final); `file_version` counts files of one report over the
 * same dates. The file itself is on disk under the space's inbox root (`.reports/<id>.<ext>`); `removed` after retention.
 */
export const reportFiles = pgTable("report_files", {
  id: uuid("id").primaryKey(),
  spaceId: uuid("space_id").notNull(),
  reportId: uuid("report_id"),
  templateId: uuid("template_id").notNull(),
  versionId: uuid("version_id").notNull(),
  configId: uuid("config_id").notNull(),
  fromDate: date("from_date").notNull(),
  toDate: date("to_date").notNull(),
  format: text("format").notNull(),
  masking: text("masking").notNull(),
  status: text("status").notNull(),
  progress: integer("progress").notNull().default(0),
  fileName: text("file_name").notNull(),
  fileVersion: integer("file_version").notNull().default(1),
  final: boolean("final").notNull().default(false),
  dates: jsonb("dates").notNull().default(sql`'[]'::jsonb`),
  rows: integer("rows"),
  size: bigint("size", { mode: "number" }),
  sha256: text("sha256"),
  askedBy: uuid("asked_by"),
  /** Made by the app when its date was signed off (an Automatic report): sent once it is ready. */
  auto: boolean("auto").notNull().default(false),
  /** A Test's sample (step 4): always masked, never listed, fetched by its maker only, swept after 24 hours. */
  sample: boolean("sample").notNull().default(false),
  error: text("error"),
  readAt: timestamp("read_at", { withTimezone: true }),
  readyAt: timestamp("ready_at", { withTimezone: true }),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  ...stamps,
}, (t) => [
  index("report_files_list_idx").on(t.spaceId, t.createdAt),
  index("report_files_report_idx").on(t.spaceId, t.reportId, t.fromDate, t.toDate),
  // one automatic file per report and date, whatever happens twice
  uniqueIndex("report_files_auto_key").on(t.spaceId, t.reportId, t.fromDate).where(sql`${t.auto}`),
  foreignKey({ name: "report_files_template_fkey", columns: [t.spaceId, t.templateId], foreignColumns: [reportTemplates.spaceId, reportTemplates.id] }).onDelete("cascade"),
  foreignKey({ name: "report_files_report_fkey", columns: [t.spaceId, t.reportId], foreignColumns: [reports.spaceId, reports.id] }).onDelete("restrict"),
  // a listed file belongs to a report; only a Test's sample has none
  check("report_files_report_check", sql`${t.sample} or ${t.reportId} is not null`),
  check("report_files_status_check", sql`${t.status} in ('queued', 'making', 'ready', 'failed', 'removed')`),
  check("report_files_format_check", sql`${t.format} in ('csv', 'xlsx', 'txt', 'pdf')`),
  check("report_files_masking_check", sql`${t.masking} in ('masked', 'full')`),
]);

/**
 * One send of a file to a server (DEC-072 stage 3): `queued` (also between tries: `next_try_at`), `sending`, `sent`,
 * `failed`. A passing failure is tried again (REPORT_SEND_RETRY_MINUTES), a lasting one fails at once; a Send again is
 * a new row. `destination_name` and `path` are kept as they were, so the history reads the same after the connection
 * is renamed or deleted (`destination_id` then null).
 */
export const reportSends = pgTable("report_sends", {
  id: uuid("id").primaryKey(),
  spaceId: uuid("space_id").notNull(),
  reportId: uuid("report_id").notNull(),
  fileId: uuid("file_id").notNull(),
  destinationId: uuid("destination_id").references(() => reportDestinations.id, { onDelete: "set null" }),
  destinationName: text("destination_name").notNull(),
  path: text("path").notNull(),
  status: text("status").notNull(),
  attempts: integer("attempts").notNull().default(0),
  error: text("error"),
  nextTryAt: timestamp("next_try_at", { withTimezone: true }),
  /** Who asked (Send again); null = the app, at sign-off. */
  askedBy: uuid("asked_by"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  ...stamps,
}, (t) => [
  index("report_sends_report_idx").on(t.spaceId, t.reportId, t.createdAt),
  index("report_sends_file_idx").on(t.spaceId, t.fileId, t.createdAt),
  foreignKey({ name: "report_sends_report_fkey", columns: [t.spaceId, t.reportId], foreignColumns: [reports.spaceId, reports.id] }).onDelete("cascade"),
  foreignKey({ name: "report_sends_file_fkey", columns: [t.fileId], foreignColumns: [reportFiles.id] }).onDelete("cascade"),
  check("report_sends_status_check", sql`${t.status} in ('queued', 'sending', 'sent', 'failed')`),
]);
