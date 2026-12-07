// The Import section's feeds (DEC-066): the logic of /v1/imports/feeds*. 404 → rules → change → activity entry, in one
// transaction per change. A feed may be incomplete while its scheduler is off (Monitoring needs only its history source).
import { eq, ilike, sql } from "drizzle-orm";
import type { Page } from "@starterkit/shared/contracts/common";
import type {
  ImportAddColumnBody, ImportAdoptDto, ImportDedupeBody, ImportDedupeDto, ImportFeedBody, ImportFeedDto, ImportFeedListQuery, ImportFeedPatchBody, ImportFeedRowDto, ImportFeedSpec,
  ImportTableDdlDto, ImportTableStatusDto,
} from "@starterkit/shared/contracts/imports";
import { canonicalJson, SYSTEM_COLUMNS } from "@starterkit/shared/imports";
import { SOURCE_MEMBER } from "@starterkit/shared/import-files";
import { memberKeyAllowed } from "./spec-check";
import { db, type Tx } from "../../kernel/db";
import { ApiError, isLockTimeout, isUniqueViolation, notFound } from "../../kernel/errors";
import { likeEscape, one, pageQuery, sortSql } from "../../kernel/pagination";
import { recordActivity } from "../audit";
import type { Ctx } from "../auth";
import { syncSchedule } from "./actions";
import { hasHostConnection } from "./connections";
import { feedsWithConnection } from "./file-connections";
import { blockers, feedChanges, renamesHistory } from "./rules";
import { importFeeds } from "./schema";
import { historyExists } from "./staging/history-read";
import { staging } from "./staging/pool";
import { addColumn, changeDedupe, createTable, ddlOf, membersReady, prepareMembers, prepareRevisions, revisionsReady, tableDifferences, tableExists } from "./staging/table";

const NOW = sql`now()`;

type Row = typeof importFeeds.$inferSelect;
type TableState = ImportFeedDto["tableState"];

/** What the feeds read through: the host connection (host feeds) and the file feeds that have their own server saved. */
export type Reach = { host: boolean; servers: Set<string> };
export const reach = async (on: Tx = db): Promise<Reach> => ({ host: await hasHostConnection(on), servers: await feedsWithConnection(on) });
/** Whether feed `r` has what it reads through: the host connection, or (a file feed) its own server. */
export const connected = (r: Pick<Row, "id" | "kind">, x: Reach): boolean => (r.kind === "file" ? x.servers.has(r.id) : x.host);

const dto = (r: Row, x: Reach): ImportFeedDto => {
  const spec = r.spec as ImportFeedSpec;
  return {
    id: r.id, name: r.name, kind: spec.kind, spec, schedulerOn: r.schedulerOn, tableState: r.tableState as TableState,
    missing: blockers(spec, r.tableState as TableState, connected(r, x)), updatedAt: r.updatedAt.toISOString(),
  };
};
const rowDto = (r: Row, x: Reach): ImportFeedRowDto => {
  const spec = r.spec as ImportFeedSpec;
  return {
    id: r.id, name: r.name, kind: spec.kind, historySource: spec.historySource, table: spec.table?.name ?? null, schedulerOn: r.schedulerOn,
    crons: spec.schedule?.crons ?? [], complete: blockers(spec, r.tableState as TableState, connected(r, x)).length === 0, updatedAt: r.updatedAt.toISOString(),
  };
};
const target = (id: string, name: string) => ({ type: "import_feed", id, label: name });

/** Which unique key a refused write hit: the name, the history source or the staging table. */
function duplicate(e: unknown): ApiError {
  const pg = ((e as { cause?: { constraint?: string } }).cause ?? e) as { constraint?: string };
  if (pg.constraint === "import_feeds_history_source_key") return new ApiError("duplicate", "Another feed already uses this history source. Each source belongs to one feed.");
  if (pg.constraint === "import_feeds_table_key") return new ApiError("duplicate", "Another feed already loads this staging table. A table has one feed, so its rows have one writer.");
  return new ApiError("duplicate", "Another feed already has this name. Use a different one.");
}

