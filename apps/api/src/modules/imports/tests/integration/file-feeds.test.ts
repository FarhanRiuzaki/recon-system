// Import file feeds, stage 1 (spec 2026-12-01 §13 step 1): a feed of kind `file` reads one MIS date's file from its own
// FTP or SFTP server (in-process test servers, test/helpers/file-servers.ts) and loads it through the shared engine. The
// routes (guard, 400, 404, the secret never answered, the host key pinned), the location (wildcard, missing, several,
// still being written), the kept file and its purge, the refusals retried and counted, identical and changed files, a
// date signed off in a recon (revised like any other), and import-biller's parity on its KAI layout (same keys, values and history).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, stat, utimes, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ImportFeedDto, ImportFileConnectionDto, ImportFileDetectDto, ImportFileFeedSpec, ImportFileTestDto, ImportPreviewDto } from "@starterkit/shared/contracts/imports";
import { billerFileParts } from "@starterkit/shared/import-files";
import { CONNECTION_FAILED, FILE_CHANGED } from "@starterkit/shared/imports";
import { appDate, shiftDate } from "@starterkit/ui/lib/format";
import { asc, eq } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { ftpServer, keyPair, sftpServer, type TestServer } from "../../../../../test/helpers/file-servers";
import { resetStaging, STAGING_SCHEMA, stagingSql } from "../../../../../test/helpers/staging";
import { decryptSecret } from "../../../../kernel/crypto";
import { client, db } from "../../../../kernel/db";
import { LOCKS } from "../../../../kernel/locks";
import { retryDefaults } from "../../../../kernel/db-retry";
import { activity } from "../../../audit";
import { rolePermissions, roles, userRoles } from "../../../rbac";
import { users } from "../../../users";
import { reconDays } from "../../../engine";
import { reconConfigs, reconSourceUses } from "../../../recon";
import { sources, sourceVersions } from "../../../sources";
import { spaces } from "../../../spaces";
import { type FeedRow, processDate, runJob, runLimits, runPending } from "../../engine";
import { fileServerHooks } from "../../file-server";
import { importChecks, importConnections, importFeeds, importRuns } from "../../schema";
import { batchKeyOf, claim, pendingDates, runPlans } from "../../staging/history";
import { staging } from "../../staging/pool";
import { purgeImportFiles } from "../../worker";

const D = "2026-11-02";
const manual = { trigger: "manual" as const };
const KAI = billerFileParts("kai");
/** A KAI biller file of D (import-biller's layout): CRLF, a ref with spaces and lower case, a duplicate key, HHmmss, a last line without a newline. */
const KAI_FILE = [
  "20261102 13:30:10;KAI RTS 4.0;MEGA;1213675062778;500000",
  "20261102 14:01:02;KAI RTS 4.0;MEGA; abc0000000001 ;125000",
  "20261102 14:01:02;KAI RTS 4.0;MEGA;ABC0000000001;125000",
  "20261102 235959;KAI RTS 4.0;MEGA;1213675062779;75000",
  "20261102 09:15:00;KAI RTS 4.0;MEGA;1213675062780;0",
].join("\r\n");
const sha = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");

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
  ftp.dropFirst(0);
  for (const e of await readdir(ftp.root)) await rm(path.join(ftp.root, e), { recursive: true, force: true });
  for (const e of await readdir(dir)) await rm(path.join(dir, e), { recursive: true, force: true });
  sa = await signIn("superadmin");
});

const spec = (more: Partial<ImportFileFeedSpec> = {}): ImportFileFeedSpec => ({
  kind: "file", historySource: KAI.historySource, startDate: "2026-11-01", due: KAI.due, location: { ...KAI.location, readySeconds: 0 },
  read: KAI.read, table: KAI.table, mapping: KAI.mapping, schedule: KAI.schedule, ...more,
});
const ftpConn = (more: object = {}) => ({ engine: "ftp", host: "127.0.0.1", port: ftp.port, user: "feed", tls: false, auth: "password", connectTimeoutSeconds: 5, password: "secret", hostKey: null, ...more });
const json = async <T>(r: Response | Promise<Response>): Promise<T> => (await (await r).json()) as T;

/** A file feed made through the routes: the feed, its server, its table (created, or left for the test to adopt). */
async function feedOf(s = spec(), conn: object = ftpConn(), table: "create" | "none" = "create"): Promise<FeedRow> {
  const f = await json<ImportFeedDto>(call("POST", "/v1/imports/feeds", { token: sa, body: { name: "KAI biller", spec: s } }));
  expect(f.kind).toBe("file");
  const saved = await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: conn });
  expect(saved.status).toBe(200);
  if (table === "create") expect((await call("POST", `/v1/imports/feeds/${f.id}/table`, { token: sa })).status).toBe(201);
  const [row] = await db.select().from(importFeeds).where(eq(importFeeds.id, f.id));
  return row as FeedRow;
}
const stg = async (table = "stg_kai_biller") => (await stagingSql().unsafe(
  `select "date"::text as date, "time"::text as time, ref_id, amount::text as amount, file_history_id::text as h${table === "stg_kai_biller" ? ", remark, issuer" : ""} from "${STAGING_SCHEMA}".${table} order by ref_id, "time"`,
)) as { date: string; time: string; ref_id: string; amount: string; h: string; remark?: string; issuer?: string }[];
const hist = async (source = "KAI_BILLER") => (await stagingSql().unsafe(
  `select id::text, file_name, file_date::text as file_date, file_size::int as file_size, file_hash, status, total_rows, inserted_rows, duplicate_in_file, already_in_db, replaced_rows,
     previous_id::text as previous_id, remote_path, remote_size::int as remote_size, remote_mtime, downloaded_at, error_message
   from "${STAGING_SCHEMA}".import_file_history where source = $1 order by created_at, id`, [source],
)) as Record<string, unknown>[];
const checks = () => db.select().from(importChecks).orderBy(asc(importChecks.at), asc(importChecks.id));

