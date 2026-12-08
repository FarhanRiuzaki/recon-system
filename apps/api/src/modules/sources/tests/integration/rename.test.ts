// PATCH …/sources/:sourceId (owner, 8 Dec: tidy names and codes before the recons are made): the guard, the 400s and
// 404s; the name always changes; the code only while no recon reads the source (a draft of the space's recons, or a
// published one's use) and it isn't shared; a taken code is 409 duplicate; one `source.rename` entry with what changed,
// none when nothing did.
import { beforeEach, describe, expect, it } from "bun:test";
import type { SourceDto } from "@starterkit/shared/contracts/sources";
import type { SpaceRole } from "@starterkit/shared/spaces";
import { eq } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { db } from "../../../../kernel/db";
import { activity } from "../../../audit";
import { reconConfigs, reconConfigVersions, reconSourceUses } from "../../../recon";
import { spaceMembers, spaces } from "../../../spaces";
import { users } from "../../../users";
import { sourceShares, sources } from "../../schema";

let A: string, B: string;
let t: Record<"adm" | "mk" | "admB", string>;

const idOf = async (username: string) => (await db.select({ id: users.id }).from(users).where(eq(users.username, username)))[0]!.id;
const err = async (r: Response) => ((await r.json()) as { error: { code: string; message: string } }).error;
const patch = (id: string, body: unknown, token = t.adm, space = A) => call("PATCH", `/v1/spaces/${space}/sources/${id}`, { token, body });
const row = async (id: string) => (await db.select({ code: sources.code, name: sources.name }).from(sources).where(eq(sources.id, id)))[0];
const entries = () => db.select({ action: activity.action, targetId: activity.targetId, before: activity.before, after: activity.after }).from(activity);

async function source(code = "stg-scm01", name = "STG SCM01"): Promise<string> {
  const id = Bun.randomUUIDv7();
  await db.insert(sources).values({ id, spaceId: A, code, name, kind: "db_watermark" });
  return id;
}
/** A recon of A whose draft reads source `id` on side A. */
async function reconReading(id: string, name = "SCM vs core") {
  const config = Bun.randomUUIDv7();
  await db.insert(reconConfigs).values({ id: config, spaceId: A, code: name.toLowerCase().replace(/\W+/g, "-"), name });
  const sides = [{ key: "a", label: "SCM", source_id: id }, { key: "b", label: "Core", source_id: Bun.randomUUIDv7() }];
  await db.insert(reconConfigVersions).values({ id: Bun.randomUUIDv7(), configId: config, spaceId: A, version: 1, status: "draft", spec: { sides }, specHash: "h", matchingHash: "h" });
  return config;
}

beforeEach(async () => {
  await resetData();
  await db.delete(spaces);
  A = Bun.randomUUIDv7(); B = Bun.randomUUIDv7();
  await db.insert(spaces).values([{ id: A, code: "ctop-ecrs", name: "CTOP ECRS" }, { id: B, code: "ctop", name: "CTOP" }]);
  const grant = async (space: string, username: string, role: SpaceRole) => db.insert(spaceMembers).values({ spaceId: space, userId: await idOf(username), role });
  await grant(A, "admin", "source_admin");
  await grant(A, "viewer", "config_maker");
  await grant(B, "twofa", "source_admin");
  t = { adm: await signIn("admin"), mk: await signIn("viewer"), admB: await signIn("twofa") };
  await db.delete(activity);
});

