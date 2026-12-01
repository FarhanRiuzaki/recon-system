// Import file feeds, stage 3 (spec 2026-12-01 §6): zip packages on the feeds' FTP and SFTP servers (in-process test
// servers), built in the test (test/helpers/zip-writer.ts). The new routes' guards and check order; the zip password
// stored encrypted with the server's secret and reused only with that server and user; the three shapes end to end (one
// member → one table, many members → one table with source_member, many members → many tables with one shared
// download); a member failing its own totals failing that feed's date only, nothing partly loaded; passwords right and
// wrong (ZipCrypto, AES-256); a zip bomb, a nested zip, duplicate and traversal-like names failing the date cleanly;
// members listed and sampled for detect (from the server and from the computer); a date previewed; Prepare for zip members.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ImportReportDetectDto, ImportReportFormat } from "@starterkit/shared/contracts/import-report";
import type { ImportFilePackage, ImportZipDto } from "@starterkit/shared/contracts/import-zip";
import type { ImportDateDto, ImportFeedDto, ImportFileConnectionDto, ImportFileDetectDto, ImportFileFeedSpec, ImportPreviewDto, ImportTableStatusDto } from "@starterkit/shared/contracts/imports";
import { billerFileParts, SOURCE_MEMBER } from "@starterkit/shared/import-files";
import { reportRowNames } from "@starterkit/shared/import-report";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { createApp } from "../../../../app";
import { call, request, resetData, signIn } from "../../../../../test/helpers/app";
import { ftpServer, sftpServer, type TestServer } from "../../../../../test/helpers/file-servers";
import { resetStaging, STAGING_SCHEMA, stagingSql } from "../../../../../test/helpers/staging";
import { buildZip, type ZipEntryIn } from "../../../../../test/helpers/zip-writer";
import { decryptSecret } from "../../../../kernel/crypto";
import { client, db } from "../../../../kernel/db";
import { retryDefaults } from "../../../../kernel/db-retry";
import { importPackageUnlock, tryImportPackageLock } from "../../../../kernel/locks";
import { activity } from "../../../audit";
import { type FeedRow, PREPARE_MEMBERS_FIRST, processDate } from "../../engine";
import { packageKey, packageLocks, zipLimitOverrides } from "../../packages";
import { importChecks, importConnections, importFeeds } from "../../schema";
import { twoLineReport } from "../unit/report-fixtures";

const D = "2026-11-30";
const manual = { trigger: "manual" as const };
const KAI = billerFileParts("kai");
const kaiLines = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `20261130 1${i % 10}:00:00;KAI RTS 4.0;MEGA;REF${String(from + i).padStart(8, "0")};${(i + 1) * 1000}`).join("\r\n");
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
/** The location of the date's zip: one per File date, members picked by `member`. */
const ZIP_PATH = "/out/{yyyyMMdd}/PKG_{ddMMyyyy}*.zip";
const zipName = "PKG_30112026_01.zip";
const zipAt = `out/20261130/${zipName}`;
const pkgOf = (member: string, take: ImportFilePackage["take"] = "one", encrypted = false): ImportFilePackage => ({ kind: "zip", member, take, encrypted });

let sa: string;
let ftp: TestServer;
let sftp: TestServer & { hostKey: string };
let dir: string;
const savedRetry = { ...retryDefaults };
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "kept-"));
  process.env.IMPORT_FILES_DIR = dir;
  retryDefaults.delaysMs = [0, 0];
  retryDefaults.sleep = async () => {};
  packageLocks.client = client;
  ftp = await ftpServer();
  sftp = await sftpServer();
});
afterAll(async () => {
  Object.assign(retryDefaults, savedRetry);
  packageLocks.client = null;
  await ftp.close();
  await sftp.close();
  await rm(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetData();
  await resetStaging();
  await db.delete(activity);
  await db.delete(importFeeds);
  for (const k of Object.keys(zipLimitOverrides)) delete zipLimitOverrides[k as keyof typeof zipLimitOverrides];
  Object.assign(packageLocks, { waitMs: 30 * 60_000, pollMs: 500, reuseMs: 60 * 60_000 });
  for (const s of [ftp, sftp]) for (const e of await readdir(s.root)) await rm(path.join(s.root, e), { recursive: true, force: true });
  for (const e of await readdir(dir)) await rm(path.join(dir, e), { recursive: true, force: true });
  sa = await signIn("superadmin");
});

const json = async <T>(r: Response | Promise<Response>): Promise<T> => (await (await r).json()) as T;
const ftpConn = (more: object = {}) => ({ engine: "ftp", host: "127.0.0.1", port: ftp.port, user: "feed", tls: false, auth: "password", connectTimeoutSeconds: 5, password: "secret", hostKey: null, ...more });
const sftpConn = (more: object = {}) => ({ engine: "sftp", host: "127.0.0.1", port: sftp.port, user: "feed", tls: false, auth: "password", connectTimeoutSeconds: 5, password: "secret", hostKey: sftp.hostKey, ...more });
const MTIME = new Date("2026-12-01T07:00:00Z");
async function putZip(s: TestServer, entries: ZipEntryIn[], at = zipAt): Promise<Uint8Array> {
  const z = buildZip(entries);
  await s.put(at, z, MTIME);
  return z;
}

/** A KAI-layout feed on a package (history `source`, table `table`). */
const kaiSpec = (pkg: ImportFilePackage, o: { source?: string; table?: string } = {}): ImportFileFeedSpec => ({
  kind: "file", historySource: o.source ?? "PKG_KAI", startDate: "2026-11-01", due: KAI.due, location: { path: ZIP_PATH, readySeconds: 0, package: pkg },
  read: KAI.read, table: { ...KAI.table, name: o.table ?? "stg_pkg_kai" }, mapping: KAI.mapping, schedule: KAI.schedule,
});
async function feedOf(name: string, spec: ImportFileFeedSpec, conn: object = ftpConn(), table: "create" | "none" = "create"): Promise<FeedRow> {
  const f = await json<ImportFeedDto>(call("POST", "/v1/imports/feeds", { token: sa, body: { name, spec } }));
  expect(f.kind).toBe("file");
  expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: conn })).status).toBe(200);
  if (table === "create") expect((await call("POST", `/v1/imports/feeds/${f.id}/table`, { token: sa })).status).toBe(201);
  const [row] = await db.select().from(importFeeds).where(eq(importFeeds.id, f.id));
  return row as FeedRow;
}
const rowsOf = async (table: string) => (await stagingSql().unsafe(`select ref_id, amount::text as amount, ${SOURCE_MEMBER} as member, file_history_id::text as h from "${STAGING_SCHEMA}".${table} order by ref_id`)) as { ref_id: string; amount: string; member: string | null; h: string }[];
const hist = async (source: string) => (await stagingSql().unsafe(
  `select id::text, file_name, file_date::text as file_date, file_size::int as file_size, file_hash, status, total_rows, remote_path, error_message from "${STAGING_SCHEMA}".import_file_history where source = $1 order by created_at, id`, [source],
)) as { id: string; file_name: string; file_date: string; file_size: number; file_hash: string; status: string; total_rows: number | null; remote_path: string; error_message: string | null }[];
const checksOf = async (feedId: string) => db.select().from(importChecks).where(eq(importChecks.feedId, feedId)).orderBy(asc(importChecks.at), asc(importChecks.id));

