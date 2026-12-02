// Monitoring (spec §8, redesigned by DEC-067): per feed and MIS date what arrived, what is late or failed (from
// import_file_history in staging, whoever wrote it: this engine or import-host), and each scheduler's health (from
// import_runs, the history's PROCESSING rows and the latest checks). `snapshot` reads it all once for every feed (feeds
// are few, every read is bounded by them and by the window of MIS dates); the Monitoring endpoints (monitoring.ts) build
// on it, so a state reads the same everywhere.
import type { ImportZipReadMemberDto } from "@starterkit/shared/contracts/import-zip";
import { and, desc, eq, gte, inArray, lte, ne, or, sql } from "drizzle-orm";
import type { Page } from "@starterkit/shared/contracts/common";
import type { ImportReportTotalsResult } from "@starterkit/shared/contracts/import-report";
import type {
  ImportCheckDto, ImportCheckListQuery, ImportDateDto, ImportFeedSpec, ImportHistoryDto, ImportHistoryListQuery, ImportRunDto, ImportRunListQuery,
  ImportSchedulerDto,
} from "@starterkit/shared/contracts/imports";
import { FILE_CHANGED, type HistoryStatus, MONITOR_DAYS, PUNCTUALITY_DAYS } from "@starterkit/shared/imports";
import { appDate, shiftDate } from "@starterkit/ui/lib/format";
import { db } from "../../kernel/db";
import { notFound } from "../../kernel/errors";
import { one, pageQuery, sortSql } from "../../kernel/pagination";
import { users } from "../users";
import { arrivalOf, type Cell, type CheckSeen, type DateSpan, dateState, dueOf, type HistoryVersion, latestDateOf, type RunEnded, schedulerState } from "./rules";
import { importChecks, importFeeds, importHeartbeat, importRuns } from "./schema";
import { history } from "./staging/history-table";
import { staging } from "./staging/pool";
import { BEAT_KEY } from "./worker";

/** Days from `from` to `to` (YYYY-MM-DD); 0 when the same day, negative when `to` is earlier. */
const dayCount = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** A worker whose minute is older than this is down (the beat is every minute). */
const BEAT_STALE_MS = 3 * 60_000;
/** Ended runs a scheduler's failure streak is read over (its `since`), besides the latest ended run of each feed. */
const RECENT_MS = 26 * 3_600_000;

type RunRow = typeof importRuns.$inferSelect & { byName: string | null };
export const runDto = (r: RunRow): ImportRunDto => ({
  id: r.id, feedId: r.feedId, trigger: r.trigger as ImportRunDto["trigger"], scheduledFor: r.scheduledFor?.toISOString() ?? null,
  startedAt: r.startedAt.toISOString(), heartbeatAt: r.heartbeatAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
  status: r.status as ImportRunDto["status"], dates: r.dates, message: r.message, by: r.userId ? { id: r.userId, name: r.byName ?? "Deleted user" } : null,
  refused: { staging: r.refusedStaging, dwh: r.refusedDwh, file: r.refusedFile }, jobId: r.jobId,
});
type CheckRow = typeof importChecks.$inferSelect & { byName: string | null };
const checkDto = (r: CheckRow): ImportCheckDto => ({
  id: r.id, date: r.fileDate, at: r.at.toISOString(), trigger: r.trigger as ImportCheckDto["trigger"], result: r.result as ImportCheckDto["result"],
  rows: r.rows, inserted: r.inserted, replaced: r.replaced, updated: r.updated, deleted: r.deleted, unchanged: r.unchanged, historyId: r.historyId, message: r.message,
  by: r.userId ? { id: r.userId, name: r.byName ?? "Deleted user" } : null,
  file: r.fileName !== null && r.fileHash !== null ? { name: r.fileName, size: r.fileSize ?? 0, hash: r.fileHash } : null,
  totals: (r.totals as ImportReportTotalsResult | null) ?? null,
  reportDate: r.reportDate ?? null,
  members: (r.members as { list: ImportZipReadMemberDto[] } | null)?.list ?? null,
  membersTotal: (r.members as { total: number } | null)?.total ?? null,
  dates: (r.dates as DateSpan[] | null) ?? null,
});
type HistoryRow = ReturnType<typeof history>["$inferSelect"];
const historyDto = (r: HistoryRow): ImportHistoryDto => ({
  id: r.id, fileName: r.fileName, fileDate: r.fileDate, status: r.status as HistoryStatus, fileSize: r.fileSize, fileHash: r.fileHash.trim(),
  totalRows: r.totalRows, insertedRows: r.insertedRows, duplicateInFile: r.duplicateInFile, alreadyInDb: r.alreadyInDb, replacedRows: r.replacedRows,
  previousId: r.previousId, errorMessage: r.errorMessage, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
});
export const version = (r: Pick<HistoryRow, "status" | "totalRows" | "errorMessage" | "createdAt" | "finishedAt" | "updatedAt">): HistoryVersion => ({
  status: r.status as HistoryStatus, totalRows: r.totalRows, errorMessage: r.errorMessage, createdAt: r.createdAt, finishedAt: r.finishedAt, updatedAt: r.updatedAt,
});
export const seen = (c: { at: Date; result: string; message: string | null } | undefined): CheckSeen | null =>
  c ? { at: c.at, result: c.result as CheckSeen["result"], message: c.message } : null;

