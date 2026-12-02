// A file feed's mapping reads its file's values besides the row (owner, 2 Dec): file.date, file.name, file.member and
// file.reportDate, the same in a run's load and revision, a dry run and Preview a date; a plain file and a zip package;
// a print report with and without its report date; a value that doesn't exist refused on save, and `file` refused in a
// host feed's mapping (preview.test.ts). A revision compares them as any mapped column: the same file sent again changes
// nothing, a zip member renamed updates the column that reads file.member (source_member itself stays out of the compare).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ImportReportDetectDto, ImportReportFormat } from "@starterkit/shared/contracts/import-report";
import type { ImportFeedDto, ImportFileFeedSpec, ImportPreviewDto } from "@starterkit/shared/contracts/imports";
import { billerFileParts } from "@starterkit/shared/import-files";
import { reportRowNames } from "@starterkit/shared/import-report";
import { asc, eq } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { ftpServer, type TestServer } from "../../../../../test/helpers/file-servers";
import { resetStaging, STAGING_SCHEMA, stagingSql } from "../../../../../test/helpers/staging";
import { buildZip } from "../../../../../test/helpers/zip-writer";
import { client, db } from "../../../../kernel/db";
import { retryDefaults } from "../../../../kernel/db-retry";
import { activity } from "../../../audit";
import { type FeedRow, processDate } from "../../engine";
import { packageLocks } from "../../packages";
import { importChecks, importFeeds } from "../../schema";
import { twoLineReport } from "../unit/report-fixtures";

const manual = { trigger: "manual" as const };
const dry = { trigger: "manual" as const, dryRun: true };
const KAI = billerFileParts("kai");

let sa: string;
let ftp: TestServer;
let dir: string;
const savedRetry = { ...retryDefaults };
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "kept-"));
  process.env.IMPORT_FILES_DIR = dir;
  retryDefaults.delaysMs = [0, 0];
  retryDefaults.sleep = async () => {};
  packageLocks.client = client;
  ftp = await ftpServer();
});
afterAll(async () => {
  Object.assign(retryDefaults, savedRetry);
  packageLocks.client = null;
  await ftp.close();
  await rm(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetData();
  await resetStaging();
  await db.delete(activity);
  await db.delete(importFeeds);
  for (const e of await readdir(ftp.root)) await rm(path.join(ftp.root, e), { recursive: true, force: true });
  for (const e of await readdir(dir)) await rm(path.join(dir, e), { recursive: true, force: true });
  sa = await signIn("superadmin");
});

const ftpConn = () => ({ engine: "ftp", host: "127.0.0.1", port: ftp.port, user: "feed", tls: false, auth: "password", connectTimeoutSeconds: 5, password: "secret", hostKey: null });
const json = async <T>(r: Response | Promise<Response>): Promise<T> => (await (await r).json()) as T;
const checks = (feedId: string) => db.select().from(importChecks).where(eq(importChecks.feedId, feedId)).orderBy(asc(importChecks.at), asc(importChecks.id));
async function feedOf(name: string, spec: ImportFileFeedSpec): Promise<FeedRow> {
  const r = await call("POST", "/v1/imports/feeds", { token: sa, body: { name, spec } });
  expect(r.status).toBe(201);
  const f = (await r.json()) as ImportFeedDto;
  expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: ftpConn() })).status).toBe(200);
  expect((await call("POST", `/v1/imports/feeds/${f.id}/table`, { token: sa })).status).toBe(201);
  const [row] = await db.select().from(importFeeds).where(eq(importFeeds.id, f.id));
  return row as FeedRow;
}

/** The four file values in their own columns; `name`: the only file name the dry run's check accepts (allowed values). */
const fileColumns = (name: string) => [
  { name: "file_date", type: "date" as const, required: true }, { name: "src_file", type: "varchar" as const, length: 100, required: true, allowed: [name] },
  { name: "zip_member", type: "varchar" as const, length: 100, required: false }, { name: "report_date", type: "date" as const, required: false },
];
const fileMapping = [
  { column: "file_date", expr: "file.date" }, { column: "src_file", expr: "file.name" }, { column: "zip_member", expr: "file.member" }, { column: "report_date", expr: "file.reportDate" },
];
const valuesOf = async (table: string, key: string) => (await stagingSql().unsafe(
  `select ${key} as k, file_date::text as file_date, src_file, zip_member, report_date::text as report_date from "${STAGING_SCHEMA}".${table} where deleted_at is null order by ${key}`,
)) as { k: string; file_date: string; src_file: string; zip_member: string | null; report_date: string | null }[];

