// The scheduler (pg-boss schedules per run time) and the manual actions: Run now, Rerun, Retry, Release.
import { beforeEach, describe, expect, it } from "bun:test";
import type { ImportActionDto, ImportFeedDto, ImportFeedSpec, ImportRunStartedDto } from "@starterkit/shared/contracts/imports";
import { HOST_BILLER_COLUMNS, HOST_BILLER_DEDUPE, HOST_BILLER_MAPPING } from "@starterkit/shared/imports";
import { asc, eq } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { KAI_QUERY, READY_QUERY } from "../../../../../test/helpers/dwh";
import { historyRow, resetStaging, STAGING_SCHEMA, stagingSql } from "../../../../../test/helpers/staging";
import { encryptSecret } from "../../../../kernel/crypto";
import { db } from "../../../../kernel/db";
import { boss, QUEUES, scheduleEvery } from "../../../../kernel/jobs";
import { activity } from "../../../audit";
import { syncAllSchedules } from "../../actions";
import { importConnections, importFeeds, importRuns } from "../../schema";
import { batchRows } from "../../staging/history";
import { staging } from "../../staging/pool";

const full = (crons = ["30 6,8 * * *"]): ImportFeedSpec => ({
  kind: "db_host", historySource: "KAI_TLHIST", batchPrefix: "HISTORY_TLHIST", startDate: "2026-10-31", due: { time: "06:30", graceMinutes: 30 },
  queries: [{ id: "q1", name: "Query 1", query: KAI_QUERY, mapping: HOST_BILLER_MAPPING.map((m) => ({ ...m })) }], readinessQuery: READY_QUERY,
  table: { name: "stg_kai_host", columns: HOST_BILLER_COLUMNS.map((c) => ({ ...c })), dedupe: HOST_BILLER_DEDUPE.map((d) => ({ ...d })) },
  codeRules: null, schedule: { crons, maxMinutes: 30 },
});

let sa: string;
let id: string;
beforeEach(async () => {
  await resetData();
  await resetStaging();
  await db.delete(importFeeds);
  await db.delete(importConnections);
  await db.delete(activity);
  sa = await signIn("superadmin");
  id = Bun.randomUUIDv7();
  await db.insert(importFeeds).values({ id, name: "KAI host", spec: full(), tableState: "adopted" });
  await db.insert(importConnections).values({ id: Bun.randomUUIDv7(), scope: "host", engine: "mssql", options: {}, secretEnc: encryptSecret("p") });
  const b = await boss();
  for (const t of ["0", "1", "0630"]) await b.unschedule(QUEUES.importsRun, `${id}/${t}`);
  await b.deleteAllJobs?.(QUEUES.importsRun).catch(() => {});
});

const post = (path: string, body?: unknown, token = sa) => call("POST", `/v1/imports/feeds/${id}${path}`, { token, body });
const code = async (r: Response) => ((await r.json()) as { error: { code: string; message: string } }).error;
const schedule = async (t: string) => (await boss()).getSchedule(QUEUES.importsRun, `${id}/${t}`);
const acts = async () => (await db.select({ action: activity.action, after: activity.after }).from(activity).orderBy(asc(activity.at), asc(activity.id))).map((a) => a.action);

