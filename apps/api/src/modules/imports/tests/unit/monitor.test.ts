import { describe, expect, it } from "bun:test";
import { CONNECTION_FAILED } from "@starterkit/shared/imports";
import {
  arrivalOf, attentionOrder, dateSpans, dateState, dueOf, type HistoryVersion, jakartaAt, latestDateOf, punctuality, readsTable, refusedOften, type RunEnded, runFailure, type RunSeen, schedulerState,
  slotsBetween, STILL_FAILED, worstState,
} from "../../rules";

const t = (iso: string) => new Date(iso);
const v = (status: HistoryVersion["status"], at: string, more: Partial<HistoryVersion> = {}): HistoryVersion => ({
  status, totalRows: status === "IMPORTED" ? 2 : null, errorMessage: null, createdAt: t(at), finishedAt: status === "PROCESSING" ? null : t(at), updatedAt: t(at), ...more,
});
// MIS date 2026-11-03 is due 2026-11-04 06:00 WIB + 30 min = 2026-11-03T23:30Z
const due = dueOf("2026-11-03", { time: "06:00", graceMinutes: 30 });
const before = t("2026-11-03T23:00:00Z");
const after = t("2026-11-04T01:00:00Z");

describe("dueOf and jakartaAt", () => {
  it("a MIS date is due the next day at the due time in Asia/Jakarta, plus the grace", () => {
    expect(due.toISOString()).toBe("2026-11-03T23:30:00.000Z");
    expect(jakartaAt("2026-11-30", "06:30").toISOString()).toBe("2026-11-29T23:30:00.000Z");
    expect(dueOf("2026-11-30", { time: "06:00", graceMinutes: 0 }).toISOString()).toBe("2026-11-30T23:00:00.000Z");
  });
});

describe("due day 0 (owner, 2 Dec): the latest date and the due time of a File date due on itself", () => {
  const file = (days: number) => ({ kind: "file" as const, due: { time: "09:00", graceMinutes: 30, days } });
  const host = { kind: "db_host" as const, due: { time: "06:30", graceMinutes: 30 } };
  // 2026-12-02 00:30 WIB is 2026-12-01T17:30Z: the date in Asia/Jakarta, not UTC's
  const now = t("2026-12-01T17:30:00Z");
  it("latestDateOf: today (WIB) for a file feed due on its File date, yesterday for the billers (days 1) and every host feed", () => {
    expect([latestDateOf(file(0), now), latestDateOf(file(1), now), latestDateOf(file(2), now), latestDateOf(host, now)]).toEqual(["2026-12-02", "2026-12-01", "2026-12-01", "2026-12-01"]);
    expect(latestDateOf(file(0), now.getTime())).toBe("2026-12-02");
  });
  it("dueOf: days 0 is due on the date itself; the billers' File date and a MIS date the next day", () => {
    expect(dueOf("2026-12-02", file(0).due).toISOString()).toBe("2026-12-02T02:30:00.000Z");
    expect(dueOf("2026-12-02", file(1).due).toISOString()).toBe("2026-12-03T02:30:00.000Z");
    expect(dueOf("2026-12-02", host.due).toISOString()).toBe("2026-12-03T00:00:00.000Z");
    // today's File date before its due time and grace: waiting, as D-1 is before its own
    const due = dueOf("2026-12-02", file(0).due);
    expect(dateState({ versions: [], lastCheck: null, due, now: t("2026-12-02T02:00:00Z") }).state).toBe("waiting");
    expect(dateState({ versions: [], lastCheck: null, due, now: t("2026-12-02T02:31:00Z") }).state).toBe("missing");
  });
});