const runsWithNames = () => db.select({ run: importRuns, byName: users.name }).from(importRuns).leftJoin(users, eq(users.id, importRuns.userId));
const checksWithNames = () => db.select({ check: importChecks, byName: users.name }).from(importChecks).leftJoin(users, eq(users.id, importChecks.userId));

/** Whether the worker's minute is fresh. */
async function workerAlive(now: Date): Promise<boolean> {
  const [b] = await db.select({ at: importHeartbeat.at }).from(importHeartbeat).where(eq(importHeartbeat.key, BEAT_KEY));
  return !!b && now.getTime() - b.at.getTime() < BEAT_STALE_MS;
}

/** One MIS date of a feed: its state, its due time and when it first arrived. */
/** `changedAt`: a file feed's latest check of the date says its file changed on the server after it was loaded (FILE_CHANGED), and when. */
export type DateSnap = Cell & { date: string; due: Date; arrival: Date | null; changedAt: Date | null };
/** One feed as Monitoring sees it. */
export type FeedSnap = {
  id: string; name: string; spec: ImportFeedSpec; schedulerOn: boolean;
  /** Its latest date (latestDateOf): yesterday, or today for a file feed due on its own File date. No date after it is judged. */
  latest: string;
  /** Its staging table, lower case (what sources are matched on); null before one is defined. */
  table: string | null;
  /** Every date of the window from the feed's start date to its latest date, oldest first. */
  dates: DateSnap[];
  scheduler: ImportSchedulerDto;
};
/** `to` = the newest date of the window; `window` = its dates, oldest first. */
export type Snapshot = { now: Date; to: string; window: string[]; workerAlive: boolean; feeds: FeedSnap[] };

/**
 * Every feed (or `only`) over the window of MIS dates: each date's state, due time and arrival, and the scheduler's state;
 * 409 when staging isn't set up (the pages say so). By default the window holds the `days` dates ending at each feed's
 * own latest date (latestDateOf: D-1, or today for a feed due on its File date), so it ends at the newest of them and
 * starts `days - 1` dates before the oldest; with `to`, it is the `days` dates ending at `to`. A feed's dates stop at its
 * latest date either way.
 */
