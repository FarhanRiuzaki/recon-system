// Revised source data (spec 2026-11-30 §8): a date read again is compared with its rows on the dedupe key, in one
// staging transaction, and only what changed is written; nothing is physically deleted. Prepare for revisions, Change
// dedupe key, and the dates a recon signed off (refused by run-plan, POST …/run and the engine), with the owner function
// seen by a production owner that doesn't bypass row level security.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import type { ImportDedupeDto, ImportFeedMonitorDto, ImportFeedSpec, ImportRunPlanDto, ImportTableStatusDto } from "@starterkit/shared/contracts/imports";
import { HOST_BILLER_COLUMNS, HOST_BILLER_DEDUPE, HOST_BILLER_MAPPING, SIGNED_OFF_REASON } from "@starterkit/shared/imports";
import { asc, eq, sql } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { asAppRole, ownedByNonBypassingRole } from "../../../../../test/helpers/app-role";
import { fakeDwh, KAI_QUERY, kaiRow, READY_QUERY } from "../../../../../test/helpers/dwh";
import { resetStaging, STAGING_SCHEMA, stagingSql } from "../../../../../test/helpers/staging";
import { encryptSecret } from "../../../../kernel/crypto";
import { db } from "../../../../kernel/db";
import { boss, QUEUES } from "../../../../kernel/jobs";
import { activity } from "../../../audit";
import { reconDays } from "../../../engine";
import { reconConfigs, reconSourceUses } from "../../../recon";
import { sources, sourceVersions } from "../../../sources";
import { spaces, withSpace } from "../../../spaces";
import { type FeedRow, PREPARE_FIRST, processDate, runPending } from "../../engine";
import { importChecks, importConnections, importFeeds } from "../../schema";
import { signedOffDates } from "../../signed-off";
import { batchRows, setRerun } from "../../staging/history";
import { staging } from "../../staging/pool";
import { changeDedupe, createTable } from "../../staging/table";

const D = "2026-11-03";
const J = 2026307;
const FILE = `HISTORY_TLHIST:${D}`;
const spec: ImportFeedSpec = {
  kind: "db_host", historySource: "KAI_TLHIST", batchPrefix: "HISTORY_TLHIST", startDate: "2026-11-02", due: { time: "06:30", graceMinutes: 30 },
  queries: [{ id: "q1", name: "Query 1", query: KAI_QUERY, mapping: HOST_BILLER_MAPPING.map((m) => ({ ...m })) }], readinessQuery: READY_QUERY,
  table: { name: "stg_kai_host", columns: HOST_BILLER_COLUMNS.map((c) => ({ ...c })), dedupe: HOST_BILLER_DEDUPE.map((d) => ({ ...d })) },
  codeRules: { column: "TLBTCD", rules: [{ code: "4624", sourceType: "HOST", transactionType: "KAI", verified: true }] },
  schedule: { crons: ["30 6,8 * * *"], maxMinutes: 30 },
};
/** The owner's key for the host feeds (spec §8): date + ref_id + ref_number; amount out (a corrected amount is a change). */
const OWNER_KEY = [{ column: "date", normalize: false }, { column: "ref_id", normalize: true }, { column: "ref_number", normalize: false }];

let dwh: Awaited<ReturnType<typeof fakeDwh>>;
let feed: FeedRow;
let sa: string;
beforeAll(async () => { dwh = await fakeDwh(); });
afterAll(() => dwh.restore());
beforeEach(async () => {
  await resetData();
  await resetStaging();
  dwh = await fakeDwh();
  await db.delete(importFeeds);
  await db.delete(importConnections);
  await db.delete(activity);
  await db.insert(importConnections).values({ id: Bun.randomUUIDv7(), scope: "host", engine: "mssql", options: { engine: "mssql", host: "dwh", port: 1433, database: "stg_host", user: "u", tls: false, connectTimeoutSeconds: 5, statementTimeoutSeconds: 60 }, secretEnc: encryptSecret("p") });
  [feed] = await db.insert(importFeeds).values({ id: Bun.randomUUIDv7(), name: "KAI host", spec, tableState: "created" }).returning() as [FeedRow];
  await createTable(staging(), spec.table!);
  sa = await signIn("superadmin");
});