describe("a plain file", () => {
  const D = "2026-11-02";
  const NAME = "MEGA_KAI_20261102.txt";
  const lines = (remark = "KAI RTS 4.0") => [
    `20261102 13:30:10;${remark};MEGA;1213675062778;500000`,
    "20261102 14:01:02;KAI RTS 4.0;MEGA;ABC0000000001;125000",
    "20261102 09:15:00;KAI RTS 4.0;MEGA;1213675062780;0",
  ].join("\r\n");
  const spec = (): ImportFileFeedSpec => ({
    kind: "file", historySource: KAI.historySource, startDate: "2026-11-01", due: KAI.due, location: { ...KAI.location, readySeconds: 0 }, read: KAI.read,
    table: { ...KAI.table, columns: [...KAI.table.columns, ...fileColumns(NAME)] }, mapping: [...KAI.mapping, ...fileMapping], schedule: KAI.schedule,
  });

  it("Preview a date, a dry run and the load each read the File date and the file's name; no zip member, no report date (NULL)", async () => {
    await ftp.put(`20261102/${NAME}`, lines());
    const f = await feedOf("KAI biller", spec());
    const p = await json<ImportPreviewDto>(call("POST", `/v1/imports/feeds/${f.id}/file-preview`, { token: sa, body: { date: D } }));
    expect(p.mapped[0]).toEqual({ values: expect.objectContaining({ file_date: D, src_file: NAME, zip_member: null, report_date: null }), errors: [] });
    // the wizard's preview: the spec as edited and the server as typed
    const typed = await json<ImportPreviewDto>(call("POST", "/v1/imports/feeds/preview", { token: sa, body: { date: D, spec: spec(), connection: ftpConn() } }));
    expect(typed.mapped[2]!.values).toMatchObject({ file_date: D, src_file: NAME });
    // a dry run: every row passes the file name's allowed value, the File date is the date column's span
    expect(await processDate(db, f, D, dry)).toBe("DRY_RUN");
    const [d] = await checks(f.id);
    expect(d).toMatchObject({ result: "dry_run", rows: 3 });
    expect(d!.dates).toContainEqual({ column: "file_date", from: D, to: D });
    expect((d!.dates as { column: string }[]).map((x) => x.column)).not.toContain("report_date");
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    expect((await valuesOf("stg_kai_biller", "ref_id")).map(({ k: _, ...v }) => v)).toEqual(Array(3).fill({ file_date: D, src_file: NAME, zip_member: null, report_date: null }));
  });

  it("a revision compares them as any mapped column: the file sent again with one row changed updates that row only", async () => {
    await ftp.put(`20261102/${NAME}`, lines());
    const f = await feedOf("KAI biller", spec());
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    await ftp.put(`20261102/${NAME}`, lines("KAI RTS 4.1"));
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    const c = (await checks(f.id)).at(-1)!;
    expect([c.updated, c.unchanged, c.inserted, c.deleted]).toEqual([1, 2, 0, 0]);
  });

  it("a value that doesn't exist is refused on save, naming the ones that do", async () => {
    const r = await call("POST", "/v1/imports/feeds", { token: sa, body: { name: "KAI biller", spec: { ...spec(), mapping: [...KAI.mapping, ...fileMapping.map((m) => (m.column === "file_date" ? { ...m, expr: "file.dat" } : m))] } } });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: { message: string } }).error.message)
      .toBe("Mapping: file_date: file has no value dat: a file feed's mapping reads file.date, file.name, file.member and file.reportDate.");
  });
});