describe("PATCH …/sources/:sourceId: rename a source", () => {
  it("a source admin's alone; a body that names nothing or a bad code is 400; an unknown, non-UUID or other space's source is 404", async () => {
    const id = await source();
    const r = await patch(id, { name: "X" }, t.mk);
    expect([r.status, (await err(r)).code]).toEqual([403, "forbidden"]);
    for (const b of [{}, { code: "Bad code!" }, { name: "" }, { name: "X", other: 1 }]) expect((await patch(id, b)).status).toBe(400);
    for (const x of [Bun.randomUUIDv7(), "nope"]) expect((await patch(x, { name: "X" })).status).toBe(404);
    expect((await patch(id, { name: "X" }, t.admB, B)).status).toBe(404);
    expect(await row(id)).toEqual({ code: "stg-scm01", name: "STG SCM01" });
    expect(await entries()).toEqual([]);
  });

  it("changes the name and the code (trimmed, code in lower case), answers the source, and logs only what changed", async () => {
    const id = await source();
    const r = await patch(id, { name: "  SCM5420H 01 rejected  ", code: " SCM01-Rejected " });
    expect(r.status).toBe(200);
    expect((await r.json()) as SourceDto).toMatchObject({ id, code: "scm01-rejected", name: "SCM5420H 01 rejected" });
    expect(await row(id)).toEqual({ code: "scm01-rejected", name: "SCM5420H 01 rejected" });
    expect(await entries()).toEqual([{ action: "source.rename", targetId: id, before: { code: "stg-scm01", name: "STG SCM01" }, after: { code: "scm01-rejected", name: "SCM5420H 01 rejected" } }]);
    // the name alone: only the name in the entry; the same values again: no entry
    await db.delete(activity);
    expect((await patch(id, { name: "SCM01" })).status).toBe(200);
    expect(await entries()).toEqual([{ action: "source.rename", targetId: id, before: { name: "SCM5420H 01 rejected" }, after: { name: "SCM01" } }]);
    await db.delete(activity);
    expect((await patch(id, { name: "SCM01", code: "scm01-rejected" })).status).toBe(200);
    expect(await entries()).toEqual([]);
  });

  it("a code another source of the space has is 409 duplicate; nothing changes", async () => {
    const id = await source();
    await source("stg-scm02", "STG SCM02");
    const r = await patch(id, { code: "stg-scm02", name: "New" });
    expect([r.status, (await err(r)).code]).toEqual([409, "duplicate"]);
    expect(await row(id)).toEqual({ code: "stg-scm01", name: "STG SCM01" });
  });

  it("a recon reads it (a draft of the space's, or a published one's use): the code stays (409, naming them), the name changes", async () => {
    const id = await source();
    const config = await reconReading(id);
    const r = await patch(id, { code: "scm01", name: "SCM01" });
    expect([r.status, await err(r)]).toEqual([409, { code: "invalid_state", message: "1 recon reads STG SCM01: SCM vs core. The code of a source a recon reads stays; change only the name. Nothing was changed." }]);
    expect(await row(id)).toEqual({ code: "stg-scm01", name: "STG SCM01" });
    expect((await patch(id, { name: "SCM01", code: "stg-scm01" })).status).toBe(200);
    expect(await row(id)).toEqual({ code: "stg-scm01", name: "SCM01" });
    await db.delete(reconConfigVersions).where(eq(reconConfigVersions.configId, config));
    await db.insert(reconSourceUses).values({ spaceId: A, configId: config, sourceSpaceId: A, sourceId: id, field: "amt", configName: "SCM vs core" });
    expect((await patch(id, { code: "scm01" })).status).toBe(409);
    await db.delete(reconSourceUses);
    expect((await patch(id, { code: "scm01" })).status).toBe(200);
    expect(await row(id)).toEqual({ code: "scm01", name: "SCM01" });
  });

  it("a shared source keeps its code (409), its name changes", async () => {
    const id = await source();
    await db.insert(sourceShares).values({ spaceId: A, sourceId: id, toSpaceId: B });
    const r = await patch(id, { code: "scm01" });
    expect([r.status, (await err(r)).message]).toEqual([409, "STG SCM01 is shared with another space, so its code stays. Remove its shares first, or change only the name; nothing was changed."]);
    expect((await patch(id, { name: "SCM01" })).status).toBe(200);
    expect(await row(id)).toEqual({ code: "stg-scm01", name: "SCM01" });
  });
});