const manual = { trigger: "manual" as const };
const T = `"${STAGING_SCHEMA}".stg_kai_host`;
type StgRow = { ref: string; uuid: string; created: string; updated: string; deleted: string | null; status: string; amount: string; h: string };
/** Every row of the table, deleted ones too, by ref_number. */
const stg = async (): Promise<StgRow[]> => (await stagingSql().unsafe(
  `select ref_number as ref, uuid::text as uuid, created_at::text as created, updated_at::text as updated, deleted_at::text as deleted, status, amount::text as amount, file_history_id::text as h from ${T} order by ref_number`,
)) as StgRow[];
const byRef = (rows: StgRow[]) => new Map(rows.map((r) => [r.ref, r]));
const ref = (n: number) => String(n).padStart(12, "0");
const lastCheck = async () => (await db.select().from(importChecks).orderBy(asc(importChecks.at), asc(importChecks.id))).at(-1)!;
const statuses = async () => (await batchRows(staging(), "KAI_TLHIST", FILE)).map((r) => r.status);
const acts = async () => (await db.select({ action: activity.action, after: activity.after }).from(activity).orderBy(asc(activity.at), asc(activity.id)));

describe("a date read again (revision)", () => {
  it("unchanged rows untouched, a changed one updated in place, a new one added, a missing one marked deleted, then brought back: uuids kept, nothing removed", async () => {
    await dwh.insert([1, 2, 3, 4].map((n) => kaiRow(J, { TLBF16: n })));
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    const first = byRef(await stg());
    const [v1] = await batchRows(staging(), "KAI_TLHIST", FILE);

    // the source corrects 2 (now Failed), drops 4 and adds 5
    await dwh.exec(`UPDATE "HISTORY_TLHIST" SET "TLTXOK" = 'N' WHERE "TLBF16" = 2`);
    await dwh.exec(`DELETE FROM "HISTORY_TLHIST" WHERE "TLBF16" = 4`);
    await dwh.insert([kaiRow(J, { TLBF16: 5 })]);
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    const second = byRef(await stg());
    const hs = await batchRows(staging(), "KAI_TLHIST", FILE);
    const v2 = hs.at(-1)!;
    expect(hs.map((h) => h.status)).toEqual(["SUPERSEDED", "IMPORTED"]);
    // history: import-host's columns (replaced_rows = updated + marked deleted); the full split on the check
    expect([v2.totalRows, v2.insertedRows, v2.replacedRows, v2.duplicateInFile, v2.alreadyInDb]).toEqual([4, 1, 2, 0, 0]);
    expect(await lastCheck()).toMatchObject({ result: "imported", rows: 4, inserted: 1, updated: 1, deleted: 1, unchanged: 2, replaced: null,
      message: "Revised: 1 updated, 1 added, 1 marked deleted, 2 the same; 0 duplicate in the batch, 0 already in the table." });
    expect(second.size).toBe(5); // nothing physically deleted
    for (const n of [1, 3]) expect(second.get(ref(n))).toEqual({ ...first.get(ref(n))!, h: v2.id }); // untouched but for the batch
    expect(second.get(ref(2))).toMatchObject({ uuid: first.get(ref(2))!.uuid, created: first.get(ref(2))!.created, status: "Failed", deleted: null, h: v2.id });
    expect(second.get(ref(2))!.updated > first.get(ref(2))!.updated).toBe(true);
    expect(second.get(ref(4))).toMatchObject({ uuid: first.get(ref(4))!.uuid, created: first.get(ref(4))!.created, status: "Success", h: v2.id });
    expect(second.get(ref(4))!.deleted).not.toBeNull();
    expect(second.get(ref(4))!.updated > first.get(ref(4))!.updated).toBe(true);
    expect(second.get(ref(5))).toMatchObject({ deleted: null, h: v2.id });
    expect(first.get(ref(1))!.h).toBe(v1!.id);

    // 4 is back at the source: brought back, the same uuid, deleted_at cleared, updated_at new
    await dwh.insert([kaiRow(J, { TLBF16: 4 })]);
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    const third = byRef(await stg());
    expect(await lastCheck()).toMatchObject({ inserted: 0, updated: 1, deleted: 0, unchanged: 4,
      message: "Revised: 1 updated (1 brought back), 0 added, 0 marked deleted, 4 the same; 0 duplicate in the batch, 0 already in the table." });
    expect(third.get(ref(4))).toMatchObject({ uuid: first.get(ref(4))!.uuid, created: first.get(ref(4))!.created, deleted: null });
    expect(third.get(ref(4))!.updated > second.get(ref(4))!.updated).toBe(true);
    for (const n of [1, 2, 3, 5]) expect(third.get(ref(n))!.updated).toBe(second.get(ref(n))!.updated);
    expect(new Set([...third.values()].map((r) => r.h)).size).toBe(1); // every row of the date belongs to the newest batch
  });

  it("a dry run counts what the revision would do and writes nothing", async () => {
    await dwh.insert([1, 2, 3].map((n) => kaiRow(J, { TLBF16: n })));
    await processDate(db, feed, D, manual);
    const before = await stg();
    await dwh.exec(`UPDATE "HISTORY_TLHIST" SET "TLTXOK" = 'N' WHERE "TLBF16" = 2`);
    await dwh.exec(`DELETE FROM "HISTORY_TLHIST" WHERE "TLBF16" = 3`);
    await dwh.insert([kaiRow(J, { TLBF16: 9 })]);
    expect(await processDate(db, feed, D, { trigger: "manual", dryRun: true })).toBe("DRY_RUN");
    expect(await lastCheck()).toMatchObject({ result: "dry_run", rows: 3, inserted: 1, updated: 1, deleted: 1, unchanged: 1 });
    expect([await stg(), await statuses()]).toEqual([before, ["IMPORTED"]]);
  });

  it("two different rows of one key fail the revision (the key isn't unique for this data); a first load keeps the first, as import-host", async () => {
    await dwh.insert([kaiRow(J, { TLBF16: 1 }), kaiRow(J, { TLBF16: 1, TLTXOK: "N" })]);
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    const before = await stg();
    expect(before.map((r) => r.status)).toEqual(["Success"]);
    await setRerun(staging(), "KAI_TLHIST", FILE);
    expect(await processDate(db, feed, D, manual)).toBe("FAILED");
    expect((await lastCheck()).message).toBe("The dedupe key isn't unique in this date's rows, so a revision can't tell which row is which: 1 key hold different rows "
      + "(date, ref_id, amount, ref_number: 2026-11-03 / ABC123 / 50000 / 000000000001). Change the dedupe key under Table and mapping to columns that tell this data's rows apart, then run the date again.");
    expect(await stg()).toEqual(before);
    expect(await statuses()).toEqual(["RERUN", "FAILED"]);
  });

  it("read again with nothing changed: no new version (its claim closed, saying why); after a Rerun the same rows make a new version over it", async () => {
    await dwh.insert([1, 2].map((n) => kaiRow(J, { TLBF16: n })));
    await processDate(db, feed, D, manual);
    const before = await stg();
    expect(await processDate(db, feed, D, { trigger: "manual", force: true })).toBe("SKIPPED");
    expect(await lastCheck()).toMatchObject({ result: "skipped", inserted: 0, updated: 0, deleted: 0, unchanged: 2,
      message: "No change: the source gives the same rows as the imported version. Nothing was written." });
    const hs = await batchRows(staging(), "KAI_TLHIST", FILE);
    expect(hs.map((h) => [h.status, h.totalRows, h.errorMessage])).toEqual([["IMPORTED", 2, null], ["SUPERSEDED", null, "No change: the source gives the same rows as the imported version. Nothing was written."]]);
    expect(await stg()).toEqual(before);
    await setRerun(staging(), "KAI_TLHIST", FILE);
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    expect(await statuses()).toEqual(["SUPERSEDED", "SUPERSEDED", "IMPORTED"]);
    expect(await lastCheck()).toMatchObject({ result: "imported", inserted: 0, updated: 0, deleted: 0, unchanged: 2 });
    expect((await stg()).map((r) => [r.uuid, r.updated])).toEqual(before.map((r) => [r.uuid, r.updated]));
  });
});