describe("dateSpans (the dates a check's rows held, information only)", () => {
  const table = {
    name: "stg_merch", dedupe: [{ column: "ref", normalize: false }],
    columns: [
      { name: "ref", type: "varchar" as const, required: true }, { name: "trx_date", type: "date" as const, required: true },
      { name: "settled", type: "date" as const, required: false }, { name: "empty_date", type: "date" as const, required: false },
      { name: "at", type: "timestamptz" as const, required: false },
    ],
  };
  it("each date column's earliest and latest value, in table order; a column without a value is left out; not a date column", () => {
    const rows = [
      { ref: "a", trx_date: "2026-12-01", settled: null, empty_date: null, at: "2026-11-01T00:00:00Z" },
      { ref: "b", trx_date: "2026-11-30", settled: "2026-12-02", empty_date: null, at: null },
      { ref: "c", trx_date: "2026-12-01", settled: "2026-12-02", empty_date: null, at: null },
    ];
    expect(dateSpans(table, rows)).toEqual([{ column: "trx_date", from: "2026-11-30", to: "2026-12-01" }, { column: "settled", from: "2026-12-02", to: "2026-12-02" }]);
    expect(dateSpans(table, [])).toEqual([]);
  });
});

describe("dateState", () => {
  const cell = (versions: HistoryVersion[], now = after, lastCheck: Parameters<typeof dateState>[0]["lastCheck"] = null) => dateState({ versions, lastCheck, due, now });

  it("nothing yet: waiting before the due time, missing after", () => {
    expect(cell([], before).state).toBe("waiting");
    expect(cell([], after)).toEqual({ state: "missing", rows: null, at: null, message: null });
  });

  it("a NOT READY check: not ready before the due time, still missing after it (with the check's time)", () => {
    const chk = { at: t("2026-11-03T22:45:00Z"), result: "not_ready" as const, message: null };
    expect(cell([], before, chk)).toMatchObject({ state: "not_ready", at: chk.at });
    expect(cell([], after, chk)).toMatchObject({ state: "missing", at: chk.at, message: "The source wasn't ready at the last check." });
  });

  it("imported on time or late, by the first time the date was imported (a superseded version with counts counts)", () => {
    expect(cell([v("IMPORTED", "2026-11-03T22:31:00Z")])).toMatchObject({ state: "imported", rows: 2 });
    expect(cell([v("IMPORTED", "2026-11-04T01:31:00Z")])).toMatchObject({ state: "late", at: t("2026-11-04T01:31:00Z") });
    const revised = [v("SUPERSEDED", "2026-11-03T22:31:00Z", { totalRows: 1 }), v("IMPORTED", "2026-11-04T03:00:00Z")];
    expect(cell(revised)).toMatchObject({ state: "imported", at: t("2026-11-03T22:31:00Z") });
    // a superseded FAILED try (no counts) doesn't make the date on time
    expect(cell([v("SUPERSEDED", "2026-11-03T22:31:00Z", { errorMessage: "x" }), v("IMPORTED", "2026-11-04T03:00:00Z")]).state).toBe("late");
  });

  it("FAILED then IMPORTED is imported; IMPORTED then a newer FAILED stays imported and says so", () => {
    expect(cell([v("SUPERSEDED", "2026-11-03T22:00:00Z", { errorMessage: "boom" }), v("IMPORTED", "2026-11-03T22:40:00Z")]).state).toBe("imported");
    const c = cell([v("IMPORTED", "2026-11-03T22:40:00Z"), v("FAILED", "2026-11-04T02:00:00Z", { errorMessage: "UNMAPPED 4625" })]);
    expect(c.state).toBe("imported");
    expect(c.message).toContain("UNMAPPED 4625");
  });

  it("failed with its error; rerun wins over everything; a SUPERSEDED-only date is missing", () => {
    expect(cell([v("FAILED", "2026-11-03T22:31:00Z", { errorMessage: "validation failed" })])).toMatchObject({ state: "failed", message: "validation failed" });
    expect(cell([v("RERUN", "2026-11-04T02:00:00Z", { totalRows: 2 })]).state).toBe("rerun");
    expect(cell([v("SUPERSEDED", "2026-11-03T22:31:00Z", { errorMessage: "released by retry" })]).state).toBe("missing");
  });

  it("a PROCESSING row is being loaded: waiting before the due time, missing after", () => {
    expect(cell([v("PROCESSING", "2026-11-03T22:31:00Z")], before)).toMatchObject({ state: "waiting", message: "Being loaded." });
    expect(cell([v("PROCESSING", "2026-11-03T22:31:00Z")], after).state).toBe("missing");
  });
});

