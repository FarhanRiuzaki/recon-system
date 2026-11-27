// The comparison script's core: the engine's own load compares as the same; a changed staging value, a missing row
// and a changed DWH are each reported.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import type { ImportFeedSpec } from "@starterkit/shared/contracts/imports";
import { HOST_BILLER_COLUMNS, HOST_BILLER_DEDUPE, HOST_BILLER_MAPPING } from "@starterkit/shared/imports";
import { eq } from "drizzle-orm";
import { resetData } from "../../../../../test/helpers/app";
import { fakeDwh, KAI_QUERY, kaiRow, READY_QUERY } from "../../../../../test/helpers/dwh";
import { resetStaging, STAGING_SCHEMA, stagingSql } from "../../../../../test/helpers/staging";
import { encryptSecret } from "../../../../kernel/crypto";
import { db } from "../../../../kernel/db";
import { compareDate } from "../../compare";
import { type FeedRow, processDate } from "../../engine";
import { importConnections, importFeeds } from "../../schema";
import { staging } from "../../staging/pool";
import { createTable } from "../../staging/table";

const D = "2026-11-03";
const J = 2026307;
const spec: ImportFeedSpec = {
  kind: "db_host", historySource: "KAI_TLHIST", batchPrefix: "HISTORY_TLHIST", startDate: "2026-11-02", due: { time: "06:30", graceMinutes: 30 },
  queries: [{ id: "q1", name: "Query 1", query: KAI_QUERY, mapping: HOST_BILLER_MAPPING.map((m) => ({ ...m })) }], readinessQuery: READY_QUERY,
  table: { name: "stg_kai_host", columns: HOST_BILLER_COLUMNS.map((c) => ({ ...c })), dedupe: HOST_BILLER_DEDUPE.map((d) => ({ ...d })) },
  codeRules: { column: "TLBTCD", rules: [{ code: "4624", sourceType: "HOST", transactionType: "KAI", verified: true }] },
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
  await db.insert(importConnections).values({ id: Bun.randomUUIDv7(), scope: "host", engine: "mssql", options: {}, secretEnc: encryptSecret("p") });
  [feed] = await db.insert(importFeeds).values({ id: Bun.randomUUIDv7(), name: "KAI host", spec, tableState: "created" }).returning() as [FeedRow];
  await createTable(staging(), spec.table!);
});

describe("compareDate", () => {
  it("not ready, then no batch, then the same once loaded (every column, and the hash)", async () => {
    expect((await compareDate(db, feed, D)).result).toBe("not_ready");
    await dwh.insert([kaiRow(J), kaiRow(J, { TLBF16: 2, TLTXOK: "N" })]);
    expect((await compareDate(db, feed, D)).result).toBe("no_batch");
    await processDate(db, feed, D, { trigger: "manual" });
    expect(await compareDate(db, feed, D)).toEqual({ date: D, result: "same", dwhRows: 2, cards: [{ id: "q1", name: "Query 1", rows: 2 }], stagingRows: 2, hashSame: true, differences: [] });
  });

  it("a feed of two cards compares both against the one batch, and its hash over both", async () => {
    const q1 = spec.queries![0]!;
    const queries = [
      { ...q1, name: "Payments", query: KAI_QUERY.replace("IN (4624, 4625)", "IN (4624)") },
      { ...q1, id: "q2", name: "Fees", query: KAI_QUERY.replace("IN (4624, 4625)", "IN (4625)") },
    ];
    const codeRules = { column: "TLBTCD", rules: ["4624", "4625"].map((code) => ({ code, sourceType: "HOST", transactionType: "KAI", verified: true })) };
    [feed] = await db.update(importFeeds).set({ spec: { ...spec, queries, codeRules } }).where(eq(importFeeds.id, feed.id)).returning() as [FeedRow];
    await dwh.insert([kaiRow(J), kaiRow(J, { TLBTCD: 4625, TLBF16: 2 })]);
    await processDate(db, feed, D, { trigger: "manual" });
    expect(await compareDate(db, feed, D)).toEqual({
      date: D, result: "same", dwhRows: 2, cards: [{ id: "q1", name: "Payments", rows: 1 }, { id: "q2", name: "Fees", rows: 1 }], stagingRows: 2, hashSame: true, differences: [],
    });
  });

  it("reports a staging value that differs, a row staging lacks, and a DWH that changed since (the hash)", async () => {
    await dwh.insert([kaiRow(J), kaiRow(J, { TLBF16: 2 })]);
    await processDate(db, feed, D, { trigger: "manual" });
    await stagingSql().unsafe(`update "${STAGING_SCHEMA}".stg_kai_host set channel_id = 'X' where ref_number = '000000000002'`);
    await dwh.insert([kaiRow(J, { TLBF16: 3 })]);
    const r = await compareDate(db, feed, D);
    expect([r.result, r.hashSame, r.dwhRows, r.stagingRows]).toEqual(["differs", false, 3, 2]);
    expect(r.differences).toEqual([
      'Key ["2026-11-03","ABC123","50000","000000000002"]: channel_id is "6017" here, "X" in staging',
      'Key ["2026-11-03","ABC123","50000","000000000003"]: mapped from the DWH, not in the batch (another batch may hold it)',
    ]);
  });
});
