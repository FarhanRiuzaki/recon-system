// The engine end to end: the HISTORY_TLHIST stand-in → map, validate, dedupe → stg_kai_host and import_file_history in
// the test staging database, with import-host's semantics (Review Focus 2 and 3 of the plan).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { ImportFeedSpec } from "@starterkit/shared/contracts/imports";
import { CONNECTION_FAILED, HOST_BILLER_COLUMNS, HOST_BILLER_DEDUPE, HOST_BILLER_MAPPING } from "@starterkit/shared/imports";
import { asc, eq } from "drizzle-orm";
import { resetData } from "../../../../../test/helpers/app";
import { fakeDwh, KAI_QUERY, kaiRow, READY_QUERY, TLHIST_COLUMNS } from "../../../../../test/helpers/dwh";
import { historyRow, resetStaging, STAGING_SCHEMA, stagingSql } from "../../../../../test/helpers/staging";
import type { SQL } from "bun";
import { encryptSecret } from "../../../../kernel/crypto";
import { db } from "../../../../kernel/db";
import { refusalStats, resetRefusalStats, retryDefaults } from "../../../../kernel/db-retry";
import { log } from "../../../../kernel/log";
import { connectorFor } from "../../../ingest";
import { importsHooks } from "../../connections";
import { type FeedRow, processDate, runJob, slotOf } from "../../engine";
import { batchHash, contentHash } from "../../hash";
import { importChecks, importConnections, importFeeds, importRuns } from "../../schema";
import { batchRows, setRerun } from "../../staging/history";
import { closeStaging, staging, STAGING_REFUSED, stagingHooks } from "../../staging/pool";
import { createTable } from "../../staging/table";
import { readDate } from "../../source";

const D = "2026-11-03";
const J = 2026307;
const FILE = `HISTORY_TLHIST:${D}`;
const spec: ImportFeedSpec = {
  kind: "db_host", historySource: "KAI_TLHIST", batchPrefix: "HISTORY_TLHIST", startDate: "2026-11-02", due: { time: "06:30", graceMinutes: 30 },
  queries: [{ id: "q1", name: "Query 1", query: KAI_QUERY, mapping: HOST_BILLER_MAPPING.map((m) => ({ ...m })) }], readinessQuery: READY_QUERY,
  table: { name: "stg_kai_host", columns: HOST_BILLER_COLUMNS.map((c) => ({ ...c })), dedupe: HOST_BILLER_DEDUPE.map((d) => ({ ...d })) },
  codeRules: { column: "TLBTCD", rules: [
    { code: "4624", sourceType: "HOST", transactionType: "KAI", verified: true },
    { code: "4625", sourceType: "HOST", transactionType: "KAI", verified: false },
  ] },
  schedule: { crons: ["30 6,8 * * *"], maxMinutes: 30 },
};

let dwh: Awaited<ReturnType<typeof fakeDwh>>;
let feed: FeedRow;
beforeAll(async () => { dwh = await fakeDwh(); });
afterAll(() => dwh.restore());
beforeEach(async () => {
  await resetData();
  await resetStaging();
  dwh = await fakeDwh();
  await db.delete(importFeeds);
  await db.delete(importConnections);
  await db.insert(importConnections).values({ id: Bun.randomUUIDv7(), scope: "host", engine: "mssql", options: { engine: "mssql", host: "dwh", port: 1433, database: "stg_host", user: "u", tls: false, connectTimeoutSeconds: 5, statementTimeoutSeconds: 60 }, secretEnc: encryptSecret("p") });
  [feed] = await db.insert(importFeeds).values({ id: Bun.randomUUIDv7(), name: "KAI host", spec, tableState: "created", schedulerOn: true }).returning() as [FeedRow];
  await createTable(staging(), spec.table!);
});

const manual = { trigger: "manual" as const };
const stg = async () => (await stagingSql().unsafe(`select ref_id, ref_number, amount::text as amount, status, file_history_id::text as h from "${STAGING_SCHEMA}".stg_kai_host order by ref_number`)) as { ref_id: string; ref_number: string; amount: string; status: string; h: string | null }[];
const checks = async () => (await db.select({ result: importChecks.result, rows: importChecks.rows, inserted: importChecks.inserted, replaced: importChecks.replaced, message: importChecks.message })
  .from(importChecks).orderBy(asc(importChecks.at), asc(importChecks.id)));
