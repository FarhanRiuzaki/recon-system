// Count all rows (owner, 3 Dec 2026, under Test on the sample on the Lookups step): how a database source's rows narrow
// over all its data, not only the sample. The rows of the table it reads (in query mode the one table its top-level FROM
// names, when that can be told), the rows its own query gives, then every row through the lookups and the mapping as a
// pull reads them (ingest tallyRows), counted per outcome.
//
// - Started by a source admin, config maker or config checker (the preview's guard and rules: unsaved edits are a
//   maker's or source admin's, checked like a save), at most COUNT_STARTS_PER_HOUR an hour per user, one queued or
//   running per version (source_counts_running_key; a row whose job is gone, its worker dead, is failed first).
// - Run on the worker (queue sources.count, never retried, stopped after COUNT_MAX_HOURS), on the worker's connectors:
//   the source's statements under JOB_STATEMENT_TIMEOUT_MS, each lookup under its own timeoutSeconds. Every statement
//   is a checked SELECT (a COUNT(*) over the table or the checked query, the rows as a pull reads them, the lookups'):
//   PostgreSQL runs them READ ONLY, SQL Server gets nothing but the SELECT. Nothing is written but this count's own
//   row in our database: progress (rows read of the query's), then the funnel or why it stopped.
// - A query giving more than COUNT_ROWS_MAX rows is refused before any row is read. A watermark source may count one
//   business date (the mapping's, before any lookup); a snapshot counts the date its query is run for.
// - A failure is kept in the database's own words (withServerText): only the roles that may start a count read it.
// - Kept COUNT_KEEP_HOURS from its start, then purged by the janitor (purgeCounts).
import type { SourceCountBody, SourceCountDto, SourceCountStateDto, SourceFunnelDto, SourceSpec } from "@starterkit/shared/contracts/sources";
import { COUNT_KEEP_HOURS, COUNT_MAX_HOURS, COUNT_ROWS_MAX, COUNT_STARTS_PER_HOUR, type LookupEngine } from "@starterkit/shared/lookups";
import type { DbEngine } from "@starterkit/shared/sources";
import { mayDo } from "@starterkit/shared/spaces";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { InTx, Tx } from "../../kernel/db";
import { ApiError, errorDetail, isUniqueViolation } from "../../kernel/errors";
import { enqueue, jobAlive, type JobHandler, type QueueName, QUEUES } from "../../kernel/jobs";
import { log } from "../../kernel/log";
import { type Ctx, RateLimiter } from "../auth";
import { type Connector, ConnectorError, emptyTally, type From, fromTableOf, ingestHooks, type LookupConnection, lookupRunner, type LookupRunner, makeCalendar, tallyRows, withServerText } from "../ingest";
import { spaces, withSpace } from "../spaces";
import { users } from "../users";
import { calendars, lookupConnections, sourceConnections, sourceCounts } from "./schema";
import { checkSpec, inSpace, limited, noConnection, ownSource, sameReading, storedConnection, todayJakarta, versionOf } from "./service";

type CountRow = typeof sourceCounts.$inferSelect;
const NOW = sql`now()`;
/** Rows read per page: one lookup batch (500), so progress moves once a batch. */
const SCAN_CHUNK = 500;
const ACTIVE = ["queued", "running"] as const;
/** A count whose job is gone (its worker died, or it ran past COUNT_MAX_HOURS) and never said why. */
export const STOPPED = "The count stopped before it finished: the worker that ran it stopped. Count again.";
const UNEXPECTED = "The count stopped on an unexpected error. Count again; if it happens again, tell your administrator.";

/** Counts started: COUNT_STARTS_PER_HOUR an hour per user (shared in PostgreSQL by every API process). */
const countStarts = new RateLimiter("source-count", COUNT_STARTS_PER_HOUR, 3_600_000);

const countDto = (c: CountRow, names: Map<string, string>, stopped = false): SourceCountDto => ({
  id: c.id,
  status: stopped ? "failed" : (c.status as SourceCountDto["status"]),
  businessDate: c.businessDate,
  rowsDone: c.rowsDone,
  rowsTotal: c.rowsTotal,
  funnel: c.status === "done" ? (c.funnel as SourceFunnelDto) : null,
  error: stopped ? STOPPED : c.error,
  startedBy: c.startedBy ? names.get(c.startedBy) ?? null : null,
  createdAt: c.createdAt.toISOString(),
  finishedAt: c.finishedAt?.toISOString() ?? null,
});

async function namesOf(tx: InTx, rows: (CountRow | undefined)[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.flatMap((r) => (r?.startedBy ? [r.startedBy] : [])))];
  if (!ids.length) return new Map();
  return new Map((await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]));
}

