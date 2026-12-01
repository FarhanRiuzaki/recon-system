// A feed's scheduler and its manual actions (spec §5, §8.2, DEC-067): turn the scheduler on or off, run chosen dates now
// (each loaded, retried or revised as its state asks, or a dry run; a date a recon signed off refused) and its plan
// beforehand, Rerun and Retry a date,
// Release a stuck run or a lock left. Each writes its activity entry; history
// changes go to the staging database, the rest to ours.
import { batchDateTerm } from "@starterkit/shared/import-files";
import { and, eq, sql } from "drizzle-orm";
import type { ImportActionDto, ImportDateBody, ImportFeedDto, ImportFeedSpec, ImportReleaseBody, ImportRunBody, ImportRunPlanDto, ImportRunPlanQuery, ImportRunStartedDto } from "@starterkit/shared/contracts/imports";
import { canonicalJson, HEARTBEAT_STALE_SECONDS, type RunPlan, SIGNED_OFF_REASON } from "@starterkit/shared/imports";
import { db, type Tx } from "../../kernel/db";
import { ApiError, notFound } from "../../kernel/errors";
import { enqueue, QUEUES, scheduleEvery, scheduleKeys, unschedule } from "../../kernel/jobs";
import { recordActivity } from "../audit";
import type { Ctx } from "../auth";
import { connected, reach } from "./service";
import { PREPARE_FIRST, type RunJob } from "./engine";
import { blockers, NO_SCHEDULE } from "./rules";
import { importFeeds, importRuns } from "./schema";
import { feedById } from "./service";
import { prefixOf } from "./rules";
import { signedOffNow } from "./signed-off";
import { batchKeyOf, releaseFailed, releaseLock, runPlans, setRerun, yesterday } from "./staging/history";
import { staging } from "./staging/pool";
import { revisionsReady, tableExists } from "./staging/table";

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
      const missing = blockers(spec, r.tableState as ImportFeedDto["tableState"], connected(r, await reach(tx)));
      if (missing.length) throw new ApiError("invalid_state", `The scheduler can't go on yet: ${missing.join(" ")}`);
    }
    await tx.update(importFeeds).set({ schedulerOn: on, schedulerChangedAt: sql`now()`, updatedAt: sql`now()`, updatedBy: ctx.user.id }).where(eq(importFeeds.id, id));
    await recordActivity(tx, ctx, { action: "import.feed_schedule", target: target(r), before: { on: r.schedulerOn }, after: { on } });
    return spec.schedule?.crons ?? [];
  });
  if (crons) await syncSchedule(id, crons, on);
  return (await feedById(id))!;
}

/** Why a feed can't load by hand yet (everything but the run times: query or file, table, codes, its connection), or null. */
export async function runBlocked(on: Tx, r: Pick<Row, "id" | "kind" | "spec" | "tableState">): Promise<string | null> {
  const missing = blockers(r.spec as ImportFeedSpec, r.tableState as ImportFeedDto["tableState"], connected(r, await reach(on))).filter((m) => m !== NO_SCHEDULE);
  return missing.length ? `The feed can't load yet: ${missing.join(" ")}` : null;
}

type Planned = { plan: ImportRunStartedDto["plan"]; prepare: string | null };

/**
 * The dates of a run, oldest first, each with what the run does with it (runPlans, from staging's history): a date a
 * recon reading the feed's table signed off is `signed_off` (judged on the rows its versions hold now; the engine checks
 * again on the rows it reads). `prepare` = why a date already loaded can't be revised yet (the table has no deleted_at),
 * or null. A date twice, before the feed's first MIS date or after yesterday (WIB) is 400. `on` = ours.
 */
async function planDates(on: Tx, spec: ImportFeedSpec, asked: readonly string[], now: Date): Promise<Planned> {
  const dates = [...asked].sort();
  const term = batchDateTerm(spec.kind);
  if (new Set(dates).size !== dates.length) throw new ApiError("bad_request", `Each ${term.lower} once.`);
  const last = yesterday(now.getTime());
  const outside = dates.filter((d) => d < spec.startDate || d > last);
  if (outside.length) throw new ApiError("bad_request", `Run ${term.plural} from ${spec.startDate} (the feed's first) to ${last} (yesterday): ${outside.join(", ")} ${outside.length === 1 ? "is" : "are"} outside.`);
  const st = staging();
  const plans = await runPlans(st, spec.historySource, prefixOf(spec), dates);
  const signed = await signedOffNow(on, st, spec, new Map(dates.map((d) => [d, plans.get(d)!.ids])));
  const loaded = dates.filter((d) => plans.get(d)!.loaded);
  const unprepared = loaded.length > 0 && !!spec.table && await tableExists(st, spec.table.name) && !(await revisionsReady(st, spec.table.name));
  return {
    plan: dates.map((date) => ({ date, plan: signed.has(date) ? "signed_off" : plans.get(date)!.plan })),
    prepare: unprepared ? `${loaded.length === 1 ? `${loaded[0]} is` : `${loaded.length} of the dates are`} already loaded. ${PREPARE_FIRST}` : null,
  };
}