const statuses = async () => (await batchRows(staging(), "KAI_TLHIST", FILE)).map((r) => r.status);

describe("processDate", () => {
  it("a new date: its rows in stg_kai_host as import-host writes them, one IMPORTED batch with the counts and hash, one check", async () => {
    await dwh.insert([kaiRow(J), kaiRow(J, { TLBF16: 2, TLTXOK: "N" })]);
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    const rows = await stg();
    expect(rows.map((r) => [r.ref_id, r.ref_number, r.amount, r.status])).toEqual([["ABC123", "000000000002", "50000.00", "Failed"], ["ABC123", "000000098765", "50000.00", "Success"]]);
    const [h] = await batchRows(staging(), "KAI_TLHIST", FILE);
    expect([h!.status, h!.fileSize, h!.totalRows, h!.insertedRows, h!.fileHash.length]).toEqual(["IMPORTED", 2, 2, 2, 64]);
    expect(rows.every((r) => r.h === h!.id)).toBe(true);
    expect(await checks()).toMatchObject([{ result: "imported", rows: 2, inserted: 2, replaced: 0 }]);
  });

  it("the DWH loaded with no row of the feed: IMPORTED with 0 rows; not loaded at all: NOT READY, nothing in history", async () => {
    expect(await processDate(db, feed, D, manual)).toBe("NOT_READY");
    expect(await statuses()).toEqual([]);
    await dwh.insert([kaiRow(J, { TLBTCD: 4733 })]);
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    expect(await statuses()).toEqual(["IMPORTED"]);
    expect((await checks()).map((c) => c.result)).toEqual(["not_ready", "imported"]);
  });

  it("identical content imported again is skipped; a rerun reads the date again and replaces its rows", async () => {
    await dwh.insert([kaiRow(J)]);
    await processDate(db, feed, D, manual);
    expect(await processDate(db, feed, D, manual)).toBe("SKIPPED");
    await dwh.insert([kaiRow(J, { TLBF16: 7 })]);
    await setRerun(staging(), "KAI_TLHIST", FILE);
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    expect((await stg()).map((r) => r.ref_number)).toEqual(["000000000007", "000000098765"]);
    expect(await statuses()).toEqual(["SUPERSEDED", "IMPORTED"]);
    expect((await checks()).at(-1)).toMatchObject({ result: "imported", inserted: 2, replaced: 1 });
  });

  it("dedupe: a reversal's two rows are one; a key already in the table (another batch) isn't inserted again", async () => {
    await dwh.insert([kaiRow(J, { TLBDEL: "M" }), kaiRow(J, { TLBDEL: "M", TLBCOR: "Y" })]);
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    expect((await stg()).map((r) => r.status)).toEqual(["Reversal"]);
    expect((await checks())[0]!.message).toBe("1 duplicate in the batch, 0 already in the table.");
    // the same transaction found again under the next MIS date's batch: already in the table (normalised ref_id, equal amount)
    await dwh.insert([kaiRow(J + 1, { TLBDEL: "M", TLBDS1: "abc123" })]);
    expect(await processDate(db, feed, "2026-11-04", manual)).toBe("SUCCESS");
    expect((await checks()).at(-1)).toMatchObject({ inserted: 0, message: "0 duplicate in the batch, 1 already in the table." });
  });

  it("an invalid row or an unverified code fails the date and keeps the earlier version's rows", async () => {
    await dwh.insert([kaiRow(J)]);
    await processDate(db, feed, D, manual);
    const before = await stg();
    await dwh.insert([kaiRow(J, { TLBF16: 5, TLBDC1: "X" })]);
    await setRerun(staging(), "KAI_TLHIST", FILE);
    expect(await processDate(db, feed, D, manual)).toBe("FAILED");
    expect(await stg()).toEqual(before);
    expect((await checks()).at(-1)!.message).toBe('Validation failed: 1 of 2 rows invalid. First: drcr must be D or C, got "X"');
    expect(await statuses()).toEqual(["RERUN", "FAILED"]);
    await dwh.insert([kaiRow(J, { TLBTCD: 4625, TLBF16: 6 })]);
    expect(await processDate(db, feed, D, manual)).toBe("FAILED");
    expect((await checks()).at(-1)!.message).toContain("TLBTCD 4625 is not verified yet");
  });

  it("two runs on one date at once: one loads, the other skips; a PROCESSING row import-host left holds the date", async () => {
    await dwh.insert([kaiRow(J)]);
    const both = await Promise.all([processDate(db, feed, D, manual), processDate(db, feed, D, manual)]);
    expect(both.sort()).toEqual(["SKIPPED", "SUCCESS"]);
    expect(await stg()).toHaveLength(1);
    expect(await statuses()).toEqual(["IMPORTED"]);
    await historyRow({ source: "KAI_TLHIST", date: "2026-11-04", status: "PROCESSING" }); // import-host is loading it
    await dwh.insert([kaiRow(J + 1, { TLBF16: 9 })]);
    expect(await processDate(db, feed, "2026-11-04", manual)).toBe("SKIPPED");
    expect((await checks()).at(-1)!.message).toBe("Another run is loading this date.");
  });

  it("a dry run writes nothing to staging and records what it would have done", async () => {
    await dwh.insert([kaiRow(J), kaiRow(J, { TLBF16: 2 })]);
    expect(await processDate(db, feed, D, { trigger: "manual", dryRun: true })).toBe("DRY_RUN");
    expect([await stg(), await statuses()]).toEqual([[], []]);
    expect(await checks()).toMatchObject([{ result: "dry_run", rows: 2, inserted: 2 }]);
  });

  it("a source that can't be reached is a failed check saying so (Monitoring: Connection failing)", async () => {
    const before = importsHooks.connect;
    importsHooks.connect = () => connectorFor("postgres", { host: "127.0.0.1", port: 1, database: "x", user: "x", password: "x" }, { tls: false, connectTimeoutSeconds: 2, statementTimeoutMs: 1000 });
    try {
      expect(await processDate(db, feed, D, manual)).toBe("FAILED");
    } finally {
      importsHooks.connect = before;
    }
    expect((await checks())[0]!.message!.startsWith(`${CONNECTION_FAILED} The DWH (dwh/stg_host): `)).toBe(true); // names which database
  });
});