describe("routes", () => {
  it("guard: import.manage lists a zip's members (a new feed's server, a feed's) and prepares a table for zip members; the body's 400 after the guard; 404 for an unknown feed", async () => {
    const viewer = await signIn("viewer");
    const f = await feedOf("KAI zip", kaiSpec(pkgOf("MEGA_KAI_{yyyyMMdd}.txt")));
    const body = { connection: ftpConn(), location: { path: ZIP_PATH, package: pkgOf("*.txt") }, date: D };
    for (const p of ["/v1/imports/file-members", `/v1/imports/feeds/${f.id}/members`, `/v1/imports/feeds/${f.id}/table/members`]) {
      expect((await call("POST", p, { body })).status, p).toBe(401);
      expect((await call("POST", p, { token: viewer, body })).status, p).toBe(403);
    }
    expect((await call("POST", "/v1/imports/file-members", { token: sa, body: { nonsense: 1 } })).status).toBe(400);
    expect((await call("POST", "/v1/imports/file-members", { token: sa, body: { ...body, location: { path: ZIP_PATH, package: pkgOf("../x") } } })).status).toBe(400);
    expect((await call("POST", `/v1/imports/feeds/${f.id}/members`, { token: sa, body: { date: D } })).status).toBe(400);
    for (const id of [Bun.randomUUIDv7(), "nope"]) {
      expect((await call("POST", `/v1/imports/feeds/${id}/members`, { token: sa, body })).status).toBe(404);
      expect((await call("POST", `/v1/imports/feeds/${id}/table/members`, { token: sa })).status).toBe(404);
    }
    // a location without a package has no members to list; no zip on the date: why
    expect((await call("POST", "/v1/imports/file-members", { token: sa, body: { ...body, location: { path: ZIP_PATH } } })).status).toBe(400);
    const none = await call("POST", "/v1/imports/file-members", { token: sa, body });
    expect(none.status).toBe(400);
    expect(((await none.json()) as { error: { message: string } }).error.message).toContain("isn't on the server yet");
  });

  it("the zip's password is stored encrypted with the server's secret, never answered; it stays only with the same server and user; null removes it", async () => {
    const f = await feedOf("KAI zip", kaiSpec(pkgOf("*.txt", "one", true)), ftpConn({ zipPassword: "zip-s3cret" }));
    const c = await json<ImportFileConnectionDto>(call("GET", `/v1/imports/feeds/${f.id}/connection`, { token: sa }));
    expect(c.zipPassword).toBe(true);
    expect(JSON.stringify(c)).not.toContain("zip-s3cret");
    const stored = async () => JSON.parse(decryptSecret((await db.select().from(importConnections).where(eq(importConnections.feedId, f.id)))[0]!.secretEnc)) as Record<string, string>;
    expect(await stored()).toEqual({ password: "secret", zipPassword: "zip-s3cret" });
    const acts = await db.select().from(activity).where(eq(activity.action, "import.file_connection_save"));
    expect(JSON.stringify(acts)).not.toContain("zip-s3cret");
    // a later save without it keeps it; a new password replaces it
    const { password: _, ...noSecret } = ftpConn({ connectTimeoutSeconds: 9 });
    expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: noSecret })).status).toBe(200);
    expect((await stored()).zipPassword).toBe("zip-s3cret");
    expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: { ...noSecret, zipPassword: "next" } })).status).toBe(200);
    expect(await stored()).toEqual({ password: "secret", zipPassword: "next" });
    // another user on the server: its secret is typed again, and the zip password doesn't follow
    expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: ftpConn({ user: "other", password: "x" }) })).status).toBe(200);
    expect(await stored()).toEqual({ password: "x" });
    expect((await json<ImportFileConnectionDto>(call("GET", `/v1/imports/feeds/${f.id}/connection`, { token: sa }))).zipPassword).toBe(false);
    expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: { ...noSecret, user: "other", zipPassword: "z" } })).status).toBe(200);
    expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: { ...noSecret, user: "other", zipPassword: null } })).status).toBe(200);
    expect(await stored()).toEqual({ password: "x" });
  });
});