describe("routes", () => {
  it("guard: import.view reads the server, import.manage saves, tests and detects; the body's 400 after the guard; 404 for an unknown or non-UUID feed, before a save; 409 for a host feed", async () => {
    const f = await json<ImportFeedDto>(call("POST", "/v1/imports/feeds", { token: sa, body: { name: "KAI biller", spec: spec() } }));
    const viewer = await signIn("viewer");
    expect((await call("GET", `/v1/imports/feeds/${f.id}/connection`)).status).toBe(401);
    expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { body: { nonsense: 1 } })).status).toBe(401);
    expect((await call("GET", `/v1/imports/feeds/${f.id}/connection`, { token: viewer })).status).toBe(403);
    for (const [m, p] of [["PUT", "connection"], ["POST", "connection/test"], ["POST", "detect"]] as const) {
      expect((await call(m, `/v1/imports/feeds/${f.id}/${p}`, { token: viewer, body: {} })).status).toBe(403);
    }
    expect((await call("POST", "/v1/imports/file-connections/test", { token: viewer, body: {} })).status).toBe(403);
    expect((await call("POST", "/v1/imports/file-detect", { token: viewer, body: {} })).status).toBe(403);
    expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: ftpConn({ engine: "smb" }) })).status).toBe(400);
    expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: ftpConn({ auth: "key" }) })).status).toBe(400);
    expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: ftpConn({ engine: "sftp", port: 22 }) })).status).toBe(400); // no host key confirmed
    expect((await call("GET", `/v1/imports/feeds/${f.id}/connection`, { token: sa })).status).toBe(404);
    expect((await call("GET", `/v1/imports/feeds/${Bun.randomUUIDv7()}/connection`, { token: sa })).status).toBe(404);
    expect((await call("GET", "/v1/imports/feeds/nope/connection", { token: sa })).status).toBe(404);
    const host = await json<ImportFeedDto>(call("POST", "/v1/imports/feeds", { token: sa, body: { name: "KAI host", spec: { kind: "db_host", historySource: "KAI_TLHIST", batchPrefix: "HISTORY_TLHIST", startDate: "2026-11-01", due: { time: "06:30", graceMinutes: 30 } } } }));
    expect((await call("PUT", `/v1/imports/feeds/${host.id}/connection`, { token: sa, body: ftpConn() })).status).toBe(409);
    // a location outside its rules: a token that isn't a date, a folder wildcard, a step out
    for (const p of ["/{yyyyMMddHH}/x.txt", "/out*/x.txt", "/../x.txt"]) {
      expect((await call("POST", "/v1/imports/feeds", { token: sa, body: { name: `bad ${p}`, spec: spec({ location: { path: p, readySeconds: 0 } }) } })).status).toBe(400);
    }
  });

  it("the secret is stored encrypted and never answered nor logged; a later save keeps it; a switch to key sign-in needs the key", async () => {
    const f = await feedOf(spec(), ftpConn(), "none");
    const c = await json<ImportFileConnectionDto>(call("GET", `/v1/imports/feeds/${f.id}/connection`, { token: sa }));
    expect(c).toMatchObject({ feedId: f.id, engine: "ftp", host: "127.0.0.1", port: ftp.port, user: "feed", tls: false, auth: "password", hostKey: null });
    expect(JSON.stringify(c)).not.toContain("secret");
    const [row] = await db.select().from(importConnections).where(eq(importConnections.feedId, f.id));
    expect(row!.secretEnc).not.toContain("secret");
    expect(JSON.parse(decryptSecret(row!.secretEnc))).toEqual({ password: "secret" });
    const { password: _, ...noSecret } = ftpConn({ connectTimeoutSeconds: 9 });
    expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: noSecret })).status).toBe(200);
    expect(JSON.parse(decryptSecret((await db.select().from(importConnections).where(eq(importConnections.feedId, f.id)))[0]!.secretEnc))).toEqual({ password: "secret" });
    expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: { ...noSecret, engine: "sftp", auth: "key", hostKey: `SHA256:${"a".repeat(43)}` } })).status).toBe(400);
    const acts = await db.select({ action: activity.action, after: activity.after }).from(activity).where(eq(activity.action, "import.file_connection_save")).orderBy(asc(activity.at));
    expect(acts.map((a) => a.after)).toEqual([
      { engine: "ftp", host: "127.0.0.1", port: ftp.port, user: "feed", tls: false, auth: "password", connectTimeoutSeconds: 5, hostKey: null, password: expect.anything() },
      { connectTimeoutSeconds: 9 },
    ]);
    expect(JSON.stringify(acts)).not.toContain("secret");
  });

  it("the stored secret goes only to the server and user it was saved for: a test or a save naming another needs it typed again (400)", async () => {
    const f = await feedOf(spec(), ftpConn(), "none");
    const { password: _, ...noSecret } = ftpConn();
    expect((await json<ImportFileTestDto>(call("POST", `/v1/imports/feeds/${f.id}/connection/test`, { token: sa, body: { connection: noSecret } }))).ok).toBe(true);
    for (const other of [{ host: "attacker.example" }, { port: 2121 }, { user: "other" }, { engine: "sftp", hostKey: null }]) {
      const t = await call("POST", `/v1/imports/feeds/${f.id}/connection/test`, { token: sa, body: { connection: { ...noSecret, ...other } } });
      expect(t.status, JSON.stringify(other)).toBe(400);
    }
    const save = await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: { ...noSecret, host: "attacker.example" } });
    expect([save.status, ((await save.json()) as { error: { message: string } }).error.message]).toEqual([400, "Type the password again: the saved one goes only to the server and user it was saved for."]);
    expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: { ...noSecret, host: "attacker.example", password: "new" } })).status).toBe(200);
  });

  it("a file's rows hold card numbers in full: a typed server or an edited spec, and a file feed's rows, need import.manage; import.view reads only the saved host feeds' preview", async () => {
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE);
    const f = await feedOf();
    const roleId = Bun.randomUUIDv7();
    await db.insert(roles).values({ id: roleId, name: "Import reader", locked: false });
    await db.insert(rolePermissions).values({ roleId, permission: "import.view" });
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.username, "apple"));
    await db.insert(userRoles).values({ userId: u!.id, roleId });
    const reader = await signIn("apple");
    expect((await call("GET", `/v1/imports/feeds/${f.id}/connection`, { token: reader })).status).toBe(200);
    expect((await call("POST", "/v1/imports/feeds/preview", { token: reader, body: { date: D, spec: spec(), connection: ftpConn() } })).status).toBe(403);
    expect((await call("POST", `/v1/imports/feeds/${f.id}/file-preview`, { token: reader, body: { date: D } })).status).toBe(403);
    const viaView = await call("POST", `/v1/imports/feeds/${f.id}/preview`, { token: sa, body: { date: D } });
    expect(viaView.status).toBe(409);
    expect((await call("POST", `/v1/imports/feeds/${f.id}/preview`, { token: reader, body: { date: D, spec: spec() } })).status).toBe(400); // no spec override there
    const edited = await json<ImportPreviewDto>(call("POST", `/v1/imports/feeds/${f.id}/file-preview`, { token: sa, body: { date: D, spec: spec({ mapping: KAI.mapping.map((m) => (m.column === "remark" ? { ...m, expr: '"X"' } : m)) }) } }));
    expect(edited.mapped[0]!.values!.remark).toBe("X");
  });

  it("Test connection lists the location's folder for a date, matching files first; a wrong password is a fixed sentence", async () => {
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE);
    await ftp.put(`20261102/OTHER.txt`, "x");
    const r = await json<ImportFileTestDto>(call("POST", "/v1/imports/file-connections/test", { token: sa, body: { connection: ftpConn(), location: { path: KAI.location.path }, date: D } }));
    expect(r).toMatchObject({ ok: true, folder: "/20261102", pattern: "MEGA_KAI_20261102.txt", path: "/20261102/MEGA_KAI_20261102.txt", hostKey: null, truncated: false });
    expect(r.files.map((f) => [f.name, f.matches, f.size])).toEqual([["MEGA_KAI_20261102.txt", true, KAI_FILE.length], ["OTHER.txt", false, 1]]);
    const bad = await json<ImportFileTestDto>(call("POST", "/v1/imports/file-connections/test", { token: sa, body: { connection: ftpConn({ password: "wrong" }) } }));
    expect(bad).toMatchObject({ ok: false, code: "530", message: "The server refused the user, or its password or key." });
  });

  it("Detect reads the date's file as a sample and proposes how to read it (the Sources reader's detect)", async () => {
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE);
    const r = await json<ImportFileDetectDto>(call("POST", "/v1/imports/file-detect", { token: sa, body: { connection: ftpConn(), location: { path: KAI.location.path }, date: D } }));
    expect(r.file).toEqual({ path: "/20261102/MEGA_KAI_20261102.txt", size: KAI_FILE.length });
    expect(r.detect).toMatchObject({ supported: true, format: { kind: "delimited", delimiter: ";", header: false } });
    expect((await call("POST", "/v1/imports/file-detect", { token: sa, body: { connection: ftpConn(), location: { path: KAI.location.path }, date: "2026-11-03" } })).status).toBe(400);
  });

  it("Preview reads the date's file through the format and the mapping, nothing written; the kept copy once it is imported", async () => {
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE);
    const f = await feedOf();
    const p = await json<ImportPreviewDto>(call("POST", `/v1/imports/feeds/${f.id}/file-preview`, { token: sa, body: { date: D } }));
    expect(p).toMatchObject({ ready: true, total: 5, capped: false, hash: sha(KAI_FILE), file: { path: "/20261102/MEGA_KAI_20261102.txt", size: KAI_FILE.length, kept: false } });
    expect(p.mapped[1]).toEqual({ values: { date: D, time: "14:01:02", remark: "KAI RTS 4.0", issuer: "MEGA", ref_id: "ABC0000000001", amount: "125000" }, errors: [] });
    expect(await hist()).toEqual([]);
    const none = await json<ImportPreviewDto>(call("POST", `/v1/imports/feeds/${f.id}/file-preview`, { token: sa, body: { date: "2026-11-03" } }));
    expect(none).toMatchObject({ ready: false, note: "The file isn't on the server yet: nothing in /20261102 matches MEGA_KAI_20261102.txt.".replaceAll("20261102", "20261103") });
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    await ftp.remove(`20261102/MEGA_KAI_20261102.txt`);
    expect((await json<ImportPreviewDto>(call("POST", `/v1/imports/feeds/${f.id}/file-preview`, { token: sa, body: { date: D } }))).file).toMatchObject({ kept: true });
  });
});

