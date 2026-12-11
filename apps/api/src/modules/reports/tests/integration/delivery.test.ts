// Report delivery (DEC-072 stage 3): a space's FTP / SFTP connections (secret never answered nor logged, SFTP host
// key pinned), a report set Automatic gets a file of a date at its sign-off, sent once ready; a passing failure is
// tried again and then given up, a lasting one fails at once; Send again for a Final file only; the alert counts.
// The servers are the tests' in-process FTP and SFTP servers (real protocol, a temporary folder).
import { beforeEach, afterEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@starterkit/shared/contracts/common";
import type { ReportDestinationDto, ReportDestinationTestDto, ReportDto, ReportFileDto, ReportSendDto, ReportTemplateDto, ReportVersionDto } from "@starterkit/shared/contracts/reports";
import type { SpaceRole } from "@starterkit/shared/spaces";
import { and, eq } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { ftpServer, sftpServer, type TestServer } from "../../../../../test/helpers/file-servers";
import { db } from "../../../../kernel/db";
import { boss, QUEUES } from "../../../../kernel/jobs";
import { ensureMonthPartitions } from "../../../../kernel/partitions";
import { activity } from "../../../audit";
import { reconDays, reconItems } from "../../../engine";
import { records } from "../../../ingest";
import { spaceMembers, spaces, withSpace } from "../../../spaces";
import { users } from "../../../users";
import { sendFile } from "../../delivery";
import { purgeReports, queueAtSignOff, reportDestinations, reportFiles, reportSends, reportsHandlers } from "../../index";
import { breakDetail } from "../designs";
import { D, D1, makeSource, plainSource, put, recon, spec as reconSpec } from "../fixtures";

let A: string, B: string, CFG: string, ad: string, op: string, vw: string, T: ReportTemplateDto, R: ReportDto;
let sftp: TestServer & { hostKey: string }, ftp: TestServer;
const base = (s = A) => `/v1/spaces/${s}/reports`;
const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
const status = async (r: Promise<Response>) => (await r).status;
const errorOf = async (r: Promise<Response>) => ((await (await r).json()) as { error: { message: string } }).error.message;
const scope = () => ({ spaceIds: [A], userId: null });
/** Runs every queued make job (each hands an automatic file to its send), then every send job that is due. */
async function drain() {
  const b = await boss();
  for (let round = 0; round < 5; round++) {
    let did = 0;
    for (const q of [QUEUES.reportsMake, QUEUES.reportsSend]) {
      for (;;) {
        const jobs = await b.fetch(q, { batchSize: 10 });
        if (!jobs.length) break;
        for (const j of jobs) { await reportsHandlers(db)[q]!({ id: j.id, data: j.data }); await b.complete(q, j.id); did++; }
      }
    }
    if (!did) return;
  }
}
const sends = async () => (await withSpace(scope(), (tx) => tx.select().from(reportSends).where(eq(reportSends.spaceId, A)))).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
const files = () => withSpace(scope(), (tx) => tx.select().from(reportFiles).where(eq(reportFiles.spaceId, A)));
const sftpConn = (more: object = {}) => ({ name: "Bank SFTP", engine: "sftp", host: "127.0.0.1", port: sftp.port, user: "feed", tls: false, auth: "password", connectTimeoutSeconds: 5, password: "secret", hostKey: sftp.hostKey, ...more });
const ftpConn = (more: object = {}) => ({ name: "Bank FTP", engine: "ftp", host: "127.0.0.1", port: ftp.port, user: "feed", tls: false, auth: "password", connectTimeoutSeconds: 5, password: "secret", hostKey: null, ...more });
const addConn = (b: object) => json<ReportDestinationDto>(call("POST", `${base()}/destinations`, { token: ad, body: b }));
const sign = (date: string) => db.insert(reconDays).values({ spaceId: A, configId: CFG, businessDate: date, status: "signed", preparedAt: new Date(), signedAt: new Date(), signedBy: Bun.randomUUIDv7() });
/** What the engine's sign-off does for reports, in a transaction of the space. */
const signOffHook = (date: string) => withSpace(scope(), (tx) => queueAtSignOff(tx, A, CFG, date));
const automatic = (d: ReportDestinationDto, folder = "out") => call("PUT", `${base()}/items/${R.id}/delivery`, { token: ad, body: { mode: "automatic", destinationId: d.id, folder } });
const report = async () => json<ReportDto>(call("GET", `${base()}/items/${R.id}`, { token: vw }));

beforeEach(async () => {
  await resetData();
  await (await boss()).deleteAllJobs();
  await db.delete(spaces);
  A = Bun.randomUUIDv7(); B = Bun.randomUUIDv7();
  await db.insert(spaces).values([{ id: A, code: `d${A.slice(-10)}`, name: "Treasury" }, { id: B, code: `e${B.slice(-10)}`, name: "Ops" }]);
  const grant = async (u: string, role: SpaceRole) => { const [x] = await db.select({ id: users.id }).from(users).where(eq(users.username, u)); await db.insert(spaceMembers).values({ spaceId: A, userId: x!.id, role }); };
  await grant("admin", "space_admin"); await grant("admin", "config_maker"); await grant("google", "operator"); await grant("apple", "viewer");
  [ad, op, vw] = [await signIn("admin"), await signIn("google"), await signIn("apple")];
  await db.transaction(async (tx) => { await ensureMonthPartitions(tx, records, new Date(`${D}T00:00:00Z`), 1); await ensureMonthPartitions(tx, reconItems, new Date(`${D}T00:00:00Z`), 1); });
  const [sa, sb] = [await makeSource(A, plainSource()), await makeSource(A, plainSource())];
  CFG = (await recon(A, reconSpec(sa.sourceId, sb.sourceId, []))).configId;
  const recs = await put(sa, [{ ref: "R1", amount: 100n, date: D }, { ref: "R2", amount: 5n, date: D1 }]);
  await db.insert(reconItems).values(recs.map((recordId, i) => ({ id: Bun.randomUUIDv7(), spaceId: A, configId: CFG, recordId, side: "a", status: "break", businessDate: i ? D1 : D })));
  T = await json<ReportTemplateDto>(call("POST", `${base()}/templates`, { token: ad, body: { configId: CFG, name: "Break detail" } }));
  const v0 = (await json<{ items: ReportVersionDto[] }>(call("GET", `${base()}/templates/${T.id}/versions`, { token: ad }))).items[0]!;
  const v = await json<ReportVersionDto>(call("PATCH", `${base()}/templates/${T.id}/versions/${v0.id}`, { token: ad, body: { spec: { ...breakDetail(), output: { ...v0.spec.output, format: "csv", fileName: "breaks_{date}" } } } }));
  await call("POST", `${base()}/templates/${T.id}/versions/${v.id}/submit`, { token: ad });
  R = await json<ReportDto>(call("POST", `${base()}/items`, { token: ad, body: { templateId: T.id, name: "To the bank" } }));
  [sftp, ftp] = [await sftpServer(), await ftpServer()];
  await mkdir(path.join(sftp.root, "out")); await mkdir(path.join(ftp.root, "out"));
});
afterEach(async () => { await sftp.close(); await ftp.close(); });

describe("report connections", () => {
  it("only who may deliver reads and changes them; the secret is needed, never answered nor logged; SFTP needs its confirmed host key", async () => {
    expect(await status(call("GET", `${base()}/destinations`, { token: op }))).toBe(403);
    expect(await status(call("POST", `${base()}/destinations`, { token: op, body: sftpConn() }))).toBe(403);
    expect(await status(call("POST", `${base()}/destinations/test`, { token: vw, body: sftpConn() }))).toBe(403);
    const { password: _, ...noSecret } = sftpConn();
    expect(await errorOf(call("POST", `${base()}/destinations`, { token: ad, body: noSecret }))).toBe("Enter the password.");
    expect(await status(call("POST", `${base()}/destinations`, { token: ad, body: sftpConn({ hostKey: null }) }))).toBe(400);
    expect(await status(call("POST", `${base()}/destinations`, { token: ad, body: ftpConn({ auth: "key", privateKey: "x" }) }))).toBe(400);
    // Test connection shows the key to confirm
    const { name: __, ...typed } = sftpConn({ hostKey: undefined, folder: "out" });
    const t = await json<ReportDestinationTestDto>(call("POST", `${base()}/destinations/test`, { token: ad, body: typed }));
    expect(t).toMatchObject({ ok: true, hostKey: sftp.hostKey, hostKeyChanged: false, message: "Connected to the SFTP server and found the folder. Check the host key below and confirm it." });
    const made = await call("POST", `${base()}/destinations`, { token: ad, body: sftpConn() });
    expect(made.status).toBe(201);
    const d = (await made.json()) as ReportDestinationDto;
    expect(d).toMatchObject({ name: "Bank SFTP", engine: "sftp", host: "127.0.0.1", user: "feed", hostKey: sftp.hostKey, reports: 0 });
    expect(JSON.stringify(d)).not.toContain("secret");
    const [stored] = await withSpace(scope(), (tx) => tx.select().from(reportDestinations));
    expect(stored!.secretEnc.startsWith("v1:")).toBe(true);
    const [entry] = await db.select({ after: activity.after }).from(activity).where(eq(activity.action, "report.destination.create"));
    expect(JSON.stringify(entry!.after)).not.toContain("secret");
    expect(await status(call("POST", `${base()}/destinations`, { token: ad, body: sftpConn() }))).toBe(409);
    expect((await json<Page<ReportDestinationDto>>(call("GET", `${base()}/destinations?q=bank`, { token: ad }))).items.map((x) => x.name)).toEqual(["Bank SFTP"]);
    // another space never reaches it
    expect(await status(call("PATCH", `${base(B)}/destinations/${d.id}`, { token: ad, body: sftpConn() }))).toBe(403);
  });

  it("a change keeps the stored secret only for the same server and user; a wrong folder, password or host key says so in a fixed sentence", async () => {
    const d = await addConn(sftpConn());
    const { password: _, ...noSecret } = sftpConn();
    expect((await json<ReportDestinationDto>(call("PATCH", `${base()}/destinations/${d.id}`, { token: ad, body: { ...noSecret, name: "Bank" } }))).name).toBe("Bank");
    expect(await db.select({ before: activity.before, after: activity.after }).from(activity).where(eq(activity.action, "report.destination.update"))).toEqual([{ before: { name: "Bank SFTP" }, after: { name: "Bank" } }]);
    // nothing changed: no entry
    await call("PATCH", `${base()}/destinations/${d.id}`, { token: ad, body: { ...noSecret, name: "Bank" } });
    expect((await db.select().from(activity).where(eq(activity.action, "report.destination.update"))).length).toBe(1);
    expect(await errorOf(call("PATCH", `${base()}/destinations/${d.id}`, { token: ad, body: { ...noSecret, user: "other" } }))).toBe("Type the password again: the saved one goes only to the server and user it was saved for.");
    const { name: __, ...typed } = noSecret;
    const test = (b: object) => json<ReportDestinationTestDto>(call("POST", `${base()}/destinations/test`, { token: ad, body: b }));
    // the saved secret serves a test of the saved server
    expect((await test({ ...typed, id: d.id })).ok).toBe(true);
    expect(await errorOf(call("POST", `${base()}/destinations/test`, { token: ad, body: { ...typed, id: d.id, host: "localhost" } }))).toContain("Type the password again");
    expect(await test({ ...typed, id: d.id, folder: "nowhere" })).toMatchObject({ ok: false, message: "The folder isn't on the server, or the user may not write there." });
    expect(await test({ ...typed, password: "wrong" })).toMatchObject({ ok: false, message: "The server refused the user, or its password or key." });
    const other = await test({ ...typed, password: "secret", hostKey: `SHA256:${"a".repeat(43)}` });
    expect([other.ok, other.hostKeyChanged, other.hostKey]).toEqual([false, true, sftp.hostKey]);
  });

  it("a connection a report sends to can't be deleted; set to Manual, it can, and its sends keep its name", async () => {
    const d = await addConn(sftpConn());
    expect(await status(call("PUT", `${base()}/items/${R.id}/delivery`, { token: op, body: { mode: "manual", destinationId: null, folder: "" } }))).toBe(403);
    expect(await status(call("PUT", `${base()}/items/${R.id}/delivery`, { token: ad, body: { mode: "automatic", destinationId: null, folder: "" } }))).toBe(400);
    expect(await status(call("PUT", `${base()}/items/${R.id}/delivery`, { token: ad, body: { mode: "automatic", destinationId: Bun.randomUUIDv7(), folder: "" } }))).toBe(404);
    expect(await status(call("PUT", `${base()}/items/${R.id}/delivery`, { token: ad, body: { mode: "automatic", destinationId: d.id, folder: "../etc" } }))).toBe(400);
    expect(await status(automatic(d))).toBe(200);
    expect((await report()).delivery).toEqual({ mode: "automatic", destinationId: d.id, destination: "Bank SFTP", folder: "out" });
    expect(await db.select({ before: activity.before, after: activity.after }).from(activity).where(eq(activity.action, "report.delivery")))
      .toEqual([{ before: { mode: "manual", connection: null, folder: "" }, after: { mode: "automatic", connection: "Bank SFTP", folder: "out" } }]);
    expect(await errorOf(call("DELETE", `${base()}/destinations/${d.id}`, { token: ad }))).toBe("A report sends to this connection. Give that report another connection, or set it to Manual, first.");
    await call("PUT", `${base()}/items/${R.id}/delivery`, { token: ad, body: { mode: "manual", destinationId: null, folder: "" } });
    expect(await status(call("DELETE", `${base()}/destinations/${d.id}`, { token: ad }))).toBe(200);
  });
});

describe("automatic reports", () => {
  it("at sign-off a file of the date is made and sent to the report's folder, once; a Manual report gets none", async () => {
    const manual = await json<ReportDto>(call("POST", `${base()}/items`, { token: ad, body: { templateId: T.id, name: "On request" } }));
    await automatic(await addConn(sftpConn()));
    await sign(D);
    expect([await signOffHook(D), await signOffHook(D)]).toEqual([1, 0]);
    await drain();
    const fs = await files();
    expect(fs.map((f) => [f.reportId, f.auto, f.status, f.final, f.fromDate, f.toDate, f.askedBy])).toEqual([[R.id, true, "ready", true, D, D, null]]);
    const sent = path.join(sftp.root, "out", `breaks_${D}.csv`);
    expect(readFileSync(sent, "utf8")).toContain("R1");
    expect(existsSync(`${sent}.part`)).toBe(false);
    const list = await json<Page<ReportSendDto>>(call("GET", `${base()}/sends?report=${R.id}`, { token: vw }));
    expect(list.items).toMatchObject([{ fileId: fs[0]!.id, fileName: `breaks_${D}.csv`, destination: "Bank SFTP", path: `out/breaks_${D}.csv`, status: "sent", attempts: 1, error: null, by: { kind: "signoff" } }]);
    expect((await json<Page<ReportSendDto>>(call("GET", `${base()}/sends?report=${manual.id}`, { token: vw }))).items).toEqual([]);
    expect((await json<Page<ReportFileDto>>(call("GET", `${base()}/files?report=${R.id}`, { token: vw }))).items[0]!.madeBy).toEqual({ kind: "signoff" });
    // the make job delivered again, and the janitor, send nothing twice
    await reportsHandlers(db)[QUEUES.reportsMake]!({ id: "again", data: { spaceId: A, fileId: fs[0]!.id } });
    await purgeReports(db);
    await drain();
    expect((await sends()).length).toBe(1);
    expect((await report()).sendsFailed).toBe(0);
  }, 30_000);

  it("a lasting failure (the password refused) fails at once and is the report's alert; Send again after the fix clears it", async () => {
    const d = await addConn(ftpConn());
    await automatic(d);
    await withSpace(scope(), (tx) => tx.update(reportDestinations).set({ options: { ...ftpConn(), name: undefined, password: undefined, user: "nobody" } }).where(eq(reportDestinations.id, d.id)));
    await sign(D);
    await signOffHook(D);
    await drain();
    const [s] = await sends();
    expect([s!.status, s!.attempts, s!.error, s!.nextTryAt]).toEqual(["failed", 1, "The server refused the user, or its password or key.", null]);
    expect((await report()).sendsFailed).toBe(1);
    expect(await json(call("GET", `${base()}/delivery/summary`, { token: vw }))).toEqual({ failed: 1, reports: 1 });
    expect((await json<Page<ReportDto>>(call("GET", `${base()}/items?delivery=failed`, { token: vw }))).items.map((r) => r.name)).toEqual(["To the bank"]);
    // fixed, then sent again by a person: the same stored file, a new send, logged
    await call("PATCH", `${base()}/destinations/${d.id}`, { token: ad, body: ftpConn() });
    expect(await status(call("POST", `${base()}/files/${s!.fileId}/send`, { token: op, body: {} }))).toBe(403);
    const again = await call("POST", `${base()}/files/${s!.fileId}/send`, { token: ad, body: {} });
    expect(again.status).toBe(202);
    await drain();
    expect((await sends()).map((x) => [x.status, !!x.askedBy])).toEqual([["failed", false], ["sent", true]]);
    expect(readFileSync(path.join(ftp.root, "out", `breaks_${D}.csv`), "utf8")).toContain("R1");
    expect((await report()).sendsFailed).toBe(0);
    expect(await json(call("GET", `${base()}/delivery/summary`, { token: vw }))).toEqual({ failed: 0, reports: 0 });
    expect((await json<Page<ReportDto>>(call("GET", `${base()}/items?delivery=failed`, { token: vw }))).items).toEqual([]);
    const [entry] = await db.select({ after: activity.after }).from(activity).where(eq(activity.action, "report.send"));
    expect(entry!.after).toMatchObject({ fileId: s!.fileId, connection: "Bank FTP", path: `out/breaks_${D}.csv` });
  }, 30_000);

  it("a passing failure (nothing answers) is tried again after 1, 5 and 15 minutes, then given up with how often it tried", async () => {
    const d = await addConn(ftpConn());
    await automatic(d);
    await sign(D);
    await signOffHook(D);
    await ftp.close();
    await drain();
    const [s] = await sends();
    expect([s!.status, s!.attempts, s!.error]).toEqual(["queued", 1, "The server refused the connection or dropped it."]);
    expect(Math.round((s!.nextTryAt!.getTime() - Date.now()) / 60_000)).toBe(1);
    // waiting is no alert yet
    expect((await report()).sendsFailed).toBe(0);
    // delivered before its time, the try waits
    await sendFile(db, A, s!.id);
    expect((await sends())[0]!.attempts).toBe(1);
    // the last try: three were made, the fourth gives up
    await withSpace(scope(), (tx) => tx.update(reportSends).set({ attempts: 3, nextTryAt: new Date() }).where(eq(reportSends.id, s!.id)));
    await sendFile(db, A, s!.id);
    const [end] = await sends();
    expect([end!.status, end!.attempts, end!.error]).toEqual(["failed", 4, "The server refused the connection or dropped it. Tried 4 times."]);
    expect((await report()).sendsFailed).toBe(1);
    ftp = await ftpServer();
  }, 60_000);

  it("Send again: only a Final file that is ready; the file already there is replaced, also on a server that won't rename over it", async () => {
    await ftp.close();
    ftp = await ftpServer("feed", "secret", { renameOver: false });
    await mkdir(path.join(ftp.root, "out"));
    const d = await addConn(ftpConn());
    const ask = async (from: string, to: string) => { const f = await json<ReportFileDto>(call("POST", `${base()}/files`, { token: ad, body: { reportId: R.id, from, to } })); await drain(); return f; };
    await sign(D);
    const open = await ask(D, D1);
    expect(await errorOf(call("POST", `${base()}/files/${open.id}/send`, { token: ad, body: { destinationId: d.id } }))).toBe("Only a Final file is sent: every date in it must be signed off.");
    const f = await ask(D, D);
    // a Manual report has no connection of its own: one must be named
    expect(await errorOf(call("POST", `${base()}/files/${f.id}/send`, { token: ad, body: {} }))).toBe("Pick the connection to send it to.");
    expect(await status(call("POST", `${base()}/files/${f.id}/send`, { token: ad, body: { destinationId: Bun.randomUUIDv7() } }))).toBe(404);
    await ftp.put(`out/breaks_${D}.csv`, "old");
    for (const _ of [1, 2]) { await call("POST", `${base()}/files/${f.id}/send`, { token: ad, body: { destinationId: d.id, folder: "out" } }); await drain(); }
    expect((await sends()).map((s) => s.status)).toEqual(["sent", "sent"]);
    expect(readFileSync(path.join(ftp.root, "out", `breaks_${D}.csv`), "utf8")).toContain("R1");
    await withSpace(scope(), (tx) => tx.update(reportFiles).set({ status: "removed" }).where(and(eq(reportFiles.spaceId, A), eq(reportFiles.id, f.id))));
    expect(await errorOf(call("POST", `${base()}/files/${f.id}/send`, { token: ad, body: { destinationId: d.id } }))).toBe("This file was removed after its retention, so it can't be sent.");
  }, 30_000);

  it("the janitor queues again a send a dead worker left behind", async () => {
    await automatic(await addConn(sftpConn()));
    await sign(D);
    await signOffHook(D);
    const b = await boss();
    for (const j of await b.fetch(QUEUES.reportsMake, { batchSize: 10 })) { await reportsHandlers(db)[QUEUES.reportsMake]!({ id: j.id, data: j.data }); await b.complete(QUEUES.reportsMake, j.id); }
    const [s] = await sends();
    await b.deleteAllJobs();
    await withSpace(scope(), (tx) => tx.update(reportSends).set({ status: "sending", attempts: 1, updatedAt: new Date(Date.now() - 50 * 60_000) }).where(eq(reportSends.id, s!.id)));
    await purgeReports(db);
    await drain();
    expect((await sends()).map((x) => [x.status, x.attempts])).toEqual([["sent", 2]]);
  }, 30_000);
});