/** One page of feeds (GET /v1/imports/feeds), name A–Z unless `sort` says otherwise; `q` matches the name. */
export async function feedPage(q: ImportFeedListQuery): Promise<Page<ImportFeedRowDto>> {
  const reachable = await reach();
  const where = q.q?.trim() ? ilike(importFeeds.name, `%${likeEscape(q.q.trim())}%`) : undefined;
  return pageQuery({
    rows: db.select().from(importFeeds).where(where).$dynamic(),
    count: db.select(one).from(importFeeds).where(where).$dynamic(),
    orderBy: sortSql(q.sort, { name: sql`lower(${importFeeds.name})`, updatedAt: importFeeds.updatedAt }, "name", importFeeds.id),
    query: q,
    map: (r) => rowDto(r, reachable),
  });
}

/** One feed; null = no such feed. */
export async function feedById(id: string): Promise<ImportFeedDto | null> {
  const [r] = await db.select().from(importFeeds).where(eq(importFeeds.id, id));
  return r ? dto(r, await reach()) : null;
}

/** Every feed, by name (the monitor reads them all; feeds are few). */
export async function allFeeds(on: Tx = db): Promise<ImportFeedDto[]> {
  const reachable = await reach(on);
  return (await on.select().from(importFeeds).orderBy(sql`lower(${importFeeds.name})`, importFeeds.id)).map((r) => dto(r, reachable));
}

/** POST /v1/imports/feeds: a new feed, scheduler off. Name and history source are each unique. */
export async function createFeed(ctx: Ctx, b: ImportFeedBody): Promise<ImportFeedDto> {
  return db.transaction(async (tx) => {
    let row: Row;
    try {
      [row] = await tx.insert(importFeeds).values({ id: Bun.randomUUIDv7(), name: b.name, kind: b.spec.kind, spec: b.spec, updatedBy: ctx.user.id }).returning() as [Row];
    } catch (e) {
      throw isUniqueViolation(e) ? duplicate(e) : e;
    }
    await recordActivity(tx, ctx, { action: "import.feed_create", target: target(row.id, row.name), after: { name: b.name, spec: b.spec } });
    return dto(row, await reach(tx));
  });
}

/** Locks feed `id` for the transaction; its row, or 404. */
async function lockFeed(tx: Tx, id: string): Promise<Row> {
  const [r] = await tx.select().from(importFeeds).where(eq(importFeeds.id, id)).for("update");
  if (!r) throw notFound("import feed");
  return r;
}

/**
 * PATCH /v1/imports/feeds/:id: the name and/or the spec (replaced whole). The history source and batch prefix are what
 * import_file_history is keyed by: once history has a row of the feed's source they can't change (409), or the feed
 * would lose its dates and its lock. Nothing changed → the feed, no entry.
 */
export async function updateFeed(ctx: Ctx, id: string, b: ImportFeedPatchBody): Promise<ImportFeedDto> {
  const resync: { crons: string[] | null } = { crons: null };
  const out = await db.transaction(async (tx) => {
    const cur = await lockFeed(tx, id);
    const spec = cur.spec as ImportFeedSpec;
    const change = feedChanges({ name: cur.name, spec }, b);
    if (!change) return dto(cur, await reach(tx));
    if (b.spec && renamesHistory(spec, b.spec) && await historyExists(spec.historySource)) {
      throw new ApiError("invalid_state", `History already has batches of ${spec.historySource}, so its history source and batch prefix stay as they are.`);
    }
    // a changed table definition must be created or adopted again: the engine writes only to a table checked against it
    const tableChanged = b.spec && canonicalJson(b.spec.table ?? null) !== canonicalJson(spec.table ?? null);
    let row: Row;
    try {
      [row] = await tx.update(importFeeds).set({ ...change.after, ...(b.spec ? { kind: b.spec.kind } : {}), ...(tableChanged ? { tableState: "missing" } : {}), updatedAt: NOW, updatedBy: ctx.user.id })
        .where(eq(importFeeds.id, id)).returning() as [Row];
    } catch (e) {
      throw isUniqueViolation(e) ? duplicate(e) : e;
    }
    await recordActivity(tx, ctx, { action: "import.feed_update", target: target(id, row.name), before: change.before, after: change.after });
    const before = spec.schedule?.crons ?? [], after = (row.spec as ImportFeedSpec).schedule?.crons ?? [];
    if (row.schedulerOn && JSON.stringify(before) !== JSON.stringify(after)) resync.crons = after;
    return dto(row, await reach(tx));
  });
  // the run times changed while the scheduler is on: pg-boss's schedules follow, after the commit
  if (resync.crons) await syncSchedule(id, resync.crons, true);
  return out;
}

/**
 * DELETE /v1/imports/feeds/:id: refused while its scheduler is on. Its staging table and history stay (they are data,
 * and import-host may still write them); its run and check logs go with it.
 */