describe("a first load and the table's other dates", () => {
  it("a key marked deleted under one date and found in another date's first load is brought back (uuid kept), not skipped", async () => {
    await dwh.insert([1, 4].map((n) => kaiRow(J, { TLBF16: n })));
    await processDate(db, feed, D, manual);
    await dwh.exec(`DELETE FROM "HISTORY_TLHIST" WHERE "TLBF16" = 4`);
    await processDate(db, feed, D, manual);
    const gone = byRef(await stg()).get(ref(4))!;
    expect(gone.deleted).not.toBeNull();
    // the same transaction (same date column, ref_id, amount, ref_number) under the next MIS date
    await dwh.insert([kaiRow(J + 1, { TLBF16: 4 })]);
    expect(await processDate(db, feed, "2026-11-04", manual)).toBe("SUCCESS");
    const [b] = await batchRows(staging(), "KAI_TLHIST", "HISTORY_TLHIST:2026-11-04");
    const back = byRef(await stg()).get(ref(4))!;
    expect(back).toMatchObject({ uuid: gone.uuid, created: gone.created, deleted: null, h: b!.id });
    expect(back.updated > gone.updated).toBe(true);
    expect(await lastCheck()).toMatchObject({ result: "imported", inserted: 0, updated: 1, deleted: null,
      message: "1 brought back (marked deleted under another date); 0 duplicate in the batch, 0 already in the table." });
  });

  it("a load stamps its rows with the writer's clock taken under the table's writer lock, not the transaction's start", async () => {
    await dwh.insert([kaiRow(J, { TLBF16: 1 })]);
    const before = (await stagingSql().unsafe("select clock_timestamp()::text as t"))[0].t as string;
    await processDate(db, feed, D, manual);
    const [row] = await stg();
    expect(row!.created).toBe(row!.updated);
    expect(row!.updated > before).toBe(true);
  });
});

