// Import file feeds, stage 2 (spec 2026-12-01 §7, §8): a print report on the feed's FTP server, detected through the
// routes (the server's file, the kept copy, a sample picked on the computer), read through the stored Report format,
// checked against its own totals and its format every day before anything loads; the routes' guards and check order.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ImportReportDetectDto, ImportReportFormat } from "@starterkit/shared/contracts/import-report";
import type { ImportDateDto, ImportFeedDto, ImportFileFeedSpec, ImportPreviewDto } from "@starterkit/shared/contracts/imports";
import { reportRowNames } from "@starterkit/shared/import-report";
import { asc, eq } from "drizzle-orm";
import { createApp } from "../../../../app";
import { call, request, resetData, signIn } from "../../../../../test/helpers/app";
import { ftpServer, type TestServer } from "../../../../../test/helpers/file-servers";
import { resetStaging, STAGING_SCHEMA, stagingSql } from "../../../../../test/helpers/staging";
import { db } from "../../../../kernel/db";
import { retryDefaults } from "../../../../kernel/db-retry";
import { activity } from "../../../audit";
import { type FeedRow, processDate } from "../../engine";
import { importChecks, importFeeds } from "../../schema";
import { fakeCard, journalReport, twoLineReport } from "../unit/report-fixtures";

const D = "2026-10-03", D2 = "2026-10-04";
const manual = { trigger: "manual" as const };
const LOCATION = { path: "/out/{yyyyMMdd}/NPG_*.TXT", readySeconds: 0 };
const fx = twoLineReport();

let sa: string;
let ftp: TestServer;
let dir: string;
const savedRetry = { ...retryDefaults };
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "kept-"));
  process.env.IMPORT_FILES_DIR = dir;
  retryDefaults.delaysMs = [0, 0];
  retryDefaults.sleep = async () => {};
  ftp = await ftpServer();
});
afterAll(async () => {
  Object.assign(retryDefaults, savedRetry);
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
const put = (date: string, text: string) => ftp.put(`out/${date.replaceAll("-", "")}/NPG_${date.replaceAll("-", "")}01.TXT`, text);
const detectBody = (date = D) => ({ connection: ftpConn(), location: { path: LOCATION.path }, date });

/** The format detect proposes for the server's file, with its suggested totals. */
async function detected(): Promise<ImportReportFormat> {
  const r = await json<ImportReportDetectDto>(call("POST", "/v1/imports/file-detect/report", { token: sa, body: detectBody() }));
  expect(r.format).not.toBeNull();
  return r.format!;
}
const specOf = (format: ImportReportFormat): ImportFileFeedSpec => ({
  kind: "file", historySource: "NPG_FILE", startDate: "2026-10-01", due: { time: "15:00", graceMinutes: 60, days: 1 }, location: LOCATION,
  read: { format, columns: reportRowNames(format) },
  table: { name: "stg_npg", columns: [
    { name: "ref_no", type: "varchar", length: 20, required: true }, { name: "tx_date", type: "date", required: true },
    { name: "card", type: "varchar", length: 19, required: true }, { name: "amount", type: "numeric", precision: 18, scale: 2, required: true },
    { name: "issuer", type: "varchar", length: 60, required: true },
  ], dedupe: [{ column: "ref_no", normalize: false }] },
  mapping: [
    { column: "ref_no", expr: "row.ref_no" }, { column: "tx_date", expr: "row.tanggal" }, { column: "card", expr: "row.no_kartu" },
    { column: "amount", expr: "row.amount" }, { column: "issuer", expr: "row.issuer" },
  ],
  schedule: { crons: ["0 11-15 * * *"], maxMinutes: 30 },
});
async function feedOf(format: ImportReportFormat): Promise<FeedRow> {
  const f = await json<ImportFeedDto>(call("POST", "/v1/imports/feeds", { token: sa, body: { name: "NPG report", spec: specOf(format) } }));
  expect(f.kind).toBe("file");
  expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: ftpConn() })).status).toBe(200);
  expect((await call("POST", `/v1/imports/feeds/${f.id}/table`, { token: sa })).status).toBe(201);
  const [row] = await db.select().from(importFeeds).where(eq(importFeeds.id, f.id));
  return row as FeedRow;
}
const stg = async () => (await stagingSql().unsafe(`select ref_no, tx_date::text as tx_date, card, amount::text as amount, issuer from "${STAGING_SCHEMA}".stg_npg order by ref_no`)) as Record<string, string>[];
const hist = async () => (await stagingSql().unsafe(`select status, error_message, file_date::text as file_date from "${STAGING_SCHEMA}".import_file_history where source = 'NPG_FILE' order by created_at`)) as Record<string, string>[];
const checks = () => db.select().from(importChecks).orderBy(asc(importChecks.at), asc(importChecks.id));