/** Whether count `c` (queued or running) still has a job that may run; false once it is gone. */
const stillRunning = (c: CountRow) => jobAlive(QUEUES.sourcesCount, c.id);

/**
 * POST …/versions/:versionId/count: counts the version's rows on the worker (see the file header). 429 past
 * COUNT_STARTS_PER_HOUR starts an hour per user; 409 invalid_state while one of this version runs; 400 for a file
 * source, a version without a spec, a source without a connection or a spec a save would refuse.
 */
export async function startCount(ctx: Ctx, id: string, versionId: string, b: SourceCountBody): Promise<SourceCountDto> {
  await limited(countStarts, ctx);
  const got = await inSpace(ctx, async (tx, spaceId) => {
    const s = await ownSource(tx, spaceId, id);
    const v = await versionOf(tx, s, versionId);
    if (b.spec) {
      // as the preview: a config checker counts the version as saved; unsaved edits are a maker's or a source admin's
      if (!mayDo(ctx.space!.can, "editSource")) throw new ApiError("forbidden");
      await checkSpec(tx, s, b.spec);
      await sameReading(tx, ctx, s, v, b.spec);
    }
    const spec = b.spec ?? (v.spec as SourceSpec | null);
    if (spec === null) throw new ApiError("bad_request", "This version has no fields and mapping yet. Save them, then count.");
    if (spec.input.kind === "file_inbox") throw new ApiError("bad_request", "Count all rows reads a database source. A file source's rows are its file: test on a sample of it.");
    const [cal] = await tx.select({ id: calendars.id }).from(calendars).where(eq(calendars.code, spec.calendar));
    if (!cal) throw new ApiError("bad_request", `There is no calendar ${spec.calendar}. Pick one of the calendars set up for this install.`);
    if (!(await storedConnection(tx, s))) throw noConnection();
    const [running] = await tx.select().from(sourceCounts).where(and(eq(sourceCounts.spaceId, spaceId), eq(sourceCounts.versionId, v.id), inArray(sourceCounts.status, ACTIVE)));
    // a snapshot's query reads one date (default today, as the preview); a watermark source's, every date unless one is asked
    const businessDate = spec.input.kind === "db_snapshot" ? (b.businessDate ?? todayJakarta()) : (b.businessDate ?? null);
    return { s, v, spec, businessDate, running };
  });
  if (got.running && (await stillRunning(got.running))) {
    throw new ApiError("invalid_state", "This version is being counted already. Its result shows here when the count is done.");
  }
  return inSpace(ctx, async (tx, spaceId) => {
    // a count whose job is gone never finishes: it ends as stopped, so this one can start
    if (got.running) {
      await tx.update(sourceCounts).set({ status: "failed", error: STOPPED, finishedAt: NOW, updatedAt: NOW })
        .where(and(eq(sourceCounts.spaceId, spaceId), eq(sourceCounts.id, got.running.id), inArray(sourceCounts.status, ACTIVE)));
    }
    let row: CountRow;
    try {
      [row] = await tx.insert(sourceCounts).values({
        id: Bun.randomUUIDv7(), spaceId, sourceId: got.s.id, versionId: got.v.id, status: "queued", spec: got.spec, businessDate: got.businessDate, startedBy: ctx.user.id,
      }).returning() as [CountRow];
    } catch (e) {
      throw isUniqueViolation(e) ? new ApiError("invalid_state", "This version is being counted already. Its result shows here when the count is done.") : e;
    }
    // keyed by the count itself: one job per count (source_counts_running_key keeps one running per version), never merged
    await enqueue(QUEUES.sourcesCount, { spaceId, countId: row.id }, { key: row.id, id: row.id, tx });
    log.info({ userId: ctx.user.id, spaceId, sourceId: got.s.id, versionId: got.v.id, countId: row.id, businessDate: got.businessDate }, "source count started");
    return countDto(row, await namesOf(tx, [row]));
  });
}

/**
 * GET …/versions/:versionId/count: the version's latest count (a queued or running one whose job is gone answers as
 * stopped), and while it isn't done the last one that is (the counts it shows meanwhile).
 */
