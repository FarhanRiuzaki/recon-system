// The ingest pipeline end to end, every handler run as the app role (appRoleDb: row level security on, as the worker's
// workerDb), against files in the test inbox and tables in `<test database>_src`:
// - KSEI ACT two days (docs/recon/ksei-sample-data.md): file inbox and Medallion snapshot, counts and quarantine.
// - Review Focus 1–5 (plan 2): a resent file, a snapshot failing halfway, tied timestamps and late commits, a source
//   whose columns changed, and space isolation through the handlers.
// - Carry-overs: a repeated page before "did not move", a nullable watermark, mutable versions, partitions.
import { afterAll, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { SourceSpec } from "@starterkit/shared/contracts/sources";
import type { SQL } from "bun";
import { utils as xlsxUtils, write as xlsxWrite } from "xlsx";
import { mkdir, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { and, asc, count, eq, isNotNull, sql } from "drizzle-orm";
import { DEFAULTS, synthPair } from "../../../../../scripts/spikes/synth";
import { appRoleDb } from "../../../../../test/helpers/app-role";
import { dropPartitions, partitionsOf, truncateAll, xmins } from "../../../../../test/helpers/db";
import { sourceDb } from "../../../../../test/helpers/source-db";
import { encryptSecret } from "../../../../kernel/crypto";
import { db } from "../../../../kernel/db";
import { refusalStats, resetRefusalStats, retryDefaults } from "../../../../kernel/db-retry";
import { log } from "../../../../kernel/log";
import { calendars, sourceConnections, sources, sourceVersions } from "../../../sources";
import { reconConfigs, reconSourceUses } from "../../../recon";
import { reconDays } from "../../../engine";
import { spaces, withSpace } from "../../../spaces";
import { type Connector, ConnectorError, connectorOver, type Driver, retryingConnect, type Row, type Secret } from "../../connectors";
import { postgresDriver } from "../../connectors/postgres";
import { quarantineRows, rawRows, records, sourceCursors, sourceDayCounts, sourceDeliveries, sourceFiles, sourcePulls, sourceSnapshots } from "../../schema";
import { currentRecord, ensureIngestPartitions, ingestFile, ingestHooks, type InboxFile, pullSource, scanSource, snapshotSource } from "../../service";
import { todayIn } from "../../rules";
import { KSEI_FILE, ksei } from "../unit/fixtures";

type Probe = Awaited<ReturnType<typeof appRoleDb>>;
type Src = { spaceId: string; sourceId: string; versionId: string };

let probe: Probe, src: SQL, secret: Secret;
const ROOT = process.env.INBOX_ROOTS!.split(",")[0]!;
const DIR = path.join(ROOT, `pipeline-${Bun.randomUUIDv7()}`);
const A = Bun.randomUUIDv7(), B = Bun.randomUUIDv7();
const D = "2026-11-02", D1 = "2026-11-03";
const LATER = () => Date.now() + 61_000; // past the 60 s a file must stay unchanged
const defaultHooks = { ...ingestHooks };

const sid = (n: number) => `TSTSID0000000${String(n).padStart(2, "0")}`;
const kseiLine = (n: number) => ["A1", "B1", `TSTSRE${String(n).padStart(3, "0")}`, "D4", "E5", "F6", "G7", "H8", "I9", "J10", "K11", "L12", sid(n), "N14"].join("|");

/** A source of `spaceId` with version 1 published (and a connection to `<test>_src` for a database source). */
async function source(spaceId: string, spec: SourceSpec): Promise<Src> {
  const sourceId = Bun.randomUUIDv7(), versionId = Bun.randomUUIDv7();
  await db.insert(sources).values({ id: sourceId, spaceId, code: `s-${sourceId.slice(-12)}`, name: "S", kind: spec.input.kind });
  await db.insert(sourceVersions).values({ id: versionId, spaceId, sourceId, version: 1, status: "published", spec, specHash: "h", makerId: A, publishedAt: new Date() });
  if (spec.input.kind !== "file_inbox") {
    await db.insert(sourceConnections).values({ spaceId, sourceId, engine: "postgres", secretEnc: encryptSecret(JSON.stringify(secret)), options: { tls: false, connectTimeoutSeconds: 5 } });
  }
  return { spaceId, sourceId, versionId };
}
const scope = (s: Src) => ({ spaceId: s.spaceId, sourceId: s.sourceId });
const kseiSpec = (o: Partial<SourceSpec["input"]> = {}): SourceSpec => ({ ...ksei(), input: { ...(ksei().input as object), path: DIR, ...o } as SourceSpec["input"] });

/** Current records of `s` (a snapshot's while it is active, a mutable row's latest), counted by the superuser. */
const current = async (s: Src, date?: string) => (await db.transaction((tx) => tx.select({ n: count() }).from(records)
  .where(and(eq(records.sourceId, s.sourceId), date ? eq(records.businessDate, date) : undefined, currentRecord(tx)))))[0]!.n;
const allRecords = async (s: Src) => (await db.select({ n: count() }).from(records).where(eq(records.sourceId, s.sourceId)))[0]!.n;
const quarantined = (s: Src) => db.select({ line: quarantineRows.lineNo, reasons: quarantineRows.reasons }).from(quarantineRows)
  .where(eq(quarantineRows.sourceId, s.sourceId)).orderBy(asc(quarantineRows.lineNo));
const filesOf = (s: Src) => db.select().from(sourceFiles).where(eq(sourceFiles.sourceId, s.sourceId)).orderBy(asc(sourceFiles.receivedAt), asc(sourceFiles.id));
const statusOf = async (s: Src) => (await db.select({ status: sources.status }).from(sources).where(eq(sources.id, s.sourceId)))[0]!.status;
const cursorOf = async (s: Src) => (await db.select().from(sourceCursors).where(eq(sourceCursors.sourceId, s.sourceId)))[0];

/**
 * The oracle of the day counters the pipeline keeps (sourceDayCounts): count(*) of `s`'s current records per business
 * date and of its quarantined lines per date (a pulled line on the Asia/Jakarta day it arrived), as the read model
 * counted before. Zero counters (a date whose records were all replaced) are left out of both.
 */
async function expectCounters(s: Src) {
  const lineDate = sql<string>`coalesce(${quarantineRows.businessDate}, (${quarantineRows.createdAt} at time zone 'Asia/Jakarta')::date)::text`;
  const oracle = await db.transaction(async (tx) => [
    ...(await tx.select({ date: records.businessDate, n: count() }).from(records).where(and(eq(records.sourceId, s.sourceId), currentRecord(tx))).groupBy(records.businessDate))
      .map((r) => `records ${r.date} ${r.n}`),
    ...(await tx.select({ date: lineDate, n: count() }).from(quarantineRows).where(eq(quarantineRows.sourceId, s.sourceId)).groupBy(sql`1`))
      .map((r) => `quarantined ${r.date} ${r.n}`),
  ].sort());
  const kept = (await db.select().from(sourceDayCounts).where(eq(sourceDayCounts.sourceId, s.sourceId))).filter((c) => c.n !== 0)
    .map((c) => `${c.kind} ${c.businessDate} ${c.n}`).sort();
  expect(kept).toEqual(oracle);
  return kept;
}

/** Writes `name` in the inbox folder; `at` = its modification time (a resend is a new arrival). */
async function put(name: string, text: string | Uint8Array, at = new Date()) {
  await writeFile(path.join(DIR, name), text);
  await utimes(path.join(DIR, name), at, at);
}
/** Scans the inbox of `s` and ingests every new complete file, one after the other. */
async function deliver(s: Src): Promise<string[]> {
  const out: string[] = [];
  for (const f of await scanSource(scope(s), probe, LATER())) out.push(await ingestFile(scope(s), f, probe));
  return out;
}

beforeAll(async () => {
  probe = await appRoleDb();
  ({ sql: src, secret } = await sourceDb());
  await src.unsafe(`
    drop table if exists medallion, bifast, chg, nulls_wm, mut, mutd, mutday;
    create table medallion (business_date date not null, sid text not null, sre text, fail boolean not null default false);
    create table bifast (id bigint generated always as identity primary key, updated_at timestamptz not null, ext_ref text not null, account_ref text not null, amount numeric(18,2) not null, event_time timestamptz not null);
    create table chg (id bigint generated always as identity primary key, updated_at timestamptz not null, ref text not null, amt numeric(18,2), extra text);
    create table nulls_wm (id bigint generated always as identity primary key, updated_at timestamptz, ref text not null);
    create table mut (id bigint primary key, updated_at timestamptz not null, ref text not null, status text not null);
    create table mutd (id bigint primary key, updated_at timestamptz not null, ref text not null, status text not null, deleted_at timestamptz);
    create table mutday (id bigint primary key, updated_at timestamptz not null, ref text not null, status text not null, deleted_at timestamptz, day date not null);
  `);
});
afterAll(async () => {
  await probe.$client.close();
  await src.close();
  await rm(DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  Object.assign(ingestHooks, defaultHooks);
  await truncateAll();
  await rm(DIR, { recursive: true, force: true });
  await mkdir(DIR, { recursive: true });
  await db.insert(spaces).values([{ id: A, code: "a", name: "A" }, { id: B, code: "b", name: "B" }]);
  await db.insert(calendars).values({ id: Bun.randomUUIDv7(), code: "id-default", name: "Default", weekend: [6, 7], holidays: [] });
  await src.unsafe("truncate medallion, chg, nulls_wm, mut, mutd, mutday; truncate bifast restart identity");
});

// ------------------------------------------------------------------------------------------------ KSEI two days
// no ORDER BY: the cursor reads in heap order, so a bad row late in it breaks a page after earlier pages were stored
const MEDALLION_QUERY = "select sid, sre, business_date from medallion where business_date = :business_date and 1 / (case when fail then 0 else 1 end) = 1";
const medallionSpec = (): SourceSpec => ({
  fields: [
    { name: "sid", type: "string", nullable: false, trim: true },
    { name: "sre", type: "string", nullable: true, trim: true },
    { name: "business_date", type: "date", nullable: false, trim: true },
  ],
  mapping: { business_date: { field: "business_date" }, account_ref: { field: "sid" }, attrs: { sre: { field: "sre" } } },
  derive: {}, key_fields: ["sid"], mutable: false, calendar: "id-default",
  input: { kind: "db_snapshot", query: MEDALLION_QUERY, schedule: "0 6 * * *" },
});
async function medallion(date: string, sids: number[], doubleS10 = false) {
  for (const n of sids) await src`insert into medallion (business_date, sid, sre) values (${date}::date, ${sid(n)}, ${`TSTSRE${String(n).padStart(3, "0")}`})`;
  if (doubleS10) await src`insert into medallion (business_date, sid, sre) values (${date}::date, ${sid(10)}, 'TSTSRE010A'), (${date}::date, ${sid(10)}, 'TSTSRE010B')`;
}

describe("KSEI ACT, day D and D+1 (ksei-sample-data.md)", () => {
  it("D: the file gives 10 records and 2 quarantined lines with a reason per column; the snapshot keeps both S10 rows; D+1 adds 9 and 9", async () => {
    const k = await source(A, kseiSpec());
    await put("act20261102.txt", KSEI_FILE);
    expect(await deliver(k)).toEqual(["ingested"]);
    expect(await current(k, D)).toBe(10);
    expect(await quarantined(k)).toEqual([
      { line: 11, reasons: { _row: "Expected 14 columns, got 13" } },
      { line: 12, reasons: { sid: "sid is required" } },
    ]);
    expect(await filesOf(k)).toMatchObject([{ name: "act20261102.txt", status: "ingested", version: 1, businessDate: D, rowsTotal: 12, rowsOk: 10, rowsNew: 10, rowsQuarantined: 2 }]);
    expect(await deliver(k)).toEqual([]); // the same arrival is not picked up twice

    const m = await source(A, medallionSpec());
    await medallion(D, [1, 2, 3, 4, 5, 6, 7, 8, 11], true);
    expect(await snapshotSource(scope(m), D, probe)).toBe("active");
    expect(await current(m, D)).toBe(11);
    const s10 = await db.select({ sre: records.attrs }).from(records).where(and(eq(records.sourceId, m.sourceId), eq(records.accountRef, sid(10))));
    expect(s10.map((r) => (r.sre as { sre: string }).sre).sort()).toEqual(["TSTSRE010A", "TSTSRE010B"]);

    await put("act20261103.txt", [1, 2, 3, 4, 5, 6, 7, 8, 11].map(kseiLine).join("\n") + "\n");
    expect(await deliver(k)).toEqual(["ingested"]);
    await medallion(D1, [1, 2, 3, 4, 5, 6, 7, 8, 11]);
    expect(await snapshotSource(scope(m), D1, probe)).toBe("active");
    expect([await current(k, D), await current(k, D1), await current(m, D), await current(m, D1)]).toEqual([10, 9, 11, 9]);
    const c = await cursorOf(k);
    expect(c?.completeThrough?.toISOString()).toBe("2026-11-03T17:00:00.000Z"); // the end of D+1 in Asia/Jakarta
    expect(await expectCounters(k)).toEqual([`quarantined ${D} 2`, `records ${D} 10`, `records ${D1} 9`]);
    expect(await expectCounters(m)).toEqual([`records ${D} 11`, `records ${D1} 9`]);
  });
});

// ------------------------------------------------------------------------------------------------ Review Focus 1
describe("the file reader's kinds, end to end (DEC-058)", () => {
  const str = (name: string, nullable = true) => ({ name, type: "string" as const, nullable, trim: true });
  const twoCols = (format: SourceSpec["input"] extends infer I ? I extends { kind: "file_inbox"; format: infer F } ? F : never : never): SourceSpec => ({
    ...kseiSpec(), fields: [str("sre"), str("sid", false)], mapping: { business_date: { cel: "file_date" }, account_ref: { field: "sid" }, attrs: { sre: { field: "sre" } } }, key_fields: ["sid"],
    input: { ...(kseiSpec().input as object), pattern: "*", format } as SourceSpec["input"],
  });
  const accounts = async (s: Src) => (await db.select({ a: records.accountRef, attrs: records.attrs }).from(records).where(eq(records.sourceId, s.sourceId)).orderBy(asc(records.accountRef)));

  it("a fixed-length file", async () => {
    const k = await source(A, twoCols({ kind: "fixed_width", encoding: "utf-8", header: false, columns: [{ start: 1, length: 6 }, { start: 7, length: 15 }] }));
    await put("fx20261102.txt", "SRE001TSTSID000000001\nSRE002TSTSID000000002\n");
    expect(await deliver(k)).toEqual(["ingested"]);
    expect((await accounts(k)).map((r) => r.a)).toEqual(["TSTSID000000001", "TSTSID000000002"]);
  });

  it("an Excel workbook, its sheet by pattern, its header skipped", async () => {
    const k = await source(A, twoCols({ kind: "excel", sheet: { kind: "pattern", pattern: "ACT*" }, header: true }));
    const wb = xlsxUtils.book_new();
    xlsxUtils.book_append_sheet(wb, xlsxUtils.aoa_to_sheet([["x"]]), "Summary");
    xlsxUtils.book_append_sheet(wb, xlsxUtils.aoa_to_sheet([["sre", "sid"], ["SRE001", "TSTSID000000001"], ["SRE002", "TSTSID000000002"]]), "ACT 02");
    await put("xl20261102.xlsx", new Uint8Array(xlsxWrite(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer));
    expect(await deliver(k)).toEqual(["ingested"]);
    expect((await accounts(k)).map((r) => r.a)).toEqual(["TSTSID000000001", "TSTSID000000002"]);
  });

  it("header and detail lines: each detail carries its header's merchant; the trailer is skipped", async () => {
    const spec: SourceSpec = {
      ...kseiSpec(), fields: [str("hdr_01"), str("merchant"), str("hdr_03"), str("col_01"), str("sid", false), str("amt")],
      mapping: { business_date: { cel: "file_date" }, account_ref: { field: "sid" }, attrs: { merchant: { field: "merchant" } } }, key_fields: ["sid"],
      input: { ...(kseiSpec().input as object), pattern: "*", format: { kind: "delimited", delimiter: "|", quote: '"', header: false, encoding: "utf-8",
        records: { marker: { kind: "column", index: 0 }, types: [{ code: "H", role: "header", count: 3 }, { code: "D", role: "detail", count: 3 }, { code: "T", role: "skip", count: 2 }] } } } as SourceSpec["input"],
    };
    const k = await source(A, spec);
    await put("hd20261102.txt", "H|M01|20261102\nD|TSTSID000000001|100\nD|TSTSID000000002|200\nH|M02|20261102\nD|TSTSID000000003|50\nT|3\n");
    expect(await deliver(k)).toEqual(["ingested"]);
    expect((await accounts(k)).map((r) => [r.a, (r.attrs as { merchant: string }).merchant])).toEqual([["TSTSID000000001", "M01"], ["TSTSID000000002", "M01"], ["TSTSID000000003", "M02"]]);
  });
});

describe("Review Focus 1: a file sent again", () => {
  it("the same content is rejected and changes no count; the same name with new content is the next version", async () => {
    const k = await source(A, kseiSpec());
    await put("act20261102.txt", KSEI_FILE, new Date(Date.now() - 3_600_000));
    expect(await deliver(k)).toEqual(["ingested"]);
    await put("act20261102.txt", KSEI_FILE); // resent: same bytes, a new arrival
    expect(await deliver(k)).toEqual(["rejected"]);
    expect([await current(k), (await quarantined(k)).length]).toEqual([10, 2]);
    const [first, again] = await filesOf(k);
    expect(again).toMatchObject({ status: "rejected", reason: "Same file already ingested", versionOf: first!.id, sha256: first!.sha256, rowsNew: 0 });

    const v2 = [...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(kseiLine), kseiLine(13), kseiLine(14)].join("\n") + "\n";
    await put("act20261102.txt", v2, new Date(Date.now() + 1000));
    expect(await deliver(k)).toEqual(["ingested"]);
    expect((await filesOf(k))[2]).toMatchObject({ status: "ingested", version: 2, versionOf: first!.id, rowsOk: 12, rowsNew: 2, rowsQuarantined: 0 });
    expect(await current(k)).toBe(12);
  });

  it("a quote never closed fails the whole file: nothing of it is written, the reason is kept", async () => {
    const k = await source(A, kseiSpec({ format: { kind: "delimited", delimiter: "|", quote: '"', header: false, encoding: "utf-8" } } as never));
    await put("act20261104.txt", `${kseiLine(1)}\n"${kseiLine(2)}\n${kseiLine(3)}\n`);
    expect(await deliver(k)).toEqual(["failed"]);
    expect([await allRecords(k), (await quarantined(k)).length]).toEqual([0, 0]);
    expect((await filesOf(k))[0]).toMatchObject({ status: "failed", reason: "Quote not closed (line 2)" });
    expect(await statusOf(k)).toBe("active"); // a broken file is the file's fault, not a schema change
  });
});

// ------------------------------------------------------------------------------------------------ Review Focus 2
describe("Review Focus 2: a snapshot that fails halfway", () => {
  it("leaves the date's active snapshot whole; the failed one is kept as failed; the next good one supersedes", async () => {
    const m = await source(A, medallionSpec());
    await medallion(D, [1, 2, 3, 4, 5, 6, 7, 8, 11], true);
    expect(await snapshotSource(scope(m), D, probe)).toBe("active");
    // the re-pull reads 5 rows a page and breaks on S07, which its UPDATE moved to the end of the heap
    ingestHooks.connect = (c) => {
      const real = defaultHooks.connect(c);
      return { ...real, pullSnapshot: (q, d, o) => real.pullSnapshot(q, d, { ...o, chunk: 5 }) };
    };
    await src`update medallion set fail = true where sid = ${sid(7)}`;
    expect(await snapshotSource(scope(m), D, probe)).toBe("failed");
    const snaps = () => db.select({ status: sourceSnapshots.status, rows: sourceSnapshots.rows }).from(sourceSnapshots)
      .where(eq(sourceSnapshots.sourceId, m.sourceId)).orderBy(asc(sourceSnapshots.startedAt), asc(sourceSnapshots.id));
    expect(await snaps()).toEqual([{ status: "active", rows: 11 }, { status: "failed", rows: 10 }]); // two pages stored, then S07 broke the query (its UPDATE moved it to the end)
    expect(await current(m, D)).toBe(11);
    expect(await statusOf(m)).toBe("active");
    expect((await cursorOf(m))?.lastError).toBe(`Snapshot ${D}: The database refused the query (22012).`);

    await src`update medallion set fail = false`;
    await src`delete from medallion where sid = ${sid(11)}`;
    expect(await snapshotSource(scope(m), D, probe)).toBe("active");
    expect((await snaps()).map((s) => s.status)).toEqual(["superseded", "failed", "active"]);
    expect(await current(m, D)).toBe(10);
    expect(await expectCounters(m)).toEqual([`records ${D} 10`]); // the failed snapshot's 10 loaded rows never counted
  });

  it("a query that answers no rows never replaces a date that has data; with no active one, an empty snapshot activates", async () => {
    const m = await source(A, medallionSpec());
    await medallion(D, [1, 2, 3]);
    expect(await snapshotSource(scope(m), D, probe)).toBe("active");
    await src`delete from medallion`;
    expect(await snapshotSource(scope(m), D, probe)).toBe("failed");
    const of = (date: string) => db.select({ status: sourceSnapshots.status, error: sourceSnapshots.error }).from(sourceSnapshots)
      .where(and(eq(sourceSnapshots.sourceId, m.sourceId), eq(sourceSnapshots.businessDate, date))).orderBy(asc(sourceSnapshots.startedAt), asc(sourceSnapshots.id));
    expect(await of(D)).toEqual([{ status: "active", error: null }, { status: "failed", error: "The pull returned no rows; the active snapshot was kept." }]);
    expect(await current(m, D)).toBe(3);
    expect((await cursorOf(m))?.lastError).toBe(`Snapshot ${D}: The pull returned no rows; the active snapshot was kept.`);
    expect(await snapshotSource(scope(m), D1, probe)).toBe("active");
    expect(await of(D1)).toEqual([{ status: "active", error: null }]);
  });

  it("a mutable snapshot source (refused at save; here written straight to the table) never supersedes the active rows while loading", async () => {
    const m = await source(A, { ...medallionSpec(), mutable: true });
    await medallion(D, [1, 2, 3, 4, 5, 6, 7, 8, 11], true);
    expect(await snapshotSource(scope(m), D, probe)).toBe("active");
    await src`update medallion set sre = sre || 'X'`; // every row changed: a mutable source would supersede each key
    await src`update medallion set fail = true where sid = ${sid(7)}`;
    ingestHooks.connect = (c) => {
      const real = defaultHooks.connect(c);
      return { ...real, pullSnapshot: (q, d, o) => real.pullSnapshot(q, d, { ...o, chunk: 5 }) };
    };
    expect(await snapshotSource(scope(m), D, probe)).toBe("failed");
    expect(await current(m, D)).toBe(11);
    const superseded = await db.select({ n: count() }).from(records).where(and(eq(records.sourceId, m.sourceId), isNotNull(records.supersededBy)));
    expect(superseded[0]!.n).toBe(0);
  });

  it("a closed day is not pulled again (Plan 5: rerun with approval)", async () => {
    const m = await source(A, medallionSpec());
    ingestHooks.dayClosed = async () => true;
    expect(await snapshotSource(scope(m), D, probe)).toBe("day_closed");
    expect((await db.select().from(sourceSnapshots)).length).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------ Review Focus 3
const bifastSpec = (o: { lookback?: number; chunk?: number } = {}): SourceSpec => ({
  fields: [
    { name: "ext_ref", type: "string", nullable: false, trim: true },
    { name: "account_ref", type: "string", nullable: false, trim: true },
    { name: "amount", type: "decimal", nullable: false, trim: true, format: { scale: 2 } },
    { name: "event_time", type: "datetime", nullable: false, trim: true },
  ],
  mapping: { business_date: { field: "event_time" }, event_time: { field: "event_time" }, amount_minor: { field: "amount" }, ext_ref: { field: "ext_ref" }, account_ref: { field: "account_ref" }, attrs: {} },
  derive: {}, key_fields: [], mutable: false, calendar: "id-default",
  input: { kind: "db_watermark", table: "public.bifast", watermark: { column: "updated_at", id_columns: ["id"] }, lookback_seconds: o.lookback ?? 120, chunk: o.chunk ?? 7 },
});

describe("Review Focus 3: tied timestamps and late commits (BI-FAST synthetic, synth.ts)", () => {
  it("keyset + lookback + dedup: every row once across pulls, none lost, none twice", async () => {
    const { a } = synthPair({ ...DEFAULTS, rows: 120, seed: 7, date: "2026-11-19" });
    const insert = async (rows: typeof a, updatedAt: (i: number) => string) => {
      for (const [i, r] of rows.entries()) {
        await src`insert into bifast (updated_at, ext_ref, account_ref, amount, event_time)
          values (${updatedAt(i)}::timestamptz, ${r.ext_ref}, ${r.account_ref}, ${(Number(r.amount_minor) / 100).toFixed(2)}::numeric, ${r.event_time.toISOString()}::timestamptz)`;
      }
    };
    // 9 rows share each timestamp, 37 µs apart: ties cross every 7-row page
    const tick = (i: number) => `2026-11-19T01:00:00.${String(37 * Math.floor(i / 9)).padStart(6, "0")}Z`;
    const first = a.slice(0, 80), late = a.slice(80, 100), fresh = a.slice(100);
    await insert(first, (i) => tick(i));
    const s = await source(A, bifastSpec());
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await current(s)).toBe(first.length);
    expect((await cursorOf(s))!.watermark).toBe("2026-11-19T01:00:00.000296Z");
    // transactions that committed late: timestamps at and under the watermark (inside the 120 s lookback), then new ones
    await insert(late, (i) => (i % 2 ? "2026-11-19T01:00:00.000296Z" : "2026-11-19T01:00:00.000100Z"));
    await insert(fresh, (i) => `2026-11-19T01:00:05.${String(i).padStart(3, "0")}Z`);
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await pullSource(scope(s), probe)).toBe("pulled"); // nothing new: the lookback pages come again, dedup drops them
    const [{ n: rows }] = await src`select count(*)::int as n from bifast`;
    expect(await current(s)).toBe(rows);
    expect(await allRecords(s)).toBe(rows);
    const c = await cursorOf(s);
    const ms = String(fresh.length - 1).padStart(3, "0"); // the newest row: microsecond text from the source, as written
    expect(c).toMatchObject({ lastError: null, watermark: `2026-11-19T01:00:05.${ms}000Z` });
    expect(c!.completeThrough!.toISOString()).toBe(`2026-11-19T00:58:05.${ms}Z`); // watermark − lookback
    expect((await expectCounters(s)).reduce((n, x) => n + Number(x.split(" ")[2]), 0)).toBe(rows);
  });

  it("each pull leaves its history row: new with its counts, nothing new, failed with the reason (source_pulls)", async () => {
    const { a } = synthPair({ ...DEFAULTS, rows: 5, seed: 3, date: "2026-11-19" });
    for (const [i, r] of a.entries()) {
      await src`insert into bifast (updated_at, ext_ref, account_ref, amount, event_time)
        values (${`2026-11-19T01:00:0${i}Z`}::timestamptz, ${r.ext_ref}, ${r.account_ref}, ${(Number(r.amount_minor) / 100).toFixed(2)}::numeric, ${r.event_time.toISOString()}::timestamptz)`;
    }
    const s = await source(A, bifastSpec({ lookback: 0 }));
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    ingestHooks.connect = () => { throw new ConnectorError("host", null, "Can't reach the source database."); };
    expect(await pullSource(scope(s), probe)).toBe("failed");
    const pulls = await db.select().from(sourcePulls).where(eq(sourcePulls.sourceId, s.sourceId)).orderBy(asc(sourcePulls.startedAt), asc(sourcePulls.id));
    expect(pulls.map((p) => [p.status, p.rows, p.added, p.quarantined, p.error])).toEqual([
      ["new", 5, 5, 0, null], ["nothing_new", 0, 0, 0, null], ["failed", 0, 0, 0, "Can't reach the source database."],
    ]);
    expect(pulls[0]!.watermark).toBe(pulls[2]!.watermark); // the position reached stays through a failure
  });

  it("a pull the server refuses by its pg_hba.conf connects on the third attempt; refused 3 times it fails saying why (kofisdb, 30 Nov)", async () => {
    const { a } = synthPair({ ...DEFAULTS, rows: 3, seed: 5, date: "2026-11-19" });
    for (const [i, r] of a.entries()) {
      await src`insert into bifast (updated_at, ext_ref, account_ref, amount, event_time)
        values (${`2026-11-19T01:00:0${i}Z`}::timestamptz, ${r.ext_ref}, ${r.account_ref}, ${(Number(r.amount_minor) / 100).toFixed(2)}::numeric, ${r.event_time.toISOString()}::timestamptz)`;
    }
    const s = await source(A, bifastSpec({ lookback: 0 }));
    // Bun.SQL's PostgresError for the refusal (errno = SQLSTATE, severity FATAL)
    const hba = () => Object.assign(new Error('no pg_hba.conf entry for host "10.102.187.10", user "kofisapp", database "recon_engine_import", no encryption'),
      { name: "PostgresError", code: "ERR_POSTGRES_SERVER_ERROR", errno: "28000", severity: "FATAL" });
    const refusing: Driver = { rows: async () => { throw hba(); }, describe: async () => { throw hba(); }, stream: async function* () { throw hba(); }, close: async () => {} };
    const t = { connectS: 5, statementS: 10 };
    let refusals = 0;
    ingestHooks.connect = () => connectorOver("postgres", retryingConnect(() => (refusals > 0 ? (refusals--, refusing)
      : postgresDriver({ ...secret, tls: false, connectTimeoutSeconds: 5, statementTimeoutMs: 10_000 })), t, { host: secret.host, database: secret.database }), t);
    const saved = { ...retryDefaults };
    retryDefaults.sleep = async () => {};
    resetRefusalStats();
    const warn = spyOn(log, "warn").mockImplementation(() => {});
    try {
      refusals = 2;
      expect(await pullSource(scope(s), probe)).toBe("pulled");
      expect([refusals, await allRecords(s), (await cursorOf(s))?.lastError]).toEqual([0, 3, null]);
      refusals = 3;
      expect(await pullSource(scope(s), probe)).toBe("failed");
      // one line per retried refusal: 2 + 2 (counted by message: an earlier test's background work may warn meanwhile)
      expect(warn.mock.calls.filter((c) => (c as unknown[])[1] === "database connection refused; trying again")).toHaveLength(4);
      expect(refusalStats().map((x) => [x.host, x.database, x.refused, x.recovered, x.exhausted])).toEqual([[secret.host, secret.database, 5, 1, 1]]);
    } finally {
      Object.assign(retryDefaults, saved);
      warn.mockRestore();
    }
    const said = "The database server's access rules (pg_hba.conf) refused this host, so it couldn't connect (28000). "
      + "Try again in a moment; if it keeps happening, ask the database administrator to allow this host.";
    expect([await statusOf(s), (await cursorOf(s))?.lastError]).toEqual(["active", said]);
    const pulls = await db.select().from(sourcePulls).where(eq(sourcePulls.sourceId, s.sourceId)).orderBy(asc(sourcePulls.startedAt), asc(sourcePulls.id));
    expect(pulls.map((p) => [p.status, p.rows, p.error])).toEqual([["new", 3, null], ["failed", 0, said]]);
    // each pull keeps the refusals it met, the one a retry got past too, and where it connected (Import Monitoring)
    expect(pulls.map((p) => [p.refused, p.targetHost, p.targetDatabase])).toEqual([[2, secret.host, secret.database], [3, secret.host, secret.database]]);
  });

  it("a page the connector sends twice before it gives up (\"did not move\") is stored once; the source pauses with the reason", async () => {
    const s = await source(A, bifastSpec());
    const page: Row[] = [1, 2, 3].map((i) => ({ ext_ref: `R${i}`, account_ref: "ACC1", amount: "1.00", event_time: "2026-11-19T01:00:00Z", updated_at: "2026-11-19T01:00:00Z", id: String(i) }));
    const stuck = new ConnectorError("spec", null, "The pull did not move past watermark 2026-11-19T01:00:00Z and id 3.");
    ingestHooks.connect = () => ({
      introspect: async () => [["ext_ref", "text"], ["account_ref", "text"], ["amount", "numeric(18,2)"], ["event_time", "timestamp with time zone"],
        ["updated_at", "timestamp with time zone"], ["id", "bigint"]].map(([name, type]) => ({ name: name!, type: type!, nullable: false })),
      hasNew: async () => true,
      pullWatermark: async function* () { yield page; yield page; throw stuck; },
      close: async () => {},
    }) as unknown as Connector;
    expect(await pullSource(scope(s), probe)).toBe("paused");
    expect(await allRecords(s)).toBe(3);
    expect([await statusOf(s), (await cursorOf(s))?.lastError]).toEqual(["paused", stuck.message]);
  });

  it("composite ids: the cursor keeps them with their column names; a stored single id (before composite ids) still resumes, other id columns resume at the watermark", async () => {
    const cols = [["ext_ref", "text"], ["account_ref", "text"], ["amount", "numeric(18,2)"], ["event_time", "timestamp with time zone"], ["updated_at", "timestamp with time zone"], ["id", "bigint"]];
    const seen: unknown[] = [];
    ingestHooks.connect = () => ({
      introspect: async () => cols.map(([name, type]) => ({ name: name!, type: type!, nullable: false })),
      hasNew: async () => true,
      pullWatermark: async function* (o: { after: unknown; lookback: unknown }) {
        seen.push([o.after, o.lookback]);
        yield [1, 2].map((i) => ({ ext_ref: `R${i}`, account_ref: "ACC1", amount: "1.00", event_time: "2026-11-19T01:00:00Z", updated_at: "2026-11-19T01:00:00Z", id: "7" }));
      },
      close: async () => {},
    }) as unknown as Connector;
    const spec = bifastSpec();
    const composite = { ...spec, input: { ...spec.input, watermark: { column: "updated_at", id_columns: ["ext_ref", "account_ref"] } } } as SourceSpec;
    const s = await source(A, composite);
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect((await cursorOf(s))!.watermarkId).toBe('{"columns":["ext_ref","account_ref"],"ids":["R2","ACC1"]}');
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(seen[1]).toEqual([{ wm: "2026-11-19T01:00:00Z", ids: ["R2", "ACC1"] }, { seconds: 120, ids: undefined }]);
    // a cursor written before composite ids holds one id as plain text: read as that id for one id column, and for two
    // as ids that don't fit (the pull resumes at the watermark)
    const one = await source(B, bifastSpec());
    expect(await pullSource(scope(one), probe)).toBe("pulled");
    expect((await cursorOf(one))!.watermarkId).toBe('{"columns":["id"],"ids":["7"]}');
    expect(await pullSource(scope(one), probe)).toBe("pulled");
    expect(seen[3]).toEqual([{ wm: "2026-11-19T01:00:00Z", ids: ["7"] }, { seconds: 120, ids: undefined }]);
    await db.update(sourceCursors).set({ watermarkId: "7" }).where(eq(sourceCursors.sourceId, s.sourceId));
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(seen[4]).toEqual([{ wm: "2026-11-19T01:00:00Z", ids: null }, { seconds: 120, ids: undefined }]);
    // as many id columns as before but another one (a new version renamed it): its ids don't fit either
    await db.update(sourceCursors).set({ watermarkId: '{"columns":["old_id"],"ids":["7"]}' }).where(eq(sourceCursors.sourceId, one.sourceId));
    expect(await pullSource(scope(one), probe)).toBe("pulled");
    expect(seen[5]).toEqual([{ wm: "2026-11-19T01:00:00Z", ids: null }, { seconds: 120, ids: undefined }]);
  });

  it("a date-only watermark with the default look back (1 day) is complete through the day before its date, not its date", async () => {
    const cols = [["ext_ref", "text"], ["account_ref", "text"], ["amount", "numeric(18,2)"], ["event_time", "timestamp with time zone"], ["booked", "date"], ["id", "bigint"]];
    ingestHooks.connect = () => ({
      introspect: async () => cols.map(([name, type]) => ({ name: name!, type: type!, nullable: false })),
      hasNew: async () => true,
      pullWatermark: async function* () { yield [{ ext_ref: "R1", account_ref: "ACC1", amount: "1.00", event_time: "2026-11-20T01:00:00Z", booked: "2026-11-20", id: "7" }]; },
      close: async () => {},
    }) as unknown as Connector;
    const spec = bifastSpec();
    const { lookback_seconds: _, ...input } = spec.input as Extract<SourceSpec["input"], { kind: "db_watermark" }>;
    const s = await source(A, { ...spec, input: { ...input, watermark: { column: "booked", id_columns: ["id"] } } } as SourceSpec);
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    // 20 Nov 00:00 in Asia/Jakarta less the day a later row of 19 Nov may still come in
    expect((await cursorOf(s))!.completeThrough!.toISOString()).toBe("2026-11-18T17:00:00.000Z");
  });

  it("a watermark or id column that may be NULL is refused before the first pull", async () => {
    await src`insert into nulls_wm (updated_at, ref) values (now(), 'R1'), (null, 'R2')`;
    const spec = { ...bifastSpec(), fields: [{ name: "ref", type: "string" as const, nullable: false, trim: true }], mapping: { business_date: { cel: "'2026-11-19'" }, ext_ref: { field: "ref" }, attrs: {} },
      input: { ...bifastSpec().input, table: "public.nulls_wm" } } as SourceSpec;
    const s = await source(A, spec);
    expect(await pullSource(scope(s), probe)).toBe("paused");
    expect(await allRecords(s)).toBe(0);
    expect((await cursorOf(s))?.lastError).toMatch(/^Column "updated_at" of table public\.nulls_wm may be empty \(nullable\)/);
  });
});

// ------------------------------------------------------------------------------------------------ Review Focus 4
describe("Review Focus 4: the source's columns change", () => {
  const chgSpec = (): SourceSpec => ({
    fields: [{ name: "ref", type: "string", nullable: false, trim: true }, { name: "amt", type: "decimal", nullable: true, trim: true, format: { scale: 2 } }],
    mapping: { business_date: { cel: "'2026-11-19'" }, ext_ref: { field: "ref" }, amount_minor: { field: "amt" }, attrs: {} },
    derive: {}, key_fields: [], mutable: false, calendar: "id-default",
    input: { kind: "db_watermark", table: "public.chg", watermark: { column: "updated_at", id_columns: ["id"] }, lookback_seconds: 0, chunk: 100 },
  });

  it("a column that changed type pauses the source with what changed, and nothing more is written", async () => {
    await src`insert into chg (updated_at, ref, amt) values (now(), 'R1', 1.5)`;
    const s = await source(A, chgSpec());
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    await src.unsafe("alter table chg alter column amt type text using amt::text");
    await src`insert into chg (updated_at, ref, amt) values (now() + interval '1 second', 'R2', 'abc')`;
    expect(await pullSource(scope(s), probe)).toBe("paused");
    expect(await allRecords(s)).toBe(1);
    expect([await statusOf(s), (await cursorOf(s))?.lastError]).toEqual(["paused", 'Column "amt" of table public.chg is text, which can\'t hold the field\'s type decimal. Make a new source version for the columns it has now.']);
    expect(await pullSource(scope(s), probe)).toBe("skipped"); // paused: pulls write nothing
    await src.unsafe("alter table chg alter column amt type numeric(18,2) using null");
  });

  it("a type that still fits the field but changed since the version's first pull pauses too (the baseline)", async () => {
    await src`insert into chg (updated_at, ref, amt) values (now(), 'R1', 1.5)`;
    const s = await source(A, chgSpec());
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    await src.unsafe("alter table chg alter column amt type bigint using amt::bigint");
    try {
      expect(await pullSource(scope(s), probe)).toBe("paused");
      expect((await cursorOf(s))?.lastError).toBe('Column "amt" changed from numeric(18,2) to bigint in table public.chg. Make a new source version for the columns it has now.');
    } finally {
      await src.unsafe("alter table chg alter column amt type numeric(18,2)");
    }
  });

  it("on the first pull, a column whose native type can't hold its declared field pauses with the reason per column", async () => {
    await src`insert into chg (updated_at, ref, amt, extra) values (now(), 'R1', 1.5, '2026-11-19')`;
    const spec = chgSpec();
    const s = await source(A, { ...spec, fields: [...spec.fields, { name: "extra", type: "integer", nullable: true, trim: true }] });
    expect(await pullSource(scope(s), probe)).toBe("paused");
    expect(await allRecords(s)).toBe(0);
    expect((await cursorOf(s))?.lastError).toBe('Column "extra" of table public.chg is text, which can\'t hold the field\'s type integer. Make a new source version for the columns it has now.');
  });

  it("a missing column pauses the source before any row is read", async () => {
    await src`insert into chg (updated_at, ref, amt) values (now(), 'R1', 1.5)`;
    const s = await source(A, { ...chgSpec(), fields: [...chgSpec().fields, { name: "gone", type: "string", nullable: true, trim: true }] });
    expect(await pullSource(scope(s), probe)).toBe("paused");
    expect(await allRecords(s)).toBe(0);
    expect((await cursorOf(s))?.lastError).toBe('Column "gone" is no longer in table public.chg. Make a new source version for the columns it has now.');
    // the detail's "What changed" table reads the same pause per column
    expect((await cursorOf(s))?.drift).toEqual([
      { column: "gone", expected: "string", found: null, effect: "The column is gone, so it can't be read. Renamed? Pick the new column in a new version." },
    ]);
  });

  it("a file whose header is wider than the declared fields fails and pauses its source", async () => {
    const k = await source(A, kseiSpec({ format: { kind: "delimited", delimiter: "|", quote: null, header: true, encoding: "utf-8" } } as never));
    await put("act20261102.txt", `${Array.from({ length: 15 }, (_, i) => `c${i}`).join("|")}\n${kseiLine(1)}\n`);
    expect(await deliver(k)).toEqual(["failed"]);
    expect([await allRecords(k), await statusOf(k)]).toEqual([0, "paused"]);
    expect((await filesOf(k))[0]!.reason).toBe("The header has 15 columns; the source declares 14");
  });

  it("a file whose header swaps two named columns (same width) fails, writes nothing and pauses with the drift per column", async () => {
    const names = ksei().fields.map((f) => f.name);
    const header = names.map((n) => (n === "sid" ? "sre" : n === "sre" ? "sid" : `h${n}`)); // col_NN cells are not compared
    const k = await source(A, kseiSpec({ format: { kind: "delimited", delimiter: "|", quote: null, header: true, encoding: "utf-8" } } as never));
    await put("act20261102.txt", `${header.join("|")}\n${kseiLine(1)}\n`);
    expect(await deliver(k)).toEqual(["failed"]);
    expect([await allRecords(k), (await quarantined(k)).length, await statusOf(k)]).toEqual([0, 0, "paused"]);
    const c = await cursorOf(k);
    expect(c?.lastError).toStartWith('act20261102.txt: The header\'s columns are not the declared ones: column 3 is "sid", declared "sre"; column 13 is "sre", declared "sid".');
    expect((c?.drift as { column: string }[]).map((d) => d.column)).toEqual(["sre", "sid"]);
  });
});

// ------------------------------------------------------------------------------------------------ final review fixes
describe("final review: integrity of what a run keeps", () => {
  it("a snapshot whose every row is quarantined never replaces a date that has data", async () => {
    const m = await source(A, medallionSpec());
    await medallion(D, [1, 2, 3]);
    expect(await snapshotSource(scope(m), D, probe)).toBe("active");
    await src`delete from medallion`;
    await src`insert into medallion (business_date, sid, sre) values (${D}::date, '', 'X1'), (${D}::date, '  ', 'X2')`; // sid required
    expect(await snapshotSource(scope(m), D, probe)).toBe("failed");
    const snaps = await db.select({ status: sourceSnapshots.status, error: sourceSnapshots.error }).from(sourceSnapshots)
      .where(eq(sourceSnapshots.sourceId, m.sourceId)).orderBy(asc(sourceSnapshots.startedAt), asc(sourceSnapshots.id));
    expect(snaps).toEqual([{ status: "active", error: null }, { status: "failed", error: "Every row of the pull was quarantined; the active snapshot was kept." }]);
    expect(await current(m, D)).toBe(3);
    expect((await cursorOf(m))?.lastError).toBe(`Snapshot ${D}: Every row of the pull was quarantined; the active snapshot was kept.`);
    expect((await quarantined(m)).length).toBe(2); // the lines stay for the owner to see
    expect(await expectCounters(m)).toEqual([`quarantined ${D} 2`, `records ${D} 3`]);
  });

  it("a bad row read again through the lookback is quarantined once", async () => {
    await src`insert into bifast (updated_at, ext_ref, account_ref, amount, event_time)
      values ('2026-11-19T01:00:00Z', 'R1', 'ACC1', 1.00, '2026-11-19T01:00:00Z'), ('2026-11-19T01:00:01Z', 'R2', '', 2.00, '2026-11-19T01:00:01Z')`;
    const s = await source(A, bifastSpec());
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await pullSource(scope(s), probe)).toBe("pulled"); // the lookback reads both rows again
    expect([await allRecords(s), (await quarantined(s)).length]).toEqual([1, 1]);
    expect(await expectCounters(s)).toHaveLength(2); // one record (its event date), one line (the day it arrived)
  });

  it("a file or snapshot keeps every quarantined line, the same text twice included, so rows_quarantined is the lines shown", async () => {
    const k = await source(A, kseiSpec());
    const bad = kseiLine(12).split("|").slice(0, 13).join("|"); // 13 columns
    await put("act20261102.txt", `${kseiLine(1)}\n${bad}\n${bad}\n`);
    expect(await deliver(k)).toEqual(["ingested"]);
    expect((await quarantined(k)).map((q) => q.line)).toEqual([2, 3]);
    expect((await filesOf(k))[0]).toMatchObject({ rowsQuarantined: 2 });
    const m = await source(A, medallionSpec());
    await medallion(D, [1]);
    await src`insert into medallion (business_date, sid, sre) values (${D}::date, '', 'X1')`;
    expect(await snapshotSource(scope(m), D, probe)).toBe("active");
    expect(await snapshotSource(scope(m), D, probe)).toBe("active"); // pulled again: the new snapshot keeps its own line
    expect((await quarantined(m)).length).toBe(2);
    expect(await expectCounters(k)).toEqual([`quarantined ${D} 2`, `records ${D} 1`]);
    expect(await expectCounters(m)).toEqual([`quarantined ${D} 2`, `records ${D} 1`]);
  });

  it("an archived space ingests nothing: pulls, scans, files and snapshots skip", async () => {
    const k = await source(A, kseiSpec());
    await put("act20261102.txt", KSEI_FILE);
    const [file] = await scanSource(scope(k), probe, LATER()) as [InboxFile];
    const w = await source(A, bifastSpec());
    const m = await source(A, medallionSpec());
    await medallion(D, [1]);
    await db.update(spaces).set({ status: "archived" }).where(eq(spaces.id, A));
    expect(await scanSource(scope(k), probe, LATER())).toEqual([]);
    expect(await ingestFile(scope(k), file, probe)).toBe("skipped");
    expect(await pullSource(scope(w), probe)).toBe("skipped");
    expect(await snapshotSource(scope(m), D, probe)).toBe("skipped");
    expect([await allRecords(k), await allRecords(w), await allRecords(m)]).toEqual([0, 0, 0]);
    expect((await db.select().from(sourceSnapshots)).length).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------ Review Focus 5
describe("rows with no unique column (owner, 21 Nov): two equal rows are two transactions", () => {
  it("a file keeps both equal lines; a corrected file sent again adds only its new line", async () => {
    const k = await source(A, kseiSpec());
    await put("act20261102.txt", [kseiLine(1), kseiLine(1), kseiLine(2)].join("\n") + "\n", new Date(Date.now() - 3_600_000));
    expect(await deliver(k)).toEqual(["ingested"]);
    expect(await current(k)).toBe(3);
    // the same name with one line more: the next version of the file; the three lines it shares are stored already
    await put("act20261102.txt", [kseiLine(1), kseiLine(1), kseiLine(2), kseiLine(1)].join("\n") + "\n");
    expect(await deliver(k)).toEqual(["ingested"]);
    expect(await current(k)).toBe(4);
    await expectCounters(k);
  });
  it("a snapshot keeps equal rows across its pages, and a snapshot taken again keeps the same count", async () => {
    const m = await source(A, medallionSpec());
    await medallion(D, [1, 2]);
    for (let i = 0; i < 3; i++) await src`insert into medallion (business_date, sid, sre) values (${D}::date, ${sid(1)}, 'TSTSRE001')`;
    expect(await snapshotSource(scope(m), D, probe)).toBe("active");
    expect(await current(m, D)).toBe(5);
    expect(await snapshotSource(scope(m), D, probe)).toBe("active");
    expect(await current(m, D)).toBe(5);
    await expectCounters(m);
  });
});

describe("the source's conditions (owner, 21 Nov: a clean data mart)", () => {
  it("a file stores only the rows its conditions keep; the others are neither records nor quarantined, only in the total", async () => {
    const k = await source(A, { ...kseiSpec(), keep: [{ field: "sre", op: "in", values: ["TSTSRE001", "TSTSRE003"] }] });
    await put("act20261102.txt", [1, 2, 3, 4].map(kseiLine).join("\n") + "\n", new Date(Date.now() - 3_600_000));
    expect(await deliver(k)).toEqual(["ingested"]);
    expect(await current(k)).toBe(2);
    expect(await quarantined(k)).toEqual([]);
    expect((await filesOf(k))[0]).toMatchObject({ rowsTotal: 4, rowsOk: 2, rowsQuarantined: 0 });
    await expectCounters(k);
  });
});

describe("Review Focus 5: no leak between spaces, through the handlers too", () => {
  it("a job scoped to space B can't touch space A's source; the same file in two spaces is two files, each seen only in its space", async () => {
    const ka = await source(A, kseiSpec());
    const kb = await source(B, kseiSpec());
    await put("act20261102.txt", KSEI_FILE);
    const [file] = await scanSource(scope(ka), probe, LATER()) as [InboxFile];
    expect(await ingestFile({ spaceId: B, sourceId: ka.sourceId }, file, probe)).toBe("skipped");
    expect(await scanSource({ spaceId: B, sourceId: ka.sourceId }, probe, LATER())).toEqual([]);
    expect(await allRecords(ka)).toBe(0);
    expect(await ingestFile(scope(ka), file, probe)).toBe("ingested");
    expect(await ingestFile(scope(kb), file, probe)).toBe("ingested"); // same sha256 and rows in B: no unique key across spaces
    const seen = (spaceId: string) => withSpace({ spaceIds: [spaceId], userId: null }, async (tx) => ({
      records: (await tx.select({ s: records.sourceId }).from(records)).map((r) => r.s),
      files: (await tx.select({ s: sourceFiles.sourceId }).from(sourceFiles)).map((r) => r.s),
    }), probe);
    const a = await seen(A), b = await seen(B);
    expect([new Set(a.records), new Set(b.records)]).toEqual([new Set([ka.sourceId]), new Set([kb.sourceId])]);
    expect([a.records.length, b.records.length, a.files, b.files]).toEqual([10, 10, [ka.sourceId], [kb.sourceId]]);
    expect(await pullSource({ spaceId: B, sourceId: ka.sourceId }, probe)).toBe("skipped");
  });
});

// ------------------------------------------------------------------------------------------------ mutable, partitions
describe("a mutable source", () => {
  it("a changed row is a new record; the one it replaces gets superseded_by and reaches onRecordChanged", async () => {
    await src`insert into mut values (1, '2026-11-19T01:00:00Z', 'R1', 'pending'), (2, '2026-11-19T01:00:00Z', 'R2', 'pending')`;
    const spec: SourceSpec = {
      fields: [{ name: "ref", type: "string", nullable: false, trim: true }, { name: "status", type: "string", nullable: false, trim: true }],
      mapping: { business_date: { cel: "'2026-11-19'" }, ext_ref: { field: "ref" }, attrs: { status: { field: "status" } } },
      derive: {}, key_fields: ["ref"], mutable: true, calendar: "id-default",
      input: { kind: "db_watermark", table: "public.mut", watermark: { column: "updated_at", id_columns: ["id"] }, lookback_seconds: 60, chunk: 10 },
    };
    const s = await source(A, spec);
    const changed: string[][] = [];
    ingestHooks.onRecordChanged = async (_tx, ids) => { changed.push(ids); };
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    const [old] = await db.select({ id: records.id }).from(records).where(eq(records.extRef, "R1"));
    await src`update mut set status = 'success', updated_at = '2026-11-19T01:00:30Z' where id = 1`;
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    const r1 = await db.select({ id: records.id, by: records.supersededBy, attrs: records.attrs }).from(records).where(eq(records.extRef, "R1")).orderBy(asc(records.id));
    expect(r1.map((r) => (r.attrs as { status: string }).status)).toEqual(["pending", "success"]);
    expect(r1[0]).toMatchObject({ id: old!.id, by: r1[1]!.id });
    expect(r1[1]!.by).toBeNull();
    expect(changed).toEqual([[old!.id]]);
    expect(await current(s)).toBe(2);
    expect(await expectCounters(s)).toEqual(["records 2026-11-19 2"]); // R1's replaced record no longer counts
  });
});

// ------------------------------------------------------------------------------------------------ deleted at the source
describe("rows deleted at the source (spec deleted_when; stg tables soft-delete with deleted_at)", () => {
  const delSpec = (): SourceSpec => ({
    fields: [
      { name: "ref", type: "string", nullable: false, trim: true }, { name: "status", type: "string", nullable: false, trim: true },
      { name: "deleted_at", type: "datetime", nullable: true, trim: true },
    ],
    mapping: { business_date: { cel: "'2026-11-19'" }, ext_ref: { field: "ref" }, attrs: { status: { field: "status" } } },
    derive: {}, key_fields: ["ref"], mutable: true, deleted_when: { field: "deleted_at" }, calendar: "id-default",
    input: { kind: "db_watermark", table: "public.mutd", watermark: { column: "updated_at", id_columns: ["id"] }, lookback_seconds: 60, chunk: 10 },
  });
  const currentRefs = async (s: Src) => (await db.transaction((tx) => tx.select({ ref: records.extRef, attrs: records.attrs }).from(records)
    .where(and(eq(records.sourceId, s.sourceId), currentRecord(tx))))).map((r) => `${r.ref} ${(r.attrs as { status: string }).status}`).sort();
  const lastPull = async (s: Src) => (await db.select().from(sourcePulls).where(eq(sourcePulls.sourceId, s.sourceId)).orderBy(asc(sourcePulls.startedAt), asc(sourcePulls.id))).at(-1)!;
  const rawOf = (s: Src) => db.select({ id: rawRows.id, payload: rawRows.payload, origin: rawRows.originId }).from(rawRows).where(eq(rawRows.sourceId, s.sourceId));

  it("a change replaces, a deletion voids with no new record, a deletion of an unknown key stores nothing, an undeleted row counts again", async () => {
    await src`insert into mutd values (1, '2026-11-19T01:00:00Z', 'R1', 'pending', null), (2, '2026-11-19T01:00:00Z', 'R2', 'pending', null),
      (9, '2026-11-19T01:00:00Z', 'R9', 'pending', '2026-11-19T00:59:00Z')`;
    const s = await source(A, delSpec());
    const changed: string[][] = [];
    ingestHooks.onRecordChanged = async (_tx, ids) => { changed.push(ids); };
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    // R9 came deleted and was never stored: no record, no raw row
    expect(await currentRefs(s)).toEqual(["R1 pending", "R2 pending"]);
    expect((await rawOf(s)).length).toBe(2);
    expect(await lastPull(s)).toMatchObject({ status: "new", rows: 3, added: 2, deleted: 0, leftOut: 0 });

    // a change (R1) and a deletion (R2) in one pull
    const [r2] = await db.select({ id: records.id }).from(records).where(eq(records.extRef, "R2"));
    await src`update mutd set status = 'success', updated_at = '2026-11-19T01:00:30Z' where id = 1`;
    await src`update mutd set deleted_at = '2026-11-19T01:00:40Z', updated_at = '2026-11-19T01:00:40Z' where id = 2`;
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await currentRefs(s)).toEqual(["R1 success"]);
    expect(await allRecords(s)).toBe(3); // R1 twice, R2 once: the deletion adds no record
    const p2 = await lastPull(s);
    expect(p2).toMatchObject({ status: "new", added: 1, deleted: 1 });
    // R2's record is voided by its tombstone: the deleted row's raw row, of this pull
    const [voided] = await db.select({ by: records.supersededBy }).from(records).where(eq(records.id, r2!.id));
    const tomb = (await rawOf(s)).find((r) => r.id === voided!.by);
    expect(tomb).toMatchObject({ origin: p2.id, payload: { ref: "R2" } });
    expect((tomb!.payload as Record<string, string | null>).deleted_at).toBeTruthy();
    expect(changed.flat()).toContain(r2!.id);
    expect(await expectCounters(s)).toEqual(["records 2026-11-19 1"]);

    // read again by the look back: nothing changes
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await lastPull(s)).toMatchObject({ status: "nothing_new", added: 0, deleted: 0 });
    expect(await allRecords(s)).toBe(3);

    // undeleted at the source: a new version of R2 counts
    await src`update mutd set deleted_at = null, status = 'success', updated_at = '2026-11-19T01:01:00Z' where id = 2`;
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await currentRefs(s)).toEqual(["R1 success", "R2 success"]);
    expect(await lastPull(s)).toMatchObject({ added: 1, deleted: 0 });
    expect(await expectCounters(s)).toEqual(["records 2026-11-19 2"]);
  });

  it("a rolled back pull that deleted a row makes its record count again; the next pull deletes it again", async () => {
    await src`insert into mutd values (1, '2026-11-19T01:00:00Z', 'R1', 'pending', null)`;
    const s = await source(A, delSpec());
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    await src`update mutd set deleted_at = '2026-11-19T01:00:40Z', updated_at = '2026-11-19T01:00:40Z' where id = 1`;
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await currentRefs(s)).toEqual([]);
    const second = await lastPull(s);
    expect(second.deleted).toBe(1);
    await db.update(sourceCursors).set({ rollbackFrom: second.id }).where(eq(sourceCursors.sourceId, s.sourceId));
    ingestHooks.connect = () => { throw new ConnectorError("host", null, "Can't reach the source database."); };
    expect(await pullSource(scope(s), probe)).toBe("failed");
    expect(await currentRefs(s)).toEqual(["R1 pending"]);
    expect((await rawOf(s)).length).toBe(1); // the tombstone went with its pull
    await expectCounters(s);
    Object.assign(ingestHooks, defaultHooks);
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await currentRefs(s)).toEqual([]);
    expect(await lastPull(s)).toMatchObject({ deleted: 1 });
    await expectCounters(s);
  });

  it("a rollback restores what deleted rows voided by the tombstones there, also after a version whose rows don't change", async () => {
    await src`insert into mutd values (1, '2026-11-19T01:00:00Z', 'R1', 'pending', null)`;
    const s = await source(A, delSpec());
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    await src`update mutd set deleted_at = '2026-11-19T01:00:40Z', updated_at = '2026-11-19T01:00:40Z' where id = 1`;
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    const second = await lastPull(s);
    await db.update(sourceVersions).set({ spec: { ...delSpec(), mutable: false, deleted_when: undefined } }).where(eq(sourceVersions.id, s.versionId));
    await db.update(sourceCursors).set({ rollbackFrom: second.id }).where(eq(sourceCursors.sourceId, s.sourceId));
    ingestHooks.connect = () => { throw new ConnectorError("host", null, "Can't reach the source database."); };
    expect(await pullSource(scope(s), probe)).toBe("failed");
    expect(await currentRefs(s)).toEqual(["R1 pending"]);
    await expectCounters(s);
  });

  it("a rollback refuses when a record it would make count again is on a signed-off date", async () => {
    await src`insert into mutd values (1, '2026-11-19T01:00:00Z', 'R1', 'pending', null)`;
    const s = await source(A, delSpec());
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    await src`update mutd set deleted_at = '2026-11-19T01:00:40Z', updated_at = '2026-11-19T01:00:40Z' where id = 1`;
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    // the second pull wrote no record of its own: only the voided record's date is in play
    await db.update(sourceCursors).set({ rollbackFrom: (await lastPull(s)).id }).where(eq(sourceCursors.sourceId, s.sourceId));
    ingestHooks.dayClosed = async (_tx, _s, d) => d === "2026-11-19";
    expect(await pullSource(scope(s), probe)).toBe("failed");
    expect((await lastPull(s)).error).toMatch(/^Rollback not done: business date 2026-11-19 is signed off/);
    expect(await currentRefs(s)).toEqual([]);
  });

  // a file whose rows carry their date: a soft delete that blanks the date (or anything but the key) still voids
  const fileDelSpec = (): SourceSpec => ({
    ...delSpec(),
    fields: [
      { name: "ref", type: "string", nullable: false, trim: true }, { name: "status", type: "string", nullable: false, trim: true },
      { name: "day", type: "date", nullable: false, trim: true }, { name: "deleted_at", type: "date", nullable: true, trim: true },
    ],
    mapping: { business_date: { field: "day" }, ext_ref: { field: "ref" }, attrs: { status: { field: "status" } } },
    input: { kind: "file_inbox", path: DIR, pattern: "del*.csv", completion: { kind: "stable_seconds", seconds: 60 }, format: { kind: "delimited", delimiter: ",", quote: '"', header: true, encoding: "utf-8" } },
  });
  const head = "ref,status,day,deleted_at\n";

  it("a file: a row deleted, then sent again as it was first (the same hash) counts again, and deleted again voids again", async () => {
    const s = await source(A, fileDelSpec());
    await put("del1.csv", `${head}R1,ok,2026-11-19,\nR2,ok,2026-11-19,\n`);
    expect(await deliver(s)).toEqual(["ingested"]);
    // R1 deleted with its date blanked: only the key is read; R3 deleted, never stored
    await put("del2.csv", `${head}R1,ok,,2026-11-20\nR3,ok,2026-11-19,2026-11-20\n`);
    expect(await deliver(s)).toEqual(["ingested"]);
    expect(await currentRefs(s)).toEqual(["R2 ok"]);
    await put("del3.csv", `${head}R1,ok,2026-11-19,\nR4,ok,2026-11-19,\n`); // R1 exactly as in del1
    expect(await deliver(s)).toEqual(["ingested"]);
    expect(await currentRefs(s)).toEqual(["R1 ok", "R2 ok", "R4 ok"]);
    await put("del4.csv", `${head}R1,ok,,2026-11-20\nR5,ok,2026-11-19,\n`); // R1 exactly as in del2
    expect(await deliver(s)).toEqual(["ingested"]);
    expect(await currentRefs(s)).toEqual(["R2 ok", "R4 ok", "R5 ok"]);
    await put("del5.csv", `${head}R1,ok,2026-11-19,\nR6,ok,2026-11-19,\n`); // R1 back a second time
    expect(await deliver(s)).toEqual(["ingested"]);
    expect(await currentRefs(s)).toEqual(["R1 ok", "R2 ok", "R4 ok", "R5 ok", "R6 ok"]);
    expect((await filesOf(s)).map((f) => [f.name, f.rowsOk, f.rowsNew, f.rowsDeleted])).toEqual([
      ["del1.csv", 2, 2, 0], ["del2.csv", 2, 0, 1], ["del3.csv", 2, 2, 0], ["del4.csv", 2, 1, 1], ["del5.csv", 2, 2, 0],
    ]);
    // a tombstone is dated as the record it voided, not by the deleted row's own (blank) date
    expect((await db.select({ d: rawRows.businessDate }).from(rawRows).where(eq(rawRows.sourceId, s.sourceId))).every((r) => r.d === "2026-11-19")).toBe(true);
    expect(await expectCounters(s)).toEqual(["records 2026-11-19 5"]);
  });

  it("a deletion marker that isn't a date, or a deleted row without its key, is quarantined and voids nothing", async () => {
    const s = await source(A, fileDelSpec());
    await put("del1.csv", `${head}R1,ok,2026-11-19,\n`);
    expect(await deliver(s)).toEqual(["ingested"]);
    await put("del2.csv", `${head}R1,ok,2026-11-19,yes\n,ok,2026-11-19,2026-11-20\n`);
    expect(await deliver(s)).toEqual(["ingested"]);
    expect(await currentRefs(s)).toEqual(["R1 ok"]);
    expect((await quarantined(s)).map((q) => Object.keys(q.reasons as object))).toEqual([["deleted_at"], ["ref"]]);
  });

  it("across the batches of one file (1,000 lines each) the key's last line still decides", async () => {
    const s = await source(A, fileDelSpec());
    const filler = Array.from({ length: 1000 }, (_, i) => `F${i},ok,2026-11-19,`).join("\n");
    await put("del1.csv", `${head}K,ok,2026-11-19,\nJ,ok,2026-11-19,2026-11-20\n${filler}\nK,ok,,2026-11-20\nJ,ok,2026-11-19,\n`);
    expect(await deliver(s)).toEqual(["ingested"]);
    const refs = await currentRefs(s);
    expect([refs.length, refs.includes("K ok"), refs.includes("J ok")]).toEqual([1001, false, true]);
    expect((await filesOf(s)).map((f) => [f.rowsNew, f.rowsDeleted])).toEqual([[1002, 1]]);
    await expectCounters(s);
  });

  it("the last line of a key in a batch decides: deleted then sent again keeps the row, sent then deleted voids it", async () => {
    await src`insert into mutd values (1, '2026-11-19T01:00:00Z', 'R1', 'pending', '2026-11-19T00:00:00Z'), (2, '2026-11-19T01:00:01Z', 'R1', 'pending', null),
      (3, '2026-11-19T01:00:00Z', 'R2', 'pending', null), (4, '2026-11-19T01:00:01Z', 'R2', 'gone', '2026-11-19T00:00:00Z')`;
    const s = await source(A, delSpec());
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await currentRefs(s)).toEqual(["R1 pending"]);
    expect(await lastPull(s)).toMatchObject({ added: 2, deleted: 1 });
    await expectCounters(s);
  });
});

// ------------------------------------------------------------------------------------------------ signed off at the source
describe("a business date signed off in a recon reading the source is never pulled again (REC-FUT-16 at the source)", () => {
  const D19 = "2026-11-19", D20 = "2026-11-20";
  /** A recon of space B reading source `s` of space A that signed off `date` (a share: the definer reads every space). */
  async function signOff(s: Src, date: string) {
    const configId = Bun.randomUUIDv7();
    await db.insert(reconConfigs).values({ id: configId, spaceId: B, code: `r-${configId.slice(-12)}`, name: "R" });
    await db.insert(reconSourceUses).values({ spaceId: B, configId, sourceSpaceId: s.spaceId, sourceId: s.sourceId, field: "ext_ref", configName: "R" });
    await db.insert(reconDays).values({ spaceId: B, configId, businessDate: date, status: "signed", signedAt: new Date() });
  }
  // the row's own date column (mutday.day), so a row can move between a signed-off and an open date
  const wmSpec = (): SourceSpec => ({
    fields: [
      { name: "ref", type: "string", nullable: false, trim: true }, { name: "status", type: "string", nullable: false, trim: true },
      { name: "day", type: "date", nullable: false, trim: true }, { name: "deleted_at", type: "datetime", nullable: true, trim: true },
    ],
    mapping: { business_date: { field: "day" }, ext_ref: { field: "ref" }, attrs: { status: { field: "status" } } },
    derive: {}, key_fields: ["ref"], mutable: true, deleted_when: { field: "deleted_at" }, calendar: "id-default",
    input: { kind: "db_watermark", table: "public.mutday", watermark: { column: "updated_at", id_columns: ["id"] }, lookback_seconds: 60, chunk: 10 },
  });
  const now = async (s: Src) => (await db.transaction((tx) => tx.select({ ref: records.extRef, d: records.businessDate, attrs: records.attrs }).from(records)
    .where(and(eq(records.sourceId, s.sourceId), currentRecord(tx))))).map((r) => `${r.ref} ${r.d} ${(r.attrs as { status: string }).status}`).sort();
  const held = async (s: Src) => (await quarantined(s)).map((q) => (q.reasons as Record<string, string>).business_date ?? Object.keys(q.reasons as object).join());

  it("a watermark pull: a change, a deletion and a new row of the signed-off date are quarantined, its records untouched; an open date as before", async () => {
    await src`insert into mutday values (1, '2026-11-19T01:00:00Z', 'R1', 'pending', null, '2026-11-19'), (2, '2026-11-19T01:00:00Z', 'R2', 'pending', null, '2026-11-19'),
      (3, '2026-11-20T01:00:00Z', 'R3', 'pending', null, '2026-11-20')`;
    const s = await source(A, wmSpec());
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    await signOff(s, D19);
    // R1 changed, R2 deleted, R4 new on the 19th (signed off); R3 changed on the 20th (open)
    await src`update mutday set status = 'success', updated_at = '2026-11-20T02:00:00Z' where id = 1`;
    await src`update mutday set deleted_at = '2026-11-20T02:00:10Z', updated_at = '2026-11-20T02:00:10Z' where id = 2`;
    await src`insert into mutday values (4, '2026-11-20T02:00:20Z', 'R4', 'pending', null, '2026-11-19')`;
    await src`update mutday set status = 'success', updated_at = '2026-11-20T02:00:30Z' where id = 3`;
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await now(s)).toEqual([`R1 ${D19} pending`, `R2 ${D19} pending`, `R3 ${D20} success`]);
    const why = `Business date ${D19} is signed off in a recon, so it is final: this row was not stored.`;
    expect(await held(s)).toEqual([why, why, why]);
    expect((await db.select().from(sourcePulls).where(eq(sourcePulls.sourceId, s.sourceId)).orderBy(asc(sourcePulls.startedAt))).at(-1)).toMatchObject({ added: 1, deleted: 0, quarantined: 3 });
    await expectCounters(s);
  });

  it("a change moving a row off a signed-off date is held too: it would replace a record of that date", async () => {
    await src`insert into mutday values (1, '2026-11-19T01:00:00Z', 'R1', 'pending', null, '2026-11-19')`;
    const s = await source(A, wmSpec());
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    await signOff(s, D19);
    await src`update mutday set status = 'success', updated_at = '2026-11-20T02:00:00Z', day = '2026-11-20' where id = 1`;
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await now(s)).toEqual([`R1 ${D19} pending`]);
    expect(await held(s)).toHaveLength(1);
  });

  const lastPullOf = async (s: Src) => (await db.select().from(sourcePulls).where(eq(sourcePulls.sourceId, s.sourceId)).orderBy(asc(sourcePulls.startedAt), asc(sourcePulls.id))).at(-1)!;

  it("a look back reading an unchanged row of a signed-off date stores and counts nothing; a held change read again is stored once, counted once", async () => {
    await src`insert into mutday values (1, '2026-11-19T01:00:00Z', 'R1', 'pending', null, '2026-11-19'), (2, '2026-11-19T01:00:00Z', 'R2', 'pending', null, '2026-11-19')`;
    const s = await source(A, wmSpec());
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    await signOff(s, D19);
    // nothing past the cursor: the pull reads nothing (owner, 9 Dec)
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await lastPullOf(s)).toMatchObject({ rows: 0, added: 0, quarantined: 0, leftOut: 0 });
    // R3 arrives on the 20th: the look back (60 s) reads R1 and R2 again, unchanged: dedup drops them, nothing held
    await src`insert into mutday values (3, '2026-11-19T01:00:10Z', 'R3', 'pending', null, '2026-11-20')`;
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await held(s)).toEqual([]);
    expect(await lastPullOf(s)).toMatchObject({ rows: 3, added: 1, quarantined: 0, leftOut: 0 });
    // R2 changed: held once, on its date; the look back reads it again: stored once, counted once
    await src`update mutday set status = 'success', updated_at = '2026-11-19T01:00:20Z' where id = 2`;
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await lastPullOf(s)).toMatchObject({ added: 0, quarantined: 1, leftOut: 0 });
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await lastPullOf(s)).toMatchObject({ added: 0, quarantined: 0, leftOut: 0 });
    const q = await db.select({ d: quarantineRows.businessDate }).from(quarantineRows).where(eq(quarantineRows.sourceId, s.sourceId));
    expect(q.map((x) => x.d)).toEqual([D19]);
    expect(await expectCounters(s)).toEqual([`quarantined ${D19} 1`, `records ${D19} 2`, `records ${D20} 1`]);
  });

  it("per key the batch's last line decides: held, nothing of the key applies; applied, an earlier held line is moot", async () => {
    // R5 and R6 on the 20th (open); the 19th signed off
    await src`insert into mutday values (5, '2026-11-20T01:00:00Z', 'R5', 'pending', null, '2026-11-20'), (6, '2026-11-20T01:00:00Z', 'R6', 'pending', null, '2026-11-20')`;
    const s = await source(A, wmSpec());
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    await signOff(s, D19);
    // one page: R5 moved onto the 19th then back to the 20th (applies), R6 changed on the 20th then moved onto the 19th (held)
    await src`insert into mutday values (51, '2026-11-20T02:00:00Z', 'R5', 'x', null, '2026-11-19'), (52, '2026-11-20T02:00:01Z', 'R5', 'final', null, '2026-11-20'),
      (61, '2026-11-20T02:00:00Z', 'R6', 'y', null, '2026-11-20'), (62, '2026-11-20T02:00:01Z', 'R6', 'z', null, '2026-11-19')`;
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await now(s)).toEqual([`R5 ${D20} final`, `R6 ${D20} pending`]);
    expect(await held(s)).toHaveLength(2); // both of R6's new lines (its unchanged one read again changes nothing); R5's moot line dropped
    expect(await lastPullOf(s)).toMatchObject({ rows: 6, added: 1, quarantined: 2, leftOut: 0 });
  });

  it("a re-sent file with unchanged rows of a signed-off date holds nothing", async () => {
    const s = await source(A, { ...wmSpec(), input: { kind: "file_inbox", path: DIR, pattern: "re*.csv", completion: { kind: "stable_seconds", seconds: 60 }, format: { kind: "delimited", delimiter: ",", quote: '"', header: true, encoding: "utf-8" } } });
    const head = "ref,status,day,deleted_at\n";
    await put("re1.csv", `${head}R1,pending,${D19},\n`);
    expect(await deliver(s)).toEqual(["ingested"]);
    await signOff(s, D19);
    await put("re2.csv", `${head}R1,pending,${D19},\nR3,pending,${D20},\n`);
    expect(await deliver(s)).toEqual(["ingested"]);
    expect(await held(s)).toEqual([]);
    expect((await filesOf(s)).at(-1)).toMatchObject({ rowsTotal: 2, rowsOk: 2, rowsNew: 1, rowsQuarantined: 0 });
  });

  it("the signed-off dates are read across spaces also under a schema owner that doesn't bypass row level security", async () => {
    await src`insert into mutday values (1, '2026-11-19T01:00:00Z', 'R1', 'pending', null, '2026-11-19')`;
    const s = await source(A, wmSpec());
    await signOff(s, D19); // a recon of space B
    const ROLLBACK = new Error("rollback");
    let seen: unknown = null;
    await db.transaction(async (tx) => {
      // production: the owner of these functions is neither superuser nor BYPASSRLS
      await tx.execute(sql`alter function recon_source_closed_days(uuid, uuid, date) owner to recon_app_probe`);
      await tx.execute(sql`alter function recon_source_day_closed(uuid, uuid, date) owner to recon_app_probe`);
      await tx.execute(sql`set local role recon_app_probe`);
      await tx.execute(sql`select set_config('app.space_ids', ${A}, true)`);
      seen = [[...await ingestHooks.closedDays(tx, scope(s), null)], await ingestHooks.dayClosed(tx, scope(s), D19), await ingestHooks.dayClosed(tx, scope(s), D20),
        ((await tx.execute(sql`select current_setting('app.space_ids', true) as s`)) as unknown as { s: string }[])[0]!.s];
      throw ROLLBACK;
    }).catch((e: unknown) => { if (e !== ROLLBACK) throw e; });
    // B's sign-off seen from A's scope, and A's scope put back
    expect(seen).toEqual([[D19], true, false, A]);
  });

  it("a snapshot whose date is signed off while it loads is never made active", async () => {
    const m = await source(A, medallionSpec());
    await medallion(D, [1, 2, 3]);
    expect(await snapshotSource(scope(m), D, probe)).toBe("active");
    await src`delete from medallion`;
    await medallion(D, [1, 2]);
    let asked = 0;
    ingestHooks.dayClosed = async () => ++asked > 1; // open when it starts, signed off when it would switch
    expect(await snapshotSource(scope(m), D, probe)).toBe("day_closed");
    const snaps = await db.select({ status: sourceSnapshots.status, error: sourceSnapshots.error }).from(sourceSnapshots).where(eq(sourceSnapshots.sourceId, m.sourceId)).orderBy(asc(sourceSnapshots.startedAt));
    expect(snaps.map((x) => x.status)).toEqual(["active", "failed"]);
    expect(snaps[1]!.error).toBe(`Business date ${D} was signed off in a recon while this snapshot loaded, so it is final: the active snapshot was kept.`);
    expect(await current(m, D)).toBe(3);
  });

  it("a file: the same, a change, a deletion and a new row of the signed-off date quarantined, an open date as before", async () => {
    const spec: SourceSpec = {
      ...wmSpec(),
      input: { kind: "file_inbox", path: DIR, pattern: "sig*.csv", completion: { kind: "stable_seconds", seconds: 60 }, format: { kind: "delimited", delimiter: ",", quote: '"', header: true, encoding: "utf-8" } },
    };
    const s = await source(A, spec);
    const head = "ref,status,day,deleted_at\n";
    await put("sig1.csv", `${head}R1,pending,${D19},\nR2,pending,${D19},\nR3,pending,${D20},\n`);
    expect(await deliver(s)).toEqual(["ingested"]);
    await signOff(s, D19);
    await put("sig2.csv", `${head}R1,success,${D19},\nR2,pending,${D19},${D20}\nR4,pending,${D19},\nR3,success,${D20},\n`);
    expect(await deliver(s)).toEqual(["ingested"]);
    expect(await now(s)).toEqual([`R1 ${D19} pending`, `R2 ${D19} pending`, `R3 ${D20} success`]);
    expect(await held(s)).toHaveLength(3);
    expect((await filesOf(s)).map((f) => [f.rowsTotal, f.rowsOk, f.rowsNew, f.rowsQuarantined, f.rowsDeleted])).toEqual([[3, 3, 3, 0, 0], [4, 1, 1, 3, 0]]);
    await expectCounters(s);
  });
});