describe("Prepare for revisions", () => {
  beforeEach(async () => {
    // a table made before revisions (production's stg_kai_host, stg_garuda_host, stg_indovision_host)
    await stagingSql().unsafe(`ALTER TABLE ${T} DROP COLUMN deleted_at`);
  });
  const status = async () => (await (await call("GET", `/v1/imports/feeds/${feed.id}/table/status`, { token: sa })).json()) as ImportTableStatusDto;

  it("a first load still works; a revision fails saying to prepare; run-plan and POST …/run say it too; Prepare adds deleted_at once (idempotent, one entry); then it revises", async () => {
    await dwh.insert([kaiRow(J, { TLBF16: 1 })]);
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    await dwh.insert([kaiRow(J, { TLBF16: 2 })]);
    expect(await processDate(db, feed, D, manual)).toBe("FAILED");
    expect((await lastCheck()).message).toBe(PREPARE_FIRST);
    expect((await stagingSql().unsafe(`select count(*)::int as n from ${T}`))[0].n).toBe(1);
    expect(await status()).toEqual({ table: "stg_kai_host", exists: true, revisions: false });

    const plan = (await (await call("GET", `/v1/imports/feeds/${feed.id}/run-plan?dates=${D},2026-11-04`, { token: sa })).json()) as ImportRunPlanDto;
    expect(plan.plan).toEqual([{ date: D, plan: "retry" }, { date: "2026-11-04", plan: "load" }]);
    expect(plan.blocked).toBe(`${D} is already loaded. ${PREPARE_FIRST}`);
    const run = await call("POST", `/v1/imports/feeds/${feed.id}/run`, { token: sa, body: { dates: [D] } });
    expect([run.status, ((await run.json()) as { error: { message: string } }).error.message]).toEqual([409, `${D} is already loaded. ${PREPARE_FIRST}`]);

    // adopting a table made before revisions isn't refused for it: deleted_at may be missing
    expect(await (await call("POST", `/v1/imports/feeds/${feed.id}/table/adopt`, { token: sa })).json()).toMatchObject({ matches: true, differences: [] });

    const prep = () => call("POST", `/v1/imports/feeds/${feed.id}/table/revisions`, { token: sa });
    const once = await prep();
    expect([once.status, await once.json()]).toEqual([200, { table: "stg_kai_host", exists: true, revisions: true }]);
    expect(await status()).toEqual({ table: "stg_kai_host", exists: true, revisions: true });
    expect((await prep()).status).toBe(200);
    expect((await acts()).map((a) => [a.action, a.after])).toEqual([["import.table_adopt", { table: "stg_kai_host" }], ["import.table_revisions", { table: "stg_kai_host", column: "deleted_at" }]]);
    expect((await call("POST", `/v1/imports/feeds/${feed.id}/table/revisions`, { token: await signIn("viewer") })).status).toBe(403);
    expect((await call("POST", `/v1/imports/feeds/${Bun.randomUUIDv7()}/table/revisions`, { token: sa })).status).toBe(404);

    // the same content that failed: a forced run reads past the FAILED batch
    expect(await processDate(db, feed, D, { trigger: "manual", force: true })).toBe("SUCCESS");
    expect(await lastCheck()).toMatchObject({ inserted: 1, updated: 0, deleted: 0, unchanged: 1 });
  });

  it("refused for a table not created or adopted yet", async () => {
    await db.update(importFeeds).set({ tableState: "missing" }).where(eq(importFeeds.id, feed.id));
    const r = await call("POST", `/v1/imports/feeds/${feed.id}/table/revisions`, { token: sa });
    expect(r.status).toBe(409);
    expect(await acts()).toEqual([]);
  });
});