export async function countState(ctx: Ctx, id: string, versionId: string): Promise<SourceCountStateDto> {
  const got = await inSpace(ctx, async (tx, spaceId) => {
    const s = await ownSource(tx, spaceId, id);
    const v = await versionOf(tx, s, versionId);
    const of = and(eq(sourceCounts.spaceId, spaceId), eq(sourceCounts.versionId, v.id));
    const [latest] = await tx.select().from(sourceCounts).where(of).orderBy(desc(sourceCounts.createdAt), desc(sourceCounts.id)).limit(1);
    const [previous] = latest && latest.status !== "done"
      ? await tx.select().from(sourceCounts).where(and(of, eq(sourceCounts.status, "done"))).orderBy(desc(sourceCounts.createdAt), desc(sourceCounts.id)).limit(1)
      : [];
    return { latest, previous, names: await namesOf(tx, [latest, previous]) };
  });
  const stopped = !!got.latest && (ACTIVE as readonly string[]).includes(got.latest.status) && !(await stillRunning(got.latest));
  return { latest: got.latest ? countDto(got.latest, got.names, stopped) : null, previous: got.previous ? countDto(got.previous, got.names) : null };
}

/** A count that can't go on, with its sentence. */
class CountStop extends Error {}

/** The worker's connectors: the source's under the worker's statement timeout, each lookup's under its own (ingestHooks, as a pull). */
function runnerOf(spec: SourceSpec, conns: Map<string, { engine: string; options: unknown; secretEnc: string }>): LookupRunner | null {
  if (!spec.lookups?.length) return null;
  return lookupRunner(spec, new Map([...conns].map(([cid, c]): [string, LookupConnection] => [cid, {
    engine: c.engine as LookupEngine, connectSeconds: (c.options as { connectTimeoutSeconds: number }).connectTimeoutSeconds, connect: (ms) => ingestHooks.lookupConnect(c, ms),
  }])));
}

/**
 * The worker's handler: count `countId` of space `spaceId`. A count that isn't queued (a duplicate delivery, one already
 * done) is left as it is. `signal`: pg-boss gave the job up (COUNT_MAX_HOURS): it stops between pages.
 */