describe("routes", () => {
  it("guard: import.manage detects (the server's file, a feed's, a picked sample); the body's 400 after the guard; a sample's query 400 before it; 404 for an unknown feed", async () => {
    const viewer = await signIn("viewer");
    expect((await call("POST", "/v1/imports/file-detect/report", { body: detectBody() })).status).toBe(401);
    expect((await call("POST", "/v1/imports/file-detect/report", { token: viewer, body: detectBody() })).status).toBe(403);
    expect((await call("POST", "/v1/imports/file-detect/report", { token: sa, body: { nonsense: 1 } })).status).toBe(400);
    expect((await call("POST", `/v1/imports/feeds/${Bun.randomUUIDv7()}/detect/report`, { token: viewer, body: detectBody() })).status).toBe(403);
    expect((await call("POST", `/v1/imports/feeds/${Bun.randomUUIDv7()}/detect/report`, { token: sa, body: detectBody() })).status).toBe(404);
    expect((await call("POST", "/v1/imports/feeds/nope/detect/report", { token: sa, body: detectBody() })).status).toBe(404);
    // the query's 400 comes before the session is read
    expect((await call("POST", "/v1/imports/report-sample")).status).toBe(400);
    expect((await call("POST", "/v1/imports/report-sample?size=10")).status).toBe(401);
    expect((await call("POST", "/v1/imports/report-sample?size=10", { token: viewer })).status).toBe(403);
  });

  it("detect from the server: the sample's lines, the proposed format, the kind with its suggested totals and card columns", async () => {
    await put(D, fx.text);
    const r = await json<ImportReportDetectDto>(call("POST", "/v1/imports/file-detect/report", { token: sa, body: detectBody() }));
    expect(r.file).toMatchObject({ name: "NPG_2026100301.TXT", size: fx.text.length, from: "server" });
    expect(r.sample).toMatchObject({ complete: true, tailFrom: null });
    expect(r.sample.lines).toEqual(fx.lines);
    expect(r.kinds).toHaveLength(1);
    expect(r.kinds[0]).toMatchObject({ rows: fx.rows, cards: ["no_kartu"], totals: { match: "TOTAL FREK. JUMLAH IDR", scope: "section" } });
    expect(r.format).toMatchObject({ kind: "report", load: "k1", asa: true });
    const none = await call("POST", "/v1/imports/file-detect/report", { token: sa, body: detectBody("2026-10-09") });
    expect(none.status).toBe(400);
  });

  it("a sample picked on the computer: the whole file, or its head and tail; too large is 413; a body that isn't its length is 400", async () => {
    const app = createApp();
    const up = (body: Uint8Array, query: string, name = "NPG%20sample.TXT") => request(app, `/v1/imports/report-sample?${query}`, {
      method: "POST", body, headers: { "X-Internal-Token": process.env.INTERNAL_API_TOKEN!, Authorization: `Bearer ${sa}`, "x-file-name": name, "content-type": "application/octet-stream", "content-length": String(body.length) },
    });
    const bytes = new TextEncoder().encode(fx.text);
    const whole = await json<ImportReportDetectDto>(up(bytes, `size=${bytes.length}`));
    expect(whole.file).toEqual({ name: "NPG sample.TXT", size: bytes.length, path: null, from: "upload" });
    expect(whole.sample.complete).toBe(true);
    expect(whole.kinds[0]!.rows).toBe(fx.rows);
    const parts = await json<ImportReportDetectDto>(up(new Uint8Array([...bytes.subarray(0, 3000), ...bytes.subarray(bytes.length - 1500)]), `size=${bytes.length * 40}&head=3000`));
    expect(parts.sample.complete).toBe(false);
    expect(parts.sample.tailFrom).toBeGreaterThan(0);
    expect((await up(bytes, `size=${bytes.length + 1}`)).status).toBe(400);
    expect((await up(new Uint8Array(10 * 1024 * 1024 + 1), `size=${10 * 1024 * 1024 + 1}`)).status).toBe(413);
    expect((await up(bytes, `size=${bytes.length}`, "")).status).toBe(400);
  });
});