describe("staging refusing this host by its pg_hba.conf (kofisdb, 30 Nov)", () => {
  /** Bun.SQL's PostgresError for the refusal (errno = SQLSTATE, severity FATAL). */
  const hba = () => Object.assign(new Error('no pg_hba.conf entry for host "10.102.187.10", user "kofisapp", database "recon_engine_import", no encryption'),
    { name: "PostgresError", code: "ERR_POSTGRES_SERVER_ERROR", errno: "28000", severity: "FATAL" });
  /** The pools' Bun.SQL, its next `left[kind]` statements (unsafe) or transactions (begin) refused at connect. */
  const left = { unsafe: 0, begin: 0 };
  const realClient = stagingHooks.client;
  const saved = { ...retryDefaults };
  beforeEach(async () => {
    Object.assign(left, { unsafe: 0, begin: 0 });
    retryDefaults.sleep = async () => {};
    resetRefusalStats();
    spyOn(log, "warn").mockImplementation(() => {});
    spyOn(log, "info").mockImplementation(() => {});
    stagingHooks.client = (url, options) => {
      const real = realClient(url, options);
      const refused = () => ({ then: (ok: (v: never) => unknown, fail: (e: unknown) => unknown) => Promise.reject(hba()).then(ok, fail), values: () => Promise.reject(hba()) });
      return {
        unsafe: (q: string, p?: unknown[]) => (left.unsafe > 0 ? (left.unsafe--, refused()) : real.unsafe(q, p)),
        begin: (fn: (tx: SQL) => Promise<unknown>) => (left.begin > 0 ? (left.begin--, Promise.reject(hba())) : real.begin(fn)),
        close: (o?: { timeout?: number }) => real.close(o),
      } as unknown as SQL;
    };
    await closeStaging(); // the pools open again through the hook
  });
  afterEach(async () => {
    stagingHooks.client = realClient;
    Object.assign(retryDefaults, saved);
    (log.warn as unknown as { mockRestore: () => void }).mockRestore();
    (log.info as unknown as { mockRestore: () => void }).mockRestore();
    await closeStaging();
  });
  const history = async () => (await stagingSql().unsafe(`select status from "${STAGING_SCHEMA}".import_file_history where file_name = $1`, [FILE])).map((r: { status: string }) => r.status);

  it("refused twice at a statement and twice at the load's transaction, then let in: the date imports once", async () => {
    await dwh.insert([kaiRow(J), kaiRow(J, { TLBF16: 2 })]);
    Object.assign(left, { unsafe: 2, begin: 2 });
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    expect([left, (await stg()).length, await history()]).toEqual([{ unsafe: 0, begin: 0 }, 2, ["IMPORTED"]]);
    expect(await checks()).toMatchObject([{ result: "imported", rows: 2, inserted: 2 }]);
    expect(log.warn).toHaveBeenCalledTimes(4); // one line per retried refusal
    // the retries that ended in success stay visible, per staging host and database
    const target = new URL(process.env.STAGING_DATABASE_URL!);
    expect(refusalStats().map((x) => [x.host, x.database, x.refused, x.recovered, x.exhausted, x.lastCode]))
      .toEqual([[target.hostname, target.pathname.slice(1), 4, 2, 0, "28000"]]);
  });

  it("refused 3 times: a failed check that says why with the Connection failed prefix (Monitoring: Connection failing); nothing written", async () => {
    await dwh.insert([kaiRow(J)]);
    left.unsafe = 3;
    expect(await processDate(db, feed, D, manual)).toBe("FAILED");
    const [c] = await checks();
    expect([c!.result, c!.message]).toEqual(["failed", `${CONNECTION_FAILED} ${STAGING_REFUSED}`]);
    expect(c!.message).not.toContain("kofisapp");
    expect([await stg(), await history()]).toEqual([[], []]);
    expect(refusalStats().map((x) => [x.refused, x.recovered, x.exhausted])).toEqual([[3, 0, 1]]);
  });

  it("a run keeps the refusals it met on its row, by database, also when the retries got in (spec 2026-11-30 §6.9)", async () => {
    await dwh.insert([kaiRow(J)]);
    Object.assign(left, { unsafe: 2, begin: 1 });
    expect(await runJob(db, { feedId: feed.id, dates: [D] })).toEqual({ status: "done", message: "1 date: 1 imported." });
    left.unsafe = 3; // the next run can't reach staging at all
    expect((await runJob(db, { feedId: feed.id, dates: [D], force: true }))!.status).toBe("failed");
    const runs = await db.select().from(importRuns).orderBy(asc(importRuns.startedAt), asc(importRuns.id));
    expect(runs.map((r) => [r.status, r.refusedStaging, r.refusedDwh])).toEqual([["done", 3, 0], ["failed", 3, 0]]);
    expect(runs[1]!.message).toBe(`${CONNECTION_FAILED} ${STAGING_REFUSED}`);
  });

  it("the load's transaction refused 3 times: the date fails saying why, its claim marked FAILED", async () => {
    await dwh.insert([kaiRow(J)]);
    left.begin = 3;
    expect(await processDate(db, feed, D, manual)).toBe("FAILED");
    expect((await checks())[0]!.message).toBe(`${CONNECTION_FAILED} ${STAGING_REFUSED}`);
    expect([await stg(), await history()]).toEqual([[], ["FAILED"]]);
  });
});