describe("Change dedupe key", () => {
  const put = (dedupe: unknown, token = sa) => call("PUT", `/v1/imports/feeds/${feed.id}/table/dedupe`, { token, body: { dedupe } });
  const indexDef = async () => ((await stagingSql().unsafe(`select indexdef from pg_indexes where schemaname = '${STAGING_SCHEMA}' and tablename = 'stg_kai_host' and indexdef ilike 'create unique index%' and indexname <> 'stg_kai_host_pkey'`)) as { indexdef: string }[]).map((r) => r.indexdef);

  it("rows that would clash under the new key (a deleted one too) are answered and nothing changes; once they don't, the index is swapped and a corrected amount is a change, not a new row", async () => {
    // one reference at two amounts: two transactions under the old key (amount in it), one under the owner's
    await dwh.insert([kaiRow(J, { TLBF16: 1 }), kaiRow(J, { TLBF16: 1, TLBF04: 7000000 }), kaiRow(J, { TLBF16: 2 })]);
    await processDate(db, feed, D, manual);
    await stagingSql().unsafe(`UPDATE ${T} SET deleted_at = now() WHERE amount = 70000`);
    const before = await indexDef();
    const r = (await (await put(OWNER_KEY)).json()) as ImportDedupeDto;
    expect([r.changed, r.clashes]).toEqual([false, [{ key: [D, "ABC123", ref(1)], rows: 2, dates: [D] }]]);
    expect(r.feed.spec.table!.dedupe).toEqual([...HOST_BILLER_DEDUPE]);
    expect(await indexDef()).toEqual(before);
    expect(await acts()).toEqual([]);

    await stagingSql().unsafe(`UPDATE ${T} SET ref_number = '000000000077' WHERE amount = 70000`);
    await dwh.exec(`DELETE FROM "HISTORY_TLHIST" WHERE "TLBF04" = 7000000`);
    const ok = (await (await put(OWNER_KEY)).json()) as ImportDedupeDto;
    expect([ok.changed, ok.clashes, ok.feed.spec.table!.dedupe]).toEqual([true, [], OWNER_KEY]);
    const [def, ...more] = await indexDef();
    expect(more).toEqual([]);
    expect(def).toContain("ux_stg_kai_host_dedupe");
    expect(def).toEndWith("upper(btrim((ref_id)::text)), ref_number)");
    expect(def).not.toContain("amount");
    expect((await acts()).map((a) => [a.action, a.after])).toEqual([["import.table_dedupe", { table: "stg_kai_host", dedupe: OWNER_KEY }]]);
    // the same key again: nothing, no entry
    expect(((await (await put(OWNER_KEY)).json()) as ImportDedupeDto).changed).toBe(false);
    expect(await acts()).toHaveLength(1);

    // the source corrects 2's amount: updated in place under the new key, its uuid kept
    [feed] = await db.select().from(importFeeds).where(eq(importFeeds.id, feed.id)) as [FeedRow];
    const two = byRef(await stg()).get(ref(2))!;
    await dwh.exec(`UPDATE "HISTORY_TLHIST" SET "TLBF04" = 5100000 WHERE "TLBF16" = 2`);
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    expect(byRef(await stg()).get(ref(2))).toMatchObject({ uuid: two.uuid, amount: "51000.00", deleted: null });
    expect(await lastCheck()).toMatchObject({ inserted: 0, updated: 1, unchanged: 1 });
  });

  it("safe to repeat: when staging already holds the new key's index (an answer lost after staging committed), the call finishes the change", async () => {
    await dwh.insert([kaiRow(J, { TLBF16: 1 })]);
    await processDate(db, feed, D, manual);
    expect(await changeDedupe(staging(), spec.table!, OWNER_KEY)).toEqual([]);
    const r = (await (await put(OWNER_KEY)).json()) as ImportDedupeDto;
    expect([r.changed, r.feed.spec.table!.dedupe]).toEqual([true, OWNER_KEY]);
    const defs = await indexDef();
    expect(defs).toHaveLength(1);
    expect(defs[0]).not.toContain("amount");
  });

  it("400 for a column the table doesn't have or one twice, 403 without import.manage, 404 for an unknown feed, 409 before the table exists", async () => {
    expect((await put([{ column: "nope", normalize: false }])).status).toBe(400);
    expect((await put([{ column: "date", normalize: false }, { column: "date", normalize: true }])).status).toBe(400);
    expect((await put([])).status).toBe(400);
    expect((await put(OWNER_KEY, await signIn("viewer"))).status).toBe(403);
    expect((await call("PUT", `/v1/imports/feeds/${Bun.randomUUIDv7()}/table/dedupe`, { token: sa, body: { dedupe: OWNER_KEY } })).status).toBe(404);
    await db.update(importFeeds).set({ tableState: "missing" }).where(eq(importFeeds.id, feed.id));
    expect((await put(OWNER_KEY)).status).toBe(409);
    expect(await acts()).toEqual([]);
  });
});

