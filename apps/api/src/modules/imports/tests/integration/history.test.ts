// import_file_history writes with import-host's semantics (history.py), on the test staging database, with rows
// arranged as import-host leaves them: the checks it recorded on 2026-11-18 (MISSING, RERUN on IMPORTED and FAILED, a
// SUPERSEDED set by mistake, identical and changed content, live and stale PROCESSING).
import { beforeEach, describe, expect, it } from "bun:test";
import { historyRow, resetStaging, STAGING_SCHEMA, stagingSql } from "../../../../../test/helpers/staging";
import {
  batchRows, claim, decide, IN_PROGRESS, markFailed, markImported, NEW, pendingDates, releaseFailed, releaseLock, REVISION, setRerun, SKIP_FAILED, SKIP_IMPORTED,
} from "../../staging/history";
import { staging } from "../../staging/pool";

const SRC = "KAI_TLHIST";
const FILE = "HISTORY_TLHIST:2026-11-03";
const H = (c: string) => c.repeat(64);
const setHash = (id: string, hash: string) => stagingSql().unsafe(`update "${STAGING_SCHEMA}".import_file_history set file_hash = $1 where id = $2`, [hash, id]);
const age = (id: string, minutes: number) => stagingSql().unsafe(`update "${STAGING_SCHEMA}".import_file_history set updated_at = now() - make_interval(mins => ${minutes}) where id = $1`, [id]);
const statuses = async () => (await batchRows(staging(), SRC, FILE)).map((r) => r.status);

beforeEach(resetStaging);

describe("decide", () => {
  it("nothing yet: NEW; identical content imported or failed: skip; changed content after an import: REVISION replacing it", async () => {
    expect((await decide(staging(), SRC, FILE, H("a"), true)).action).toBe(NEW);
    const imp = await historyRow({ source: SRC, date: "2026-11-03", status: "IMPORTED" });
    await setHash(imp, H("a"));
    expect(await decide(staging(), SRC, FILE, H("a"), true)).toMatchObject({ action: SKIP_IMPORTED, historyId: imp });
    expect(await decide(staging(), SRC, FILE, H("b"), true)).toMatchObject({ action: REVISION, replaceIds: [imp] });
    await resetStaging();
    const failed = await historyRow({ source: SRC, date: "2026-11-03", status: "FAILED" });
    await setHash(failed, H("a"));
    expect(await decide(staging(), SRC, FILE, H("a"), true)).toMatchObject({ action: SKIP_FAILED, historyId: failed });
    expect((await decide(staging(), SRC, FILE, H("b"), true)).action).toBe(NEW); // failed only: new content is NEW
  });

  it("RERUN forces a REVISION whatever the hash; replaceIds include a SUPERSEDED version set by mistake", async () => {
    const old = await historyRow({ source: SRC, date: "2026-11-03", status: "SUPERSEDED", createdAt: "2026-11-03T23:00:00Z" });
    const rerun = await historyRow({ source: SRC, date: "2026-11-03", status: "RERUN", createdAt: "2026-11-04T00:00:00Z" });
    await setHash(rerun, H("a"));
    expect(await decide(staging(), SRC, FILE, H("a"), true)).toEqual({ action: REVISION, historyId: null, replaceIds: [rerun, old], reclaimedIds: [], rerunIds: [rerun] });
  });

  it("a live PROCESSING row holds the batch; a stale one (over 60 min) is reclaimed only when asked", async () => {
    const p = await historyRow({ source: SRC, date: "2026-11-03", status: "PROCESSING" });
    expect(await decide(staging(), SRC, FILE, H("a"), true)).toMatchObject({ action: IN_PROGRESS, historyId: p });
    await age(p, 61);
    expect(await decide(staging(), SRC, FILE, H("a"), false)).toMatchObject({ action: NEW, reclaimedIds: [p] });
    expect(await statuses()).toEqual(["PROCESSING"]); // a dry run reclaims nothing
    expect(await decide(staging(), SRC, FILE, H("a"), true)).toMatchObject({ action: NEW, reclaimedIds: [p] });
    const [row] = await batchRows(staging(), SRC, FILE);
    expect([row!.status, row!.errorMessage]).toEqual(["SUPERSEDED", "stale PROCESSING reclaimed"]);
  });
});