describe("a date's file", () => {
  it("FTP: downloaded, kept with its SHA-256, read, loaded; history and the check name the file", async () => {
    const mtime = new Date("2026-11-03T07:47:00Z");
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE, mtime);
    const f = await feedOf();
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    const [h] = await hist();
    expect(h).toMatchObject({ file_name: "MEGA_KAI_20261102.txt", file_date: D, file_size: KAI_FILE.length, file_hash: sha(KAI_FILE), status: "IMPORTED", total_rows: 5, inserted_rows: 4,
      duplicate_in_file: 1, remote_path: "/20261102/MEGA_KAI_20261102.txt", remote_size: KAI_FILE.length });
    expect((h!.remote_mtime as Date).toISOString()).toBe(mtime.toISOString());
    expect(h!.downloaded_at).not.toBeNull();
    expect((await stg()).length).toBe(4);
    const [c] = await checks();
    expect(c).toMatchObject({ result: "imported", rows: 5, inserted: 4, fileName: "MEGA_KAI_20261102.txt", fileSize: KAI_FILE.length, fileHash: sha(KAI_FILE) });
    expect((await stat(path.join(dir, f.id, D, sha(KAI_FILE), "MEGA_KAI_20261102.txt"))).size).toBe(KAI_FILE.length);
  });

  it("SFTP with a password and with a private key: the host key shown on test, pinned on save; a changed key is refused before signing in", async () => {
    const keys = keyPair();
    const sftp = await sftpServer({ publicKey: keys.publicKey });
    try {
      await sftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE);
      const conn = { engine: "sftp", host: "127.0.0.1", port: sftp.port, user: "feed", tls: false, auth: "password", connectTimeoutSeconds: 5, password: "secret" };
      const t = await json<ImportFileTestDto>(call("POST", "/v1/imports/file-connections/test", { token: sa, body: { connection: conn, location: { path: KAI.location.path }, date: D } }));
      expect(t).toMatchObject({ ok: true, hostKey: sftp.hostKey, hostKeyChanged: false });
      expect(t.files.map((x) => x.name)).toEqual(["MEGA_KAI_20261102.txt"]);
      const f = await feedOf(spec(), { ...conn, hostKey: t.hostKey });
      expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
      expect((await stg()).length).toBe(4);
      // key sign-in
      const { password: _, ...base } = conn;
      expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: { ...base, auth: "key", privateKey: keys.privateKey, hostKey: sftp.hostKey } })).status).toBe(200);
      await sftp.put(`20261103/MEGA_KAI_20261103.txt`, KAI_FILE.replaceAll("20261102", "20261103"));
      expect(await processDate(db, f, "2026-11-03", manual)).toBe("SUCCESS");
      // the server now shows another key (replaced, or someone in between): refused, nothing read
      const other = await sftpServer({ publicKey: keys.publicKey });
      try {
        await other.put(`20261104/MEGA_KAI_20261104.txt`, KAI_FILE.replaceAll("20261102", "20261104"));
        // another port: the key is typed again (a stored secret goes only where it was saved); the old host key stays pinned
        expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: { ...base, port: other.port, auth: "key", hostKey: sftp.hostKey } })).status).toBe(400);
        expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: { ...base, port: other.port, auth: "key", privateKey: keys.privateKey, hostKey: sftp.hostKey } })).status).toBe(200);
        expect(await processDate(db, f, "2026-11-04", manual)).toBe("FAILED");
        const c = (await checks()).at(-1)!;
        expect(c.message).toStartWith(`${CONNECTION_FAILED} The SFTP server (127.0.0.1): The server's host key isn't the one confirmed`);
        const test = await json<ImportFileTestDto>(call("POST", `/v1/imports/feeds/${f.id}/connection/test`, { token: sa, body: {} }));
        expect(test).toMatchObject({ ok: false, hostKey: other.hostKey, hostKeyChanged: true });
        // the stored key goes only where its host key is pinned: a typed key of null can't turn the check off
        const typedNull = await json<ImportFileTestDto>(call("POST", `/v1/imports/feeds/${f.id}/connection/test`, { token: sa, body: { connection: { ...base, port: other.port, auth: "key", hostKey: null } } }));
        expect(typedNull).toMatchObject({ ok: false, hostKeyChanged: true });
        expect((await hist()).map((h) => h.file_date)).toEqual([D, "2026-11-03"]);
      } finally {
        await other.close();
      }
    } finally {
      await sftp.close();
    }
  });

  it("a wildcard: the File date's one match loads (its date is the one in its name, no offset); two matches fail naming them", async () => {
    const s = spec({ location: { path: "/out/H2HBM-{ddMMyy}_*.txt", readySeconds: 0 } });
    const f = await feedOf(s);
    await ftp.put("out/H2HBM-021126_0001.txt", KAI_FILE);
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    expect((await hist()).map((h) => [h.file_name, h.file_date])).toEqual([["H2HBM-021126_0001.txt", D]]);
    await ftp.put("out/H2HBM-031126_0001.txt", KAI_FILE.replaceAll("20261102", "20261103"));
    await ftp.put("out/H2HBM-031126_0002.txt", KAI_FILE.replaceAll("20261102", "20261103"));
    expect(await processDate(db, f, "2026-11-03", manual)).toBe("FAILED");
    expect((await checks()).at(-1)!.message).toBe("2 files in /out match H2HBM-031126_*.txt (H2HBM-031126_0001.txt, H2HBM-031126_0002.txt), and the feed takes one file per date. Make the file name pattern match one file.");
  });

  it("a spec stored as stage 1 left it (offsetDays 0, no due days: before 0099 ran) still runs: the reading code never reads the key", async () => {
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE);
    const f = await feedOf();
    const s = f.spec as ImportFileFeedSpec;
    const stage1 = { ...s, due: { time: s.due.time, graceMinutes: s.due.graceMinutes }, location: { ...s.location!, offsetDays: 0 } };
    await db.update(importFeeds).set({ spec: stage1 }).where(eq(importFeeds.id, f.id));
    const [row] = await db.select().from(importFeeds).where(eq(importFeeds.id, f.id));
    expect(await processDate(db, row as FeedRow, D, manual)).toBe("SUCCESS");
    expect((await stg()).length).toBe(4);
  });

  it("missing: NOT READY, nothing in history; an empty file is a real file (IMPORTED, 0 rows)", async () => {
    const f = await feedOf();
    expect(await processDate(db, f, D, manual)).toBe("NOT_READY");
    expect(await hist()).toEqual([]);
    expect((await checks())[0]).toMatchObject({ result: "not_ready", message: "The file isn't on the server yet: nothing in /20261102 matches MEGA_KAI_20261102.txt." });
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, "");
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    const hs = await hist();
    expect(hs.length).toBe(1);
    expect(hs[0]).toMatchObject({ status: "IMPORTED", total_rows: 0, inserted_rows: 0, file_size: 0, file_hash: sha("") });
  });

  it("still being written (its size changes between the two looks): NOT READY, nothing downloaded or loaded", async () => {
    const f = await feedOf(spec({ location: { ...KAI.location, readySeconds: 1 } }));
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE.split("\r\n")[0]!);
    setTimeout(() => void ftp.append(`20261102/MEGA_KAI_20261102.txt`, `\r\n${KAI_FILE.split("\r\n")[3]}`), 300);
    expect(await processDate(db, f, D, manual)).toBe("NOT_READY");
    expect((await checks())[0]!.message).toContain("is still being written");
    expect(await hist()).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
  });

  it("lines that don't read as the format fail the date once claimed (import-biller's parse error): FAILED with the first reason, nothing loaded", async () => {
    const f = await feedOf();
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, `${KAI_FILE}\r\n20261102 10:00:00;only three;fields`);
    expect(await processDate(db, f, D, manual)).toBe("FAILED");
    const [h] = await hist();
    expect(h).toMatchObject({ status: "FAILED" });
    expect(h!.error_message).toContain("1 line can't be read. First: Expected 5 columns, got 3 (line 6)");
    expect(await stg()).toEqual([]);
  });

  it("a server refusing or dropping connections is tried again (3 attempts) and counted on the run (refused_file) and in Monitoring's Connections", async () => {
    const f = await feedOf();
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE);
    ftp.dropFirst(2);
    const r = await runJob(db, { feedId: f.id, dates: [D], force: true, userId: null });
    expect(r?.status).toBe("done");
    const [run] = await db.select().from(importRuns).where(eq(importRuns.feedId, f.id));
    expect([run!.refusedFile, run!.refusedDwh, run!.refusedStaging]).toEqual([2, 0, 0]);
    const m = await json<{ connections: { target: string; lastHour: { attempts: number; refused: number } }[] }>(call("GET", "/v1/imports/monitoring", { token: sa }));
    expect(m.connections.find((c) => c.target === "file")).toMatchObject({ lastHour: { attempts: 3, refused: 2 } });
    // still refusing after the 3 attempts: a failed check saying so (Monitoring: Connection failing)
    ftp.dropFirst(6);
    expect(await processDate(db, f, "2026-11-03", manual)).toBe("FAILED");
    expect((await checks()).at(-1)!.message).toBe(`${CONNECTION_FAILED} The FTP server (127.0.0.1): The server refused the connection or dropped it.`);
  });
});