describe("a date signed off in a recon reading the table", () => {
  let S: string, src: string, cfg: string;
  /** A space whose published source reads stg_kai_host, dating its records by `field`, and a recon using it. */
  async function reader(field: string) {
    S = Bun.randomUUIDv7();
    await db.insert(spaces).values({ id: S, code: `s${S.slice(-6)}`, name: "CTOP ECRS" });
    src = Bun.randomUUIDv7();
    await db.insert(sources).values({ id: src, spaceId: S, code: "kai_host", name: "KAI HOST", kind: "db_watermark" });
    await db.insert(sourceVersions).values({ id: Bun.randomUUIDv7(), spaceId: S, sourceId: src, version: 1, status: "published",
      spec: { input: { kind: "db_watermark", table: "public.stg_kai_host" }, mapping: { business_date: { field } } } });
    cfg = Bun.randomUUIDv7();
    await db.insert(reconConfigs).values({ id: cfg, spaceId: S, code: "rekon_kai", name: "REKON KAI" });
    await db.insert(reconSourceUses).values({ spaceId: S, configId: cfg, sourceSpaceId: S, sourceId: src, field: "business_date", configName: "rekon_kai" });
  }
  const sign = (businessDate: string) => db.insert(reconDays).values({ spaceId: S, configId: cfg, businessDate, status: "signed", preparedAt: new Date(), signedAt: new Date() });
  const plan = async (dates: string) => (await (await call("GET", `/v1/imports/feeds/${feed.id}/run-plan?dates=${dates}`, { token: sa })).json()) as ImportRunPlanDto;

  beforeEach(async () => {
    // MIS date D's rows: date 3 Nov, business_date 4 Nov; MIS date 4 Nov's: date 4 Nov, business_date 5 Nov
    await dwh.insert([kaiRow(J, { TLBF16: 1 }), kaiRow(J + 1, { TLBF16: 2, TLBTDT: 41126 })]);
    expect(await processDate(db, feed, D, manual)).toBe("SUCCESS");
    expect(await processDate(db, feed, "2026-11-04", manual)).toBe("SUCCESS");
    const b = await boss();
    await b.deleteAllJobs?.(QUEUES.importsRun).catch(() => {});
  });

  it("by the source's business_date column: run-plan marks the date signed_off, POST …/run refuses it naming it, the engine writes nothing; the calendar can't choose it", async () => {
    await reader("business_date");
    await sign("2026-11-04"); // D's rows' business date
    expect((await plan(`${D},2026-11-04`)).plan).toEqual([{ date: D, plan: "signed_off" }, { date: "2026-11-04", plan: "revise" }]);
    const r = await call("POST", `/v1/imports/feeds/${feed.id}/run`, { token: sa, body: { dates: [D, "2026-11-04"] } });
    expect([r.status, ((await r.json()) as { error: { message: string } }).error.message]).toEqual([409, `${D}: ${SIGNED_OFF_REASON} Leave it out of the run.`]);
    expect((await acts()).map((a) => a.action)).toEqual([]);

    const before = await stg();
    await dwh.insert([kaiRow(J, { TLBF16: 3 })]);
    await setRerun(staging(), "KAI_TLHIST", FILE);
    expect(await processDate(db, feed, D, manual)).toBe("SKIPPED");
    expect(await lastCheck()).toMatchObject({ result: "skipped", message: `${SIGNED_OFF_REASON} Nothing was written.` });
    expect(await stg()).toEqual(before);
    const hs = await batchRows(staging(), "KAI_TLHIST", FILE);
    expect(hs.map((h) => h.status)).toEqual(["RERUN", "SUPERSEDED"]); // the rerun waits; the claim closed without a version

    const cal = (await (await call("GET", `/v1/imports/monitoring/feeds/${feed.id}?month=2026-11`, { token: sa })).json()) as ImportFeedMonitorDto;
    expect(cal.days.filter((d) => d.signedOff).map((d) => d.date)).toEqual([D]);
  });

  it("a scheduled run leaves a signed-off date set to rerun as it is (not read again on every run) and says so", async () => {
    await reader("business_date");
    await sign("2026-11-04");
    await setRerun(staging(), "KAI_TLHIST", FILE);
    const checksBefore = (await db.select().from(importChecks)).length;
    const r = await runPending(db, feed, { trigger: "schedule" }, Date.parse("2026-11-05T12:00:00+07:00"));
    expect(r.message).toBe(`1 date: 1 not ready; ${D} signed off in a recon, left for a rerun request there.`);
    expect((await db.select().from(importChecks)).length).toBe(checksBefore + 1); // 2 Nov only
    expect(await statuses()).toEqual(["RERUN"]);
  });

  it("a recon dating by another column isn't touched by that sign-off; one whose business date isn't a column counts the MIS date; a prepared (not signed) day doesn't count", async () => {
    await reader("date");
    await sign("2026-11-04"); // the MIS date 4 Nov's rows (date 4 Nov), not D's (date 3 Nov)
    expect((await plan(`${D},2026-11-04`)).plan).toEqual([{ date: D, plan: "revise" }, { date: "2026-11-04", plan: "signed_off" }]);
    await db.update(sourceVersions).set({ spec: { input: { kind: "db_watermark", table: "stg_kai_host" }, mapping: { business_date: { cel: "row.x" } } } }).where(eq(sourceVersions.sourceId, src));
    await db.update(reconDays).set({ businessDate: D }).where(eq(reconDays.configId, cfg));
    expect((await plan(`${D},2026-11-04`)).plan).toEqual([{ date: D, plan: "signed_off" }, { date: "2026-11-04", plan: "revise" }]);
    await db.update(reconDays).set({ status: "prepared", signedAt: null }).where(eq(reconDays.configId, cfg));
    expect((await plan(`${D},2026-11-04`)).plan).toEqual([{ date: D, plan: "revise" }, { date: "2026-11-04", plan: "revise" }]);
  });

  it("as a non-bypassing owner (production) the function still sees another space's sign-off, answers the pairs asked only, and leaves the caller's scope as it was", async () => {
    await reader("business_date");
    await sign("2026-11-04");
    const other = Bun.randomUUIDv7();
    await db.insert(spaces).values({ id: other, code: `o${other.slice(-6)}`, name: "Other" });
    let out: { signed: string[]; scope: string } | undefined;
    await db.transaction(async (outer) => {
      await ownedByNonBypassingRole(outer, "recon_table_days_signed(text, text[], date[])");
      out = await withSpace({ spaceIds: [other], userId: null }, async (tx) => {
        await asAppRole(tx);
        const signed = [...await signedOffDates(tx, "stg_kai_host", new Map([
          [D, [{ column: "", date: D }, { column: "business_date", date: "2026-11-04" }]],
          ["2026-11-04", [{ column: "", date: "2026-11-04" }, { column: "business_date", date: "2026-11-05" }]],
        ]))];
        const [s] = await tx.select({ s: sql<string>`current_setting('app.space_ids', true)` }).from(sql`(values (1)) v`);
        return { signed, scope: s!.s };
      }, outer);
      outer.rollback();
    }).catch(() => {});
    expect(out).toEqual({ signed: [D], scope: other });
    expect(await signedOffDates(db, "x';drop", new Map([[D, [{ column: "", date: D }]]]))).toEqual(new Set());
  });
});