/** Why a run of `plan` can't start: dates a recon signed off (named), or a revision on a table not prepared; else null. */
function planRefusal(p: Planned): string | null {
  const signed = p.plan.filter((x) => x.plan === "signed_off").map((x) => x.date);
  if (signed.length) return `${signed.join(", ")}: ${SIGNED_OFF_REASON} Leave ${signed.length === 1 ? "it" : "them"} out of the run.`;
  return p.prepare;
}

/**
 * GET /v1/imports/feeds/:id/run-plan?dates=…: what a run of these dates would do now (the Run dialog shows exactly it,
 * dates a recon signed off included) and why the feed can't run yet, if so (its setup, or a revision on a table not
 * prepared for revisions). Reads only.
 */
export async function runPlan(id: string, q: ImportRunPlanQuery, now = new Date()): Promise<ImportRunPlanDto> {
  const [r] = await db.select().from(importFeeds).where(eq(importFeeds.id, id));
  if (!r) throw notFound("import feed");
  const p = await planDates(db, r.spec as ImportFeedSpec, q.dates.split(","), now);
  return { dates: p.plan.map((x) => x.date), plan: p.plan, blocked: (await runBlocked(db, r)) ?? p.prepare };
}

/**
 * POST /v1/imports/feeds/:id/run: queues one run, now, of exactly the dates asked (oldest first), whatever their state
 * (ImportRunBody): each date's plan read from history (planDates) and the job told to read every date (`force`): the
 * engine loads a missing date, reads past a FAILED batch (its successful load supersedes it) and revises an imported
 * one; nothing is changed in staging here, so a request that fails leaves no trace there. 400 for a date outside the
 * feed's dates, 409 while the feed can't load, for a date a recon signed off (named), for a revision on a table not
 * prepared, or while a run of it is already waiting. One import.run entry names each date's plan; what the run did is
 * its run row and its checks.
 */
export async function runNow(ctx: Ctx, id: string, b: ImportRunBody, now = new Date()): Promise<ImportRunStartedDto> {
  // the plan reads staging and the recons' sign-offs first, outside our transaction (it never waits on them); the run
  // itself checks each date again on the rows it reads
  const [before] = await db.select().from(importFeeds).where(eq(importFeeds.id, id));
  if (!before) throw notFound("import feed");
  const p = await planDates(db, before.spec as ImportFeedSpec, b.dates, now);
  return db.transaction(async (tx) => {
    const r = await lockFeed(tx, id);
    if (canonicalJson(r.spec) !== canonicalJson(before.spec)) throw new ApiError("invalid_state", "The feed changed while the run was planned. Open the dates again and start the run.");
    const plan = p.plan;
    const blocked = (await runBlocked(tx, r)) ?? planRefusal(p);
    if (blocked) throw new ApiError("invalid_state", blocked);
    const dates = plan.map((p) => p.date);
    const jobId = await enqueue(QUEUES.importsRun, { feedId: id, dates, dryRun: b.dryRun, force: true, userId: ctx.user.id } satisfies RunJob, { key: id, tx });
    if (!jobId) throw new ApiError("invalid_state", "A run of this feed is already waiting. Try again once it has started.");
    const of = (p: RunPlan) => plan.filter((x) => x.plan === p).map((x) => x.date);
    await recordActivity(tx, ctx, { action: "import.run", target: target(r), after: { jobId, dates, dryRun: b.dryRun, load: of("load"), retry: of("retry"), revise: of("revise"), held: of("held") } });
    return { jobId, dates, dryRun: b.dryRun, plan };
  });
}

/** POST …/rerun: the date's IMPORTED or FAILED batch becomes RERUN; the next run reads it again and revises its rows. */
export async function rerunDate(ctx: Ctx, id: string, b: ImportDateBody): Promise<ImportActionDto> {
  return db.transaction(async (tx) => {
    const r = await lockFeed(tx, id);
    const spec = r.spec as ImportFeedSpec;
    const ids = await setRerun(staging(), spec.historySource, batchKeyOf(prefixOf(spec), b.date));
    if (!ids.length) throw new ApiError("invalid_state", `${b.date} has no imported or failed batch to rerun.`);
    await recordActivity(tx, ctx, { action: "import.rerun", target: target(r), after: { date: b.date, historyIds: ids } });
    return { done: true, message: `${b.date} is set to rerun: the next run reads it again and revises its rows.` };
  });
}

/** POST …/retry: the date's FAILED batches are released, so the next run processes it again. */
export async function retryDate(ctx: Ctx, id: string, b: ImportDateBody): Promise<ImportActionDto> {
  return db.transaction(async (tx) => {
    const r = await lockFeed(tx, id);
    const spec = r.spec as ImportFeedSpec;
    const ids = await releaseFailed(staging(), spec.historySource, batchKeyOf(prefixOf(spec), b.date));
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
    const ids = await releaseLock(staging(), spec.historySource, batchKeyOf(prefixOf(spec), b.date), ctx.user.name);
    if (!ids.length) throw new ApiError("invalid_state", `${b.date} has no batch held for over 60 minutes.`);
    await recordActivity(tx, ctx, { action: "import.release", target: target(r), after: { date: b.date, historyIds: ids } });
    return { done: true, message: `${b.date} is released. The next run loads it.` };
  });
}