export async function deleteFeed(ctx: Ctx, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const cur = await lockFeed(tx, id);
    if (cur.schedulerOn) throw new ApiError("invalid_state", "Turn the feed's scheduler off before deleting it.");
    await tx.delete(importFeeds).where(eq(importFeeds.id, id));
    await recordActivity(tx, ctx, { action: "import.feed_delete", target: target(id, cur.name), before: { name: cur.name, spec: cur.spec } });
  });
}

// ---- The target table (spec §4.4): the staging DDL runs first, then the feed's row and its activity entry commit. A
// failure between the two leaves a table the feed doesn't know yet: Adopt finds it.

async function tableOf(tx: Tx, id: string): Promise<{ row: Row; table: NonNullable<ImportFeedSpec["table"]> }> {
  const row = await lockFeed(tx, id);
  const table = (row.spec as ImportFeedSpec).table;
  if (!table) throw new ApiError("invalid_state", "Define the target table first.");
  return { row, table };
}

/** GET /v1/imports/feeds/:id/table/ddl: the statements Create would run. */
export async function tableDdl(id: string): Promise<ImportTableDdlDto> {
  const f = await feedById(id);
  if (!f) throw notFound("import feed");
  if (!f.spec.table) throw new ApiError("invalid_state", "Define the target table first.");
  return { sql: ddlOf(f.spec.table, { member: isPackage(f.spec) }).map((s) => `${s};`).join("\n\n") };
}

/** POST /v1/imports/feeds/:id/table: creates the table in the staging database (409 when one of that name exists). */
export async function createFeedTable(ctx: Ctx, id: string): Promise<ImportFeedDto> {
  return db.transaction(async (tx) => {
    const { row, table } = await tableOf(tx, id);
    const st = staging();
    if (await tableExists(st, table.name)) throw new ApiError("invalid_state", `The staging database already has a table ${table.name}. Adopt it instead.`);
    const member = isPackage(row.spec as ImportFeedSpec);
    const statements = ddlOf(table, { member });
    await createTable(st, table, { member });
    const [next] = await tx.update(importFeeds).set({ tableState: "created", updatedAt: NOW, updatedBy: ctx.user.id }).where(eq(importFeeds.id, id)).returning() as [Row];
    await recordActivity(tx, ctx, { action: "import.table_create", target: target(id, row.name), after: { table: table.name, statements } });
    return dto(next, await reach(tx));
  });
}

/** POST /v1/imports/feeds/:id/table/adopt: an existing table the feed matches is adopted; a mismatch lists how, changes nothing. */
export async function adoptFeedTable(ctx: Ctx, id: string): Promise<ImportAdoptDto> {
  return db.transaction(async (tx) => {
    const { row, table } = await tableOf(tx, id);
    const differences = await tableDifferences(staging(), table);
    const reachable = await reach(tx);
    if (differences.length) return { matches: false, differences, feed: dto(row, reachable) };
    const [next] = await tx.update(importFeeds).set({ tableState: "adopted", updatedAt: NOW, updatedBy: ctx.user.id }).where(eq(importFeeds.id, id)).returning() as [Row];
    if (row.tableState !== "adopted") await recordActivity(tx, ctx, { action: "import.table_adopt", target: target(id, row.name), after: { table: table.name } });
    return { matches: true, differences: [], feed: dto(next, reachable) };
  });
}

/** POST /v1/imports/feeds/:id/table/columns: one nullable column added to the created or adopted table and to the feed. */
export async function addFeedColumn(ctx: Ctx, id: string, b: ImportAddColumnBody): Promise<ImportFeedDto> {
  return db.transaction(async (tx) => {
    const { row, table } = await tableOf(tx, id);
    if (row.tableState === "missing") throw new ApiError("invalid_state", "Create or adopt the table before adding a column to it.");
    if (table.columns.some((c) => c.name === b.column.name) || (SYSTEM_COLUMNS as readonly string[]).includes(b.column.name) || b.column.name === SOURCE_MEMBER) {
      throw new ApiError("duplicate", `The table already has a column ${b.column.name}.`);
    }
    await addColumn(staging(), table.name, b.column);
    const spec = { ...(row.spec as ImportFeedSpec), table: { ...table, columns: [...table.columns, b.column] } };
    const [next] = await tx.update(importFeeds).set({ spec, updatedAt: NOW, updatedBy: ctx.user.id }).where(eq(importFeeds.id, id)).returning() as [Row];
    await recordActivity(tx, ctx, { action: "import.table_column", target: target(id, row.name), after: { table: table.name, column: b.column } });
    return dto(next, await reach(tx));
  });
}