describe("versions of a date", () => {
  it("the same file again adds no version (SKIPPED); a changed file is a revision: rows updated in place, added, marked deleted", async () => {
    const f = await feedOf();
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE);
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    expect(await processDate(db, f, D, manual)).toBe("SKIPPED");
    expect((await checks()).at(-1)!.message).toBe("The same file is already imported.");
    expect((await hist()).map((h) => h.status)).toEqual(["IMPORTED"]);
    // corrected: one row's remark changed (updated in place), two rows gone (marked deleted), one added
    const changed = [
      "20261102 13:30:10;KAI RTS 4.0;MEGA;1213675062778;500000",
      "20261102 14:01:02;KAI RTS 4.1;MEGA;ABC0000000001;125000",
      "20261102 09:15:00;KAI RTS 4.0;MEGA;1213675062781;10000",
    ].join("\r\n");
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, changed);
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    const hs = await hist();
    expect(hs.map((h) => [h.status, h.file_hash])).toEqual([["SUPERSEDED", sha(KAI_FILE)], ["IMPORTED", sha(changed)]]);
    expect(hs[1]).toMatchObject({ previous_id: hs[0]!.id, total_rows: 3, inserted_rows: 1 });
    const c = (await checks()).at(-1)!;
    expect([c.updated, c.deleted, c.unchanged, c.inserted]).toEqual([1, 2, 1, 1]);
    const rows = (await stagingSql().unsafe(`select ref_id, remark, deleted_at is not null as gone from "${STAGING_SCHEMA}".stg_kai_biller order by ref_id`)) as { ref_id: string; remark: string; gone: boolean }[];
    expect(rows).toEqual([
      { ref_id: "1213675062778", remark: "KAI RTS 4.0", gone: false },
      { ref_id: "1213675062779", remark: "KAI RTS 4.0", gone: true },
      { ref_id: "1213675062780", remark: "KAI RTS 4.0", gone: true },
      { ref_id: "1213675062781", remark: "KAI RTS 4.0", gone: false },
      { ref_id: "ABC0000000001", remark: "KAI RTS 4.1", gone: false },
    ]);
  });

  it("a scheduled run looks again at a date imported today whose file the biller sent again the same day (import-biller's REVISION rule)", async () => {
    const f = await feedOf(spec({ startDate: D }));
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE, new Date("2026-11-03T07:47:00Z"));
    const now = Date.parse("2026-11-03T09:00:00Z");
    expect((await runPending(db, f, { trigger: "schedule" }, now)).outcomes).toEqual(["SUCCESS"]);
    // nothing changed on the server: nothing to do
    expect((await runPending(db, f, { trigger: "schedule" }, now)).outcomes).toEqual([]);
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE.replace("500000", "500001"), new Date("2026-11-03T08:30:00Z"));
    expect((await runPending(db, f, { trigger: "schedule" }, now)).outcomes).toEqual(["SUCCESS"]);
    expect((await hist()).map((h) => h.status)).toEqual(["SUPERSEDED", "IMPORTED"]);
    // a change on a later day is left alone
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE.replace("500000", "500002"), new Date("2026-11-04T08:30:00Z"));
    expect((await runPending(db, f, { trigger: "schedule" }, now)).outcomes).toEqual([]);
  });

  it("a file sent again on a later day is left as loaded (import-biller's rule) but said: one check, and a Needs attention item until the date is run", async () => {
    const now = Date.now();
    const d2 = shiftDate(appDate(now), -1);
    const f = await feedOf(spec({ startDate: d2 }));
    const file = `${d2.replaceAll("-", "")}/MEGA_KAI_${d2.replaceAll("-", "")}.txt`;
    await ftp.put(file, KAI_FILE, new Date(now - 2 * 86_400_000));
    expect((await runPending(db, f, { trigger: "schedule" }, now)).outcomes).toEqual(["SUCCESS"]);
    await ftp.put(file, KAI_FILE.replace("500000", "500001"), new Date(now - 3_600_000));
    expect((await runPending(db, f, { trigger: "schedule" }, now)).outcomes).toEqual([]);
    expect((await runPending(db, f, { trigger: "schedule" }, now)).outcomes).toEqual([]);
    const said = (await checks()).filter((c) => c.message?.startsWith(FILE_CHANGED));
    expect(said.length).toBe(1);
    expect(said[0]).toMatchObject({ result: "skipped", fileDate: d2 });
    const m = await json<{ attention: { kind: string; dates: string[]; action: string; message: string }[] }>(call("GET", "/v1/imports/monitoring", { token: sa }));
    expect(m.attention.find((a) => a.kind === "file_changed")).toMatchObject({ dates: [d2], action: "run" });
    // run the date: the new version loads, the item goes
    expect(await processDate(db, f, d2, { ...manual, force: true })).toBe("SUCCESS");
    const after = await json<{ attention: { kind: string }[] }>(call("GET", "/v1/imports/monitoring", { token: sa }));
    expect(after.attention.some((a) => a.kind === "file_changed")).toBe(false);
  });

  it("the same bytes sent again on a later day: one check; a run of the date finds no change and the item goes, not said again (owner, 4 Dec)", async () => {
    const now = Date.now();
    const d2 = shiftDate(appDate(now), -1);
    const f = await feedOf(spec({ startDate: d2 }));
    const file = `${d2.replaceAll("-", "")}/MEGA_KAI_${d2.replaceAll("-", "")}.txt`;
    await ftp.put(file, KAI_FILE, new Date(now - 2 * 86_400_000));
    expect((await runPending(db, f, { trigger: "schedule" }, now)).outcomes).toEqual(["SUCCESS"]);
    const touched = new Date(now - 3_600_000);
    await ftp.put(file, KAI_FILE, touched);
    expect((await runPending(db, f, { trigger: "schedule" }, now)).outcomes).toEqual([]);
    expect((await checks()).filter((c) => c.message?.startsWith(FILE_CHANGED)).length).toBe(1);
    expect(await processDate(db, f, d2, { ...manual, force: true })).toBe("SKIPPED");
    expect((await checks()).at(-1)!.message).toContain("No change");
    const imported = (await hist()).find((h) => h.status === "IMPORTED")!;
    expect((imported.remote_mtime as Date).getTime()).toBe(Math.floor(touched.getTime() / 1000) * 1000);
    expect((await runPending(db, f, { trigger: "schedule" }, now)).outcomes).toEqual([]);
    expect((await checks()).filter((c) => c.message?.startsWith(FILE_CHANGED)).length).toBe(1);
    const m = await json<{ attention: { kind: string }[] }>(call("GET", "/v1/imports/monitoring", { token: sa }));
    expect(m.attention.some((a) => a.kind === "file_changed")).toBe(false);
  });

  it("a date a recon reading the table signed off is revised by a new file like any other (owner, 2 Dec: each source keeps it final)", async () => {
    const f = await feedOf();
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE);
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    const S = Bun.randomUUIDv7(), src = Bun.randomUUIDv7(), cfg = Bun.randomUUIDv7();
    await db.insert(spaces).values({ id: S, code: `s${S.slice(-6)}`, name: "CTOP" });
    await db.insert(sources).values({ id: src, spaceId: S, code: "kai_biller", name: "KAI BILLER", kind: "db_watermark" });
    await db.insert(sourceVersions).values({ id: Bun.randomUUIDv7(), spaceId: S, sourceId: src, version: 1, status: "published",
      spec: { input: { kind: "db_watermark", table: "public.stg_kai_biller" }, mapping: { business_date: { field: "date" } } } });
    await db.insert(reconConfigs).values({ id: cfg, spaceId: S, code: "rekon_kai", name: "REKON KAI" });
    await db.insert(reconSourceUses).values({ spaceId: S, configId: cfg, sourceSpaceId: S, sourceId: src, field: "business_date", configName: "rekon_kai" });
    await db.insert(reconDays).values({ spaceId: S, configId: cfg, businessDate: D, status: "signed", preparedAt: new Date(), signedAt: new Date() });
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE.replace("500000", "1"));
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    expect((await checks()).at(-1)).toMatchObject({ result: "imported", inserted: 1, deleted: 1 }); // the amount is in the dedupe key
    expect((await stg()).filter((r) => r.ref_id === "1213675062778").map((r) => r.amount).sort()).toEqual(["1.00", "500000.00"]);
  });
});

