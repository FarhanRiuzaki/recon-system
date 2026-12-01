// Import file feeds, stage 3 (spec 2026-12-01 §6): a zip package's shared download is kept IMPORT_FILE_RETENTION_DAYS
// like a feed's own files, and the worker's purge removes both past it (and leaves a date touched in the last day).
import { afterAll, beforeAll, beforeEach, expect, it } from "bun:test";
import { mkdtemp, readdir, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ImportFeedDto, ImportFileFeedSpec } from "@starterkit/shared/contracts/imports";
import { billerFileParts } from "@starterkit/shared/import-files";
import { eq } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { ftpServer, type TestServer } from "../../../../../test/helpers/file-servers";
import { resetStaging } from "../../../../../test/helpers/staging";
import { buildZip } from "../../../../../test/helpers/zip-writer";
import { client, db } from "../../../../kernel/db";
import { retryDefaults } from "../../../../kernel/db-retry";
import { type FeedRow, processDate } from "../../engine";
import { packageLocks } from "../../packages";
import { importFeeds } from "../../schema";
import { purgeImportFiles } from "../../worker";

const D = "2026-11-30";
const KAI = billerFileParts("kai");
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
  await db.delete(importFeeds);
});

/** Every path under `d`, deepest first. */
async function tree(d: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) out.push(...(await tree(p)));
    out.push(p);
  }
  return out;
}

it("the shared copy and the feed's kept copy are purged past the retention; a date touched in the last day is left", async () => {
  const sa = await signIn("superadmin");
  await ftp.put("out/20261130/PKG_30112026.zip", buildZip([{ name: "A_KAI.txt", data: "20261130 10:00:00;KAI RTS 4.0;MEGA;REF1;1000" }]), new Date("2026-12-01T07:00:00Z"));
  const spec: ImportFileFeedSpec = {
    kind: "file", historySource: "PKG_PURGE", startDate: "2026-11-01", due: KAI.due,
    location: { path: "/out/{yyyyMMdd}/PKG_{ddMMyyyy}.zip", readySeconds: 0, package: { kind: "zip", member: "A_*.txt", take: "one", encrypted: false } },
    read: KAI.read, table: { ...KAI.table, name: "stg_pkg_purge" }, mapping: KAI.mapping, schedule: KAI.schedule,
  };
  const f = (await (await call("POST", "/v1/imports/feeds", { token: sa, body: { name: "purge", spec } })).json()) as ImportFeedDto;
  expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: { engine: "ftp", host: "127.0.0.1", port: ftp.port, user: "feed", tls: false, auth: "password", connectTimeoutSeconds: 5, password: "secret", hostKey: null } })).status).toBe(200);
  expect((await call("POST", `/v1/imports/feeds/${f.id}/table`, { token: sa })).status).toBe(201);
  const [row] = await db.select().from(importFeeds).where(eq(importFeeds.id, f.id));
  expect(await processDate(db, row as FeedRow, D, { trigger: "manual" })).toBe("SUCCESS");
  expect(await readdir(path.join(dir, ".packages"))).toEqual([D]);
  // fresh: nothing goes
  expect(await purgeImportFiles(client, Date.now(), true)).toBe(0);
  // 40 days old: the feed's copy and the shared one go, with their folders (the meta file isn't counted)
  const old = new Date(Date.now() - 40 * 86_400_000);
  for (const p of await tree(dir)) await utimes(p, old, old);
  expect(await purgeImportFiles(client, Date.now(), true)).toBe(2);
  expect(await readdir(path.join(dir, ".packages"))).toEqual([]);
  expect(await stat(path.join(dir, f.id)).catch(() => null)).toBeNull();
});