describe("one member → one table", () => {
  it("FTP: the date's zip downloaded and kept, its one member read; history names the zip, its hash and the member; the check lists the member", async () => {
    const z = await putZip(ftp, [{ name: "MEGA_KAI_20261130.txt", data: kaiLines(4) }, { name: "README.txt", data: "not data" }]);
    const f = await feedOf("KAI zip", kaiSpec(pkgOf("MEGA_KAI_{yyyyMMdd}.txt")));
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    const rows = await rowsOf("stg_pkg_kai");
    expect(rows.map((r) => [r.ref_id, r.member])).toEqual([0, 1, 2, 3].map((i) => [`REF${String(i).padStart(8, "0")}`, "MEGA_KAI_20261130.txt"]));
    const [h] = await hist("PKG_KAI");
    expect(h).toMatchObject({ status: "IMPORTED", file_name: `${zipName}: MEGA_KAI_20261130.txt`, file_date: D, file_size: z.length, file_hash: sha(z), total_rows: 4, remote_path: `/${zipAt}` });
    const [c] = await checksOf(f.id);
    expect(c).toMatchObject({ result: "imported", fileName: zipName, fileHash: sha(z), members: { list: [{ name: "MEGA_KAI_20261130.txt", size: kaiLines(4).length, rows: 4, totals: null }], total: 1 } });
    const day = await json<ImportDateDto>(call("GET", `/v1/imports/feeds/${f.id}/dates/${D}`, { token: sa }));
    expect(day.checks[0]!.members).toEqual([{ name: "MEGA_KAI_20261130.txt", size: kaiLines(4).length, rows: 4, totals: null }]);
    expect(day.checks[0]!.membersTotal).toBe(1);
    // kept: the feed's copy of the zip (as files.ts lays it out), the same bytes as the shared one
    const mine = path.join(dir, f.id, D, sha(z), zipName);
    expect((await stat(mine)).size).toBe(z.length);
    // the same zip again: the same file, skipped
    expect(await processDate(db, f, D, manual)).toBe("SKIPPED");
    // a zip whose member pattern matches two members fails, naming them; none matching fails too
    await putZip(ftp, [{ name: "MEGA_KAI_20261130.txt", data: kaiLines(4) }, { name: "mega_kai_20261130.TXT.bak", data: "x" }]);
    const g = await feedOf("KAI zip 2", kaiSpec(pkgOf("MEGA_KAI_{yyyyMMdd}*"), { source: "PKG_KAI2", table: "stg_pkg_kai2" }));
    expect(await processDate(db, g, D, manual)).toBe("FAILED");
    expect((await checksOf(g.id)).at(-1)!.message).toContain("2 members of PKG_30112026_01.zip match MEGA_KAI_20261130* (MEGA_KAI_20261130.txt, mega_kai_20261130.TXT.bak), and the feed takes one");
  });
});