describe("claim, markImported, markFailed", () => {
  it("one PROCESSING row per batch: a second claim gets null (the cross-engine lock)", async () => {
    const b = { source: SRC, fileName: FILE, fileDate: "2026-11-03", fileSize: 2, fileHash: H("a"), previousId: null };
    const [x, y] = await Promise.all([claim(staging(), b), claim(staging(), b)]);
    expect([x, y].filter(Boolean)).toHaveLength(1);
    await historyRow({ source: "GARUDA_TLHIST", date: "2026-11-03", status: "PROCESSING" }); // another source's lock is its own
    expect(await claim(staging(), { ...b, source: "GARUDA_TLHIST" })).toBeNull();
  });

  it("markImported retires every older IMPORTED, FAILED and RERUN version and records the counts", async () => {
    await historyRow({ source: SRC, date: "2026-11-03", status: "FAILED", createdAt: "2026-11-03T22:00:00Z" });
    await historyRow({ source: SRC, date: "2026-11-03", status: "RERUN", createdAt: "2026-11-03T23:00:00Z" });
    const id = (await claim(staging(), { source: SRC, fileName: FILE, fileDate: "2026-11-03", fileSize: 3, fileHash: H("b"), previousId: null }))!;
    await markImported(staging(), id, SRC, FILE, { totalRows: 3, insertedRows: 2, duplicateInFile: 1, alreadyInDb: 0, replacedRows: 1 });
    expect(await statuses()).toEqual(["SUPERSEDED", "SUPERSEDED", "IMPORTED"]);
    const last = (await batchRows(staging(), SRC, FILE)).at(-1)!;
    expect([last.totalRows, last.insertedRows, last.duplicateInFile, last.replacedRows, last.finishedAt !== null]).toEqual([3, 2, 1, 1, true]);
  });

  it("markFailed keeps 4,000 characters of the message", async () => {
    const id = (await claim(staging(), { source: SRC, fileName: FILE, fileDate: "2026-11-03", fileSize: 1, fileHash: H("a"), previousId: null }))!;
    await markFailed(staging(), id, "x".repeat(5000));
    const [r] = await batchRows(staging(), SRC, FILE);
    expect([r!.status, r!.errorMessage!.length]).toEqual(["FAILED", 4000]);
  });
});

describe("retry, rerun, release", () => {
  it("retry releases FAILED rows; rerun marks IMPORTED and FAILED rows; release frees only a stale PROCESSING row", async () => {
    const f = await historyRow({ source: SRC, date: "2026-11-03", status: "FAILED", error: "boom" });
    expect(await releaseFailed(staging(), SRC, FILE)).toEqual([f]);
    const [r] = await batchRows(staging(), SRC, FILE);
    expect([r!.status, r!.errorMessage?.startsWith("boom | released by retry at ")]).toEqual(["SUPERSEDED", true]);
    const imp = await historyRow({ source: SRC, date: "2026-11-03", status: "IMPORTED" });
    expect(await setRerun(staging(), SRC, FILE)).toEqual([imp]);
    expect(await statuses()).toEqual(["SUPERSEDED", "RERUN"]);
    const p = await historyRow({ source: SRC, date: "2026-11-03", status: "PROCESSING" });
    expect(await releaseLock(staging(), SRC, FILE, "Super Admin")).toEqual([]);
    await age(p, 61);
    expect(await releaseLock(staging(), SRC, FILE, "Super Admin")).toEqual([p]);
    expect((await batchRows(staging(), SRC, FILE)).at(-1)!.errorMessage).toBe("released by Super Admin");
  });
});

describe("pendingDates", () => {
  it("MISSING, RERUN and PROCESSING dates are pending; IMPORTED ones aren't read again; FAILED ones wait for a person", async () => {
    await historyRow({ source: SRC, date: "2026-11-01", status: "IMPORTED" });
    await historyRow({ source: SRC, date: "2026-11-02", status: "RERUN" });
    await historyRow({ source: SRC, date: "2026-11-03", status: "FAILED" });
    await historyRow({ source: SRC, date: "2026-11-04", status: "PROCESSING" });
    await historyRow({ source: SRC, date: "2026-11-05", status: "IMPORTED" });
    await historyRow({ source: SRC, date: "2026-11-05", status: "FAILED" }); // a later version failed; the import stays
    await historyRow({ source: SRC, date: "2026-11-06", status: "SUPERSEDED" }); // released: processed again
    await historyRow({ source: "GARUDA_TLHIST", date: "2026-11-07", status: "IMPORTED" });
    expect(await pendingDates(staging(), SRC, "2026-11-01", "2026-11-07")).toEqual({
      pending: [{ date: "2026-11-02", reason: "RERUN" }, { date: "2026-11-04", reason: "PROCESSING" }, { date: "2026-11-06", reason: "MISSING" }, { date: "2026-11-07", reason: "MISSING" }],
      failed: ["2026-11-03", "2026-11-05"],
    });
  });
});
