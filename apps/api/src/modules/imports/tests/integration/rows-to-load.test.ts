// A file feed's rows to load (owner, 8 Dec: MERCHTXNR's QR rows have no auth code; SCM5420H_01 prints many codes; BIN
// lists): a mapped row a leave-out rule holds for, or a keep rule doesn't, isn't loaded, in a run and in Preview a date,
// before validation and the dedupe key (two left-out rows of one key don't clash), counted by reason in the check's
// sentence; a date read again marks such a row loaded before as deleted; keep rules, a BIN list and a number range;
// a rule on a column the table doesn't have, a number condition on text or a value that doesn't fit is refused on save.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ImportFeedDto, ImportFileFeedSpec, ImportPreviewDto } from "@starterkit/shared/contracts/imports";
import { billerFileParts } from "@starterkit/shared/import-files";
import { asc, eq } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { ftpServer, type TestServer } from "../../../../../test/helpers/file-servers";
import { resetStaging, STAGING_SCHEMA, stagingSql } from "../../../../../test/helpers/staging";
import { db } from "../../../../kernel/db";
import { retryDefaults } from "../../../../kernel/db-retry";
import { activity } from "../../../audit";
import { type FeedRow, processDate } from "../../engine";
import { importChecks, importFeeds } from "../../schema";

const manual = { trigger: "manual" as const };
const KAI = billerFileParts("kai");
const D = "2026-11-02";
const NAME = "MEGA_KAI_20261102.txt";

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
const err = async (r: Response) => ((await r.json()) as { error: { code: string; message: string } }).error;
const checks = (feedId: string) => db.select().from(importChecks).where(eq(importChecks.feedId, feedId)).orderBy(asc(importChecks.at), asc(importChecks.id));
const spec = (leaveOut?: ImportFileFeedSpec["leaveOut"], keepOnly?: ImportFileFeedSpec["keepOnly"]): ImportFileFeedSpec => ({
  kind: "file", historySource: KAI.historySource, startDate: "2026-11-01", due: KAI.due, location: { ...KAI.location, readySeconds: 0 }, read: KAI.read,
  table: KAI.table, mapping: KAI.mapping, schedule: KAI.schedule, ...(leaveOut ? { leaveOut } : {}), ...(keepOnly ? { keepOnly } : {}),
});
const ISSUER = [{ column: "issuer", when: "empty" as const }];
async function feedOf(s: ImportFileFeedSpec): Promise<FeedRow> {
  const r = await call("POST", "/v1/imports/feeds", { token: sa, body: { name: "KAI biller", spec: s } });
  expect(r.status).toBe(201);
  const f = (await r.json()) as ImportFeedDto;
  expect((await call("PUT", `/v1/imports/feeds/${f.id}/connection`, { token: sa, body: ftpConn() })).status).toBe(200);
  expect((await call("POST", `/v1/imports/feeds/${f.id}/table`, { token: sa })).status).toBe(201);
  return (await db.select().from(importFeeds).where(eq(importFeeds.id, f.id)))[0] as FeedRow;
}
/** The live rows' `key` (ref_id), in order (read as file-values.test.ts reads them). */
const live = async (key = "ref_id") => ((await stagingSql().unsafe(`select ${key} as k from "${STAGING_SCHEMA}".stg_kai_biller where deleted_at is null order by ${key}`)) as { k: string }[]).map((r) => r.k);

// two rows without an issuer (a QR's rows, say) holding one dedupe key with different remarks, and one card row
const lines = (third = "") => [
  "20261102 13:30:10;KAI RTS 4.0;;1213675062778;500000",
  "20261102 13:30:10;KAI QR;;1213675062778;500000",
  `20261102 09:15:00;KAI RTS 4.0;${third || "MEGA"};1213675062780;125000`,
].join("\r\n");

