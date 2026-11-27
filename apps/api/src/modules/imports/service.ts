// The Import section's feeds (DEC-066): the logic of /v1/imports/feeds*. 404 → rules → change → activity entry, in one
// transaction per change. A feed may be incomplete while its scheduler is off (Monitoring needs only its history source).
import { eq, ilike, sql } from "drizzle-orm";
import type { Page } from "@starterkit/shared/contracts/common";
import type {
  ImportAddColumnBody, ImportAdoptDto, ImportFeedBody, ImportFeedDto, ImportFeedListQuery, ImportFeedPatchBody, ImportFeedRowDto, ImportFeedSpec, ImportTableDdlDto,
} from "@starterkit/shared/contracts/imports";
import { canonicalJson } from "@starterkit/shared/imports";
import { db, type Tx } from "../../kernel/db";
import { ApiError, isUniqueViolation, notFound } from "../../kernel/errors";
import { likeEscape, one, pageQuery, sortSql } from "../../kernel/pagination";
import { recordActivity } from "../audit";
import type { Ctx } from "../auth";
import { syncSchedule } from "./actions";
import { hasHostConnection } from "./connections";
import { blockers, feedChanges, renamesHistory } from "./rules";
import { importFeeds } from "./schema";
import { historyExists } from "./staging/history-read";
import { staging } from "./staging/pool";
import { addColumn, createTable, ddlOf, tableDifferences, tableExists } from "./staging/table";

const NOW = sql`now()`;

type Row = typeof importFeeds.$inferSelect;
type TableState = ImportFeedDto["tableState"];

const dto = (r: Row, hasHost: boolean): ImportFeedDto => {
  const spec = r.spec as ImportFeedSpec;
  return {
    id: r.id, name: r.name, kind: "db_host", spec, schedulerOn: r.schedulerOn, tableState: r.tableState as TableState,
    missing: blockers(spec, r.tableState as TableState, hasHost), updatedAt: r.updatedAt.toISOString(),
  };
};
const rowDto = (r: Row, hasHost: boolean): ImportFeedRowDto => {
  const spec = r.spec as ImportFeedSpec;
  return {
    id: r.id, name: r.name, historySource: spec.historySource, table: spec.table?.name ?? null, schedulerOn: r.schedulerOn,
    runTimes: spec.schedule?.times ?? [], complete: blockers(spec, r.tableState as TableState, hasHost).length === 0, updatedAt: r.updatedAt.toISOString(),
  };
};
const target = (id: string, name: string) => ({ type: "import_feed", id, label: name });

/** Which unique key a refused write hit: the name or the history source. */
function duplicate(e: unknown): ApiError {
  const pg = ((e as { cause?: { constraint?: string } }).cause ?? e) as { constraint?: string };
  return pg.constraint === "import_feeds_history_source_key"
    ? new ApiError("duplicate", "Another feed already uses this history source. Each source belongs to one feed.")
    : new ApiError("duplicate", "Another feed already has this name. Use a different one.");
}

/** One page of feeds (GET /v1/imports/feeds), name A–Z unless `sort` says otherwise; `q` matches the name. */
export async function feedPage(q: ImportFeedListQuery): Promise<Page<ImportFeedRowDto>> {
  const hasHost = await hasHostConnection();
  const where = q.q?.trim() ? ilike(importFeeds.name, `%${likeEscape(q.q.trim())}%`) : undefined;
  return pageQuery({
    rows: db.select().from(importFeeds).where(where).$dynamic(),
    count: db.select(one).from(importFeeds).where(where).$dynamic(),
    orderBy: sortSql(q.sort, { name: sql`lower(${importFeeds.name})`, updatedAt: importFeeds.updatedAt }, "name", importFeeds.id),
    query: q,
    map: (r) => rowDto(r, hasHost),
  });
}

/** One feed; null = no such feed. */
export async function feedById(id: string): Promise<ImportFeedDto | null> {
  const [r] = await db.select().from(importFeeds).where(eq(importFeeds.id, id));
  return r ? dto(r, await hasHostConnection()) : null;
}

/** Every feed, by name (the monitor reads them all; feeds are few). */
export async function allFeeds(on: Tx = db): Promise<ImportFeedDto[]> {
  const hasHost = await hasHostConnection(on);
  return (await on.select().from(importFeeds).orderBy(sql`lower(${importFeeds.name})`, importFeeds.id)).map((r) => dto(r, hasHost));
}