describe("limits", () => {
  it("a file over IMPORT_FILE_MAX_MB isn't downloaded: FAILED with its size and the limit; a download passing the limit is stopped", async () => {
    const f = await feedOf();
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, "x".repeat(1_600_000));
    process.env.IMPORT_FILE_MAX_MB = "1";
    try {
      expect(await processDate(db, f, D, manual)).toBe("FAILED");
      expect((await checks()).at(-1)!.message).toStartWith("The file is 2 MB, over the 1 MB limit for a feed's file");
      expect(await readdir(dir)).toEqual([]);
      expect(await hist()).toEqual([]);
    } finally {
      delete process.env.IMPORT_FILE_MAX_MB;
    }
    // while streaming (a size listed smaller than what comes): stopped at the limit, FTP and SFTP alike
    const sftp = await sftpServer();
    try {
      await sftp.put("big.txt", "y".repeat(50_000));
      for (const o of [{ engine: "ftp" as const, port: ftp.port }, { engine: "sftp" as const, port: sftp.port }]) {
        const srv = await fileServerHooks.open({ ...o, host: "127.0.0.1", user: "feed", tls: false, connectTimeoutSeconds: 5, hostKey: null }, { password: "secret" });
        const e = await srv.download(o.engine === "ftp" ? "/20261102/MEGA_KAI_20261102.txt" : "/big.txt", path.join(dir, `part-${o.engine}`), 10_000).catch((x: unknown) => x);
        await srv.close();
        expect((e as { kind?: string }).kind, o.engine).toBe("too_large");
      }
    } finally {
      await sftp.close();
    }
  });

  it("a run of a file feed past its longest time is stopped: its server connections closed, the run FAILED saying so, the next run free", async () => {
    const f = await feedOf();
    const saved = fileServerHooks.open;
    let closed = 0;
    // a server that answers the connect, then never answers a listing
    fileServerHooks.open = async () => {
      let hang: (e: Error) => void = () => {};
      return {
        hostKey: null,
        list: () => new Promise((_, fail) => { hang = fail; }),
        stat: async () => ({ size: 0, modifiedAt: null }), download: async () => 0, upload: async () => 0, head: async () => ({ bytes: new Uint8Array(0), complete: true }),
        close: async () => { closed += 1; hang(new Error("closed")); },
      };
    };
    runLimits.maxMs = 300;
    try {
      const r = await runJob(db, { feedId: f.id, dates: [D, "2026-11-03"], force: true, userId: null });
      expect(r?.status).toBe("failed");
      expect(r?.message).toStartWith("Stopped after 30 minutes, the feed's longest run (Stuck after), with 0 dates done");
      expect(closed).toBeGreaterThan(0);
      const [run] = await db.select().from(importRuns).where(eq(importRuns.feedId, f.id));
      expect([run!.status, run!.finishedAt !== null]).toEqual(["failed", true]);
    } finally {
      fileServerHooks.open = saved;
      runLimits.maxMs = null;
    }
  });

  it("a data connection goes to the control host, whatever address PASV names", async () => {
    const liar = await ftpServer("feed", "secret", { pasvHost: "10,9,8,7" });
    try {
      await liar.put("a/x.txt", "hello");
      const srv = await fileServerHooks.open({ engine: "ftp", host: "127.0.0.1", port: liar.port, user: "feed", tls: false, connectTimeoutSeconds: 5, hostKey: null }, { password: "secret" });
      try {
        expect((await srv.list("/a")).map((x) => x.name)).toEqual(["x.txt"]);
      } finally {
        await srv.close();
      }
    } finally {
      await liar.close();
    }
  });

  it("a file feed claims a date, not a name: a PROCESSING row of the date under another name refuses it; a host feed's per-name claim is unchanged", async () => {
    const base = { source: "KAI_BILLER", fileDate: D, fileSize: 1, fileHash: "0".repeat(64), previousId: null };
    expect(await claim(staging(), { ...base, fileName: "MEGA_KAI_20261102.txt" }, true)).not.toBeNull();
    expect(await claim(staging(), { ...base, fileName: "MEGA_KAI_20261102_2.txt" }, true)).toBeNull();
    expect(await claim(staging(), { ...base, fileName: "MEGA_KAI_20261102_2.txt" })).not.toBeNull(); // import-biller's per-name lock
    expect(await claim(staging(), { ...base, fileName: "MEGA_KAI_20261102.txt" })).toBeNull();
  });
});