export async function snapshot(now: Date, o: { to?: string; days?: number; only?: string } = {}): Promise<Snapshot> {
  const feeds = await db.select().from(importFeeds).where(o.only ? eq(importFeeds.id, o.only) : undefined).orderBy(sql`lower(${importFeeds.name})`, importFeeds.id);
  const latests = new Map(feeds.map((f) => [f.id, latestDateOf(f.spec as ImportFeedSpec, now)]));
  const yesterday = shiftDate(appDate(now.getTime()), -1);
  const ends = latests.size ? [...latests.values()].sort() : [yesterday];
  const to = o.to ?? ends.at(-1)!;
  const days = o.days ?? Math.max(MONITOR_DAYS, PUNCTUALITY_DAYS);
  const from = shiftDate(o.to ? to : ends[0]!, -(days - 1));
  const window = Array.from({ length: dayCount(from, to) + 1 }, (_, i) => shiftDate(from, i));
  const st = staging(); // 409 when staging isn't set up
  const h = history();
  const specs = new Map(feeds.map((f) => [f.id, f.spec as ImportFeedSpec]));
  const sources = [...new Set([...specs.values()].map((s) => s.historySource))];
  const ids = feeds.map((f) => f.id);
  const recentFrom = new Date(now.getTime() - RECENT_MS);
  const [versions, locks, checks, latest, recent, lastRuns, lastEnded, alive] = await Promise.all([
    sources.length ? st.select().from(h).where(and(inArray(h.source, sources), gte(h.fileDate, window[0]!), lte(h.fileDate, to))) : [],
    sources.length ? st.select({ source: h.source, fileDate: h.fileDate, updatedAt: h.updatedAt }).from(h).where(and(inArray(h.source, sources), eq(h.status, "PROCESSING"))) : [],
    // the latest check of each feed and date of the window (a date's not-ready look)
    ids.length ? db.selectDistinctOn([importChecks.feedId, importChecks.fileDate]).from(importChecks)
      .where(and(inArray(importChecks.feedId, ids), gte(importChecks.fileDate, window[0]!), lte(importChecks.fileDate, to)))
      .orderBy(importChecks.feedId, importChecks.fileDate, desc(importChecks.at)) : [],
    ids.length ? db.selectDistinctOn([importChecks.feedId]).from(importChecks).where(inArray(importChecks.feedId, ids)).orderBy(importChecks.feedId, desc(importChecks.at)) : [],
    ids.length ? db.select().from(importRuns).where(and(inArray(importRuns.feedId, ids), or(gte(importRuns.startedAt, recentFrom), eq(importRuns.status, "running")))) : [],
    ids.length ? db.selectDistinctOn([importRuns.feedId], { run: importRuns, byName: users.name }).from(importRuns).leftJoin(users, eq(users.id, importRuns.userId))
      .where(inArray(importRuns.feedId, ids)).orderBy(importRuns.feedId, desc(importRuns.startedAt)) : [],
    ids.length ? db.selectDistinctOn([importRuns.feedId]).from(importRuns).where(and(inArray(importRuns.feedId, ids), ne(importRuns.status, "running")))
      .orderBy(importRuns.feedId, desc(importRuns.startedAt)) : [],
    workerAlive(now),
  ]);
  // the runs that ended, newest first per feed (the recent ones and each feed's latest), with their latest failed check
  const endedRows = [...new Map([...recent.filter((r) => r.status !== "running"), ...lastEnded].map((r) => [r.id, r])).values()]
    .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime() || (a.id < b.id ? 1 : -1));
  const failedIds = endedRows.filter((r) => r.status === "failed").map((r) => r.id);
  const failedChecks = failedIds.length
    ? await db.selectDistinctOn([importChecks.runId], { runId: importChecks.runId, message: importChecks.message, historyId: importChecks.historyId }).from(importChecks)
      .where(and(inArray(importChecks.runId, failedIds), eq(importChecks.result, "failed"))).orderBy(importChecks.runId, desc(importChecks.at))
    : [];
  const ended = (feedId: string): RunEnded[] => endedRows.filter((r) => r.feedId === feedId).map((r) => {
    const c = failedChecks.find((x) => x.runId === r.id);
    return {
      status: r.status as RunEnded["status"], message: r.message, startedAt: r.startedAt, finishedAt: r.finishedAt,
      failedCheck: c ? { message: c.message, historyId: c.historyId } : null,
    };
  });
  const out = feeds.map((f): FeedSnap => {
    const spec = specs.get(f.id)!;
    const newest = latests.get(f.id)!;
    const dates = window.filter((d) => d >= spec.startDate && d <= newest).map((d): DateSnap => {
      const vs = versions.filter((v) => v.source === spec.historySource && v.fileDate === d).map(version);
      const due = dueOf(d, spec.due);
      const last = checks.find((c) => c.feedId === f.id && c.fileDate === d);
      const c = dateState({ versions: vs, lastCheck: seen(last), due, now });
      return { ...c, date: d, due, arrival: arrivalOf(vs), changedAt: last?.result === "skipped" && last.message?.startsWith(FILE_CHANGED) ? last.at : null };
    });
    const s = schedulerState({
      on: f.schedulerOn, changedAt: f.schedulerChangedAt, crons: spec.schedule?.crons ?? [], maxMinutes: spec.schedule?.maxMinutes ?? 30,
      runs: recent.filter((r) => r.feedId === f.id).map((r) => ({ id: r.id, status: r.status as ImportRunDto["status"], scheduledFor: r.scheduledFor, startedAt: r.startedAt, heartbeatAt: r.heartbeatAt })),
      locks: locks.filter((l) => l.source === spec.historySource), lastCheck: seen(latest.find((c) => c.feedId === f.id)), now, ended: ended(f.id),
    });
    const last = lastRuns.find((r) => r.run.feedId === f.id);
    return {
      id: f.id, name: f.name, spec, schedulerOn: f.schedulerOn, latest: newest, table: spec.table?.name.toLowerCase() ?? null, dates,
      scheduler: {
        state: s.state, lockDate: s.lockDate ?? null, message: s.message, nextRun: s.nextRun?.toISOString() ?? null,
        lastRun: last ? runDto({ ...last.run, byName: last.byName }) : null, since: s.since?.toISOString() ?? null, runId: s.runId ?? null,
      },
    };
  });
  return { now, to, window, workerAlive: alive, feeds: out };
}