// ---- Revisions (spec 2026-11-30 §8): a date read again is compared on the dedupe key and its rows revised, never
// removed, so the table needs deleted_at, and its dedupe key is the transaction's identity.

/** GET /v1/imports/feeds/:id/table/status: whether the table exists in staging and is prepared for revisions. */
export async function tableStatus(id: string): Promise<ImportTableStatusDto> {
  const f = await feedById(id);
  if (!f) throw notFound("import feed");
  const t = f.spec.table;
  if (!t) return { table: null, exists: false, revisions: null };
  const st = staging();
  const exists = await tableExists(st, t.name);
  const revisions = exists ? await revisionsReady(st, t.name) : null;
  // a zip package's table: whether it has source_member (a plain feed's answer is as before)
  return isPackage(f.spec) ? { table: t.name, exists, revisions, members: exists ? await membersReady(st, t.name) : null } : { table: t.name, exists, revisions };
}

/** Whether a feed's file is a zip package (its table gets source_member, spec 2026-12-01 §6). */
const isPackage = (spec: ImportFeedSpec): boolean => spec.kind === "file" && !!spec.location?.package;

/**
 * A feed's created or adopted table, read and checked in a short transaction of ours (the feed's row locked, then let go):
 * the staging work that follows (a lock wait, a scan, an index build) never holds our transaction open, whose idle
 * timeout (10 s) would end it after staging had committed. Its `updatedAt` lets the closing transaction see a change made
 * meanwhile.
 */
async function fixedTable(id: string, what: string): Promise<{ row: Row; table: NonNullable<ImportFeedSpec["table"]> }> {
  const got = await db.transaction(async (tx) => tableOf(tx, id));
  if (got.row.tableState === "missing") throw new ApiError("invalid_state", `Create or adopt the table before ${what}.`);
  return got;
}

/** The feed again, locked, in the closing transaction: 409 when its table definition changed since `before` was read. */
async function sameFeed(tx: Tx, id: string, before: Row): Promise<Row> {
  const row = await lockFeed(tx, id);
  if (canonicalJson((row.spec as ImportFeedSpec).table ?? null) !== canonicalJson((before.spec as ImportFeedSpec).table ?? null) || row.tableState !== before.tableState) {
    throw new ApiError("invalid_state", "The feed's table changed meanwhile. Open it again and repeat the change.");
  }
  return row;
}

/**
 * A table change that waited its 10 s for the table's writer (a run loading it, or another change of it still running:
 * owner, 7 Dec, a second Change dedupe key while the first built its index) is 409 saying so, not the fixed 500.
 */
async function whenFree<T>(table: string, change: Promise<T>): Promise<T> {
  try {
    return await change;
  } catch (e) {
    if (isLockTimeout(e)) throw new ApiError("invalid_state", `${table} is busy: a run is loading it or another change to it is still running. Nothing changed. Try again once it has finished.`);
    throw e;
  }
}

/**
 * POST /v1/imports/feeds/:id/table/revisions: Prepare for revisions, for a created or adopted table made before them:
 * adds deleted_at (nullable, no default: no table rewrite) in its own staging transaction (staging/table.ts
 * prepareRevisions: the writer lock, at most 10 s behind a load), then the entry in a short one of ours. Idempotent:
 * already there = nothing runs and no entry; the entry is written when this call added the column.
 */
export async function prepareFeedTable(ctx: Ctx, id: string): Promise<ImportTableStatusDto> {
  const { row, table } = await fixedTable(id, "preparing it for revisions");
  const st = staging();
  if (!(await tableExists(st, table.name))) throw new ApiError("invalid_state", `The staging database has no table ${table.name}. Create or adopt it again.`);
  if (await whenFree(table.name, prepareRevisions(st, table.name))) {
    await db.transaction(async (tx) => {
      await lockFeed(tx, id);
      await recordActivity(tx, ctx, { action: "import.table_revisions", target: target(id, row.name), after: { table: table.name, column: "deleted_at" } });
    });
  }
  return isPackage(row.spec as ImportFeedSpec) ? { table: table.name, exists: true, revisions: true, members: await membersReady(st, table.name) } : { table: table.name, exists: true, revisions: true };
}