describe("kept files", () => {
  it("the worker removes kept files past IMPORT_FILE_RETENTION_DAYS (30) under the janitor's lock, and the folders left empty", async () => {
    const old = path.join(dir, "f1", "2026-10-01", "a".repeat(64));
    const fresh = path.join(dir, "f1", "2026-11-30", "b".repeat(64));
    await mkdir(old, { recursive: true });
    await mkdir(fresh, { recursive: true });
    await writeFile(path.join(old, "OLD.txt"), "x");
    await writeFile(path.join(fresh, "NEW.txt"), "y");
    // a date folder touched in the last day (a run may be writing it) is left alone, even with an old file in it
    const busy = path.join(dir, "f1", "2026-10-02", "c".repeat(64));
    await mkdir(busy, { recursive: true });
    await writeFile(path.join(busy, "BUSY.txt"), "z");
    const now = Date.now();
    const longAgo = new Date(now - 31 * 86_400_000);
    for (const p of [path.join(old, "OLD.txt"), path.join(busy, "BUSY.txt"), old, path.dirname(old)]) await utimes(p, longAgo, longAgo);
    expect(await purgeImportFiles(client, now, true)).toBe(1);
    expect((await readdir(path.join(dir, "f1"))).sort()).toEqual(["2026-10-02", "2026-11-30"]);
    // within the hour: not again; another process holding the janitor's lock: skipped
    expect(await purgeImportFiles(client, now + 60_000)).toBeNull();
    const held = await client.reserve();
    try {
      await held`select pg_advisory_lock(${LOCKS.janitor})`;
      expect(await purgeImportFiles(client, now + 2 * 3_600_000)).toBeNull();
      await held`select pg_advisory_unlock(${LOCKS.janitor})`;
    } finally {
      held.release();
    }
  });
});