describe("slotsBetween", () => {
  it("every occurrence of the crons in (from, to], across days, in Asia/Jakarta, each once", () => {
    // 06:00 (from) is out; 07:00 comes from both crons and is listed once
    expect(slotsBetween(["*/30 6-7 * * *", "0 7 * * *"], t("2026-11-03T23:00:00Z"), t("2026-11-04T00:30:00Z")).map((d) => d.toISOString())).toEqual([
      "2026-11-03T23:30:00.000Z", "2026-11-04T00:00:00.000Z", "2026-11-04T00:30:00.000Z",
    ]);
    expect(slotsBetween(["30 6,8 * * *"], t("2026-11-03T00:00:00Z"), t("2026-11-04T01:30:00Z")).map((d) => d.toISOString())).toEqual([
      "2026-11-03T01:30:00.000Z", "2026-11-03T23:30:00.000Z", "2026-11-04T01:30:00.000Z",
    ]);
    expect(slotsBetween([], t("2026-11-03T00:00:00Z"), t("2026-11-05T00:00:00Z"))).toEqual([]);
  });
});

describe("schedulerState", () => {
  const now = t("2026-11-04T00:00:00Z"); // 07:00 WIB: the 06:30 run is due, the 08:30 one isn't
  const run = (more: Partial<RunSeen>): RunSeen => ({ status: "done", scheduledFor: jakartaAt("2026-11-04", "06:30"), startedAt: t("2026-11-03T23:30:05Z"), heartbeatAt: t("2026-11-03T23:31:00Z"), ...more });
  // yesterday's 08:30 ran too (the last 24 hours are checked)
  const yesterday = run({ scheduledFor: jakartaAt("2026-11-03", "08:30"), startedAt: t("2026-11-03T01:30:05Z"), heartbeatAt: t("2026-11-03T01:31:00Z") });
  const base = { on: true, changedAt: t("2026-11-01T00:00:00Z"), crons: ["30 6,8 * * *"], maxMinutes: 30, runs: [yesterday, run({})], locks: [], lastCheck: null, now };

  it("ok, with the next run", () => {
    expect(schedulerState(base)).toEqual({ state: "ok", message: null, nextRun: jakartaAt("2026-11-04", "08:30"), since: null });
  });

  it("missed: a run time 10 minutes past with no run scheduled for it (a run that ran with nothing to do still counts)", () => {
    expect(schedulerState({ ...base, runs: [yesterday] })).toMatchObject({ state: "missed", message: "The 06:30 run didn't start." });
    expect(schedulerState({ ...base, runs: [yesterday], now: t("2026-11-03T23:35:00Z") }).state).toBe("ok"); // 06:35: within the grace
    expect(schedulerState({ ...base, runs: [], changedAt: t("2026-11-03T23:50:00Z") }).state).toBe("ok"); // turned on after 06:30
    expect(schedulerState({ ...base, runs: [run({})] })).toMatchObject({ state: "missed", message: "The 08:30 run didn't start." }); // yesterday's
  });

  it("every 15 minutes: a slot a longer run was alive at isn't missed (runs never overlap), a slot with no run is", () => {
    // turned on at 05:00 WIB today, so only today's slots count
    const every = { ...base, crons: ["*/15 6-7 * * *"], changedAt: t("2026-11-03T22:00:00Z"), now: t("2026-11-04T00:10:00Z") }; // 07:10 WIB; slots 06:00 … 07:00
    const long = run({ scheduledFor: t("2026-11-03T23:00:00Z"), startedAt: t("2026-11-03T23:00:05Z"), heartbeatAt: t("2026-11-03T23:40:00Z") }); // 06:00–06:40
    const next = run({ scheduledFor: t("2026-11-03T23:45:00Z"), startedAt: t("2026-11-03T23:45:03Z"), heartbeatAt: t("2026-11-04T00:05:00Z") }); // 06:45–07:05
    expect(schedulerState({ ...every, runs: [long, next] }).state).toBe("ok"); // 06:15 and 06:30 inside the long run; 07:00 inside the next
    expect(schedulerState({ ...every, runs: [long] })).toMatchObject({ state: "missed", message: "The 07:00 run didn't start." });
  });

  it("stuck: a running run without a heartbeat for 2 minutes, or longer than maxMinutes", () => {
    expect(schedulerState({ ...base, runs: [yesterday, run({ status: "running", heartbeatAt: t("2026-11-03T23:57:00Z") })] }).state).toBe("stuck");
    expect(schedulerState({ ...base, runs: [yesterday, run({ status: "running", heartbeatAt: t("2026-11-03T23:59:40Z") })] }).state).toBe("ok");
    expect(schedulerState({ ...base, runs: [yesterday, run({ status: "running", startedAt: t("2026-11-03T23:20:00Z"), heartbeatAt: now })] }).state).toBe("stuck");
  });

  it("lock left: a PROCESSING row over 60 minutes old, also when the scheduler is off (import-host's)", () => {
    const locks = [{ fileDate: "2026-11-03", updatedAt: t("2026-11-03T22:00:00Z") }];
    expect(schedulerState({ ...base, locks })).toMatchObject({ state: "lock_left", message: "The batch of 2026-11-03 is still held by a run that stopped." });
    expect(schedulerState({ ...base, on: false, locks }).state).toBe("lock_left");
    expect(schedulerState({ ...base, locks: [{ fileDate: "2026-11-03", updatedAt: t("2026-11-03T23:30:00Z") }] }).state).toBe("ok");
  });

  it("off, with no next run; connection failing from the last check", () => {
    expect(schedulerState({ ...base, on: false, runs: [] })).toEqual({ state: "off", message: null, nextRun: null, since: null });
    const lastCheck = { at: now, result: "failed" as const, message: `${CONNECTION_FAILED} the DWH didn't answer within 30 s.` };
    expect(schedulerState({ ...base, lastCheck }).state).toBe("connection_failing");
    expect(schedulerState({ ...base, lastCheck: { ...lastCheck, message: "validation failed" } }).state).toBe("ok");
  });

  it("since: a lock's last write, a stuck run's start (with its id), the missed run time", () => {
    const lock = { fileDate: "2026-11-03", updatedAt: t("2026-11-03T22:00:00Z") };
    expect(schedulerState({ ...base, locks: [lock] }).since).toEqual(lock.updatedAt);
    const stuck = run({ id: "r1", status: "running", heartbeatAt: t("2026-11-03T23:57:00Z") });
    expect(schedulerState({ ...base, runs: [yesterday, stuck] })).toMatchObject({ state: "stuck", since: stuck.startedAt, runId: "r1" });
    expect(schedulerState({ ...base, runs: [yesterday] }).since).toEqual(jakartaAt("2026-11-04", "06:30"));
  });
});