/** POST /v1/imports/feeds: a new feed, scheduler off. Name and history source are each unique. */
export async function createFeed(ctx: Ctx, b: ImportFeedBody): Promise<ImportFeedDto> {
  return db.transaction(async (tx) => {
    let row: Row;
    try {
      [row] = await tx.insert(importFeeds).values({ id: Bun.randomUUIDv7(), name: b.name, spec: b.spec, updatedBy: ctx.user.id }).returning() as [Row];
    } catch (e) {
      throw isUniqueViolation(e) ? duplicate(e) : e;
    }
    await recordActivity(tx, ctx, { action: "import.feed_create", target: target(row.id, row.name), after: { name: b.name, spec: b.spec } });
    return dto(row, await hasHostConnection(tx));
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
  const resync: { times: { before: string[]; after: string[] } | null } = { times: null };
  const out = await db.transaction(async (tx) => {
    const cur = await lockFeed(tx, id);
    const spec = cur.spec as ImportFeedSpec;
    const change = feedChanges({ name: cur.name, spec }, b);
    if (!change) return dto(cur, await hasHostConnection(tx));
    if (b.spec && renamesHistory(spec, b.spec) && await historyExists(spec.historySource)) {
      throw new ApiError("invalid_state", `History already has batches of ${spec.historySource}, so its history source and batch prefix stay as they are.`);
    }
    // a changed table definition must be created or adopted again: the engine writes only to a table checked against it
    const tableChanged = b.spec && canonicalJson(b.spec.table ?? null) !== canonicalJson(spec.table ?? null);
    let row: Row;
    try {
      [row] = await tx.update(importFeeds).set({ ...change.after, ...(tableChanged ? { tableState: "missing" } : {}), updatedAt: NOW, updatedBy: ctx.user.id })
        .where(eq(importFeeds.id, id)).returning() as [Row];
    } catch (e) {
      throw isUniqueViolation(e) ? duplicate(e) : e;
    }
    await recordActivity(tx, ctx, { action: "import.feed_update", target: target(id, row.name), before: change.before, after: change.after });
    const before = spec.schedule?.times ?? [], after = (row.spec as ImportFeedSpec).schedule?.times ?? [];
    if (row.schedulerOn && JSON.stringify(before) !== JSON.stringify(after)) resync.times = { before, after };
    return dto(row, await hasHostConnection(tx));
  });
  // the run times changed while the scheduler is on: pg-boss's schedules follow, after the commit
  if (resync.times) await syncSchedule(id, resync.times.before, resync.times.after, true);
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
  return { sql: ddlOf(f.spec.table).map((s) => `${s};`).join("\n\n") };
}

/** POST /v1/imports/feeds/:id/table: creates the table in the staging database (409 when one of that name exists). */
export async function createFeedTable(ctx: Ctx, id: string): Promise<ImportFeedDto> {
  return db.transaction(async (tx) => {
    const { row, table } = await tableOf(tx, id);
    const st = staging();
    if (await tableExists(st, table.name)) throw new ApiError("invalid_state", `The staging database already has a table ${table.name}. Adopt it instead.`);
    const statements = ddlOf(table);
    await createTable(st, table);
    const [next] = await tx.update(importFeeds).set({ tableState: "created", updatedAt: NOW, updatedBy: ctx.user.id }).where(eq(importFeeds.id, id)).returning() as [Row];
    await recordActivity(tx, ctx, { action: "import.table_create", target: target(id, row.name), after: { table: table.name, statements } });
    return dto(next, await hasHostConnection(tx));
  });
}

/** POST /v1/imports/feeds/:id/table/adopt: an existing table the feed matches is adopted; a mismatch lists how, changes nothing. */
export async function adoptFeedTable(ctx: Ctx, id: string): Promise<ImportAdoptDto> {
  return db.transaction(async (tx) => {
    const { row, table } = await tableOf(tx, id);
    const differences = await tableDifferences(staging(), table);
    const hasHost = await hasHostConnection(tx);
    if (differences.length) return { matches: false, differences, feed: dto(row, hasHost) };
    const [next] = await tx.update(importFeeds).set({ tableState: "adopted", updatedAt: NOW, updatedBy: ctx.user.id }).where(eq(importFeeds.id, id)).returning() as [Row];
    if (row.tableState !== "adopted") await recordActivity(tx, ctx, { action: "import.table_adopt", target: target(id, row.name), after: { table: table.name } });
    return { matches: true, differences: [], feed: dto(next, hasHost) };
  });
}

/** POST /v1/imports/feeds/:id/table/columns: one nullable column added to the created or adopted table and to the feed. */
export async function addFeedColumn(ctx: Ctx, id: string, b: ImportAddColumnBody): Promise<ImportFeedDto> {
  return db.transaction(async (tx) => {
    const { row, table } = await tableOf(tx, id);
    if (row.tableState === "missing") throw new ApiError("invalid_state", "Create or adopt the table before adding a column to it.");
    if (table.columns.some((c) => c.name === b.column.name) || ["file_history_id", "uuid", "created_at", "updated_at"].includes(b.column.name)) {
      throw new ApiError("duplicate", `The table already has a column ${b.column.name}.`);
    }
    await addColumn(staging(), table.name, b.column);
    const spec = { ...(row.spec as ImportFeedSpec), table: { ...table, columns: [...table.columns, b.column] } };
    const [next] = await tx.update(importFeeds).set({ spec, updatedAt: NOW, updatedBy: ctx.user.id }).where(eq(importFeeds.id, id)).returning() as [Row];
    await recordActivity(tx, ctx, { action: "import.table_column", target: target(id, row.name), after: { table: table.name, column: b.column } });
    return dto(next, await hasHostConnection(tx));
  });
}