// ------------------------------------------------------------------------------------------------ rollback
describe("rolling back pulls (owner, 25 Nov: a changed mapping stored the rows pulled again a second time)", () => {
  // business_date from a fixed CEL: a new version moving it is the KAI case (v1 25 Nov, v3 24 Nov)
  const rbSpec = (date: string, mutable = false): SourceSpec => ({
    fields: [{ name: "ref", type: "string", nullable: false, trim: true }, { name: "status", type: "string", nullable: false, trim: true }],
    mapping: { business_date: { cel: `'${date}'` }, ext_ref: { field: "ref" }, attrs: { status: { field: "status" } } },
    derive: {}, key_fields: ["ref"], mutable, calendar: "id-default",
    input: { kind: "db_watermark", table: "public.mut", watermark: { column: "updated_at", id_columns: ["id"] }, lookback_seconds: 60, chunk: 2 },
  });
  /** Publishes `spec` as the source's next version, retiring the one before. */
  async function publish(s: Src, spec: SourceSpec, version: number) {
    await db.update(sourceVersions).set({ status: "retired" }).where(and(eq(sourceVersions.sourceId, s.sourceId), eq(sourceVersions.status, "published")));
    await db.insert(sourceVersions).values({ id: Bun.randomUUIDv7(), spaceId: s.spaceId, sourceId: s.sourceId, version, status: "published", spec, specHash: `h${version}`, makerId: A, publishedAt: new Date() });
  }
  const pullsOf = (s: Src) => db.select().from(sourcePulls).where(eq(sourcePulls.sourceId, s.sourceId)).orderBy(asc(sourcePulls.startedAt), asc(sourcePulls.id));
  const ask = (s: Src, pullId: string) => db.update(sourceCursors).set({ rollbackFrom: pullId }).where(eq(sourceCursors.sourceId, s.sourceId));
  const byDay = async (s: Src) => (await db.transaction((tx) => tx.select({ ref: records.extRef, d: records.businessDate }).from(records)
    .where(and(eq(records.sourceId, s.sourceId), currentRecord(tx))))).map((r) => `${r.ref} ${r.d}`).sort();
  const rawCount = async (s: Src) => (await db.select({ n: count() }).from(rawRows).where(eq(rawRows.sourceId, s.sourceId)))[0]!.n;

  it("the rows a new version pulled again under another date are stored twice; rolled back from the first pull, the next pull reads them once", async () => {
    await src`insert into mut values (1, '2026-11-24T23:00:00Z', 'R1', 'ok'), (2, '2026-11-24T23:00:00Z', 'R2', 'ok'), (3, '2026-11-24T23:00:30Z', 'R3', 'ok')`;
    const s = await source(A, rbSpec("2026-11-25"));
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    await publish(s, rbSpec("2026-11-24"), 2);
    await src`insert into mut values (4, '2026-11-24T23:00:40Z', 'R4', 'ok')`;
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    // the bug: the look back read R1–R3 again, and under their new date they are new to the dedup
    expect(await byDay(s)).toEqual(["R1 2026-11-24", "R1 2026-11-25", "R2 2026-11-24", "R2 2026-11-25", "R3 2026-11-24", "R3 2026-11-25", "R4 2026-11-24"]);
    const [first, second] = await pullsOf(s);
    expect(first!.startedFrom).toEqual({ watermark: null, watermarkId: null, completeThrough: null });
    expect(second!.startedFrom).toMatchObject({ watermark: first!.watermark });
    await ask(s, first!.id);
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await byDay(s)).toEqual(["R1 2026-11-24", "R2 2026-11-24", "R3 2026-11-24", "R4 2026-11-24"]);
    expect(await allRecords(s)).toBe(4);
    expect(await rawCount(s)).toBe(4);
    await expectCounters(s);
    const pulls = await pullsOf(s);
    expect(pulls.map((p) => [p.status, p.added, p.rolledBackAt !== null])).toEqual([["new", 3, true], ["new", 4, true], ["new", 4, false]]);
    expect(pulls[2]!.startedFrom).toEqual({ watermark: null, watermarkId: null, completeThrough: null }); // read from the beginning
    expect(await cursorOf(s)).toMatchObject({ rollbackFrom: null, lastError: null, watermark: "2026-11-24T23:00:40.000000Z" });
    // every record and raw row is of a pull listed: its origin is the pull's id
    const origins = await db.selectDistinct({ o: records.originId }).from(records).where(eq(records.sourceId, s.sourceId));
    expect(origins.map((o) => o.o)).toEqual([pulls[2]!.id]);
  });

  it("a later pull rolled back alone: the earlier one keeps its rows, the cursor goes back to where it ended, and the rows come back once", async () => {
    await src`insert into mut values (1, '2026-11-24T23:00:00Z', 'R1', 'ok'), (2, '2026-11-24T23:10:00Z', 'R2', 'ok')`;
    const s = await source(A, { ...rbSpec("2026-11-24"), input: { ...(rbSpec("2026-11-24").input as object), lookback_seconds: 0 } as SourceSpec["input"] });
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    const ended = await cursorOf(s);
    await src`insert into mut values (3, '2026-11-24T23:20:00Z', 'R3', 'ok'), (4, '2026-11-24T23:30:00Z', 'R4', 'ok'), (5, '2026-11-24T23:40:00Z', 'R5', 'ok')`;
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    const [first, second] = await pullsOf(s);
    expect(second!.startedFrom).toEqual({ watermark: ended!.watermark, watermarkId: ended!.watermarkId, completeThrough: ended!.completeThrough!.toISOString() });
    await ask(s, second!.id);
    // the rollback, then a pull that can't connect: what the rollback left is what we see
    ingestHooks.connect = () => { throw new ConnectorError("host", null, "Can't reach the source database."); };
    expect(await pullSource(scope(s), probe)).toBe("failed");
    expect(await byDay(s)).toEqual(["R1 2026-11-24", "R2 2026-11-24"]);
    expect(await cursorOf(s)).toMatchObject({ rollbackFrom: null, watermark: ended!.watermark, watermarkId: ended!.watermarkId, completeThrough: ended!.completeThrough });
    await expectCounters(s);
    expect((await pullsOf(s)).map((p) => p.id === first!.id ? p.rolledBackAt : "x")).toContain(null);
    Object.assign(ingestHooks, defaultHooks);
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await byDay(s)).toEqual(["R1 2026-11-24", "R2 2026-11-24", "R3 2026-11-24", "R4 2026-11-24", "R5 2026-11-24"]);
    expect(await allRecords(s)).toBe(5);
    await expectCounters(s);
  });

  it("a closed business date refuses it: nothing removed, the request dropped, and the pull it ran in says why", async () => {
    await src`insert into mut values (1, '2026-11-24T23:00:00Z', 'R1', 'ok')`;
    const s = await source(A, rbSpec("2026-11-24"));
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    const [first] = await pullsOf(s);
    await ask(s, first!.id);
    ingestHooks.dayClosed = async (_tx, _s, d) => d === "2026-11-24";
    expect(await pullSource(scope(s), probe)).toBe("failed");
    expect(await byDay(s)).toEqual(["R1 2026-11-24"]);
    const pulls = await pullsOf(s);
    expect(pulls.map((p) => [p.status, p.rolledBackAt])).toEqual([["new", null], ["failed", null]]);
    expect(pulls[1]!.error).toBe("Rollback not done: business date 2026-11-24 is signed off in a recon, so it is final. Nothing was removed.");
    expect((await cursorOf(s))!.rollbackFrom).toBeNull();
  });

  it("a pull whose start isn't known (before 0072) is refused; one rolled back already is a no-op", async () => {
    await src`insert into mut values (1, '2026-11-24T23:00:00Z', 'R1', 'ok')`;
    const s = await source(A, rbSpec("2026-11-24"));
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    const [first] = await pullsOf(s);
    await db.update(sourcePulls).set({ startedFrom: null }).where(eq(sourcePulls.id, first!.id));
    await ask(s, first!.id);
    expect(await pullSource(scope(s), probe)).toBe("failed");
    expect((await pullsOf(s))[1]!.error).toMatch(/^Rollback not done: where that pull started isn't known/);
    expect(await allRecords(s)).toBe(1);
    await db.update(sourcePulls).set({ rolledBackAt: new Date() }).where(eq(sourcePulls.id, first!.id));
    await ask(s, first!.id);
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await allRecords(s)).toBe(1);
    expect((await cursorOf(s))!.rollbackFrom).toBeNull();
  });

  it("a mutable source: the records a rolled back pull replaced count again; quarantined lines of the pull go too", async () => {
    await src`insert into mut values (1, '2026-11-24T23:00:00Z', 'R1', 'pending'), (2, '2026-11-24T23:00:00Z', 'R2', 'pending')`;
    const s = await source(A, rbSpec("2026-11-24", true));
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    await src`update mut set status = 'success', updated_at = '2026-11-24T23:05:00Z' where id = 1`;
    await src`insert into mut values (3, '2026-11-24T23:06:00Z', ' ', 'bad')`; // an empty key field: quarantined
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await quarantined(s)).toHaveLength(1);
    const status = async () => (await db.transaction((tx) => tx.select({ ref: records.extRef, attrs: records.attrs }).from(records)
      .where(and(eq(records.sourceId, s.sourceId), currentRecord(tx))))).map((r) => `${r.ref} ${(r.attrs as { status: string }).status}`).sort();
    expect(await status()).toEqual(["R1 success", "R2 pending"]);
    await ask(s, (await pullsOf(s))[1]!.id);
    ingestHooks.connect = () => { throw new ConnectorError("host", null, "Can't reach the source database."); };
    expect(await pullSource(scope(s), probe)).toBe("failed");
    expect(await status()).toEqual(["R1 pending", "R2 pending"]);
    expect(await quarantined(s)).toHaveLength(0);
    expect(await allRecords(s)).toBe(2);
    await expectCounters(s);
    Object.assign(ingestHooks, defaultHooks);
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await status()).toEqual(["R1 success", "R2 pending"]);
    expect(await quarantined(s)).toHaveLength(1);
    await expectCounters(s);
  });
});