describe("failed runs are issues (spec 2026-11-30 §6.7)", () => {
  const now = t("2026-11-04T00:00:00Z");
  const run = (scheduledFor: Date): RunSeen => ({ status: "done", scheduledFor, startedAt: scheduledFor, heartbeatAt: scheduledFor });
  const base = {
    on: true, changedAt: t("2026-11-01T00:00:00Z"), crons: ["30 6,8 * * *"], maxMinutes: 30, locks: [], lastCheck: null, now,
    runs: [run(jakartaAt("2026-11-03", "08:30")), run(jakartaAt("2026-11-04", "06:30"))],
  };
  const ended = (status: RunEnded["status"], at: string, more: Partial<RunEnded> = {}): RunEnded => ({ status, message: null, startedAt: t(at), finishedAt: t(at), failedCheck: null, ...more });
  const staging = `${CONNECTION_FAILED} The staging database's access rules (pg_hba.conf) refused this host, so it couldn't connect (28000).`;
  const dwh = `${CONNECTION_FAILED} The DWH (dwh01/HISTORY): The server didn't answer within 30 seconds.`;

  it("runFailure: a run that couldn't reach staging or the DWH is connection failing, with the message naming which", () => {
    expect(runFailure(ended("failed", "2026-11-03T23:30:00Z", { message: staging }))).toEqual({ state: "connection_failing", message: staging });
    expect(runFailure(ended("failed", "2026-11-03T23:30:00Z", { message: "1 date: 1 failed.", failedCheck: { message: dwh, historyId: null } })))
      .toEqual({ state: "connection_failing", message: dwh });
  });

  it("runFailure: any other failure is last run failed with its message; done clears; failed dates history keeps aren't counted twice", () => {
    expect(runFailure(ended("done", "2026-11-03T23:30:00Z"))).toBeNull();
    expect(runFailure(ended("failed", "2026-11-03T23:30:00Z", { message: "The target table stg_kai_host doesn't exist in the staging database: create or adopt it." })))
      .toEqual({ state: "last_run_failed", message: "The last run failed: The target table stg_kai_host doesn't exist in the staging database: create or adopt it." });
    expect(runFailure(ended("crashed", "2026-11-03T23:30:00Z", { message: "The worker stopped during this run." }))!.state).toBe("last_run_failed");
    expect(runFailure(ended("failed", "2026-11-03T23:30:00Z", { message: "1 date: 1 failed.", failedCheck: { message: "Write the query and the readiness query first.", historyId: null } })))
      .toEqual({ state: "last_run_failed", message: "The last run failed: Write the query and the readiness query first." });
    // a failed check on a history row: the date is Failed (its own item); "still failed" alone: the same
    expect(runFailure(ended("failed", "2026-11-03T23:30:00Z", { message: "1 date: 1 failed.", failedCheck: { message: "Validation failed", historyId: "h1" } }))).toBeNull();
    expect(runFailure(ended("failed", "2026-11-03T23:30:00Z", { message: `No date to do; ${STILL_FAILED} 2026-11-02.` }))).toBeNull();
  });

  it("the scheduler: the latest ended run decides, since the first failure in a row; the next success clears it", () => {
    const fail1 = ended("failed", "2026-11-03T01:30:00Z", { message: staging });
    const fail2 = ended("failed", "2026-11-03T23:30:00Z", { message: staging });
    expect(schedulerState({ ...base, ended: [fail2, fail1] })).toMatchObject({ state: "connection_failing", message: staging, since: fail1.startedAt });
    expect(schedulerState({ ...base, ended: [fail2, ended("done", "2026-11-03T01:30:00Z")] }).since).toEqual(fail2.startedAt);
    expect(schedulerState({ ...base, ended: [ended("done", "2026-11-03T23:30:00Z"), fail1] })).toMatchObject({ state: "ok", since: null });
    expect(schedulerState({ ...base, ended: [ended("crashed", "2026-11-03T23:30:00Z", { message: "The worker stopped during this run." })] }).state).toBe("last_run_failed");
    // a done run clears an old failed check too (it reached both databases)
    const lastCheck = { at: t("2026-11-03T01:30:00Z"), result: "failed" as const, message: dwh };
    expect(schedulerState({ ...base, lastCheck, ended: [ended("done", "2026-11-03T23:30:00Z")] }).state).toBe("ok");
    // off and missed still come first
    expect(schedulerState({ ...base, on: false, ended: [fail2] }).state).toBe("off");
    expect(schedulerState({ ...base, runs: [], ended: [fail2] }).state).toBe("missed");
  });
});