describe("a zip package", () => {
  const D = "2026-11-30";
  const ZIP = "PKG_30112026_01.zip";
  const kaiLines = (n: number) => Array.from({ length: n }, (_, i) => `20261130 1${i}:00:00;KAI RTS 4.0;MEGA;REF${String(i).padStart(8, "0")};${(i + 1) * 1000}`).join("\r\n");
  const spec = (): ImportFileFeedSpec => ({
    kind: "file", historySource: "PKG_KAI", startDate: "2026-11-01", due: KAI.due,
    location: { path: "/out/{yyyyMMdd}/PKG_{ddMMyyyy}*.zip", readySeconds: 0, package: { kind: "zip", member: "KAI_*.txt", take: "one", encrypted: false } },
    read: KAI.read, table: { ...KAI.table, name: "stg_pkg_kai", columns: [...KAI.table.columns, ...fileColumns(ZIP)] }, mapping: [...KAI.mapping, ...fileMapping], schedule: KAI.schedule,
  });
  const putZip = (member: string) => ftp.put(`out/20261130/${ZIP}`, buildZip([{ name: member, data: kaiLines(3) }]));

  it("file.name is the zip's, file.member the member's, in Preview a date, a dry run and the load; the same zip again changes nothing", async () => {
    await putZip("KAI_1.txt");
    const f = await feedOf("KAI zip", spec());
    const p = await json<ImportPreviewDto>(call("POST", `/v1/imports/feeds/${f.id}/file-preview`, { token: sa, body: { date: D } }));
    expect(p.mapped.map((m) => m.values && [m.values.src_file, m.values.zip_member, m.values.file_date])).toEqual(Array(3).fill([ZIP, "KAI_1.txt", D]));
    expect(await processDate(db, f, D, dry)).toBe("DRY_RUN");
    expect((await checks(f.id))[0]!.dates).toContainEqual({ column: "file_date", from: D, to: D });
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    expect((await valuesOf("stg_pkg_kai", "ref_id")).map(({ k: _, ...v }) => v)).toEqual(Array(3).fill({ file_date: D, src_file: ZIP, zip_member: "KAI_1.txt", report_date: null }));
    expect(await processDate(db, f, D, manual)).toBe("SKIPPED");
  });

  it("a member renamed on a revision updates the column that reads file.member, row by row", async () => {
    await putZip("KAI_1.txt");
    const f = await feedOf("KAI zip", spec());
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    await putZip("KAI_renamed.txt");
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    const c = (await checks(f.id)).at(-1)!;
    expect([c.updated, c.unchanged, c.inserted, c.deleted]).toEqual([3, 0, 0, 0]);
    expect((await valuesOf("stg_pkg_kai", "ref_id")).map((r) => r.zip_member)).toEqual(Array(3).fill("KAI_renamed.txt"));
  });
});

describe("a print report", () => {
  const D = "2026-10-03";
  const LOCATION = { path: "/out/{yyyyMMdd}/NPG_*.TXT", readySeconds: 0 };
  const NAME = "NPG_2026100301.TXT";
  const fx = twoLineReport();
  const specOf = (format: ImportReportFormat): ImportFileFeedSpec => ({
    kind: "file", historySource: "NPG_FILE", startDate: "2026-10-01", due: { time: "15:00", graceMinutes: 60, days: 1 }, location: LOCATION,
    read: { format, columns: reportRowNames(format) },
    table: { name: "stg_npg", columns: [{ name: "ref_no", type: "varchar", length: 20, required: true }, ...fileColumns(NAME)], dedupe: [{ column: "ref_no", normalize: false }] },
    mapping: [{ column: "ref_no", expr: "row.ref_no" }, ...fileMapping], schedule: { crons: ["0 11-15 * * *"], maxMinutes: 30 },
  });
  const detected = async () => {
    const r = await json<ImportReportDetectDto>(call("POST", "/v1/imports/file-detect/report", { token: sa, body: { connection: ftpConn(), location: { path: LOCATION.path }, date: D } }));
    expect(r.format?.reportDate).toBeDefined();
    return r.format!;
  };

  it("file.reportDate is the date its header prints, in Preview a date, a dry run and the load", async () => {
    await ftp.put(`out/20261003/${NAME}`, fx.text);
    const f = await feedOf("NPG report", specOf(await detected()));
    const p = await json<ImportPreviewDto>(call("POST", `/v1/imports/feeds/${f.id}/file-preview`, { token: sa, body: { date: D } }));
    expect(p.mapped[0]!.values).toMatchObject({ file_date: D, src_file: NAME, zip_member: null, report_date: "2026-10-04" });
    expect(await processDate(db, f, D, dry)).toBe("DRY_RUN");
    expect((await checks(f.id))[0]!.dates).toContainEqual({ column: "report_date", from: "2026-10-04", to: "2026-10-04" });
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    const rows = await valuesOf("stg_npg", "ref_no");
    expect(rows).toHaveLength(fx.rows);
    expect(new Set(rows.map((r) => `${r.file_date} ${r.src_file} ${r.zip_member} ${r.report_date}`))).toEqual(new Set([`${D} ${NAME} null 2026-10-04`]));
  });

  it("a reading without a report date: file.reportDate is NULL everywhere", async () => {
    await ftp.put(`out/20261003/${NAME}`, fx.text);
    const { reportDate: _, ...format } = await detected();
    const f = await feedOf("NPG report", specOf(format));
    const p = await json<ImportPreviewDto>(call("POST", `/v1/imports/feeds/${f.id}/file-preview`, { token: sa, body: { date: D } }));
    expect(p.mapped[0]!.values).toMatchObject({ file_date: D, report_date: null });
    expect(await processDate(db, f, D, dry)).toBe("DRY_RUN");
    expect((await checks(f.id))[0]!.dates).not.toContainEqual(expect.objectContaining({ column: "report_date" }));
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    expect(new Set((await valuesOf("stg_npg", "ref_no")).map((r) => r.report_date))).toEqual(new Set([null]));
  });
});