describe("many members → one table", () => {
  it("SFTP: every matching member read on its own and checked against its own totals, rows tagged in source_member; a member failing its totals fails the date, nothing loaded", async () => {
    const a = twoLineReport({ seed: 7, sections: 2 }), b = twoLineReport({ seed: 11, sections: 3 });
    await putZip(sftp, [{ name: "NPG_A.TXT", data: a.text }, { name: "NPG_B.TXT", data: b.text, descriptor: true }, { name: "notes/", directory: true }]);
    // detect through the routes, on the zip's first member: the members listed, the one read named
    const det = await json<ImportReportDetectDto>(call("POST", "/v1/imports/file-detect/report", { token: sa, body: { connection: sftpConn(), location: { path: ZIP_PATH, package: pkgOf("NPG_*.TXT", "all") }, date: D } }));
    expect(det.zip).toMatchObject({ file: { name: zipName, from: "server" }, pattern: "NPG_*.TXT", member: "NPG_A.TXT", total: 2, problem: null });
    expect(det.zip!.members.map((m) => [m.name, m.matches])).toEqual([["NPG_A.TXT", true], ["NPG_B.TXT", true]]);
    expect(det.file).toMatchObject({ name: "NPG_A.TXT", size: a.text.length });
    const format: ImportReportFormat = det.format!;
    expect(format.totals).not.toBeNull();
    const spec: ImportFileFeedSpec = {
      kind: "file", historySource: "PKG_NPG", startDate: "2026-11-01", due: { time: "15:00", graceMinutes: 60, days: 1 },
      location: { path: ZIP_PATH, readySeconds: 0, package: pkgOf("NPG_*.TXT", "all") }, read: { format, columns: reportRowNames(format) },
      // the fixture numbers its records from 1 in each file: a record is its number and amount
      table: { name: "stg_pkg_npg", columns: [{ name: "ref_no", type: "varchar", length: 20, required: true }, { name: "amount", type: "numeric", precision: 18, scale: 2, required: true }], dedupe: [{ column: "ref_no", normalize: false }, { column: "amount", normalize: false }] },
      mapping: [{ column: "ref_no", expr: "row.ref_no" }, { column: "amount", expr: "row.amount" }], schedule: { crons: ["0 11-15 * * *"], maxMinutes: 30 },
    };
    const f = await feedOf("NPG zip", spec, sftpConn());
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    const loaded = (await stagingSql().unsafe(`select ${SOURCE_MEMBER} as member, count(*)::int as n from "${STAGING_SCHEMA}".stg_pkg_npg group by 1 order by 1`)) as { member: string; n: number }[];
    expect(loaded).toEqual([{ member: "NPG_A.TXT", n: a.rows }, { member: "NPG_B.TXT", n: b.rows }]);
    const [c] = await checksOf(f.id);
    expect((c!.members as { list: unknown[] }).list).toEqual([
      { name: "NPG_A.TXT", size: a.text.length, rows: a.rows, totals: expect.stringContaining("2 of 2") },
      { name: "NPG_B.TXT", size: b.text.length, rows: b.rows, totals: expect.stringContaining("3 of 3") },
    ]);
    expect(c!.totals).toMatchObject({ checked: 5, matched: 5, mismatch: null });
    expect((await hist("PKG_NPG"))[0]!.file_name).toBe(`${zipName}: NPG_A.TXT, NPG_B.TXT`);
    // the next day: B's total doesn't match its rows: the whole date fails, A's rows aren't loaded either
    const bad = twoLineReport({ seed: 13, sections: 2, badTotal: true });
    await putZip(sftp, [{ name: "NPG_A.TXT", data: twoLineReport({ seed: 17, sections: 2 }).text }, { name: "NPG_B.TXT", data: bad.text }], "out/20261201/PKG_01122026_01.zip");
    expect(await processDate(db, f, "2026-12-01", manual)).toBe("FAILED");
    const last = (await checksOf(f.id)).at(-1)!;
    expect(last.message).toStartWith("The member NPG_B.TXT: Total doesn't match");
    expect((await stagingSql().unsafe(`select count(*)::int as n from "${STAGING_SCHEMA}".stg_pkg_npg`))[0].n).toBe(a.rows + b.rows);
    expect((await hist("PKG_NPG")).at(-1)).toMatchObject({ status: "FAILED", file_date: "2026-12-01", file_name: "PKG_01122026_01.zip: NPG_A.TXT, NPG_B.TXT" });
  });

  it("an adopted table without source_member: a feed taking every member says to prepare it; Prepare for zip members adds it (activity, idempotent), then the date loads", async () => {
    await putZip(ftp, [{ name: "KAI_1.txt", data: kaiLines(2) }, { name: "KAI_2.txt", data: kaiLines(3, 100) }]);
    // the table made by a plain (not zipped) feed first, which has nothing to prepare; the feed gone, its table adopted by the package feed
    const plain = await feedOf("plain", { ...kaiSpec(pkgOf("KAI_*.txt", "all")), location: { path: ZIP_PATH, readySeconds: 0 }, historySource: "PLAIN_KAI" });
    expect((await call("POST", `/v1/imports/feeds/${plain.id}/table/members`, { token: sa })).status).toBe(409);
    expect((await call("DELETE", `/v1/imports/feeds/${plain.id}`, { token: sa })).status).toBe(200);
    const f = await feedOf("KAI zip", kaiSpec(pkgOf("KAI_*.txt", "all")), ftpConn(), "none");
    expect((await json<{ matches: boolean }>(call("POST", `/v1/imports/feeds/${f.id}/table/adopt`, { token: sa }))).matches).toBe(true);
    expect(await json<ImportTableStatusDto>(call("GET", `/v1/imports/feeds/${f.id}/table/status`, { token: sa }))).toMatchObject({ exists: true, members: false });
    const [row] = await db.select().from(importFeeds).where(eq(importFeeds.id, f.id));
    expect(await processDate(db, row as FeedRow, D, manual)).toBe("FAILED");
    expect((await checksOf(f.id)).at(-1)!.message).toBe(PREPARE_MEMBERS_FIRST);
    expect(await json<ImportTableStatusDto>(call("POST", `/v1/imports/feeds/${f.id}/table/members`, { token: sa }))).toMatchObject({ exists: true, members: true });
    expect(await json<ImportTableStatusDto>(call("POST", `/v1/imports/feeds/${f.id}/table/members`, { token: sa }))).toMatchObject({ members: true });
    expect((await db.select().from(activity).where(eq(activity.action, "import.table_members"))).length).toBe(1);
    // retry: the failed version released, the date read again
    expect((await call("POST", `/v1/imports/feeds/${f.id}/retry`, { token: sa, body: { date: D } })).status).toBe(200);
    expect(await processDate(db, row as FeedRow, D, manual)).toBe("SUCCESS");
    expect((await rowsOf("stg_pkg_kai")).map((r) => r.member)).toEqual(["KAI_1.txt", "KAI_1.txt", "KAI_2.txt", "KAI_2.txt", "KAI_2.txt"]);
  });
});