describe("query cards (owner 27 Nov): every card of a feed loads as one batch", () => {
  const cols = TLHIST_COLUMNS.map((c) => `"${c}"`).join(", ");
  const where = (codes: string) => `FROM "HISTORY_TLHIST" WHERE "JULIAN_MIS_DATE" = :julian_mis_date AND "TLBTCD" IN (${codes})`;
  const verified = (codes: string[]) => ({ column: "TLBTCD", rules: codes.map((code) => ({ code, sourceType: "HOST", transactionType: "KAI", verified: true })) });
  // card two reads a column of its own and maps remark from it
  const two = {
    id: "q2", name: "Fees", query: `SELECT ${cols}, 'fee' AS "KIND" ${where("4625")}`,
    mapping: HOST_BILLER_MAPPING.map((m) => (m.column === "remark" ? { column: "remark", expr: 'row.KIND + " " + trimmed(row.TLBTPN)' } : { ...m })),
  };
  const one = { id: "q1", name: "Payments", query: `SELECT ${cols} ${where("4624")}`, mapping: HOST_BILLER_MAPPING.map((m) => ({ ...m })) };
  const withCards = async (queries: NonNullable<ImportFeedSpec["queries"]>, codes = ["4624", "4625"]) => {
    const s: ImportFeedSpec = { ...spec, queries, codeRules: verified(codes) };
    [feed] = await db.update(importFeeds).set({ spec: s }).where(eq(importFeeds.id, feed.id)).returning() as [FeedRow];
    return s;
  };
  const remarks = async () => (await stagingSql().unsafe(`select transaction_code as code, remark from "${STAGING_SCHEMA}".stg_kai_host order by transaction_code`)) as { code: string; remark: string }[];

  it("two cards: the rows of both in the one table, each through its own mapping; one history row with the counts summed", async () => {
    const s = await withCards([one, two]);
    await dwh.insert([kaiRow(J), kaiRow(J, { TLBF16: 2 }), kaiRow(J, { TLBTCD: 4625, TLBF16: 3 }), kaiRow(J, { TLBTCD: 4733, TLBF16: 4 })]);
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    expect(await remarks()).toEqual([
      { code: "4624", remark: "KAI PAY 104655 X" }, { code: "4624", remark: "KAI PAY 104655 X" }, { code: "4625", remark: "fee KAI PAY 104655 X" },
    ]);
    const hs = await batchRows(staging(), "KAI_TLHIST", FILE);
    expect(hs.map((h) => [h.status, h.fileSize, h.totalRows, h.insertedRows])).toEqual([["IMPORTED", 3, 3, 3]]);
    expect(await checks()).toMatchObject([{ result: "imported", rows: 3, inserted: 3, replaced: 0 }]);
    // the batch's hash covers both cards, each line under its card's id
    const read = await readDate(dwh.connect(), READY_QUERY, s.queries!, D);
    if (!read.ready) throw new Error("not ready");
    expect(read.cards.map((c) => [c.id, c.rows.length])).toEqual([["q1", 2], ["q2", 1]]);
    expect(hs[0]!.fileHash).toBe(batchHash(read.cards));
    // the same content read again is the same batch
    expect(await processDate(db, feed, D, manual)).toBe("SKIPPED");
  });

  it("a feed of one card records import-host's hash of its query, unchanged by cards", async () => {
    await dwh.insert([kaiRow(J), kaiRow(J, { TLBF16: 2 })]);
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    const read = await readDate(dwh.connect(), READY_QUERY, spec.queries!, D);
    if (!read.ready) throw new Error("not ready");
    const [h] = await batchRows(staging(), "KAI_TLHIST", FILE);
    expect(h!.fileHash).toBe(contentHash(read.cards[0]!.columns, read.cards[0]!.rows));
  });

  it("a code two cards both read fails the date before anything is written, and says which", async () => {
    // saved around the check on save (it refuses this spec): a run must hold the line on its own
    await withCards([one, { ...two, name: "Wide", query: `SELECT ${cols}, 'fee' AS "KIND" ${where("4624, 4625")}` }]);
    await dwh.insert([kaiRow(J), kaiRow(J, { TLBTCD: 4625, TLBF16: 3 })]);
    expect(await processDate(db, feed, D, manual)).toBe("FAILED");
    expect(await remarks()).toEqual([]);
    const [h] = await batchRows(staging(), "KAI_TLHIST", FILE);
    const message = "A code read by two queries would load twice, so nothing was loaded: TLBTCD 4624 (Payments, Wide). Keep each code in one query.";
    expect([h!.status, h!.errorMessage]).toEqual(["FAILED", message]);
    expect((await checks()).at(-1)).toMatchObject({ result: "failed", rows: 3, message });
  });

  it("a card's invalid row is named by its card", async () => {
    await withCards([one, two]);
    await dwh.insert([kaiRow(J), kaiRow(J, { TLBTCD: 4625, TLBF16: 3, TLBDC1: "X" })]);
    expect(await processDate(db, feed, D, manual)).toBe("FAILED");
    expect((await checks()).at(-1)!.message).toBe('Validation failed: 1 of 2 rows invalid. First: Fees: drcr must be D or C, got "X"');
  });
});