describe("deliveries: when each business date became complete (source_deliveries)", () => {
  const deliveriesOf = async (s: Src) => (await db.select().from(sourceDeliveries).where(eq(sourceDeliveries.sourceId, s.sourceId)).orderBy(asc(sourceDeliveries.businessDate)))
    .map((r) => ({ date: r.businessDate, at: r.completedAt.toISOString() }));

  it("an empty delivery completes nothing: a file with no row OK, a first snapshot with no row; the first one with rows does", async () => {
    const k = await source(A, kseiSpec());
    const noSid = ["A1", "B1", "TSTSRE001", "D4", "E5", "F6", "G7", "H8", "I9", "J10", "K11", "L12", "", "N14"].join("|") + "\n";
    await put("act20261102.txt", noSid, new Date(Date.now() - 3_600_000));
    expect(await deliver(k)).toEqual(["ingested"]);
    expect(await deliveriesOf(k)).toEqual([]);
    await put("act20261102.txt", KSEI_FILE);
    expect(await deliver(k)).toEqual(["ingested"]);
    expect((await deliveriesOf(k)).map((d) => d.date)).toEqual([D]);
    const m = await source(A, medallionSpec());
    expect(await snapshotSource(scope(m), D, probe)).toBe("active");
    expect(await deliveriesOf(m)).toEqual([]);
    await medallion(D, [1]);
    expect(await snapshotSource(scope(m), D, probe)).toBe("active");
    expect((await deliveriesOf(m)).map((d) => d.date)).toEqual([D]);
  });

  it("a date that hasn't ended completes nothing: today's file or snapshot is not kept as complete", async () => {
    const today = todayIn(new Date());
    const k = await source(A, kseiSpec());
    await put(`act${today.replaceAll("-", "")}.txt`, KSEI_FILE, new Date(Date.now() - 3_600_000));
    expect(await deliver(k)).toEqual(["ingested"]);
    const m = await source(A, medallionSpec());
    await medallion(today, [1, 2]);
    expect(await snapshotSource(scope(m), today, probe)).toBe("active");
    expect([...(await deliveriesOf(k)), ...(await deliveriesOf(m))]).toEqual([]);
  });

  it("a file: its date is complete when it is ingested; a later version or a resend keeps the first time", async () => {
    const k = await source(A, kseiSpec());
    await put("act20261102.txt", KSEI_FILE, new Date(Date.now() - 3_600_000));
    expect(await deliver(k)).toEqual(["ingested"]);
    const first = await deliveriesOf(k);
    expect(first.map((d) => d.date)).toEqual([D]);
    // kept with when it was due by the rule then: no deadline and no recon, the end of the next business day (Tue 3 Nov)
    expect((await db.select({ due: sourceDeliveries.dueAt }).from(sourceDeliveries).where(eq(sourceDeliveries.sourceId, k.sourceId)))[0]!.due?.toISOString()).toBe("2026-11-03T17:00:00.000Z");
    await put("act20261102.txt", KSEI_FILE);
    expect(await deliver(k)).toEqual(["rejected"]);
    await put("act20261102.txt", [1, 2, 3].map(kseiLine).join("\n") + "\n", new Date(Date.now() + 1000));
    expect(await deliver(k)).toEqual(["ingested"]);
    expect(await deliveriesOf(k)).toEqual(first);
  });

  it("a snapshot: its date is complete when it becomes active; a failed one records nothing, a later one keeps the first time", async () => {
    const m = await source(A, medallionSpec());
    await src`insert into medallion (business_date, sid, fail) values (${D}::date, ${sid(1)}, true)`;
    expect(await snapshotSource(scope(m), D, probe)).toBe("failed");
    expect(await deliveriesOf(m)).toEqual([]);
    await src`truncate medallion`;
    await medallion(D, [1, 2]);
    expect(await snapshotSource(scope(m), D, probe)).toBe("active");
    const first = await deliveriesOf(m);
    expect(first.map((d) => d.date)).toEqual([D]);
    expect(await snapshotSource(scope(m), D, probe)).toBe("active");
    expect(await deliveriesOf(m)).toEqual(first);
  });

  it("a watermark pull: the dates whose end complete_through just passed; the first pull is the baseline (its earlier dates stay unknown)", async () => {
    let wm = "2026-11-19T10:00:00Z", id = 1;
    const cols = [["ext_ref", "text"], ["account_ref", "text"], ["amount", "numeric(18,2)"], ["event_time", "timestamp with time zone"], ["updated_at", "timestamp with time zone"], ["id", "bigint"]];
    ingestHooks.connect = () => ({
      introspect: async () => cols.map(([name, type]) => ({ name: name!, type: type!, nullable: false })),
      hasNew: async () => true,
      pullWatermark: async function* () { yield [{ ext_ref: `R${id}`, account_ref: "ACC1", amount: "1.00", event_time: "2026-11-19T01:00:00Z", updated_at: wm, id: String(id++) }]; },
      close: async () => {},
    }) as unknown as Connector;
    const s = await source(A, bifastSpec({ lookback: 0 }));
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await deliveriesOf(s)).toEqual([]);
    wm = "2026-11-21T01:00:00Z";
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    const done = await deliveriesOf(s);
    expect(done.map((d) => d.date)).toEqual(["2026-11-19", "2026-11-20"]);
    expect(await pullSource(scope(s), probe)).toBe("pulled"); // the same watermark again: nothing more
    expect(await deliveriesOf(s)).toEqual(done);
  });

  it("a watermark pull: every page of the first pull is the baseline, not only its first", async () => {
    const pages = ["2026-11-19T10:00:00Z", "2026-11-20T10:00:00Z", "2026-11-22T10:00:00Z"];
    const cols = [["ext_ref", "text"], ["account_ref", "text"], ["amount", "numeric(18,2)"], ["event_time", "timestamp with time zone"], ["updated_at", "timestamp with time zone"], ["id", "bigint"]];
    ingestHooks.connect = () => ({
      introspect: async () => cols.map(([name, type]) => ({ name: name!, type: type!, nullable: false })),
      hasNew: async () => true,
      pullWatermark: async function* () {
        for (const [i, wm] of pages.entries()) yield [{ ext_ref: `R${i}`, account_ref: "ACC1", amount: "1.00", event_time: "2026-11-19T01:00:00Z", updated_at: wm, id: String(i + 1) }];
      },
      close: async () => {},
    }) as unknown as Connector;
    const s = await source(A, bifastSpec({ lookback: 0 }));
    expect(await pullSource(scope(s), probe)).toBe("pulled");
    expect(await deliveriesOf(s)).toEqual([]);
  });
});

