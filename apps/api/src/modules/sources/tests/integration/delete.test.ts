// DELETE …/sources/:sourceId on a source with a history (owner, 7 Dec: a source whose data came in wrong is deleted
// and made again): the guard and 404s, the source with its versions and all its data gone in one transaction with a
// `source.delete` entry and its pull schedule, and the refusals that delete nothing: shared, read by a recon (any
// version of the space's, or a published one), an ingest step of it running.
import { beforeEach, describe, expect, it } from "bun:test";
import type { SourceSpec } from "@starterkit/shared/contracts/sources";
import { SourceSpec as SourceSpecSchema } from "@starterkit/shared/contracts/sources";
import type { SpaceRole } from "@starterkit/shared/spaces";
import { and, eq } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { holdTx } from "../../../../../test/helpers/db";
import { db } from "../../../../kernel/db";
import { QUEUES, scheduleEvery, scheduleKeys } from "../../../../kernel/jobs";
import { sourceLock } from "../../../../kernel/locks";
import { ensureMonthPartitions } from "../../../../kernel/partitions";
import { activity } from "../../../audit";
import { records, scheduleSource, sourcePulls } from "../../../ingest";
import { reconConfigs, reconConfigVersions, reconSourceUses } from "../../../recon";
import { spaceMembers, spaces } from "../../../spaces";
import { users } from "../../../users";
import { sourceShares, sourceVersions, sources } from "../../schema";
import { ksei } from "../spec";

let A: string, B: string;
let t: Record<"adm" | "mk" | "ck" | "op" | "admB", string>;

const idOf = async (username: string) => (await db.select({ id: users.id }).from(users).where(eq(users.username, username)))[0]!.id;
const err = async (r: Response) => ((await r.json()) as { error: { code: string; message: string } }).error;
const del = (id: string, token = t.adm, space = A) => call("DELETE", `/v1/spaces/${space}/sources/${id}`, { token });
const left = async (id: string) => ({
  sources: (await db.select({ id: sources.id }).from(sources).where(eq(sources.id, id))).length,
  versions: (await db.select({ id: sourceVersions.id }).from(sourceVersions).where(eq(sourceVersions.sourceId, id))).length,
  records: (await db.select({ id: records.id }).from(records).where(eq(records.sourceId, id))).length,
  pulls: (await db.select({ id: sourcePulls.id }).from(sourcePulls).where(eq(sourcePulls.sourceId, id))).length,
});

/** A published source of A (version 1, ksei) with two records and a pull, scheduled as an approve schedules it. */
async function withData(code = "ksei-act"): Promise<{ id: string; spec: SourceSpec }> {
  const id = Bun.randomUUIDv7(), v = Bun.randomUUIDv7();
  const spec = SourceSpecSchema.parse(ksei());
  await db.insert(sources).values({ id, spaceId: A, code, name: code.toUpperCase(), kind: "file_inbox" });
  await db.insert(sourceVersions).values({ id: v, spaceId: A, sourceId: id, version: 1, status: "published", spec, specHash: "h", makerId: await idOf("viewer"), submittedAt: new Date(), publishedAt: new Date() });
  await db.transaction((tx) => ensureMonthPartitions(tx, records, new Date("2026-12-01T00:00:00Z"), 1));
  await db.insert(records).values(["R1", "R2"].map((h) => ({ id: Bun.randomUUIDv7(), spaceId: A, sourceId: id, sourceVersionId: v, businessDate: "2026-12-01", bdayIndex: 1, attrs: {}, rowHash: h, originId: v })));
  await db.insert(sourcePulls).values({ id: Bun.randomUUIDv7(), spaceId: A, sourceId: id, startedAt: new Date(), finishedAt: new Date(), status: "new", rows: 2, added: 2 });
  return { id, spec };
}

/** A recon of A whose draft reads source `id` on side A. */
async function reconReading(id: string, name = "KSEI vs core") {
  const config = Bun.randomUUIDv7();
  await db.insert(reconConfigs).values({ id: config, spaceId: A, code: name.toLowerCase().replace(/\W+/g, "-"), name });
  const sides = [{ key: "a", label: "KSEI", source_id: id }, { key: "b", label: "Core", source_id: Bun.randomUUIDv7() }];
  await db.insert(reconConfigVersions).values({ id: Bun.randomUUIDv7(), configId: config, spaceId: A, version: 1, status: "draft", spec: { sides }, specHash: "h", matchingHash: "h" });
  return config;
}

beforeEach(async () => {
  await resetData();
  await db.delete(spaces);
  A = Bun.randomUUIDv7(); B = Bun.randomUUIDv7();
  await db.insert(spaces).values([{ id: A, code: "treasury", name: "TREASURY" }, { id: B, code: "ctop", name: "CTOP" }]);
  const grant = async (space: string, username: string, role: SpaceRole) => db.insert(spaceMembers).values({ spaceId: space, userId: await idOf(username), role });
  await grant(A, "admin", "source_admin");
  await grant(A, "viewer", "config_maker");
  await grant(A, "google", "config_checker");
  await grant(A, "apple", "operator");
  await grant(B, "twofa", "source_admin");
  t = { adm: await signIn("admin"), mk: await signIn("viewer"), ck: await signIn("google"), op: await signIn("apple"), admB: await signIn("twofa") };
  await db.delete(activity);
});