describe("the scheduler", () => {
  it("on: one pg-boss schedule per cron (Asia/Jakarta); off: none; the change time is kept and logged", async () => {
    const r = await post("/scheduler", { on: true });
    expect(((await r.json()) as ImportFeedDto).schedulerOn).toBe(true);
    expect(await schedule("0")).toMatchObject({ cron: "30 6,8 * * *", timezone: "Asia/Jakarta", data: { feedId: id, scheduled: true } });
    const [f] = await db.select().from(importFeeds).where(eq(importFeeds.id, id));
    expect(f!.schedulerChangedAt).not.toBeNull();
    await post("/scheduler", { on: false });
    expect(await schedule("0")).toBeNull();
    expect(await acts()).toEqual(["import.feed_schedule", "import.feed_schedule"]);
  });

  it("can't go on while the feed is incomplete: the 409 names what is missing", async () => {
    await db.update(importFeeds).set({ tableState: "missing" }).where(eq(importFeeds.id, id));
    const r = await post("/scheduler", { on: true });
    expect([r.status, await code(r)]).toEqual([409, { code: "invalid_state", message: "The scheduler can't go on yet: Create or adopt the target table." }]);
    expect(await schedule("0")).toBeNull();
  });

  it("changing the crons while on moves the schedules", async () => {
    await post("/scheduler", { on: true });
    expect((await call("PATCH", `/v1/imports/feeds/${id}`, { token: sa, body: { spec: full(["0 7 * * *", "*/15 9-10 * * 1-5"]) } })).status).toBe(200);
    expect(await schedule("0")).toMatchObject({ cron: "0 7 * * *" });
    expect(await schedule("1")).toMatchObject({ cron: "*/15 9-10 * * 1-5" });
    expect((await call("PATCH", `/v1/imports/feeds/${id}`, { token: sa, body: { spec: full(["30 6 * * *"]) } })).status).toBe(200);
    expect([(await schedule("0"))?.cron, await schedule("1")]).toEqual(["30 6 * * *", null]);
  });

  it("a cron that runs too often or isn't one is 400", async () => {
    for (const c of ["* * * * *", "30 6", "61 6 * * *"]) expect((await call("PATCH", `/v1/imports/feeds/${id}`, { token: sa, body: { spec: full([c]) } })).status, c).toBe(400);
  });

  it("the worker's start brings every schedule in line: an HH:MM schedule of before crons goes, a deleted feed's too", async () => {
    await db.update(importFeeds).set({ schedulerOn: true }).where(eq(importFeeds.id, id));
    await scheduleEvery(QUEUES.importsRun, `${id}/0630`, "30 6 * * *", { feedId: id, time: "06:30" });
    const gone = Bun.randomUUIDv7();
    await scheduleEvery(QUEUES.importsRun, `${gone}/0`, "0 7 * * *", { feedId: gone, scheduled: true });
    await syncAllSchedules(db);
    expect([await schedule("0630"), (await schedule("0"))?.cron, await (await boss()).getSchedule(QUEUES.importsRun, `${gone}/0`)]).toEqual([null, "30 6,8 * * *", null]);
  });

  it("guard: import.manage", async () => {
    expect((await post("/scheduler", { on: true }, await signIn("viewer"))).status).toBe(403);
    expect((await post("/scheduler", { on: "yes" })).status).toBe(400);
  });
});

