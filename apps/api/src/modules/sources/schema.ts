import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { jsonb } from "../../kernel/columns";
import { spaces } from "../spaces/schema";

// Space-owned tables (space_id in every key and foreign key, spec §8) under row level security: the standard space
// policy, plus read-only policies that let the space a source is shared to read it (drizzle/0011_sources_rls.sql).
// Ids are UUIDv7 made by the app. maker_id / contributor_ids / submitted_by / checker_id have no foreign key: a deleted user's versions
// keep who made them.

const stamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/** A source of a space; its code is unique in the space (stored lower case). */
export const sources = pgTable("sources", {
  id: uuid("id").primaryKey(),
  spaceId: uuid("space_id").notNull(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  kind: text("kind").notNull(),
  status: text("status").notNull().default("active"),
  ...stamps,
}, (t) => [
  unique("sources_space_id_id_key").on(t.spaceId, t.id),
  uniqueIndex("sources_space_id_code_key").on(t.spaceId, t.code),
  foreignKey({ name: "sources_space_id_fkey", columns: [t.spaceId], foreignColumns: [spaces.id] }).onDelete("cascade"),
  check("sources_kind_check", sql`${t.kind} in ('db_watermark', 'db_snapshot', 'file_inbox')`),
  check("sources_status_check", sql`${t.status} in ('active', 'paused')`),
]);

/** A DB source's credential: `secret_enc` = encryptSecret(JSON { host, port, database, user, password }); never answered. */
export const sourceConnections = pgTable("source_connections", {
  spaceId: uuid("space_id").notNull(),
  sourceId: uuid("source_id").notNull(),
  engine: text("engine").notNull(),
  secretEnc: text("secret_enc").notNull(),
  options: jsonb("options").notNull(),
  ...stamps,
}, (t) => [
  primaryKey({ name: "source_connections_pkey", columns: [t.spaceId, t.sourceId] }),
  foreignKey({ name: "source_connections_source_fkey", columns: [t.spaceId, t.sourceId], foreignColumns: [sources.spaceId, sources.id] }).onDelete("cascade"),
  check("source_connections_engine_check", sql`${t.engine} in ('postgres', 'mysql', 'mssql', 'oracle')`),
]);

/**
 * A lookup's own connection (spec 2026-12-01 §5, owner 1 Dec: one per lookup, never shared): `secret_enc` =
 * encryptSecret(JSON { host, port, database, user, password }), never answered but the password-free server. A source
 * version's lookup names it by id, so a draft that changes it gets a new one and the published version keeps its own
 * until the draft is approved. Space-owned under row level security (drizzle custom SQL: recon_enable_space_rls).
 */
export const lookupConnections = pgTable("lookup_connections", {
  id: uuid("id").primaryKey(),
  spaceId: uuid("space_id").notNull(),
  sourceId: uuid("source_id").notNull(),
  engine: text("engine").notNull(),
  secretEnc: text("secret_enc").notNull(),
  options: jsonb("options").notNull(),
  ...stamps,
}, (t) => [
  unique("lookup_connections_space_id_id_key").on(t.spaceId, t.id),
  index("lookup_connections_source").on(t.spaceId, t.sourceId),
  foreignKey({ name: "lookup_connections_source_fkey", columns: [t.spaceId, t.sourceId], foreignColumns: [sources.spaceId, sources.id] }).onDelete("cascade"),
  check("lookup_connections_engine_check", sql`${t.engine} in ('postgres', 'mssql')`),
]);

/**
 * Versions of a source's spec: at most one open (draft or in review) and one published per source (partial unique
 * indexes); publishing retires the one before.
 */
export const sourceVersions = pgTable("source_versions", {
  id: uuid("id").primaryKey(),
  spaceId: uuid("space_id").notNull(),
  sourceId: uuid("source_id").notNull(),
  version: integer("version").notNull(),
  status: text("status").notNull(),
  spec: jsonb("spec"),
  specHash: text("spec_hash"),
  makerId: uuid("maker_id"),
  /** Everyone who created, edited (spec changed) or submitted this version, in order; none of them may check it. */
  contributorIds: uuid("contributor_ids").array().notNull().default(sql`'{}'`),
  /** Who sent it to review last, and when (kept through a reject until the next submit). */
  submittedBy: uuid("submitted_by"),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  checkerId: uuid("checker_id"),
  reviewComment: text("review_comment"),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  ...stamps,
}, (t) => [
  unique("source_versions_version_key").on(t.spaceId, t.sourceId, t.version),
  uniqueIndex("source_versions_open_key").on(t.spaceId, t.sourceId).where(sql`${t.status} in ('draft', 'in_review')`),
  uniqueIndex("source_versions_published_key").on(t.spaceId, t.sourceId).where(sql`${t.status} = 'published'`),
  foreignKey({ name: "source_versions_source_fkey", columns: [t.spaceId, t.sourceId], foreignColumns: [sources.spaceId, sources.id] }).onDelete("cascade"),
  check("source_versions_status_check", sql`${t.status} in ('draft', 'in_review', 'published', 'retired')`),
]);

/** A source of `space_id` shared read-only to `to_space_id`. */
export const sourceShares = pgTable("source_shares", {
  spaceId: uuid("space_id").notNull(),
  sourceId: uuid("source_id").notNull(),
  toSpaceId: uuid("to_space_id").notNull(),
  createdAt: stamps.createdAt,
}, (t) => [
  primaryKey({ name: "source_shares_pkey", columns: [t.spaceId, t.sourceId, t.toSpaceId] }),
  foreignKey({ name: "source_shares_source_fkey", columns: [t.spaceId, t.sourceId], foreignColumns: [sources.spaceId, sources.id] }).onDelete("cascade"),
  foreignKey({ name: "source_shares_to_space_id_fkey", columns: [t.toSpaceId], foreignColumns: [spaces.id] }).onDelete("cascade"),
  index("source_shares_to_space_id").on(t.toSpaceId, t.sourceId),
  check("source_shares_not_self", sql`${t.toSpaceId} <> ${t.spaceId}`),
]);

/**
 * Business-day calendars, global (no space: every space picks one by code in a source spec). `weekend` = ISO days off
 * (1 Monday … 7 Sunday); `holidays` = dates off. The system seed adds `id-default`.
 */
export const calendars = pgTable("calendars", {
  id: uuid("id").primaryKey(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  weekend: integer("weekend").array().notNull(),
  holidays: date("holidays").array().notNull().default(sql`'{}'`),
  ...stamps,
}, (t) => [
  uniqueIndex("calendars_code_key").on(t.code),
  check("calendars_weekend_check", sql`${t.weekend} <@ array[1, 2, 3, 4, 5, 6, 7]`),
]);

/**
 * Counts of a source version's rows over all its data (Count all rows, owner 3 Dec 2026): one per start, made by the
 * worker (queue sources.count) and read on the version's Lookups step; at most one queued or running per version
 * (partial unique index); purged COUNT_KEEP_HOURS after it was started (purgeCounts). `spec`: the spec counted (the
 * version's, or a source admin's or config maker's unsaved edits); `funnel`: SourceFunnelDto once done; `error`: why it
 * stopped. Space-owned: forced row level security with the one space policy.
 */
export const sourceCounts = pgTable("source_counts", {
  id: uuid("id").primaryKey(),
  spaceId: uuid("space_id").notNull(),
  sourceId: uuid("source_id").notNull(),
  versionId: uuid("version_id").notNull(),
  status: text("status").notNull(),
  spec: jsonb("spec").notNull(),
  businessDate: date("business_date"),
  rowsDone: integer("rows_done").notNull().default(0),
  rowsTotal: integer("rows_total"),
  funnel: jsonb("funnel"),
  error: text("error"),
  startedBy: uuid("started_by"),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  ...stamps,
}, (t) => [
  uniqueIndex("source_counts_running_key").on(t.spaceId, t.versionId).where(sql`${t.status} in ('queued', 'running')`),
  index("source_counts_version").on(t.spaceId, t.versionId, t.createdAt),
  index("source_counts_created").on(t.createdAt),
  foreignKey({ name: "source_counts_source_fkey", columns: [t.spaceId, t.sourceId], foreignColumns: [sources.spaceId, sources.id] }).onDelete("cascade"),
  foreignKey({ name: "source_counts_version_fkey", columns: [t.versionId], foreignColumns: [sourceVersions.id] }).onDelete("cascade"),
  check("source_counts_status_check", sql`${t.status} in ('queued', 'running', 'done', 'failed')`),
]);