describe("a report feed's date", () => {
  it("loads its rows with the context values carried down; the check and the date's details carry the totals compared", async () => {
    await put(D, fx.text);
    const f = await feedOf(await detected());
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    const rows = await stg();
    expect(rows).toHaveLength(fx.rows);
    expect(rows[0]).toEqual({ ref_no: "100300000001", tx_date: "2026-10-03", card: fakeCard(1), amount: rows[0]!.amount!, issuer: "AA-BANK ALPHA" });
    expect(rows.reduce((s, r) => s + Math.round(Number(r.amount) * 100), 0)).toBe(fx.amount);
    const [c] = await checks();
    expect(c).toMatchObject({ result: "imported", rows: fx.rows, inserted: fx.rows });
    expect(c!.totals).toMatchObject({ match: "TOTAL FREK. JUMLAH IDR", scope: "section", checked: 4, matched: 4, mismatch: null, message: "4 of 4 section totals match." });
    // the report's own date (its header's TANGGAL), kept as information
    expect(c!.reportDate).toBe("2026-10-04");
    const day = await json<ImportDateDto>(call("GET", `/v1/imports/feeds/${f.id}/dates/${D}`, { token: sa }));
    expect(day.checks[0]!.totals).toMatchObject({ checked: 4, matched: 4 });
    expect(day.checks[0]!.reportDate).toBe("2026-10-04");
  });

  it("a total that doesn't match fails the date before anything loads: history FAILED with what the file says and what was read", async () => {
    await put(D, fx.text);
    const f = await feedOf(await detected());
    await put(D2, twoLineReport({ badTotal: true, seed: 8 }).text);
    expect(await processDate(db, f, D2, manual)).toBe("FAILED");
    expect(await stg()).toEqual([]);
    const [h] = await hist();
    expect(h).toMatchObject({ status: "FAILED", file_date: D2 });
    expect(h!.error_message).toMatch(/^Total doesn't match \(the total on line [\d,]+\): the file says Rows 9, amount [\d,.]+; read Rows 9, amount [\d,.]+\. Nothing was loaded\.$/);
    const [c] = await checks();
    expect(c).toMatchObject({ result: "failed" });
    expect(c!.message).toBe(h!.error_message ?? null);
    expect(c!.totals).toMatchObject({ checked: 4, matched: 3 });
    expect(JSON.stringify(c)).not.toContain(fakeCard(1));
  });

  it("a date with more rows than IMPORT_FILE_MAX_ROWS fails before anything loads, saying so", async () => {
    const big = twoLineReport({ sections: 2, perSection: 600, perPage: 50 });
    await put(D, big.text);
    const f = await feedOf(await detected());
    await put(D2, big.text);
    process.env.IMPORT_FILE_MAX_ROWS = "1000";
    try {
      expect(await processDate(db, f, D2, manual)).toBe("FAILED");
    } finally {
      delete process.env.IMPORT_FILE_MAX_ROWS;
    }
    expect(await stg()).toEqual([]);
    expect((await checks()).at(-1)!.message).toBe("The file has more than 1,000 rows, over the limit for one date (IMPORT_FILE_MAX_ROWS), so nothing was loaded. Ask for the limit to be raised with the worker's memory, or for the file to be split.");
  });

  it("a file that no longer reads like its format fails before anything loads, saying what didn't match", async () => {
    await put(D, fx.text);
    const f = await feedOf(await detected());
    await put(D2, journalReport().text);
    expect(await processDate(db, f, D2, manual)).toBe("FAILED");
    expect(await stg()).toEqual([]);
    const [c] = await checks();
    expect(c!.message).toStartWith("The report's page header isn't in the file: it no longer reads like the confirmed format.");
    expect(c!.message).toEndWith("Nothing was loaded: read a sample under Read the file, compare, and confirm the change.");
  });

  it("a feed without a totals check loads, its check's totals null; the preview says the same and a mismatch shows there too", async () => {
    await put(D, fx.text);
    const format = { ...(await detected()), totals: null };
    const f = await feedOf(format);
    const p = await json<ImportPreviewDto>(call("POST", `/v1/imports/feeds/${f.id}/file-preview`, { token: sa, body: { date: D } }));
    expect(p).toMatchObject({ ready: true, total: fx.rows, report: { totals: null, problems: [], unclassified: 0 } });
    expect(p.rows[0]).toMatchObject({ no: "1", tanggal: "2026-10-03", issuer: "AA-BANK ALPHA" });
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    expect((await checks())[0]!.totals).toBeNull();
    await put(D2, twoLineReport({ badTotal: true }).text);
    const withTotals = await detected();
    const bad = await json<ImportPreviewDto>(call("POST", `/v1/imports/feeds/${f.id}/file-preview`, { token: sa, body: { date: D2, spec: specOf(withTotals) } }));
    expect(bad.report!.totals).toMatchObject({ checked: 4, matched: 3 });
    expect(bad.report!.problems[0]).toStartWith("Total doesn't match");
  });

  it("detect on a saved feed's imported date reads its kept copy, no server needed", async () => {
    await put(D, fx.text);
    const f = await feedOf(await detected());
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    await ftp.remove(`out/20261003/NPG_2026100301.TXT`);
    const r = await json<ImportReportDetectDto>(call("POST", `/v1/imports/feeds/${f.id}/detect/report`, { token: sa, body: { location: { path: LOCATION.path }, date: D } }));
    expect(r.file).toMatchObject({ name: "NPG_2026100301.TXT", from: "kept" });
    expect(r.kinds[0]!.rows).toBe(fx.rows);
  });

  it("a feed's spec with a report whose columns aren't its row's names is refused (400)", async () => {
    await put(D, fx.text);
    const format = await detected();
    const s = specOf(format);
    const bad = { ...s, read: { format, columns: [...s.read!.columns].reverse() } };
    expect((await call("POST", "/v1/imports/feeds", { token: sa, body: { name: "NPG report", spec: bad } })).status).toBe(400);
    const dup = { ...s, read: { format: { ...format, columns: [...format.columns, format.columns[0]!] }, columns: [...s.read!.columns, format.columns[0]!.name] } };
    expect((await call("POST", "/v1/imports/feeds", { token: sa, body: { name: "NPG report", spec: dup } })).status).toBe(400);
  });
});