describe("one writer per staging table", () => {
  it("a second feed on the same staging table is refused (409 duplicate)", async () => {
    const r = await call("POST", "/v1/imports/feeds", { token: sa, body: { name: "KAI host 2", spec: { ...spec, historySource: "KAI2_TLHIST", batchPrefix: "KAI2_TLHIST" } } });
    expect([r.status, ((await r.json()) as { error: { message: string } }).error.message]).toEqual([409, "Another feed already loads this staging table. A table has one feed, so its rows have one writer."]);
  });

  it("Adopt lists a trigger on the table: it could change rows a revision leaves untouched", async () => {
    await stagingSql().unsafe(`CREATE FUNCTION "${STAGING_SCHEMA}".touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$`);
    await stagingSql().unsafe(`CREATE TRIGGER stg_touch BEFORE UPDATE ON ${T} FOR EACH ROW EXECUTE FUNCTION "${STAGING_SCHEMA}".touch()`);
    try {
      const r = await (await call("POST", `/v1/imports/feeds/${feed.id}/table/adopt`, { token: sa })).json() as { matches: boolean; differences: string[] };
      expect(r.matches).toBe(false);
      expect(r.differences).toEqual([expect.stringContaining("The table has a trigger stg_touch")]);
    } finally {
      await stagingSql().unsafe(`DROP TABLE ${T}`);
      await stagingSql().unsafe(`DROP FUNCTION "${STAGING_SCHEMA}".touch()`);
    }
  });
});