async function feedSpec(id: string): Promise<{ spec: ImportFeedSpec }> {
  const [f] = await db.select({ spec: importFeeds.spec }).from(importFeeds).where(eq(importFeeds.id, id));
  if (!f) throw notFound("import feed");
  return { spec: f.spec as ImportFeedSpec };
}

/** GET /v1/imports/feeds/:id/dates/:date: one cell opened: its state, every check (newest first), every history version. */
export async function feedDate(id: string, date: string, now = new Date()): Promise<ImportDateDto> {
  const { spec } = await feedSpec(id);
  const h = history();
  const [versions, checks] = await Promise.all([
    staging().select().from(h).where(and(eq(h.source, spec.historySource), eq(h.fileDate, date))).orderBy(desc(h.createdAt), desc(h.id)),
    checksWithNames().where(and(eq(importChecks.feedId, id), eq(importChecks.fileDate, date))).orderBy(desc(importChecks.at)),
  ]);
  const c = dateState({ versions: versions.map(version), lastCheck: seen(checks[0]?.check), due: dueOf(date, spec.due), now });
  return { date, state: c.state, checks: checks.map((r) => checkDto({ ...r.check, byName: r.byName })), versions: versions.map(historyDto) };
}

/** GET /v1/imports/feeds/:id/history: the feed's import_file_history rows (staging), newest first by default. */
export async function historyPage(id: string, q: ImportHistoryListQuery): Promise<Page<ImportHistoryDto>> {
  const { spec } = await feedSpec(id);
  const h = history();
  const st = staging();
  const where = and(eq(h.source, spec.historySource), q.date ? eq(h.fileDate, q.date) : undefined, q.status ? eq(h.status, q.status) : undefined);
  return pageQuery({
    rows: st.select().from(h).where(where).$dynamic(),
    count: st.select(one).from(h).where(where).$dynamic(),
    orderBy: sortSql(q.sort, { createdAt: h.createdAt, fileDate: h.fileDate }, "-createdAt", h.id),
    query: q,
    map: historyDto,
    on: st,
  });
}

/** GET /v1/imports/feeds/:id/runs: the feed's runs, newest first by default. */
export async function runPage(id: string, q: ImportRunListQuery): Promise<Page<ImportRunDto>> {
  await feedSpec(id);
  const where = and(eq(importRuns.feedId, id), q.status ? eq(importRuns.status, q.status) : undefined);
  return pageQuery({
    rows: runsWithNames().where(where).$dynamic(),
    count: db.select(one).from(importRuns).where(where).$dynamic(),
    orderBy: sortSql(q.sort, { startedAt: importRuns.startedAt }, "-startedAt", importRuns.id),
    query: q,
    map: (r) => runDto({ ...r.run, byName: r.byName }),
  });
}

/** GET /v1/imports/feeds/:id/checks: the feed's checks, newest first by default; `date` narrows to one MIS date. */
export async function checkPage(id: string, q: ImportCheckListQuery): Promise<Page<ImportCheckDto>> {
  await feedSpec(id);
  const where = and(eq(importChecks.feedId, id), q.date ? eq(importChecks.fileDate, q.date) : undefined);
  return pageQuery({
    rows: checksWithNames().where(where).$dynamic(),
    count: db.select(one).from(importChecks).where(where).$dynamic(),
    orderBy: sortSql(q.sort, { at: importChecks.at }, "-at", importChecks.id),
    query: q,
    map: (r) => checkDto({ ...r.check, byName: r.byName }),
  });
}