describe("Monitoring by exception (DEC-067)", () => {
  it("readsTable: a source's table in any schema, quotes or brackets, any case; a query's FROM or JOIN; nothing else", () => {
    const tab = (table: string) => ({ table, query: null });
    const q = (query: string) => ({ table: null, query });
    for (const t of ["stg_kai_host", "public.stg_kai_host", '"public"."stg_kai_host"', "imports_staging.STG_KAI_HOST", "[dbo].[stg_kai_host]", " stg_kai_host "]) {
      expect([t, readsTable(tab(t), "stg_kai_host")]).toEqual([t, true]);
    }
    for (const t of ["stg_kai_host2", "x.stg_kai_hostx", "kai_host"]) expect([t, readsTable(tab(t), "stg_kai_host")]).toEqual([t, false]);
    expect(readsTable(q("SELECT * FROM stg_kai_host WHERE business_date = :business_date"), "stg_kai_host")).toBe(true);
    expect(readsTable(q('select a from "public"."stg_kai_host" k'), "stg_kai_host")).toBe(true);
    expect(readsTable(q("select a from x join public.stg_kai_host on true"), "stg_kai_host")).toBe(true);
    expect(readsTable(q("select a from x\nJOIN stg_kai_host\n"), "stg_kai_host")).toBe(true);
    expect(readsTable(q("select * from stg_kai_host;"), "stg_kai_host")).toBe(true);
    expect(readsTable(q("select * from stg_kai_host_old"), "stg_kai_host")).toBe(false);
    expect(readsTable(q("select stg_kai_host from other"), "stg_kai_host")).toBe(false);
    expect(readsTable({ table: null, query: null }, "stg_kai_host")).toBe(false);
    expect(readsTable(tab("stg.x"), "stg.x")).toBe(false); // only a plain lower case name is matched
  });

  it("arrivalOf: the first import, also of a version replaced or set to rerun since; never a failed try", () => {
    const at = (s: string) => t(s);
    const ver = (status: HistoryVersion["status"], s: string, rows: number | null): HistoryVersion => ({ status, totalRows: rows, errorMessage: null, createdAt: at(s), finishedAt: at(s), updatedAt: at(s) });
    expect(arrivalOf([])).toBeNull();
    expect(arrivalOf([ver("FAILED", "2026-11-03T22:00:00Z", null), ver("SUPERSEDED", "2026-11-03T21:00:00Z", null)])).toBeNull();
    expect(arrivalOf([ver("SUPERSEDED", "2026-11-03T22:00:00Z", 3), ver("IMPORTED", "2026-11-04T02:00:00Z", 4)])).toEqual(at("2026-11-03T22:00:00Z"));
    expect(arrivalOf([ver("RERUN", "2026-11-03T22:30:00Z", 3)])).toEqual(at("2026-11-03T22:30:00Z"));
  });

  it("punctuality: counted = arrived or past due; on time by the due; the median in minutes after 00:00 WIB on D + 1", () => {
    const now = t("2026-11-05T03:00:00Z");
    const d = (date: string, arrivalWib: string | null) => ({ date, arrival: arrivalWib ? jakartaAt(shiftDay(date), arrivalWib) : null, due: dueOf(date, { time: "07:00", graceMinutes: 0 }) });
    const shiftDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    expect(punctuality([], now)).toEqual({ counted: 0, onTime: 0, share: null, medianMinutes: null });
    // 1 Nov 06:30 on time, 2 Nov 08:00 late, 3 Nov missing (past due), 5 Nov not due and not in (not judged)
    const p = punctuality([d("2026-11-01", "06:30"), d("2026-11-02", "08:00"), d("2026-11-03", null), d("2026-11-05", null)], now);
    expect(p).toEqual({ counted: 3, onTime: 1, share: 1 / 3, medianMinutes: Math.round((390 + 480) / 2) });
    expect(punctuality([d("2026-11-01", "06:30"), d("2026-11-02", "06:00"), d("2026-11-03", "06:45")], now).medianMinutes).toBe(390);
    // arrived before due though not past due yet: judged, on time
    expect(punctuality([d("2026-11-04", "06:10")], t("2026-11-04T23:30:00Z"))).toMatchObject({ counted: 1, onTime: 1, share: 1 });
  });

  it("worstState, refusedOften, attentionOrder", () => {
    expect(worstState(["imported", "late", null, "waiting"])).toBe("waiting");
    expect(worstState(["failed", "missing"])).toBe("missing");
    expect(worstState([null])).toBeNull();
    expect([refusedOften({ attempts: 5, refused: 1 }), refusedOften({ attempts: 4, refused: 4 }), refusedOften({ attempts: 10, refused: 1 })]).toEqual([true, false, false]);
    const items = [
      { kind: "late" as const, since: "2026-11-04T00:00:00Z", feedName: "A" },
      { kind: "missing" as const, since: "2026-11-04T00:00:00Z", feedName: "b" },
      { kind: "missing" as const, since: "2026-11-02T00:00:00Z", feedName: "z" },
      { kind: "missing" as const, since: null, feedName: "a" },
      { kind: "worker_down" as const, since: null, feedName: null },
      { kind: "missing" as const, since: "2026-11-04T00:00:00Z", feedName: "A" },
    ];
    expect(items.sort(attentionOrder).map((i) => `${i.kind}:${i.feedName}`)).toEqual(["worker_down:null", "missing:z", "missing:A", "missing:b", "missing:a", "late:A"]);
  });
});