describe("many members → many tables", () => {
  it("two feeds on one package: one download shared (the second feed's run reuses the copy of the day, after its own look), each with its own pattern and history; one failing doesn't hold the other", async () => {
    const good = kaiLines(3), broken = "this;line;has;too;many;fields;here\r\n";
    const z = await putZip(ftp, [{ name: "A_KAI.txt", data: good }, { name: "B_KAI.txt", data: broken }]);
    const fa = await feedOf("A zip", kaiSpec(pkgOf("A_*.txt"), { source: "PKG_A", table: "stg_pkg_a" }));
    const fb = await feedOf("B zip", kaiSpec(pkgOf("B_*.txt"), { source: "PKG_B", table: "stg_pkg_b" }));
    expect(await processDate(db, fa, D, manual)).toBe("SUCCESS");
    // the server's zip changes but keeps its size and time: B's run takes the copy A's run kept today (one download)
    const swapped = buildZip([{ name: "A_KAI.txt", data: good.replaceAll("REF", "XYZ") }, { name: "B_KAI.txt", data: broken }]);
    expect(swapped.length).toBe(z.length);
    await ftp.put(zipAt, swapped, MTIME);
    expect(await processDate(db, fb, D, manual)).toBe("FAILED");
    expect((await checksOf(fb.id)).at(-1)!.message).toContain("doesn't read as the feed's format");
    expect((await hist("PKG_B"))[0]).toMatchObject({ status: "FAILED", file_hash: sha(z), file_name: `${zipName}: B_KAI.txt` });
    expect((await hist("PKG_A"))[0]).toMatchObject({ status: "IMPORTED", file_hash: sha(z), file_name: `${zipName}: A_KAI.txt` });
    expect((await rowsOf("stg_pkg_a")).length).toBe(3);
    // one shared copy for the package, linked into each feed's kept files (one inode)
    const key = packageKey({ engine: "ftp", host: "127.0.0.1", port: ftp.port, user: "feed", hostKey: null }, `/${zipAt}`, D);
    const shared = path.join(dir, ".packages", D, key, sha(z), zipName);
    const ino = (await stat(shared)).ino;
    expect((await stat(path.join(dir, fa.id, D, sha(z), zipName))).ino).toBe(ino);
    expect((await stat(path.join(dir, fb.id, D, sha(z), zipName))).ino).toBe(ino);
    // a third feed on the same server and user: the same package, the copy of the day again
    const fc = await feedOf("C zip", kaiSpec(pkgOf("A_*.txt"), { source: "PKG_C", table: "stg_pkg_c" }), ftpConn({ connectTimeoutSeconds: 6 }));
    expect(await processDate(db, fc, D, manual)).toBe("SUCCESS");
    expect((await hist("PKG_C"))[0]!.file_hash).toBe(sha(z));
    // a changed time on the server: downloaded again
    await ftp.put(zipAt, swapped, new Date("2026-12-01T08:00:00Z"));
    expect((await call("POST", `/v1/imports/feeds/${fb.id}/retry`, { token: sa, body: { date: D } })).status).toBe(200);
    expect(await processDate(db, fb, D, manual)).toBe("FAILED");
    expect((await hist("PKG_B")).at(-1)!.file_hash).toBe(sha(swapped));
  });

  it("a dry run reads the shared copy when there is one, else downloads into its own folder and keeps nothing", async () => {
    await putZip(ftp, [{ name: "A_KAI.txt", data: kaiLines(2) }]);
    const f = await feedOf("A zip", kaiSpec(pkgOf("A_*.txt")));
    expect(await processDate(db, f, D, { ...manual, dryRun: true })).toBe("DRY_RUN");
    expect(await readdir(dir)).not.toContain(f.id);
    expect((await readdir(dir)).filter((x) => x !== ".dry")).toEqual([]);
  });
});