/**
 * POST /v1/imports/feeds/:id/table/members: Prepare for zip members (spec 2026-12-01 §6), for a package feed's table
 * created or adopted without source_member, as Prepare for revisions: the column added in its own staging transaction
 * (staging/table.ts prepareMembers), then the entry in a short one of ours. Idempotent: already there = no entry. 409
 * for a feed whose file isn't a zip.
 */
export async function prepareFeedMembers(ctx: Ctx, id: string): Promise<ImportTableStatusDto> {
  const { row, table } = await fixedTable(id, "preparing it for zip members");
  if (!isPackage(row.spec as ImportFeedSpec)) throw new ApiError("invalid_state", "Only a feed whose file is a zip loads members: say so under File first.");
  const st = staging();
  if (!(await tableExists(st, table.name))) throw new ApiError("invalid_state", `The staging database has no table ${table.name}. Create or adopt it again.`);
  if (await whenFree(table.name, prepareMembers(st, table.name))) {
    await db.transaction(async (tx) => {
      await lockFeed(tx, id);
      await recordActivity(tx, ctx, { action: "import.table_members", target: target(id, row.name), after: { table: table.name, column: SOURCE_MEMBER } });
    });
  }
  return { table: table.name, exists: true, revisions: await revisionsReady(st, table.name), members: true };
}

/**
 * PUT /v1/imports/feeds/:id/table/dedupe: a created or adopted table's dedupe key changed. Its columns must be the
 * table's (400). The rows already there, deleted ones too, must stay unique under the new key: else the clashing keys
 * are answered and nothing changes. The index swap runs in its own staging transaction (staging/table.ts changeDedupe,
 * safe to run again: an index already on the new key is taken as done), then a short transaction of ours writes the
 * feed's definition and its entry, refused (409) when the feed's table changed meanwhile; a retry finishes the change.
 * The same key = nothing.
 */
export async function changeFeedDedupe(ctx: Ctx, id: string, b: ImportDedupeBody): Promise<ImportDedupeDto> {
  const { row: before, table } = await db.transaction(async (tx) => tableOf(tx, id));
  const names = new Set(table.columns.map((c) => c.name));
  // a zip package feed reading every matching member may key on the member too (spec 2026-12-01 §6)
  const memberKey = memberKeyAllowed(before.spec as ImportFeedSpec);
  if (memberKey) names.add(SOURCE_MEMBER);
  const unknown = b.dedupe.filter((d) => !names.has(d.column)).map((d) => d.column);
  if (unknown.length) throw new ApiError("bad_request", `The table has no column ${unknown.join(", ")}: a dedupe key takes the table's own columns.`);
  if (before.tableState === "missing") throw new ApiError("invalid_state", "Create or adopt the table first: until then the key is part of the definition, changed with it.");
  const reachable = await reach();
  if (canonicalJson(b.dedupe) === canonicalJson(table.dedupe)) return { changed: false, clashes: [], feed: dto(before, reachable) };
  const st = staging();
  if (!(await tableExists(st, table.name))) throw new ApiError("invalid_state", `The staging database has no table ${table.name}. Create or adopt it again.`);
  if (b.dedupe.some((d) => d.column === SOURCE_MEMBER) && !(await membersReady(st, table.name))) {
    throw new ApiError("invalid_state", `The table has no ${SOURCE_MEMBER} yet: prepare it for zip members first.`);
  }
  // source_member is a column of the table the key's index reads, not of the feed's definition
  const clashes = await whenFree(table.name, changeDedupe(st, memberKey ? { ...table, columns: [...table.columns, { name: SOURCE_MEMBER, type: "varchar", required: false }] } : table, b.dedupe));
  if (clashes.length) return { changed: false, clashes, feed: dto(before, reachable) };
  return db.transaction(async (tx) => {
    const row = await sameFeed(tx, id, before);
    const spec = { ...(row.spec as ImportFeedSpec), table: { ...table, dedupe: b.dedupe } };
    const [next] = await tx.update(importFeeds).set({ spec, updatedAt: NOW, updatedBy: ctx.user.id }).where(eq(importFeeds.id, id)).returning() as [Row];
    await recordActivity(tx, ctx, { action: "import.table_dedupe", target: target(id, row.name), before: { table: table.name, dedupe: table.dedupe }, after: { table: table.name, dedupe: b.dedupe } });
    return { changed: true, clashes: [], feed: dto(next, reachable) };
  });
}