describe("parity with import-biller (spec 2026-12-01 §12)", () => {
  /** import-biller's billers/kai/sql (create_stg_kai_biller.sql + create_unique_index.sql), in the test schema. */
  const KAI_DDL = `
    CREATE TABLE "${STAGING_SCHEMA}".stg_kai_biller (
      "date" date NOT NULL, "time" time NOT NULL, remark varchar NOT NULL, issuer varchar NOT NULL, ref_id varchar NOT NULL, amount numeric(18,2) NOT NULL,
      file_history_id uuid REFERENCES "${STAGING_SCHEMA}".import_file_history (id),
      uuid uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX ix_stg_kai_biller_file_history_id ON "${STAGING_SCHEMA}".stg_kai_biller (file_history_id);
    CREATE UNIQUE INDEX ux_stg_kai_biller_dedupe ON "${STAGING_SCHEMA}".stg_kai_biller ("date", "time", upper(btrim(ref_id)), amount);`;

  it("the KAI layout loads into the adopted stg_kai_biller with the keys, values and history row import-biller stores", async () => {
    await stagingSql().unsafe(KAI_DDL);
    const f = await feedOf(spec(), ftpConn(), "none");
    const adopt = await json<{ matches: boolean; differences: string[] }>(call("POST", `/v1/imports/feeds/${f.id}/table/adopt`, { token: sa }));
    expect(adopt).toMatchObject({ matches: true, differences: [] });
    const [row] = await db.select().from(importFeeds).where(eq(importFeeds.id, f.id));
    await ftp.put(`20261102/MEGA_KAI_20261102.txt`, KAI_FILE, new Date("2026-11-03T07:47:00Z"));
    expect(await processDate(db, row as FeedRow, D, manual)).toBe("SUCCESS");
    // import-biller: parse_file → validate → make_duplicate_key (date, time, upper(strip(ref_id)), amount): the first of a key kept → insert
    const [h] = await hist();
    expect((await stg()).map(({ h: _, ...r }) => r)).toEqual([
      { date: D, time: "13:30:10", ref_id: "1213675062778", amount: "500000.00", remark: "KAI RTS 4.0", issuer: "MEGA" },
      { date: D, time: "23:59:59", ref_id: "1213675062779", amount: "75000.00", remark: "KAI RTS 4.0", issuer: "MEGA" },
      { date: D, time: "09:15:00", ref_id: "1213675062780", amount: "0.00", remark: "KAI RTS 4.0", issuer: "MEGA" },
      { date: D, time: "14:01:02", ref_id: "ABC0000000001", amount: "125000.00", remark: "KAI RTS 4.0", issuer: "MEGA" },
    ]);
    expect((await stg()).every((r) => r.h === h!.id)).toBe(true);
    expect(h).toMatchObject({
      file_name: "MEGA_KAI_20261102.txt", file_date: D, file_size: KAI_FILE.length, file_hash: sha(KAI_FILE), status: "IMPORTED",
      total_rows: 5, inserted_rows: 4, duplicate_in_file: 1, already_in_db: 0, replaced_rows: 0, previous_id: null,
      remote_path: "/20261102/MEGA_KAI_20261102.txt", remote_size: KAI_FILE.length, error_message: null,
    });
  });

  it("a date import-biller loaded counts as loaded: not pending, revised (not loaded) by a run, and the same bytes skipped", async () => {
    await stagingSql().unsafe(KAI_DDL);
    const f = await feedOf(spec(), ftpConn(), "none");
    await call("POST", `/v1/imports/feeds/${f.id}/table/adopt`, { token: sa });
    const file1 = KAI_FILE.replaceAll("20261102", "20261101");
    await stagingSql().unsafe(`insert into "${STAGING_SCHEMA}".import_file_history (source, file_name, file_date, file_size, file_hash, status, total_rows, inserted_rows, duplicate_in_file, already_in_db, replaced_rows, finished_at)
      values ('KAI_BILLER', 'MEGA_KAI_20261101.txt', '2026-11-01', ${file1.length}, '${sha(file1)}', 'IMPORTED', 5, 4, 1, 0, 0, now())`);
    const st = staging();
    expect((await pendingDates(st, "KAI_BILLER", "2026-11-01", D)).pending.map((x) => x.date)).toEqual([D]);
    expect((await runPlans(st, "KAI_BILLER", null, ["2026-11-01", D])).get("2026-11-01")!.plan).toBe("revise");
    expect(batchKeyOf(null, D)).toEqual({ fileDate: D });
    const [row] = await db.select().from(importFeeds).where(eq(importFeeds.id, f.id));
    await ftp.put(`20261101/MEGA_KAI_20261101.txt`, file1);
    expect(await processDate(db, row as FeedRow, "2026-11-01", manual)).toBe("SKIPPED");
    expect((await checks()).at(-1)!.message).toBe("The same file is already imported.");
    expect((await hist()).map((h) => h.status)).toEqual(["IMPORTED"]);
  });
});

