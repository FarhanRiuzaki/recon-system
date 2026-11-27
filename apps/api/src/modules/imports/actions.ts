// A feed's scheduler and its manual actions (spec §5, §8.2): turn the scheduler on or off, Run now (a range, a dry run,
// a forced reread), Rerun and Retry a date, Release a stuck run or a lock left. Each writes its activity entry; history
// changes go to the staging database, the rest to ours.
import { and, eq, sql } from "drizzle-orm";
import type { ImportActionDto, ImportDateBody, ImportFeedDto, ImportFeedSpec, ImportReleaseBody, ImportRunBody, ImportRunStartedDto } from "@starterkit/shared/contracts/imports";
import { HEARTBEAT_STALE_SECONDS } from "@starterkit/shared/imports";
import { shiftDate } from "@starterkit/ui/lib/format";
import { db, type Tx } from "../../kernel/db";
import { ApiError, notFound } from "../../kernel/errors";
import { enqueue, QUEUES, scheduleEvery, scheduleKeys, unschedule } from "../../kernel/jobs";
import { recordActivity } from "../audit";
import type { Ctx } from "../auth";
import { hasHostConnection } from "./connections";
import type { RunJob } from "./engine";
import { blockers, NO_SCHEDULE } from "./rules";
import { importFeeds, importRuns } from "./schema";
import { feedById } from "./service";
import { releaseFailed, releaseLock, setRerun } from "./staging/history";
import { staging } from "./staging/pool";

type Row = typeof importFeeds.$inferSelect;
const target = (r: Row) => ({ type: "import_feed", id: r.id, label: r.name });
/** A cron's pg-boss schedule key: one schedule per cron of a feed, by its place in the list. */
const key = (feedId: string, i: number) => `${feedId}/${i}`;

/**
 * Brings pg-boss's schedules of a feed in line with its crons (Asia/Jakarta): each cron scheduled when `on`, every
 * other schedule of the feed gone (also the HH:MM-keyed ones of before crons). A job carries no time: the run takes
 * the latest occurrence of the feed's crons as the slot it stands for (engine.ts slotOf).
 */
export async function syncSchedule(feedId: string, crons: readonly string[], on: boolean): Promise<void> {
  const want = new Set((on ? crons : []).map((_, i) => key(feedId, i)));
  for (const k of await scheduleKeys(QUEUES.importsRun)) if (k.startsWith(`${feedId}/`) && !want.has(k)) await unschedule(QUEUES.importsRun, k);
  if (on) for (const [i, cron] of crons.entries()) await scheduleEvery(QUEUES.importsRun, key(feedId, i), cron, { feedId, scheduled: true } satisfies RunJob);
}

/** Every feed's schedules in line with its crons and switch, and no schedule left of a deleted feed (the worker, at start). */
export async function syncAllSchedules(on: Tx): Promise<void> {
  const feeds = await on.select({ id: importFeeds.id, spec: importFeeds.spec, schedulerOn: importFeeds.schedulerOn }).from(importFeeds);
  const ids = new Set(feeds.map((f) => f.id));
  for (const k of await scheduleKeys(QUEUES.importsRun)) if (!ids.has(k.split("/")[0]!)) await unschedule(QUEUES.importsRun, k);
  for (const f of feeds) await syncSchedule(f.id, (f.spec as ImportFeedSpec).schedule?.crons ?? [], f.schedulerOn);
}

async function lockFeed(tx: Tx, id: string): Promise<Row> {
  const [r] = await tx.select().from(importFeeds).where(eq(importFeeds.id, id)).for("update");
  if (!r) throw notFound("import feed");
  return r;
}

/** POST /v1/imports/feeds/:id/scheduler: on needs a complete feed (its blockers listed in the 409); off unschedules. */
export async function setScheduler(ctx: Ctx, id: string, on: boolean): Promise<ImportFeedDto> {
  const crons = await db.transaction(async (tx) => {
    const r = await lockFeed(tx, id);
    const spec = r.spec as ImportFeedSpec;
    if (r.schedulerOn === on) return null;
    if (on) {
      const missing = blockers(spec, r.tableState as ImportFeedDto["tableState"], await hasHostConnection(tx));
      if (missing.length) throw new ApiError("invalid_state", `The scheduler can't go on yet: ${missing.join(" ")}`);
    }
    await tx.update(importFeeds).set({ schedulerOn: on, schedulerChangedAt: sql`now()`, updatedAt: sql`now()`, updatedBy: ctx.user.id }).where(eq(importFeeds.id, id));
    await recordActivity(tx, ctx, { action: "import.feed_schedule", target: target(r), before: { on: r.schedulerOn }, after: { on } });
    return spec.schedule?.crons ?? [];
  });
  if (crons) await syncSchedule(id, crons, on);
  return (await feedById(id))!;
}