describe("passwords and refusals through a run", () => {
  it("ZipCrypto and AES-256: the stored password reads the members; a wrong one fails the date with a clear check, nothing loaded", async () => {
    for (const [i, enc] of ([{ kind: "zipcrypto", password: "pw-1" }, { kind: "aes", password: "pw-1", strength: 256 }] as const).entries()) {
      const date = `2026-11-${String(20 + i)}`;
      const at = `out/${date.replaceAll("-", "")}/PKG_${date.slice(8)}${date.slice(5, 7)}2026_01.zip`;
      await putZip(ftp, [{ name: "A_KAI.txt", data: kaiLines(2, i * 10), encrypt: enc }], at);
      const f = await feedOf(`enc ${i}`, kaiSpec(pkgOf("A_*.txt", "one", true), { source: `PKG_E${i}`, table: `stg_pkg_e${i}` }), ftpConn({ zipPassword: "pw-1" }));
      expect(await processDate(db, f, date, manual)).toBe("SUCCESS");
      expect((await rowsOf(`stg_pkg_e${i}`)).length).toBe(2);
      const { password: _, ...rest } = ftpConn();
      expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: { ...rest, zipPassword: "wrong" } })).status).toBe(200);
      expect((await call("POST", `/v1/imports/feeds/${f.id}/rerun`, { token: sa, body: { date } })).status).toBe(200);
      expect(await processDate(db, f, date, manual)).toBe("FAILED");
      const m = (await checksOf(f.id)).at(-1)!.message!;
      expect(m).toContain("The zip's password is wrong");
      expect(m).not.toContain("pw-1");
      expect((await rowsOf(`stg_pkg_e${i}`)).length).toBe(2);
    }
  });

  it("a zip bomb, a nested zip, duplicate names and traversal-like names fail the date cleanly, naming why; nothing is written outside the kept files", async () => {
    zipLimitOverrides.ratio = 50;
    const cases: { label: string; entries: ZipEntryIn[]; member: string; says: string }[] = [
      { label: "bomb", entries: [{ name: "A_KAI.txt", data: new Uint8Array(4 * 1024 * 1024).fill(0x30) }], member: "A_*.txt", says: "zip bomb" },
      { label: "lying size", entries: [{ name: "A_KAI.txt", data: kaiLines(200), declaredSize: 100 }], member: "A_*.txt", says: "more bytes than its header says" },
      { label: "nested", entries: [{ name: "A_KAI.txt", data: buildZip([{ name: "x.txt", data: kaiLines(2) }]) }], member: "A_*.txt", says: "is itself a zip" },
      { label: "nested by name", entries: [{ name: "A_KAI.zip", data: "x" }], member: "A_*", says: "is itself a zip" },
      { label: "duplicate", entries: [{ name: "A_KAI.txt", data: kaiLines(1) }, { name: "a_kai.TXT", data: kaiLines(1) }], member: "A_*.txt", says: "twice" },
      { label: "traversal", entries: [{ name: "A_KAI.txt", data: kaiLines(1) }, { name: "../../../etc/A_KAI.txt", data: "pwned" }], member: "A_*.txt", says: "step out of its folder" },
    ];
    for (const [i, c] of cases.entries()) {
      const date = `2026-11-${String(10 + i)}`;
      await putZip(ftp, c.entries, `out/${date.replaceAll("-", "")}/PKG_${date.slice(8)}112026_01.zip`);
      const f = await feedOf(`bad ${i}`, kaiSpec(pkgOf(c.member), { source: `PKG_BAD${i}`, table: `stg_pkg_bad${i}` }));
      expect(await processDate(db, f, date, manual), c.label).toBe("FAILED");
      expect((await checksOf(f.id)).at(-1)!.message, c.label).toContain(c.says);
      expect((await rowsOf(`stg_pkg_bad${i}`)).length, c.label).toBe(0);
    }
    // only kept zips and the package cache under the folder: no member was ever written as a file
    const walk = async (d: string): Promise<string[]> => (await Promise.all((await readdir(d, { withFileTypes: true })).map((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [e.name])))).flat();
    expect((await walk(dir)).every((n) => n.endsWith(".zip") || n === ".package.json")).toBe(true);
  });
});