export async function runCount(on: Tx, spaceId: string, countId: string, signal?: AbortSignal): Promise<void> {
  const scope = { spaceIds: [spaceId], userId: null };
  const got = await withSpace(scope, async (tx) => {
    const [c] = await tx.select().from(sourceCounts).where(and(eq(sourceCounts.spaceId, spaceId), eq(sourceCounts.id, countId))).for("update");
    if (!c || c.status !== "queued") return null;
    const spec = c.spec as SourceSpec;
    const [conn] = await tx.select({ engine: sourceConnections.engine, options: sourceConnections.options, secretEnc: sourceConnections.secretEnc }).from(sourceConnections)
      .where(and(eq(sourceConnections.spaceId, spaceId), eq(sourceConnections.sourceId, c.sourceId)));
    const [cal] = await tx.select({ weekend: calendars.weekend, holidays: calendars.holidays }).from(calendars).where(eq(calendars.code, spec.calendar));
    const named = [...new Set((spec.lookups ?? []).map((l) => l.connection))];
    const lookups = named.length ? await tx.select({ id: lookupConnections.id, engine: lookupConnections.engine, options: lookupConnections.options, secretEnc: lookupConnections.secretEnc })
      .from(lookupConnections).where(and(eq(lookupConnections.spaceId, spaceId), eq(lookupConnections.sourceId, c.sourceId), inArray(lookupConnections.id, named))) : [];
    await tx.update(sourceCounts).set({ status: "running", updatedAt: NOW }).where(eq(sourceCounts.id, c.id));
    return { c, spec, conn, cal, lookups: new Map(lookups.map(({ id, ...x }) => [id, x])) };
  }, on);
  if (!got) return;
  const { c, spec } = got;
  const set = (patch: Partial<CountRow>) => withSpace(scope, (tx) => tx.update(sourceCounts).set({ ...patch, updatedAt: new Date() })
    .where(and(eq(sourceCounts.spaceId, spaceId), eq(sourceCounts.id, c.id))), on);
  const started = Date.now();
  let connector: Connector | null = null;
  let runner: LookupRunner | null = null;
  const t = emptyTally(spec);
  try {
    if (!got.conn) throw new CountStop("This source has no connection any more. Set it, then count again.");
    if (!got.cal) throw new CountStop(`There is no calendar ${spec.calendar} any more. Pick one of the calendars set up for this install, then count again.`);
    if (spec.input.kind === "file_inbox") throw new CountStop("Count all rows reads a database source.");
    const input = spec.input;
    const engine = got.conn.engine as DbEngine;
    connector = ingestHooks.connect(got.conn);
    runner = runnerOf(spec, got.lookups);
    const snapshot = input.kind === "db_snapshot";
    const date = c.businessDate;
    const from: From = input.kind === "db_snapshot" ? { query: input.query, businessDate: date! } : input.table !== undefined ? { table: input.table } : { query: input.query! };
    // 1. the table's rows: the table it reads, or the one table its query's FROM names
    let table: SourceFunnelDto["table"] = null;
    let tableNote: string | null = null;
    if ("table" in from) table = { name: from.table, rows: await connector.count(from) };
    else {
      const named = fromTableOf(engine, from.query);
      if ("name" in named) table = { name: named.name, rows: await connector.count({ query: named.query }) };
      else tableNote = named.why;
    }
    // 2. the query's rows; refused past the cap before any row is read
    const total = "table" in from ? table!.rows : await connector.count(from);
    if (total > COUNT_ROWS_MAX) {
      throw new CountStop(`The ${"table" in from ? "table" : "query"} gives ${total.toLocaleString("en-US")} rows; a count reads ${COUNT_ROWS_MAX.toLocaleString("en-US")} at most. `
        + (snapshot ? "Count another business date, or narrow the query's WHERE." : "Narrow the source's query with a WHERE, or count a snapshot source's single date."));
    }
    await set({ rowsTotal: total });
    // 3. every row through the lookups and the mapping, as a pull reads them
    for await (const page of connector.scan(from, spec.fields.map((f) => f.name), SCAN_CHUNK)) {
      // pg-boss aborts the signal past COUNT_MAX_HOURS, or once the job is no longer this worker's (it stopped, or lost it)
      if (signal?.aborted) {
        throw new CountStop(Date.now() - started >= COUNT_MAX_HOURS * 3_600_000 ? `The count took longer than ${COUNT_MAX_HOURS} hours, so it stopped. Count one business date, or make the lookups faster.` : STOPPED);
      }
      if (t.read + page.length > COUNT_ROWS_MAX) throw new CountStop(`The query gave more than ${COUNT_ROWS_MAX.toLocaleString("en-US")} rows while it was read. Count again, or narrow its WHERE.`);
      await tallyRows(t, page, spec, { calendar: makeCalendar(got.cal), arrivedDate: snapshot ? date! : undefined, businessDate: snapshot ? null : date, lookups: runner });
      await set({ rowsDone: t.read, rowsTotal: Math.max(total, t.read) });
    }
    const funnel: SourceFunnelDto = {
      table, tableNote, query: "table" in from ? null : t.read, dated: !snapshot && date ? { date, rows: t.dated } : null,
      deleted: t.deleted, leftBefore: t.leftBefore, lookups: (spec.lookups ?? []).map((l) => ({ name: l.name, skipped: t.skipped[l.name] ?? 0 })),
      leftAfter: t.leftAfter, quarantined: t.quarantined, kept: t.kept,
    };
    await set({ status: "done", funnel, rowsDone: t.read, rowsTotal: Math.max(total, t.read), finishedAt: new Date() });
    log.info({ spaceId, sourceId: c.sourceId, countId: c.id, rows: t.read, ms: Date.now() - started }, "source count done");
  } catch (e) {
    const said = e instanceof ConnectorError ? withServerText(e) : e instanceof CountStop ? e.message : UNEXPECTED;
    if (!(e instanceof ConnectorError) && !(e instanceof CountStop)) log.error({ err: errorDetail(e), spaceId, countId: c.id }, "source count failed");
    else log.info({ spaceId, sourceId: c.sourceId, countId: c.id, kind: e instanceof ConnectorError ? e.kind : "stop", rows: t.read, ms: Date.now() - started }, "source count stopped");
    await set({ status: "failed", error: said, rowsDone: t.read, finishedAt: new Date() });
  } finally {
    await connector?.close();
    await runner?.close();
  }
}

export const sourcesHandlers = (on: Tx): Partial<Record<QueueName, JobHandler>> => ({
  [QUEUES.sourcesCount]: async ({ data, signal }) => {
    const d = data as { spaceId: string; countId: string };
    await runCount(on, d.spaceId, d.countId, signal);
  },
});

const PURGE_BATCH = 10_000;
/** The janitor's part: counts started more than COUNT_KEEP_HOURS ago, in every space, a batch per run. */
export async function purgeCounts(on: Tx): Promise<{ source_counts: number }> {
  const ids = (await on.select({ id: spaces.id }).from(spaces)).map((s) => s.id);
  if (!ids.length) return { source_counts: 0 };
  const before = sql`now() - make_interval(hours => ${COUNT_KEEP_HOURS})`;
  const gone = await withSpace({ spaceIds: ids, userId: null }, (tx) => tx.delete(sourceCounts).where(inArray(sourceCounts.id,
    tx.select({ id: sourceCounts.id }).from(sourceCounts).where(lt(sourceCounts.createdAt, before)).orderBy(sourceCounts.createdAt).limit(PURGE_BATCH))).returning({ one: sql`1` }), on);
  return { source_counts: gone.length };
}