describe("DELETE …/sources/:sourceId on a source with a history", () => {
  it("a source admin's alone; an unknown, non-UUID or other space's source is 404; nothing goes", async () => {
    const { id } = await withData();
    for (const token of [t.mk, t.ck, t.op]) {
      const r = await del(id, token);
      expect([r.status, (await err(r)).code]).toEqual([403, "forbidden"]);
    }
    for (const x of [Bun.randomUUIDv7(), "nope"]) expect((await del(x)).status).toBe(404);
    expect((await del(id, t.admB, B)).status).toBe(404);
    expect(await left(id)).toEqual({ sources: 1, versions: 1, records: 2, pulls: 1 });
  });

  it("deletes the source with its versions, records and pulls, writes source.delete with what went, and drops its pull schedule", async () => {
    const { id, spec } = await withData();
    // a folder source has no cron of its own now (the schedule minute reads it, owner 9 Dec); one left from before goes too
    await scheduleSource({ spaceId: A, sourceId: id }, spec);
    expect(await scheduleKeys(QUEUES.ingestPull)).not.toContain(id);
    await scheduleEvery(QUEUES.ingestPull, id, "* * * * *", { spaceId: A, sourceId: id });
    expect(await scheduleKeys(QUEUES.ingestPull)).toContain(id);
    const r = await del(id);
    expect([r.status, await r.json()]).toEqual([200, { ok: true }]);
    expect(await left(id)).toEqual({ sources: 0, versions: 0, records: 0, pulls: 0 });
    const entries = await db.select({ action: activity.action, targetId: activity.targetId, before: activity.before }).from(activity);
    expect(entries).toEqual([{ action: "source.delete", targetId: id, before: { code: "ksei-act", name: "KSEI-ACT", kind: "file_inbox", publishedVersion: 1, records: 2 } }]);
    expect(await scheduleKeys(QUEUES.ingestPull)).not.toContain(id);
    // its code is free for the source made again
    const again = await call("POST", `/v1/spaces/${A}/sources`, { token: t.adm, body: { code: "ksei-act", name: "KSEI ACT", kind: "file_inbox" } });
    expect(again.status).toBe(201);
  });

  it("a shared source stays: 409 saying so, nothing deleted", async () => {
    const { id } = await withData();
    await db.insert(sourceShares).values({ spaceId: A, sourceId: id, toSpaceId: B });
    const r = await del(id);
    expect([r.status, await err(r)]).toEqual([409, { code: "invalid_state", message: "KSEI-ACT is shared with another space. Remove its shares first; nothing was deleted." }]);
    expect(await left(id)).toEqual({ sources: 1, versions: 1, records: 2, pulls: 1 });
    expect(await db.select().from(activity)).toEqual([]);
  });

  it("a source a recon reads stays: a draft of the space's recons, or a published recon's use, named in the 409", async () => {
    const { id } = await withData();
    const config = await reconReading(id);
    const r = await del(id);
    expect([r.status, await err(r)]).toEqual([409, { code: "invalid_state", message: "1 recon reads KSEI-ACT: KSEI vs core. A source a recon reads stays; nothing was deleted." }]);
    // the draft gone, a published recon's use (its version retired, say) still refuses it
    await db.delete(reconConfigVersions).where(eq(reconConfigVersions.configId, config));
    await db.insert(reconSourceUses).values({ spaceId: A, configId: config, sourceSpaceId: A, sourceId: id, field: "sre", configName: "KSEI vs core" });
    const again = await del(id);
    expect([again.status, (await err(again)).message]).toEqual([409, "1 recon reads KSEI-ACT: KSEI vs core. A source a recon reads stays; nothing was deleted."]);
    expect(await left(id)).toEqual({ sources: 1, versions: 1, records: 2, pulls: 1 });
    // a recon reading another source doesn't hold this one
    await db.delete(reconSourceUses);
    await reconReading(Bun.randomUUIDv7(), "Other recon");
    expect((await del(id)).status).toBe(200);
  });

  it("names three recons and counts the rest", async () => {
    const { id } = await withData();
    for (const n of ["D recon", "A recon", "C recon", "B recon"]) await reconReading(id, n);
    expect((await err(await del(id))).message).toBe("4 recons read KSEI-ACT: A recon, B recon, C recon and 1 more. A source a recon reads stays; nothing was deleted.");
  });

  it("a source taking in data stays (409 at once, not a wait), and goes once the step ended", async () => {
    const { id } = await withData();
    const held = await holdTx((tx) => sourceLock(tx, id));
    try {
      const r = await del(id);
      expect([r.status, (await err(r)).message]).toEqual([409, "KSEI-ACT is taking in data right now. Try again once it has finished; nothing was deleted."]);
      expect(await left(id)).toEqual({ sources: 1, versions: 1, records: 2, pulls: 1 });
    } finally {
      await held.rollback();
    }
    expect((await del(id)).status).toBe(200);
    expect(await db.select({ action: activity.action }).from(activity).where(and(eq(activity.targetId, id)))).toEqual([{ action: "source.delete" }]);
  });
});