/** A feed ready to load by hand: everything but the run times. */
async function readyToRun(tx: Tx, r: Row): Promise<void> {
  const missing = blockers(r.spec as ImportFeedSpec, r.tableState as ImportFeedDto["tableState"], await hasHostConnection(tx)).filter((m) => m !== NO_SCHEDULE);
  if (missing.length) throw new ApiError("invalid_state", `The feed can't load yet: ${missing.join(" ")}`);
}

/** POST /v1/imports/feeds/:id/run: queues one run of the dates from–to (a dry run, or `force` to reread imported ones). */
export async function runNow(ctx: Ctx, id: string, b: ImportRunBody): Promise<ImportRunStartedDto> {
  const dates: string[] = [];
  for (let d = b.from; d <= b.to; d = shiftDate(d, 1)) dates.push(d);
  return db.transaction(async (tx) => {
    const r = await lockFeed(tx, id);
    await readyToRun(tx, r);
    const jobId = await enqueue(QUEUES.importsRun, { feedId: id, dates, dryRun: b.dryRun, force: b.force, userId: ctx.user.id } satisfies RunJob, { key: id, tx });
    if (!jobId) throw new ApiError("invalid_state", "A run of this feed is already waiting. Try again once it has started.");
    await recordActivity(tx, ctx, { action: "import.run", target: target(r), after: { jobId, dates, dryRun: b.dryRun, force: b.force } });
    return { jobId, dates };
  });
}

/** POST …/rerun: the date's IMPORTED or FAILED batch becomes RERUN; the next run reads it again and replaces its rows. */
export async function rerunDate(ctx: Ctx, id: string, b: ImportDateBody): Promise<ImportActionDto> {
  return db.transaction(async (tx) => {
    const r = await lockFeed(tx, id);
    const spec = r.spec as ImportFeedSpec;
    const ids = await setRerun(staging(), spec.historySource, `${spec.batchPrefix}:${b.date}`);
    if (!ids.length) throw new ApiError("invalid_state", `${b.date} has no imported or failed batch to rerun.`);
    await recordActivity(tx, ctx, { action: "import.rerun", target: target(r), after: { date: b.date, historyIds: ids } });
    return { done: true, message: `${b.date} is set to rerun: the next run reads it again and replaces its rows.` };
  });
}

/** POST …/retry: the date's FAILED batches are released, so the next run processes it again. */
export async function retryDate(ctx: Ctx, id: string, b: ImportDateBody): Promise<ImportActionDto> {
  return db.transaction(async (tx) => {
    const r = await lockFeed(tx, id);
    const spec = r.spec as ImportFeedSpec;
    const ids = await releaseFailed(staging(), spec.historySource, `${spec.batchPrefix}:${b.date}`);
    if (!ids.length) throw new ApiError("invalid_state", `${b.date} has no failed batch to retry.`);
    await recordActivity(tx, ctx, { action: "import.retry", target: target(r), after: { date: b.date, historyIds: ids } });
    return { done: true, message: `${b.date} is released: the next run processes it again.` };
  });
}

/**
 * POST …/release: a stuck run (running, no heartbeat for HEARTBEAT_STALE_SECONDS or longer than the feed allows) is
 * closed as crashed; a lock left (PROCESSING over LOCK_STALE_MINUTES, import-host's too) is released. A live one is 409.
 */
export async function release(ctx: Ctx, id: string, b: ImportReleaseBody): Promise<ImportActionDto> {
  return db.transaction(async (tx) => {
    const r = await lockFeed(tx, id);
    const spec = r.spec as ImportFeedSpec;
    if ("runId" in b) {
      const max = spec.schedule?.maxMinutes ?? 30;
      const [done] = await tx.update(importRuns).set({ status: "crashed", finishedAt: sql`now()`, message: `Released by ${ctx.user.name}: it stopped answering.` })
        .where(and(eq(importRuns.id, b.runId), eq(importRuns.feedId, id), eq(importRuns.status, "running"),
          sql`(${importRuns.heartbeatAt} < now() - make_interval(secs => ${HEARTBEAT_STALE_SECONDS}) or ${importRuns.startedAt} < now() - make_interval(mins => ${max}))`))
        .returning({ id: importRuns.id });
      if (!done) throw new ApiError("invalid_state", "That run is still answering, or isn't running.");
      await recordActivity(tx, ctx, { action: "import.release", target: target(r), after: { runId: b.runId } });
      return { done: true, message: "The stuck run is closed. The next run takes its dates." };
    }
    const ids = await releaseLock(staging(), spec.historySource, `${spec.batchPrefix}:${b.date}`, ctx.user.name);
    if (!ids.length) throw new ApiError("invalid_state", `${b.date} has no batch held for over 60 minutes.`);
    await recordActivity(tx, ctx, { action: "import.release", target: target(r), after: { date: b.date, historyIds: ids } });
    return { done: true, message: `${b.date} is released. The next run loads it.` };
  });
}