describe("rows to load", () => {
  it("a run leaves out the rows whose column is empty, before validation and the dedupe key, and says how many", async () => {
    await ftp.put(`20261102/${NAME}`, lines());
    const f = await feedOf(spec(ISSUER));
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    expect(await live()).toEqual(["1213675062780"]);
    const [c] = await checks(f.id);
    expect(c).toMatchObject({ result: "imported", rows: 3, inserted: 1 });
    expect(c!.message).toContain("0 duplicate in the batch, 0 already in the table; 2 left out (issuer is empty).");
  });

  it("without the rule the same file fails: issuer is required", async () => {
    await ftp.put(`20261102/${NAME}`, lines());
    const f = await feedOf(spec());
    expect(await processDate(db, f, D, manual)).toBe("FAILED");
    expect(await live()).toEqual([]);
  });

  it("Preview a date counts the rows left out over the file and doesn't list them among the mapped rows", async () => {
    await ftp.put(`20261102/${NAME}`, lines());
    const f = await feedOf(spec(ISSUER));
    const p = (await (await call("POST", `/v1/imports/feeds/${f.id}/file-preview`, { token: sa, body: { date: D } })).json()) as ImportPreviewDto;
    expect(p.total).toBe(3);
    expect(p.leftOut).toEqual([{ reason: "issuer is empty", rows: 2 }]);
    expect(p.mapped.map((m) => m.values?.ref_id)).toEqual(["1213675062780"]);
    // the spec as edited, without the rule: every row mapped, none left out
    const all = (await (await call("POST", `/v1/imports/feeds/${f.id}/file-preview`, { token: sa, body: { date: D, spec: spec() } })).json()) as ImportPreviewDto;
    expect([all.mapped.length, all.leftOut]).toEqual([3, []]);
  });

  it("a date read again marks a row loaded before and now left out as deleted", async () => {
    await ftp.put(`20261102/${NAME}`, "20261102 09:15:00;KAI RTS 4.0;MEGA;1213675062780;125000\r\n20261102 10:00:00;KAI QR;BRI;1213675062781;5000");
    const f = await feedOf(spec(ISSUER));
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    expect(await live()).toEqual(["1213675062780", "1213675062781"]);
    await ftp.put(`20261102/${NAME}`, "20261102 09:15:00;KAI RTS 4.0;MEGA;1213675062780;125000\r\n20261102 10:00:00;KAI QR;;1213675062781;5000");
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    expect(await live()).toEqual(["1213675062780"]);
    const c = (await checks(f.id)).at(-1)!;
    expect([c.inserted, c.updated, c.deleted, c.unchanged]).toEqual([0, 0, 1, 1]);
    expect(c.message).toContain("1 left out (issuer is empty)");
  });

  it("keep rules: only rows where every one holds; a BIN list and a number range; the reason says which didn't", async () => {
    await ftp.put(`20261102/${NAME}`, [
      "20261102 09:15:00;KAI RTS 4.0;MEGA;5123450000000001;125000",
      "20261102 09:16:00;KAI RTS 4.0;MEGA;4784391000000002;2000000",
      "20261102 09:17:00;KAI RTS 4.0;MEGA;4111110000000003;125000",
      "20261102 09:18:00;KAI RTS 4.0;MEGA;5123450000000004;50",
    ].join("\r\n"));
    const f = await feedOf(spec(undefined, [{ column: "ref_id", when: "starts_with", values: ["512345", "47843910"] }, { column: "amount", when: "between", values: ["1000", "5000000"] }]));
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    expect(await live()).toEqual(["4784391000000002", "5123450000000001"]);
    expect((await checks(f.id))[0]!.message).toContain("1 left out (ref_id doesn't start with 512345 or 47843910), 1 left out (amount is not between 1000 and 5000000)");
  });

  it("leave-out rules beside keep ones: a code list", async () => {
    await ftp.put(`20261102/${NAME}`, lines());
    const f = await feedOf(spec([{ column: "remark", when: "in", values: ["kai qr"] }], [{ column: "issuer", when: "not_empty" }]));
    expect(await processDate(db, f, D, manual)).toBe("SUCCESS");
    expect(await live()).toEqual(["1213675062780"]);
    expect((await checks(f.id))[0]!.message).toContain("2 left out (issuer is empty)");
  });

  it("a rule on a column the table doesn't have, a number condition on text, a value that doesn't fit, or no table is refused on save", async () => {
    const post = (s: ImportFileFeedSpec) => call("POST", "/v1/imports/feeds", { token: sa, body: { name: "KAI biller", spec: s } });
    const stray = await post(spec([{ column: "auth_code", when: "empty" }]));
    expect([stray.status, (await err(stray)).message]).toEqual([400, "Rows to load: auth_code isn't a column of the table."]);
    const onText = await post(spec(undefined, [{ column: "issuer", when: "gt", values: ["1"] }]));
    expect([onText.status, (await err(onText)).message]).toEqual([400, "Rows to load: issuer: is greater than compares numbers or dates, and issuer is text."]);
    const notNumber = await post(spec(undefined, [{ column: "amount", when: "gte", values: ["1,000"] }]));
    expect([notNumber.status, (await err(notNumber)).message]).toEqual([400, "Rows to load: amount: 1,000 isn't a number."]);
    const noValue = await post(spec([{ column: "remark", when: "in", values: [] }]));
    expect(noValue.status).toBe(400);
    const { table: _t, mapping: _m, ...bare } = spec(ISSUER);
    const noTable = await post(bare);
    expect([noTable.status, (await err(noTable)).message]).toEqual([400, "Rows to load: define the target table first."]);
  });
});