describe("runJob", () => {
  // 2026-11-05 07:00 WIB: the pending dates run from the start date (2 Nov) to yesterday (4 Nov)
  const NOW = Date.parse("2026-11-05T00:00:00Z");
  const runs = () => db.select().from(importRuns).orderBy(asc(importRuns.startedAt), asc(importRuns.id));

  it("a scheduled run takes every pending date, writes one run row with its run time, and closes a run a dead worker left", async () => {
    await db.insert(importRuns).values({ id: Bun.randomUUIDv7(), feedId: feed.id, trigger: "schedule", status: "running", startedAt: new Date(NOW - 3_600_000) });
    await historyRow({ source: "KAI_TLHIST", date: "2026-11-02", status: "IMPORTED" });
    await dwh.insert([kaiRow(J)]); // 3 Nov loaded; 4 Nov not yet
    expect(await runJob(db, { feedId: feed.id, time: "06:30" }, NOW)).toEqual({ status: "done", message: "2 dates: 1 imported, 1 not ready." });
    const [dead, run] = await runs();
    expect([dead!.status, run!.status, run!.trigger, run!.dates, run!.scheduledFor?.toISOString()]).toEqual(["crashed", "done", "schedule", 2, "2026-11-04T23:30:00.000Z"]);
    expect((await db.select({ runId: importChecks.runId }).from(importChecks)).every((c) => c.runId === run!.id)).toBe(true);
  });

  it("a run with nothing to do still writes its row (an idle scheduler is not a missed one); a failed date makes the run failed", async () => {
    await historyRow({ source: "KAI_TLHIST", date: "2026-11-02", status: "IMPORTED" });
    await historyRow({ source: "KAI_TLHIST", date: "2026-11-03", status: "IMPORTED" });
    await historyRow({ source: "KAI_TLHIST", date: "2026-11-04", status: "FAILED" });
    expect(await runJob(db, { feedId: feed.id, time: "08:30" }, NOW)).toEqual({ status: "failed", message: "No date to do; still failed: 2026-11-04." });
    expect((await runs()).map((r) => [r.status, r.dates])).toEqual([["failed", 0]]);
  });

  it("a scheduled job of a feed whose scheduler went off does nothing; a manual one runs its dates; a missing table fails the run", async () => {
    await db.update(importFeeds).set({ schedulerOn: false }).where(eq(importFeeds.id, feed.id));
    expect(await runJob(db, { feedId: feed.id, time: "06:30" }, NOW)).toBeNull();
    await dwh.insert([kaiRow(J)]);
    expect(await runJob(db, { feedId: feed.id, dates: [D], dryRun: true, userId: null }, NOW)).toEqual({ status: "done", message: "1 date: 1 dry run." });
    await stagingSql().unsafe(`drop table "${STAGING_SCHEMA}".stg_kai_host`);
    expect((await runJob(db, { feedId: feed.id, dates: [D] }, NOW))!.message).toBe("The target table stg_kai_host doesn't exist in the staging database: create or adopt it.");
  });

  it("slotOf: the latest occurrence of the feed's crons once reached (a catch-up stands for the latest missed one)", () => {
    expect(slotOf(["30 6,8 * * *"], NOW)!.toISOString()).toBe("2026-11-04T23:30:00.000Z");
    expect(slotOf(["30 8 * * *"], NOW)!.toISOString()).toBe("2026-11-04T01:30:00.000Z");
    expect(slotOf(["30 8 * * *", "0 6 * * *"], NOW)!.toISOString()).toBe("2026-11-04T23:00:00.000Z");
    expect(slotOf([], NOW)).toBeNull();
  });
});