describe("maintenance.partitions", () => {
  it("adds this month and the next two to records and raw_rows, as the app role", async () => {
    await ensureIngestPartitions(probe, new Date("2027-05-20T00:00:00Z"));
    for (const t of ["records", "raw_rows"]) {
      expect((await partitionsOf(t)).map((p) => p.name).filter((n) => n >= `${t}_2027_05` && n <= `${t}_2027_12`)).toEqual([`${t}_2027_05`, `${t}_2027_06`, `${t}_2027_07`]);
    }
  });
});

describe("a month with no partition yet, met during ingest", () => {
  const months = ["2031_03", "2031_04"];
  beforeEach(async () => {
    await dropPartitions(months.flatMap((m) => [`raw_rows_${m}`, `records_${m}`]));
  });

  it("a first ingest of the month that rolls back leaves the partition there; the next file of the month ingests", async () => {
    const k = await source(A, kseiSpec({ format: { kind: "delimited", delimiter: "|", quote: '"', header: false, encoding: "utf-8" } } as never));
    // a first batch of 1,000 lines written, then a quote never closed: the file's transaction rolls back
    await put("act20310305.txt", `${Array.from({ length: 1000 }, () => kseiLine(1)).join("\n")}\n"${kseiLine(2)}\n`);
    expect(await deliver(k)).toEqual(["failed"]);
    await put("act20310306.txt", `${kseiLine(1)}\n${kseiLine(2)}\n`);
    expect(await deliver(k)).toEqual(["ingested"]);
    expect(await current(k, "2031-03-06")).toBe(2);
  });

  it("two files of a new month at once both ingest; the partition is made in its own transaction, never in the file's", async () => {
    const [k1, k2] = [await source(A, kseiSpec()), await source(A, kseiSpec())];
    await put("act20310407.txt", [1, 2, 3].map(kseiLine).join("\n") + "\n");
    const [f1] = await scanSource(scope(k1), probe, LATER()) as [InboxFile];
    const [f2] = await scanSource(scope(k2), probe, LATER()) as [InboxFile];
    expect(await Promise.all([ingestFile(scope(k1), f1, probe), ingestFile(scope(k2), f2, probe)])).toEqual(["ingested", "ingested"]);
    expect([await current(k1), await current(k2)]).toEqual([3, 3]);
    const x = await xmins("records_2031_04", "records", k1.sourceId);
    expect(x.rows).toHaveLength(1);
    expect(x.rows).not.toContain(x.ddl);
  });
});