describe("members, detect and preview", () => {
  it("members of a date's zip: which match the pattern (a new feed's server, a saved feed's kept copy); detect reads the member picked; a picked member that isn't there is 400", async () => {
    await putZip(ftp, [{ name: "B_KAI.txt", data: kaiLines(1) }, { name: "A_KAI.txt", data: kaiLines(3), modified: new Date(Date.UTC(2026, 10, 30, 23, 1, 2)) }, { name: "other.csv", data: "x" }]);
    const location = { path: ZIP_PATH, package: pkgOf("A_*.txt") };
    const m = await json<ImportZipDto>(call("POST", "/v1/imports/file-members", { token: sa, body: { connection: ftpConn(), location, date: D } }));
    expect(m).toMatchObject({ file: { name: zipName, path: `/${zipAt}`, from: "server" }, pattern: "A_*.txt", total: 3, problem: null, member: null });
    expect(m.members.map((x) => [x.name, x.matches, x.modifiedAt])).toEqual([["A_KAI.txt", true, "2026-11-30T23:01:02"], ["B_KAI.txt", false, expect.any(String)], ["other.csv", false, expect.any(String)]]);
    const d = await json<ImportFileDetectDto>(call("POST", "/v1/imports/file-detect", { token: sa, body: { connection: ftpConn(), location, date: D, member: "B_KAI.txt" } }));
    expect(d.zip!.member).toBe("B_KAI.txt");
    expect(d.detect.supported).toBe(true);
    expect((await call("POST", "/v1/imports/file-detect", { token: sa, body: { connection: ftpConn(), location, date: D, member: "C.txt" } })).status).toBe(400);
    // a saved feed's imported date: its kept copy, no server needed
    const f = await feedOf("A zip", kaiSpec(pkgOf("A_*.txt")));
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    await ftp.remove(zipAt);
    const kept = await json<ImportZipDto>(call("POST", `/v1/imports/feeds/${f.id}/members`, { token: sa, body: { location, date: D } }));
    expect(kept.file.from).toBe("kept");
    expect(kept.members.filter((x) => x.matches).map((x) => x.name)).toEqual(["A_KAI.txt"]);
  });

  it("a zip picked on the computer: its members listed, the one asked for (else the first the pattern picks) detected; a split zip or a password-protected member is 400", async () => {
    const fx = twoLineReport({ seed: 5, sections: 1 });
    const z = buildZip([{ name: "readme.txt", data: "hello" }, { name: "NPG_A.TXT", data: fx.text }, { name: "secret.TXT", data: fx.text, encrypt: { kind: "aes", password: "p" } }]);
    const app = createApp();
    const up = (body: Uint8Array, query: string) => request(app, `/v1/imports/report-sample?${query}`, {
      method: "POST", body, headers: { "X-Internal-Token": process.env.INTERNAL_API_TOKEN!, Authorization: `Bearer ${sa}`, "x-file-name": "pkg.zip", "content-type": "application/octet-stream", "content-length": String(body.length) },
    });
    const r = await json<ImportReportDetectDto>(up(z, `size=${z.length}&pattern=NPG_*.TXT`));
    expect(r.zip).toMatchObject({ file: { name: "pkg.zip", from: "upload" }, member: "NPG_A.TXT", total: 3 });
    expect(r.file).toMatchObject({ name: "NPG_A.TXT", from: "upload" });
    expect(r.kinds[0]!.rows).toBe(fx.rows);
    expect((await json<ImportReportDetectDto>(up(z, `size=${z.length}&member=readme.txt`))).zip!.member).toBe("readme.txt");
    expect((await up(z, `size=${z.length}&member=secret.TXT`)).status).toBe(400);
    expect((await up(z, `size=${z.length * 2}&head=100`)).status).toBe(400);
  });

  it("Preview a date: the members read, rows with their member when the feed takes several, mapped; a member that can't be read is said", async () => {
    await putZip(ftp, [{ name: "KAI_1.txt", data: kaiLines(2) }, { name: "KAI_2.txt", data: kaiLines(1, 50) }]);
    const spec = kaiSpec(pkgOf("KAI_*.txt", "all"));
    const p = await json<ImportPreviewDto>(call("POST", "/v1/imports/feeds/preview", { token: sa, body: { date: D, spec, connection: ftpConn() } }));
    expect(p).toMatchObject({ ready: true, total: 3, capped: false, file: { path: `/${zipAt}`, kept: false } });
    expect(p.columns[0]).toBe(SOURCE_MEMBER);
    expect(p.rows.map((r) => r[SOURCE_MEMBER])).toEqual(["KAI_1.txt", "KAI_1.txt", "KAI_2.txt"]);
    expect(p.mapped[2]!.values).toMatchObject({ ref_id: "REF00000050", [SOURCE_MEMBER]: "KAI_2.txt" });
    expect(p.members!.map((m) => [m.name, m.rows])).toEqual([["KAI_1.txt", 2], ["KAI_2.txt", 1]]);
    await putZip(ftp, [{ name: "KAI_1.txt", data: kaiLines(2), encrypt: { kind: "zipcrypto", password: "a" } }]);
    const locked = await json<ImportPreviewDto>(call("POST", "/v1/imports/feeds/preview", { token: sa, body: { date: D, spec, connection: ftpConn() } }));
    expect(locked.unmapped[0]!.reason).toContain("password-protected");
    const opened = await json<ImportPreviewDto>(call("POST", "/v1/imports/feeds/preview", { token: sa, body: { date: D, spec, connection: ftpConn({ zipPassword: "a" }) } }));
    expect(opened.total).toBe(2);
  });
});