describe("manual actions", () => {
  it("a run of chosen dates queues one forced job of exactly those dates, oldest first, with each date's plan; a second while it waits is 409", async () => {
    await historyRow({ source: "KAI_TLHIST", date: "2026-11-02", status: "IMPORTED" });
    await historyRow({ source: "KAI_TLHIST", date: "2026-11-03", status: "FAILED" });
    await historyRow({ source: "KAI_TLHIST", date: "2026-11-05", status: "PROCESSING" });
    const r = await post("/run", { dates: ["2026-11-05", "2026-11-03", "2026-11-01", "2026-11-02"], dryRun: true });
    expect(r.status).toBe(202);
    const s = (await r.json()) as ImportRunStartedDto;
    expect(s).toMatchObject({ dates: ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-05"], dryRun: true });
    expect(s.plan).toEqual([{ date: "2026-11-01", plan: "load" }, { date: "2026-11-02", plan: "reread" }, { date: "2026-11-03", plan: "retry" }, { date: "2026-11-05", plan: "held" }]);
    const job = await (await boss()).getJobById(QUEUES.importsRun, s.jobId);
    expect(job?.data).toMatchObject({ feedId: id, dates: s.dates, dryRun: true, force: true });
    // nothing changes in staging when a run is asked for: the run itself reads past the failed batch
    expect((await batchRows(staging(), "KAI_TLHIST", "HISTORY_TLHIST:2026-11-03")).map((h) => h.status)).toEqual(["FAILED"]);
    expect((await post("/run", { dates: ["2026-11-04"] })).status).toBe(409);
    expect(await acts()).toEqual(["import.run"]);
  });

  it("a real run changes nothing in staging when asked for (a failed batch stays until the run loads the date); import.run names every date's plan", async () => {
    await historyRow({ source: "KAI_TLHIST", date: "2026-11-03", status: "FAILED" });
    const s = (await (await post("/run", { dates: ["2026-11-03", "2026-11-04"] })).json()) as ImportRunStartedDto;
    expect(s.plan).toEqual([{ date: "2026-11-03", plan: "retry" }, { date: "2026-11-04", plan: "load" }]);
    expect((await batchRows(staging(), "KAI_TLHIST", "HISTORY_TLHIST:2026-11-03")).map((h) => h.status)).toEqual(["FAILED"]);
    const entries = await db.select({ action: activity.action, after: activity.after }).from(activity).orderBy(asc(activity.at), asc(activity.id));
    expect(entries.map((e) => e.action)).toEqual(["import.run"]);
    expect(entries[0]!.after).toEqual({ jobId: s.jobId, dates: ["2026-11-03", "2026-11-04"], dryRun: false, load: ["2026-11-04"], retry: ["2026-11-03"], reread: [], held: [] });
  });

  it("the plan of a run to come: each date's plan, and why the feed can't run yet; the same 400s; reads only", async () => {
    await historyRow({ source: "KAI_TLHIST", date: "2026-11-02", status: "IMPORTED" });
    const plan = (qs: string, token = sa) => call("GET", `/v1/imports/feeds/${id}/run-plan?${qs}`, { token });
    const r = await plan("dates=2026-11-03,2026-11-02");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ dates: ["2026-11-02", "2026-11-03"], plan: [{ date: "2026-11-02", plan: "reread" }, { date: "2026-11-03", plan: "load" }], blocked: null });
    await db.delete(importConnections);
    expect(((await (await plan("dates=2026-11-03")).json()) as { blocked: string }).blocked).toBe("The feed can't load yet: Save the host connection (Feeds, Host connection).");
    for (const qs of ["", "dates=2026-02-30", "dates=x", "dates=2026-11-01,2026-11-01", "dates=2026-10-30"]) expect([qs, (await plan(qs)).status]).toEqual([qs, 400]);
    expect((await plan("dates=2026-11-03", await signIn("viewer"))).status).toBe(403);
    expect((await call("GET", `/v1/imports/feeds/${Bun.randomUUIDv7()}/run-plan?dates=2026-11-03`, { token: sa })).status).toBe(404);
    expect(await acts()).toEqual([]);
  });

  it("the dates: each once, 1 to 62, from the feed's first MIS date to yesterday (WIB); otherwise 400 and nothing queued", async () => {
    const tomorrow = new Date(Date.now() + 7 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    for (const dates of [[], ["2026-11-01", "2026-11-01"], ["2026-10-30"], [today], [tomorrow], ["2026-02-30"],
      Array.from({ length: 63 }, (_, i) => new Date(Date.UTC(2026, 9, 31) + i * 86_400_000).toISOString().slice(0, 10))]) {
      expect([dates.length, (await post("/run", { dates })).status]).toEqual([dates.length, 400]);
    }
    expect(((await code(await post("/run", { dates: ["2026-10-30", "2026-11-01"] }))).message)).toContain("2026-10-30 is outside");
    expect((await post("/run", { from: "2026-11-01", to: "2026-11-02" })).status).toBe(400);
    expect(await acts()).toEqual([]);
    expect((await post("/run", { dates: ["2026-11-01"] }, await signIn("viewer"))).status).toBe(403);
  });

  it("Run now needs a loadable feed (a schedule isn't needed)", async () => {
    await db.delete(importConnections);
    const r = await post("/run", { dates: ["2026-11-01"] });
    expect((await code(r)).message).toBe("The feed can't load yet: Save the host connection (Feeds, Host connection).");
  });

  it("Rerun sets the date's batch to RERUN; Retry releases a FAILED one; each is 409 without such a batch", async () => {
    expect((await post("/rerun", { date: "2026-11-03" })).status).toBe(409);
    await historyRow({ source: "KAI_TLHIST", date: "2026-11-03", status: "IMPORTED" });
    expect(((await (await post("/rerun", { date: "2026-11-03" })).json()) as ImportActionDto).done).toBe(true);
    expect((await batchRows(staging(), "KAI_TLHIST", "HISTORY_TLHIST:2026-11-03")).map((h) => h.status)).toEqual(["RERUN"]);
    expect((await post("/retry", { date: "2026-11-04" })).status).toBe(409);
    await historyRow({ source: "KAI_TLHIST", date: "2026-11-04", status: "FAILED" });
    expect((await post("/retry", { date: "2026-11-04" })).status).toBe(200);
    expect((await batchRows(staging(), "KAI_TLHIST", "HISTORY_TLHIST:2026-11-04")).map((h) => h.status)).toEqual(["SUPERSEDED"]);
    expect(await acts()).toEqual(["import.rerun", "import.retry"]);
  });

  it("Release closes a stuck run and frees a stale lock; a live run or a fresh lock is 409", async () => {
    const live = Bun.randomUUIDv7();
    const stuck = Bun.randomUUIDv7();
    await db.insert(importRuns).values([
      { id: live, feedId: id, trigger: "schedule", status: "running" },
      { id: stuck, feedId: id, trigger: "schedule", status: "running", heartbeatAt: new Date(Date.now() - 5 * 60_000) },
    ]);
    expect((await post("/release", { runId: live })).status).toBe(409);
    expect((await post("/release", { runId: stuck })).status).toBe(200);
    const [r] = await db.select().from(importRuns).where(eq(importRuns.id, stuck));
    expect([r!.status, r!.message]).toEqual(["crashed", "Released by Super Admin: it stopped answering."]);
    const lock = await historyRow({ source: "KAI_TLHIST", date: "2026-11-05", status: "PROCESSING" });
    expect((await post("/release", { date: "2026-11-05" })).status).toBe(409);
    await stagingSql().unsafe(`update "${STAGING_SCHEMA}".import_file_history set updated_at = now() - interval '61 minutes' where id = $1`, [lock]);
    expect((await post("/release", { date: "2026-11-05" })).status).toBe(200);
    expect((await batchRows(staging(), "KAI_TLHIST", "HISTORY_TLHIST:2026-11-05"))[0]!.errorMessage).toBe("released by Super Admin");
  });
});