describe("due day 0 (owner, 2 Dec): the file of File date D arrives on D itself", () => {
  const T = "2026-11-03"; // today, in the scheduled runs below
  const fileOf = (d: string) => `${d.replaceAll("-", "")}/MEGA_KAI_${d.replaceAll("-", "")}.txt`;
  const kaiOf = (d: string) => KAI_FILE.replaceAll("20261102", d.replaceAll("-", ""));
  const sameDay = (more: Partial<ImportFileFeedSpec> = {}) => spec({ due: { ...KAI.due, days: 0 }, ...more });
  const scheduled = { trigger: "schedule" as const };
  const dates = (p: Promise<Response>) => json<{ dates: string[] }>(p).then((x) => x.dates);
  const error = async (p: Promise<Response>) => { const r = await p; return [r.status, ((await r.json()) as { error: { message: string } }).error.message] as const; };

  it("the contract: 0 to 7 days (default 1, the billers' own), 8 or -1 is 400", async () => {
    expect(KAI.due.days).toBe(1);
    for (const [days, status] of [[0, 201], [-1, 400], [8, 400]] as const) {
      const r = await call("POST", "/v1/imports/feeds", { token: sa, body: { name: `Due ${days}`, spec: spec({ historySource: `DUE_${days < 0 ? "M" : days}`, due: { ...KAI.due, days } }) } });
      expect([days, r.status]).toEqual([days, status]);
    }
  });

  it("the scheduler takes today's File date: not ready before its file is there, loaded once it is; a due-1 feed (the billers) stops at yesterday", async () => {
    const f = await feedOf(sameDay({ startDate: T }));
    const morning = Date.parse("2026-11-03T01:00:00Z"); // 08:00 WIB on T
    expect((await runPending(db, f, scheduled, morning)).outcomes).toEqual(["NOT_READY"]);
    await ftp.put(fileOf(T), kaiOf(T));
    expect((await runPending(db, f, scheduled, morning + 3_600_000)).outcomes).toEqual(["SUCCESS"]);
    expect((await hist()).map((h) => [h.file_date, h.status])).toEqual([[T, "IMPORTED"]]);
    expect((await runPending(db, f, scheduled, morning + 7_200_000)).outcomes).toEqual([]);
    // the same feed due the next day (as the billers are): today's file waits for tomorrow
    await db.update(importFeeds).set({ spec: { ...(f.spec as ImportFileFeedSpec), startDate: "2026-11-04", due: { ...KAI.due, days: 1 } } }).where(eq(importFeeds.id, f.id));
    const [due1] = await db.select().from(importFeeds).where(eq(importFeeds.id, f.id));
    await ftp.put(fileOf("2026-11-04"), kaiOf("2026-11-04"));
    expect((await runPending(db, due1 as FeedRow, scheduled, Date.parse("2026-11-04T08:00:00Z"))).outcomes).toEqual([]);
    expect((await runPending(db, due1 as FeedRow, scheduled, Date.parse("2026-11-05T08:00:00Z"))).outcomes).toEqual(["SUCCESS"]);
  });

  it("the run plan and POST …/run take today for a due-0 feed and refuse it for a due-1 one; tomorrow is refused for both", async () => {
    const today = appDate(Date.now());
    const tomorrow = shiftDate(today, 1);
    const f = await feedOf(sameDay({ startDate: shiftDate(today, -3) }));
    const plan = (qs: string) => call("GET", `/v1/imports/feeds/${f.id}/run-plan?dates=${qs}`, { token: sa });
    expect(await dates(plan(today))).toEqual([today]);
    expect(await error(plan(tomorrow))).toEqual([400, `Run file dates from ${shiftDate(today, -3)} (the feed's first) to ${today} (today): ${tomorrow} is outside.`]);
    const run = await call("POST", `/v1/imports/feeds/${f.id}/run`, { token: sa, body: { dates: [today], dryRun: true } });
    expect(run.status).toBe(202);
    expect((await json<{ plan: { date: string }[] }>(run)).plan.map((p) => p.date)).toEqual([today]);
    // due the next day (the billers): today isn't theirs yet
    const s = { ...(f.spec as ImportFileFeedSpec), due: { ...KAI.due, days: 1 } };
    expect((await call("PATCH", `/v1/imports/feeds/${f.id}`, { token: sa, body: { spec: s } })).status).toBe(200);
    expect(await error(plan(today))).toEqual([400, `Run file dates from ${shiftDate(today, -3)} (the feed's first) to ${shiftDate(today, -1)} (yesterday): ${today} is outside.`]);
    expect(await dates(plan(shiftDate(today, -1)))).toEqual([shiftDate(today, -1)]);
    expect((await call("POST", `/v1/imports/feeds/${f.id}/run`, { token: sa, body: { dates: [today] } })).status).toBe(400);
  });

  it("the date's details say which transaction dates the loaded file held (each check, information only)", async () => {
    const f = await feedOf(sameDay({ startDate: T }));
    // the file named for T holds the day before's transactions, and one of T
    await ftp.put(fileOf(T), KAI_FILE.replace("20261102 09:15:00", "20261103 00:15:00"));
    expect(await processDate(db, f, T, manual)).toBe("SUCCESS");
    const d = await json<{ checks: { result: string; dates: unknown }[] }>(call("GET", `/v1/imports/feeds/${f.id}/dates/${T}`, { token: sa }));
    expect(d.checks.map((c) => [c.result, c.dates])).toEqual([["imported", [{ column: "date", from: "2026-11-02", to: "2026-11-03" }]]]);
    // a look that found no file mapped nothing: no dates
    expect(await processDate(db, f, "2026-11-04", manual)).toBe("NOT_READY");
    expect((await checks()).at(-1)!.dates).toBeNull();
    // the same file again: skipped before mapping, no dates either
    expect(await processDate(db, f, T, manual)).toBe("SKIPPED");
    expect((await checks()).at(-1)!.dates).toBeNull();
  });
});