describe("review fixes", () => {
  const allSpec = (o: { source?: string; table?: string } = {}) => kaiSpec(pkgOf("KAI_*.txt", "all"), o);

  it("one key holding different rows in two members fails a first load, naming the key and both members (nothing loaded); identical rows in two members are one row", async () => {
    // the key is date, time, ref and amount: SAME differs in its remark only
    const row = (ref: string, remark = "KAI RTS 4.0") => `20261130 10:00:00;${remark};MEGA;${ref};1000`;
    await putZip(ftp, [{ name: "KAI_1.txt", data: [row("SAME"), row("DUP")].join("\r\n") }, { name: "KAI_2.txt", data: [row("SAME", "CORRECTED"), row("DUP")].join("\r\n") }]);
    const f = await feedOf("KAI zip", allSpec());
    expect(await processDate(db, f, D, manual)).toBe("FAILED");
    const m = (await checksOf(f.id)).at(-1)!.message!;
    expect(m).toContain("isn't unique across the zip's members");
    expect(m).toContain("in KAI_1.txt and KAI_2.txt");
    expect(m).toContain(`add ${SOURCE_MEMBER} to the dedupe key`);
    expect((await rowsOf("stg_pkg_kai")).length).toBe(0);
    // identical rows only: one row
    await putZip(ftp, [{ name: "KAI_1.txt", data: row("DUP") }, { name: "KAI_2.txt", data: row("DUP") }], "out/20261129/PKG_29112026_01.zip");
    expect(await processDate(db, f, "2026-11-29", manual)).toBe("SUCCESS");
    expect((await rowsOf("stg_pkg_kai")).map((r) => r.ref_id)).toEqual(["DUP"]);
  });

  it("source_member in the dedupe key: refused for a feed taking one member, allowed for every member (Change dedupe key); each member then keeps its own rows", async () => {
    const one = kaiSpec(pkgOf("KAI_*.txt"));
    const memberKey = { ...one.table!, dedupe: [...one.table!.dedupe, { column: SOURCE_MEMBER, normalize: false }] };
    expect((await call("POST", "/v1/imports/feeds", { token: sa, body: { name: "one", spec: { ...one, table: memberKey } } })).status).toBe(400);
    const f = await feedOf("KAI zip", allSpec());
    expect((await call("PUT", `/v1/imports/feeds/${f.id}/table/dedupe`, { token: sa, body: { dedupe: memberKey.dedupe } })).status).toBe(200);
    const row = (remark: string) => `20261130 10:00:00;${remark};MEGA;SAME;1000`;
    await putZip(ftp, [{ name: "KAI_1.txt", data: row("FIRST") }, { name: "KAI_2.txt", data: row("SECOND") }]);
    const [saved] = await db.select().from(importFeeds).where(eq(importFeeds.id, f.id));
    expect(await processDate(db, saved as FeedRow, D, manual)).toBe("SUCCESS");
    expect((await rowsOf("stg_pkg_kai")).map((r) => r.member).sort()).toEqual(["KAI_1.txt", "KAI_2.txt"]);
  });

  it("a revision compares rows without source_member: a member renamed leaves its rows untouched, keeping their old member", async () => {
    await putZip(ftp, [{ name: "KAI_1.txt", data: kaiLines(3) }]);
    const f = await feedOf("KAI zip", allSpec());
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    await putZip(ftp, [{ name: "KAI_renamed.txt", data: kaiLines(3) }]);
    expect(await processDate(db, f, D, manual)).toBe("SKIPPED"); // the same rows: no change
    const last = (await checksOf(f.id)).at(-1)!;
    expect(last).toMatchObject({ updated: 0, unchanged: 3 });
    expect((await rowsOf("stg_pkg_kai")).map((r) => r.member)).toEqual(["KAI_1.txt", "KAI_1.txt", "KAI_1.txt"]);
  });

  it("a shared copy older than one run window is downloaded again, even with the same size and time", async () => {
    const z = await putZip(ftp, [{ name: "A_KAI.txt", data: kaiLines(2) }]);
    const fa = await feedOf("A zip", kaiSpec(pkgOf("A_*.txt"), { source: "PKG_A", table: "stg_pkg_a" }));
    expect(await processDate(db, fa, D, manual)).toBe("SUCCESS");
    const corrected = buildZip([{ name: "A_KAI.txt", data: kaiLines(2).replaceAll("REF", "FIX") }]);
    expect(corrected.length).toBe(z.length);
    await ftp.put(zipAt, corrected, MTIME);
    packageLocks.reuseMs = 0;
    const fb = await feedOf("B zip", kaiSpec(pkgOf("A_*.txt"), { source: "PKG_B", table: "stg_pkg_b" }));
    expect(await processDate(db, fb, D, manual)).toBe("SUCCESS");
    expect((await hist("PKG_B"))[0]!.file_hash).toBe(sha(corrected));
  });

  it("another run holding the package's lock past the wait: the date fails saying so, not as a connection failure", async () => {
    await putZip(ftp, [{ name: "A_KAI.txt", data: kaiLines(2) }]);
    const f = await feedOf("A zip", kaiSpec(pkgOf("A_*.txt")));
    const key = packageKey({ engine: "ftp", host: "127.0.0.1", port: ftp.port, user: "feed", hostKey: null }, `/${zipAt}`, D);
    const conn = await client.reserve();
    const one = drizzle({ client: conn });
    try {
      expect(await tryImportPackageLock(one, key)).toBe(true);
      Object.assign(packageLocks, { waitMs: 100, pollMs: 20 });
      expect(await processDate(db, f, D, manual)).toBe("FAILED");
      expect((await checksOf(f.id)).at(-1)!.message).toBe("Another feed's run is still downloading this zip, so this date wasn't read. Try again later: the next run takes it.");
    } finally {
      await importPackageUnlock(one, key);
      conn.release();
    }
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
  });

  it("an edited location naming another file reads the server, not the saved feed's kept copy; a preview reads the first members and says how many there are", async () => {
    await putZip(ftp, Array.from({ length: 7 }, (_, i) => ({ name: `KAI_${i}.txt`, data: kaiLines(1, i * 10) })));
    const f = await feedOf("KAI zip", allSpec());
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    const other = "out/20261130/OTHER_30112026.zip";
    await putZip(ftp, [{ name: "KAI_x.txt", data: kaiLines(1) }], other);
    const kept = await json<ImportZipDto>(call("POST", `/v1/imports/feeds/${f.id}/members`, { token: sa, body: { location: { path: ZIP_PATH, package: pkgOf("KAI_*.txt", "all") }, date: D } }));
    expect([kept.file.from, kept.total]).toEqual(["kept", 7]);
    const moved = await json<ImportZipDto>(call("POST", `/v1/imports/feeds/${f.id}/members`, { token: sa, body: { location: { path: "/out/{yyyyMMdd}/OTHER_{ddMMyyyy}.zip", package: pkgOf("KAI_*.txt", "all") }, date: D } }));
    expect([moved.file.from, moved.total]).toEqual(["server", 1]);
    const p = await json<ImportPreviewDto>(call("POST", `/v1/imports/feeds/${f.id}/file-preview`, { token: sa, body: { date: D } }));
    expect([p.members!.length, p.membersTotal, p.capped, p.file!.kept]).toEqual([5, 7, true, true]);
    // the check keeps every member read (here all 7) and how many
    const day = await json<ImportDateDto>(call("GET", `/v1/imports/feeds/${f.id}/dates/${D}`, { token: sa }));
    expect([day.checks[0]!.members!.length, day.checks[0]!.membersTotal]).toEqual([7, 7]);
  });
});
