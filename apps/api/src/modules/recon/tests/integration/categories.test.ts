// Recon categories (DEC-067): the global catalog (/v1/recon-categories: any session reads, recon_category.manage
// changes; order, uniqueness, delete only when unused anywhere, activity entries), the recon counts each viewer sees
// (their own spaces only), a recon's category (create requires one; PUT and bulk Set category, outside the versioned
// spec), the recons and sources lists' category filter and facets, and reconsOfSources for Import Monitoring.
import { beforeEach, describe, expect, it } from "bun:test";
import type { BulkResult, FacetsDto, Page } from "@starterkit/shared/contracts/common";
import type { ReconDto, ReconRowDto } from "@starterkit/shared/contracts/recon";
import type { ReconCategoryDto } from "@starterkit/shared/contracts/recon-categories";
import type { SourceRowDto } from "@starterkit/shared/contracts/sources";
import type { SpaceRole } from "@starterkit/shared/spaces";
import { asc, eq, sql } from "drizzle-orm";
import { BULK_ALL_MAX } from "@starterkit/shared/contracts/users";
import { RECON_CATEGORIES_MAX } from "@starterkit/shared/recon";
import { call, platformAdmin, resetData, signIn } from "../../../../../test/helpers/app";
import { asAppRole, ownedByNonBypassingRole, withBlindCategoryCount } from "../../../../../test/helpers/app-role";
import { holdTx, lockWaiters } from "../../../../../test/helpers/db";
import { xactLock } from "../../../../kernel/locks";
import { db, type Tx } from "../../../../kernel/db";
import { activity } from "../../../audit";
import { SourceSpec } from "@starterkit/shared/contracts/sources";
import { specHash } from "../../../../kernel/versions";
import { sources, sourceVersions } from "../../../sources";
import { gate, sourceSpec } from "../spec";
import { spaceMembers, spaces, withSpace } from "../../../spaces";
import { users } from "../../../users";
import { reconsOfSources } from "../../categories";
import { reconCategories, reconConfigs, reconSourceUses } from "../../schema";

const code = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;
const failure = async (r: Response) => [r.status, ((await r.json()) as { error: { code: string; message: string } }).error] as const;
const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
const acts = () => db.select({ action: activity.action, targetType: activity.targetType, targetId: activity.targetId, targetLabel: activity.targetLabel, before: activity.before, after: activity.after })
  .from(activity).orderBy(asc(activity.at), asc(activity.id));
const idOf = async (username: string) => (await db.select({ id: users.id }).from(users).where(eq(users.username, username)))[0]!.id;

/** Spaces A (treasury) and B (ctop). */
let A: string, B: string;
/**
 * mk = config_maker in A, op = operator in A, bk = config_maker in B only, sup = Superadmin (every space), adm = a
 * platform admin (global Admin: recon_category.manage, no space role).
 */
let t: Record<"mk" | "op" | "bk" | "sup" | "adm", string>;

beforeEach(async () => {
  await resetData();
  await db.delete(spaces); // the demo seed's spaces, memberships and recons go with them
  A = Bun.randomUUIDv7();
  B = Bun.randomUUIDv7();
  await db.insert(spaces).values([{ id: A, code: "treasury", name: "Treasury" }, { id: B, code: "ctop", name: "CTOP" }]);
  const grant = async (spaceId: string, username: string, role: SpaceRole) => db.insert(spaceMembers).values({ spaceId, userId: await idOf(username), role });
  await grant(A, "viewer", "config_maker");
  await grant(A, "apple", "operator");
  await grant(B, "google", "config_maker");
  await db.delete(activity);
  t = { mk: await signIn("viewer"), op: await signIn("apple"), bk: await signIn("google"), sup: await signIn("superadmin"), adm: await platformAdmin() };
});

const CATS = "/v1/recon-categories";
const create = (body: unknown, token = t.sup) => call("POST", CATS, { token, body });
const patch = (id: string, body: unknown, token = t.sup) => call("PATCH", `${CATS}/${id}`, { token, body });
const del = (id: string, token = t.sup) => call("DELETE", `${CATS}/${id}`, { token });
const reorder = (ids: string[], token = t.sup) => call("PUT", `${CATS}/order`, { token, body: { ids } });
const list = (token: string, qs = "") => json<Page<ReconCategoryDto>>(call("GET", `${CATS}?${qs}`, { token }));
const make = async (name: string, description?: string) => json<ReconCategoryDto>(create({ name, ...(description === undefined ? {} : { description }) }));
const order = async (qs = "") => (await list(t.sup, qs)).items.map((c) => [c.name, c.position]);
/** A recon of `spaceId` straight in the table (its routes are tested in recon.test.ts). */
const recon = async (spaceId: string, c: string, categoryId: string | null = null) => {
  const id = Bun.randomUUIDv7();
  await db.insert(reconConfigs).values({ id, spaceId, code: c, name: c.toUpperCase(), categoryId });
  return id;
};
const recons = (s: string) => `/v1/spaces/${s}/recons`;

describe("the catalog: guard and check order", () => {
  it("any session reads it; a change needs recon_category.manage (Superadmin, the demo Admin), else 403; no session is 401", async () => {
    expect((await call("GET", CATS)).status).toBe(401);
    for (const token of [t.op, t.mk, t.adm]) expect((await call("GET", CATS, { token })).status).toBe(200);
    const c = await make("Biller");
    for (const [method, path, body] of [["POST", CATS, { name: "X" }], ["PUT", `${CATS}/order`, { ids: [c.id] }], ["PATCH", `${CATS}/${c.id}`, { name: "Y" }], ["DELETE", `${CATS}/${c.id}`, undefined]] as const) {
      expect([method, (await call(method, path, { token: t.mk, body })).status]).toEqual([method, 403]);
      expect([method, (await call(method, path, { body })).status]).toEqual([method, 401]);
    }
    expect((await create({ name: "Securities" }, t.adm)).status).toBe(201);
    expect(await db.select({ name: reconCategories.name }).from(reconCategories).orderBy(asc(reconCategories.position))).toEqual([{ name: "Biller" }, { name: "Securities" }]);
  });

  it("checks in order: query 400 before the guard; body 400 after it and before the 404; a non-UUID id is 404", async () => {
    for (const qs of ["pageSize=7", "sort=code", "page=1001"]) expect([qs, (await call("GET", `${CATS}?${qs}`)).status]).toEqual([qs, 400]);
    expect(await code(await call("POST", CATS, { token: t.mk, body: "{oops" }))).toBe("forbidden");
    expect((await create({ name: "" })).status).toBe(400);
    expect((await create({ name: "x".repeat(61) })).status).toBe(400);
    expect((await create({ name: "Ok", description: "x".repeat(301) })).status).toBe(400);
    expect((await create({ name: "Ok", extra: 1 })).status).toBe(400);
    const missing = Bun.randomUUIDv7();
    expect((await patch(missing, { name: "" })).status).toBe(400);
    expect((await patch(missing, { position: 1 })).status).toBe(400); // the order changes only through PUT …/order
    expect((await reorder([])).status).toBe(400);
    expect((await reorder(["not-a-uuid"])).status).toBe(400);
    expect((await call("PUT", `${CATS}/order`, { token: t.sup, body: { ids: [missing], extra: 1 } })).status).toBe(400);
    expect((await patch(missing, { name: "Z" })).status).toBe(404);
    expect((await del(missing)).status).toBe(404);
    expect((await del("not-a-uuid")).status).toBe(404);
    expect(await acts()).toEqual([]);
  });
});

describe("the catalog: create, rename, reorder, delete", () => {
  it("a new category goes last; names are unique ignoring case (create and rename); one entry per change, none for nothing", async () => {
    const a = await make("Biller", "  Utilities and airlines  ");
    expect(a).toMatchObject({ name: "Biller", description: "Utilities and airlines", position: 1, reconCount: 0, inUse: false });
    const b = await make("Payments");
    expect(b).toMatchObject({ position: 2, description: null });
    expect(await failure(await create({ name: "BILLER" }))).toEqual([409, { code: "duplicate", message: "Another recon category already has this name. Use a different one." }]);
    expect(await code(await patch(b.id, { name: "biller" }))).toBe("duplicate");
    expect(await json<ReconCategoryDto>(patch(b.id, { name: "Payments", description: "" }))).toMatchObject({ name: "Payments", description: null });
    const renamed = await json<ReconCategoryDto>(patch(b.id, { name: "Payment rails", description: "BI-FAST, RTGS" }));
    expect(renamed).toMatchObject({ name: "Payment rails", description: "BI-FAST, RTGS", position: 2 });
    expect(await acts()).toEqual([
      { action: "recon_category.create", targetType: "recon_category", targetId: a.id, targetLabel: "Biller", before: null, after: { name: "Biller", description: "Utilities and airlines", position: 1 } },
      { action: "recon_category.create", targetType: "recon_category", targetId: b.id, targetLabel: "Payments", before: null, after: { name: "Payments", description: null, position: 2 } },
      { action: "recon_category.update", targetType: "recon_category", targetId: b.id, targetLabel: "Payment rails", before: { name: "Payments", description: null }, after: { name: "Payment rails", description: "BI-FAST, RTGS" } },
    ]);
  });

  it("PUT …/order sets the whole order in one change with one entry; the same order writes none; delete closes the gap", async () => {
    const [a, b, c, d] = [await make("A"), await make("B"), await make("C"), await make("D")];
    await db.delete(activity);
    expect((await reorder([d.id, a.id, b.id, c.id])).status).toBe(200);
    expect(await order()).toEqual([["D", 1], ["A", 2], ["B", 3], ["C", 4]]);
    expect((await reorder([a.id, c.id, b.id, d.id])).status).toBe(200);
    expect(await order()).toEqual([["A", 1], ["C", 2], ["B", 3], ["D", 4]]);
    expect(await acts()).toEqual([
      { action: "recon_category.reorder", targetType: "recon_category", targetId: "order", targetLabel: "Order of recon categories", before: { order: ["A", "B", "C", "D"] }, after: { order: ["D", "A", "B", "C"] } },
      { action: "recon_category.reorder", targetType: "recon_category", targetId: "order", targetLabel: "Order of recon categories", before: { order: ["D", "A", "B", "C"] }, after: { order: ["A", "C", "B", "D"] } },
    ]);
    await db.delete(activity);
    expect((await reorder([a.id, c.id, b.id, d.id])).status).toBe(200); // already so: nothing changes
    expect(await acts()).toEqual([]);
    expect((await del(a.id)).status).toBe(200);
    expect(await order()).toEqual([["C", 1], ["B", 2], ["D", 3]]);
    expect(await order("sort=-name")).toEqual([["D", 3], ["C", 1], ["B", 2]]);
    expect((await list(t.sup, "q=c")).items.map((x) => x.name)).toEqual(["C"]);
    expect(await acts()).toEqual([{ action: "recon_category.delete", targetType: "recon_category", targetId: a.id, targetLabel: "A", before: { name: "A", description: null, position: 1 }, after: null }]);
  });

  it("PUT …/order with ids that aren't exactly the catalog's (one missing, one extra, unknown, repeated) is 409 and changes nothing", async () => {
    const [a, b, c] = [await make("A"), await make("B"), await make("C")];
    await db.delete(activity);
    for (const ids of [[c.id, b.id], [c.id, b.id, a.id, Bun.randomUUIDv7()], [c.id, b.id, Bun.randomUUIDv7()], [c.id, b.id, b.id]]) {
      expect(await failure(await reorder(ids))).toEqual([409, { code: "invalid_state", message: "The recon categories changed while you were ordering them. Reopen Reorder recon categories and try again." }]);
    }
    expect(await order()).toEqual([["A", 1], ["B", 2], ["C", 3]]);
    expect(await acts()).toEqual([]);
  });

  it(`the catalog holds at most ${RECON_CATEGORIES_MAX}: one more is 400 and makes nothing`, async () => {
    await db.insert(reconCategories).values(Array.from({ length: RECON_CATEGORIES_MAX }, (_, i) => ({ id: Bun.randomUUIDv7(), name: `C${i}`, position: i + 1 })));
    expect(await failure(await create({ name: "One more" }))).toEqual([400, { code: "bad_request", message: `There can be at most ${RECON_CATEGORIES_MAX} recon categories. Delete one that no recon uses, then create this one.` }]);
    expect(await db.select().from(reconCategories)).toHaveLength(RECON_CATEGORIES_MAX);
    expect(await acts()).toEqual([]);
  });

  it("a category in use in any space can't be deleted: 409 with how many recons use it, also for a manager who can't see them", async () => {
    const c = await make("Biller");
    await recon(A, "kai", c.id);
    await recon(B, "garuda", c.id);
    const r = await del(c.id, t.adm);
    expect(await failure(r)).toEqual([409, { code: "invalid_state", message: "2 recons use this category. Set another category on them first, then delete it." }]);
    await db.delete(reconConfigs).where(eq(reconConfigs.spaceId, B));
    expect((await failure(await del(c.id)))[1].message).toBe("1 recon uses this category. Set another category on it first, then delete it.");
    expect(await db.select().from(reconCategories)).toHaveLength(1);
    expect(await acts()).toEqual([expect.objectContaining({ action: "recon_category.create" })]);
  });

  it("should the count miss a recon, the foreign key refuses the delete: 409 that some recons are out of sight, nothing changes", async () => {
    const c = await make("Biller"), other = await make("Securities");
    await recon(B, "garuda", c.id);
    await db.delete(activity);
    const r = await withBlindCategoryCount(async () => {
      expect((await list(t.sup)).items.map((x) => x.inUse)).toEqual([false, false]); // the count sees nothing now
      return failure(await del(c.id, t.adm));
    });
    expect(r).toEqual([409, { code: "invalid_state", message: "This recon category is used by recons, some in spaces you can't open. Set another category on them first, then delete it." }]);
    expect(await order()).toEqual([["Biller", 1], ["Securities", 2]]);
    expect(await acts()).toEqual([]);
    expect((await list(t.sup)).items.map((x) => x.inUse)).toEqual([true, false]); // the function is back
    void other;
  });
});

describe("the catalog under concurrency", () => {
  it("a delete waiting on a recon taking the category (its foreign key's key-share lock) counts it once that commits: 409, the recon keeps it", async () => {
    const c = await make("Biller");
    const r = await recon(A, "kai");
    const assign = await holdTx((tx) => tx.update(reconConfigs).set({ categoryId: c.id }).where(eq(reconConfigs.id, r)));
    const deleting = del(c.id);
    expect(await lockWaiters(1, "%recon_categories%for update%")).toBe(true);
    await assign.commit();
    expect((await failure(await deleting))[0]).toBe(409);
    expect((await db.select({ c: reconConfigs.categoryId }).from(reconConfigs).where(eq(reconConfigs.id, r)))[0]!.c).toBe(c.id);
    expect(await db.select().from(reconCategories)).toHaveLength(1);
  });

  it("a recon taking a category that is being deleted waits, then finds it gone: 400, no recon without its category row", async () => {
    const c = await make("Biller");
    const r = await recon(A, "kai");
    const deleting = await holdTx(async (tx) => {
      await xactLock(tx, "reconCategories");
      await tx.delete(reconCategories).where(eq(reconCategories.id, c.id));
    });
    const put = call("PUT", `${recons(A)}/${r}/category`, { token: t.mk, body: { categoryId: c.id } });
    const bulk = call("POST", `${recons(A)}/category`, { token: t.mk, body: { ids: [r], categoryId: c.id } });
    expect(await lockWaiters(2, "%recon_categories%key share%")).toBe(true);
    await deleting.commit();
    expect((await failure(await put))).toEqual([400, { code: "bad_request", message: "This recon category doesn't exist or was deleted. Pick one from the list." }]);
    expect((await bulk).status).toBe(400);
    expect((await db.select({ c: reconConfigs.categoryId }).from(reconConfigs).where(eq(reconConfigs.id, r)))[0]!.c).toBeNull();
    expect(await acts()).toEqual([expect.objectContaining({ action: "recon_category.create" })]);
  });

  it("creates waiting on the catalog's lock each take the next position: 1..n, no two alike", async () => {
    const held = await holdTx((tx) => xactLock(tx, "reconCategories"));
    const made = ["A", "B", "C", "D"].map((name) => create({ name }));
    expect(await lockWaiters(4, "%pg_advisory_xact_lock%")).toBe(true);
    await held.commit();
    expect((await Promise.all(made)).map((r) => r.status)).toEqual([201, 201, 201, 201]);
    expect((await db.select({ p: reconCategories.position }).from(reconCategories)).map((r) => r.p).sort()).toEqual([1, 2, 3, 4]);
  });

  it("a reorder waiting on a create (or delete) under the lock is 409 once that commits: the order it sends is no longer the catalog", async () => {
    const [a, b] = [await make("A"), await make("B")];
    const creating = await holdTx(async (tx) => {
      await xactLock(tx, "reconCategories");
      await tx.insert(reconCategories).values({ id: Bun.randomUUIDv7(), name: "C", position: 3 });
    });
    const reordering = reorder([b.id, a.id]);
    expect(await lockWaiters(1, "%pg_advisory_xact_lock%")).toBe(true);
    await creating.commit();
    expect((await failure(await reordering))[0]).toBe(409);
    expect(await order()).toEqual([["A", 1], ["B", 2], ["C", 3]]);
  });

  it("two reorders racing: each applies whole, one after the other; positions stay 1..n", async () => {
    const [a, b, c] = [await make("A"), await make("B"), await make("C")];
    const held = await holdTx((tx) => xactLock(tx, "reconCategories"));
    const first = reorder([c.id, b.id, a.id]), second = reorder([b.id, c.id, a.id]);
    expect(await lockWaiters(2, "%pg_advisory_xact_lock%")).toBe(true);
    await held.commit();
    expect([(await first).status, (await second).status]).toEqual([200, 200]);
    const now = await order();
    expect([JSON.stringify([["C", 1], ["B", 2], ["A", 3]]), JSON.stringify([["B", 1], ["C", 2], ["A", 3]])]).toContain(JSON.stringify(now));
  });
});

describe("recon counts: each viewer counts only the spaces they may open", () => {
  it("a member of A sees A's recons, a member of B B's, a Superadmin both, a session without a space none; inUse is global", async () => {
    const biller = await make("Biller"), sec = await make("Securities");
    await recon(A, "kai", biller.id);
    await recon(A, "garuda", biller.id);
    await recon(B, "indovision", biller.id);
    await recon(B, "bonds", sec.id);
    const counts = async (token: string) => (await list(token)).items.map((c) => [c.name, c.reconCount, c.inUse]);
    expect(await counts(t.mk)).toEqual([["Biller", 2, true], ["Securities", 0, true]]);
    expect(await counts(t.bk)).toEqual([["Biller", 1, true], ["Securities", 1, true]]);
    expect(await counts(t.sup)).toEqual([["Biller", 3, true], ["Securities", 1, true]]);
    expect(await counts(t.adm)).toEqual([["Biller", 0, true], ["Securities", 0, true]]);
  });

  it("recon_category_used_by counts every space even when its owner is subject to row level security (a production owner)", async () => {
    const c = await make("Biller");
    await recon(A, "kai", c.id);
    await recon(B, "garuda", c.id);
    const UNDO = new Error("undo");
    /** `fn` in a scope of space A inside `on`, its savepoint rolled back after (so a role it switched to ends with it). */
    const inA = async <T>(on: Tx, fn: (tx: Tx) => Promise<T>): Promise<T> => {
      let out!: T;
      await withSpace({ spaceIds: [A], userId: null }, async (tx) => { out = await fn(tx); throw UNDO; }, on).catch((e: unknown) => { if (e !== UNDO) throw e; });
      return out;
    };
    let out: unknown;
    await db.transaction(async (outer) => {
      await ownedByNonBypassingRole(outer, "recon_category_used_by(uuid[])");
      // the owner itself, without the function, sees only the scope's spaces
      const ownerSeen = await inA(outer, async (tx) => {
        await ownedByNonBypassingRole(tx, "recon_category_used_by(uuid[])", true);
        return (await tx.select({ id: reconConfigs.id }).from(reconConfigs)).length;
      });
      // the app role calls it: every space counted; the caller's scope is A again afterwards
      const viaApp = await inA(outer, async (tx) => {
        await asAppRole(tx);
        const used = await tx.select({ id: sql<string>`category_id`, n: sql<number>`recons` }).from(sql`recon_category_used_by(${`{${c.id}}`}::uuid[])`);
        const [scope] = await tx.select({ s: sql<string>`current_setting('app.space_ids', true)` }).from(sql`(values (1)) v`);
        return { used, scope: scope!.s, seen: (await tx.select({ id: reconConfigs.id }).from(reconConfigs)).length };
      });
      out = { ...viaApp, ownerSeen };
      throw UNDO; // the owner change goes too
    }).catch((e: unknown) => { if (e !== UNDO) throw e; });
    expect(out).toEqual({ used: [{ id: c.id, n: 2 }], scope: A, seen: 1, ownerSeen: 1 });
  });

  it("recon_category_used_by runs as its owner: the app role in a scope of one space counts every space, counts only", async () => {
    const c = await make("Biller");
    await recon(A, "kai", c.id);
    await recon(B, "garuda", c.id);
    const rows = await withSpace({ spaceIds: [A], userId: null }, async (tx) => {
      await asAppRole(tx);
      const seen = await tx.select({ id: reconConfigs.id }).from(reconConfigs);
      const used = await tx.select({ id: sql<string>`category_id`, n: sql<number>`recons` }).from(sql`recon_category_used_by(${`{${c.id}}`}::uuid[])`);
      return { seen: seen.length, used };
    });
    expect(rows).toEqual({ seen: 1, used: [{ id: c.id, n: 2 }] });
  });
});

describe("a recon's category", () => {
  it("create needs an existing category: missing is 400, unknown is 400 and makes nothing; a known one is the recon's", async () => {
    const published = async (c: string, n: 1 | 2) => {
      const id = Bun.randomUUIDv7();
      await db.insert(sources).values({ id, spaceId: A, code: c, name: c, kind: "file_inbox" });
      const spec = SourceSpec.parse(sourceSpec(n));
      await db.insert(sourceVersions).values({ id: Bun.randomUUIDv7(), spaceId: A, sourceId: id, version: 1, status: "published", spec, specHash: specHash(spec), publishedAt: new Date() });
      return id;
    };
    const body = { code: "kai", name: "KAI", spec: gate(await published("s1", 1), await published("s2", 2)) };
    expect((await call("POST", recons(A), { token: t.mk, body })).status).toBe(400);
    const unknown = await call("POST", recons(A), { token: t.mk, body: { ...body, categoryId: Bun.randomUUIDv7() } });
    expect(await failure(unknown)).toEqual([400, { code: "bad_request", message: "This recon category doesn't exist or was deleted. Pick one from the list." }]);
    expect(await db.select().from(reconConfigs)).toEqual([]);
    const c = await make("Biller");
    const made = await call("POST", recons(A), { token: t.mk, body: { ...body, categoryId: c.id } });
    expect(made.status).toBe(201);
    expect(((await made.json()) as ReconDto).category).toEqual({ id: c.id, name: "Biller" });
  });

  it("PUT …/category: config_maker only (operator, another space's maker, platform admin 403; no session 401); body 400 before 404", async () => {
    const r = await recon(A, "kai");
    const c = await make("Biller");
    const path = `${recons(A)}/${r}/category`;
    for (const token of [t.op, t.bk, t.adm]) expect((await call("PUT", path, { token, body: { categoryId: c.id } })).status).toBe(403);
    expect((await call("PUT", path, { body: { categoryId: c.id } })).status).toBe(401);
    const missing = `${recons(A)}/${Bun.randomUUIDv7()}/category`;
    expect((await call("PUT", missing, { token: t.mk, body: { categoryId: "nope" } })).status).toBe(400);
    expect((await call("PUT", missing, { token: t.mk, body: {} })).status).toBe(400);
    expect((await call("PUT", missing, { token: t.mk, body: { categoryId: c.id } })).status).toBe(404);
    expect((await call("PUT", `${recons(A)}/not-a-uuid/category`, { token: t.mk, body: { categoryId: c.id } })).status).toBe(404);
    // another space's recon is not found from A
    const other = await recon(B, "bonds");
    expect((await call("PUT", `${recons(A)}/${other}/category`, { token: t.mk, body: { categoryId: c.id } })).status).toBe(404);
    expect(await acts()).toEqual([expect.objectContaining({ action: "recon_category.create" })]);
  });

  it("PUT …/category applies at once, one entry with names before and after; the same again writes none; null = Uncategorized; unknown 400", async () => {
    const r = await recon(A, "kai");
    const biller = await make("Biller"), sec = await make("Securities");
    await db.delete(activity);
    const put = (categoryId: string | null) => call("PUT", `${recons(A)}/${r}/category`, { token: t.mk, body: { categoryId } });
    expect((await json<ReconDto>(put(biller.id))).category).toEqual({ id: biller.id, name: "Biller" });
    expect((await put(biller.id)).status).toBe(200);
    expect((await json<ReconDto>(put(sec.id))).category).toEqual({ id: sec.id, name: "Securities" });
    expect((await json<ReconDto>(put(null))).category).toBeNull();
    expect((await failure(await put(Bun.randomUUIDv7())))).toEqual([400, { code: "bad_request", message: "This recon category doesn't exist or was deleted. Pick one from the list." }]);
    expect(await acts()).toEqual([
      { action: "recon.category_set", targetType: "recon", targetId: r, targetLabel: "KAI", before: { categoryId: null, categoryName: null }, after: { categoryId: biller.id, categoryName: "Biller" } },
      { action: "recon.category_set", targetType: "recon", targetId: r, targetLabel: "KAI", before: { categoryId: biller.id, categoryName: "Biller" }, after: { categoryId: sec.id, categoryName: "Securities" } },
      { action: "recon.category_set", targetType: "recon", targetId: r, targetLabel: "KAI", before: { categoryId: sec.id, categoryName: "Securities" }, after: { categoryId: null, categoryName: null } },
    ]);
  });

  it("PUT …/category in an archived space is 409 space_archived", async () => {
    const r = await recon(A, "kai");
    const c = await make("Biller");
    await db.update(spaces).set({ status: "archived" }).where(eq(spaces.id, A));
    expect(await code(await call("PUT", `${recons(A)}/${r}/category`, { token: t.mk, body: { categoryId: c.id } }))).toBe("space_archived");
  });

  it("bulk Set category by ids: another space's, unknown and non-UUID ids are skipped not_found; one already there is done without an entry", async () => {
    const c = await make("Biller");
    const kai = await recon(A, "kai"), garuda = await recon(A, "garuda", c.id), bonds = await recon(B, "bonds");
    await db.delete(activity);
    const unknown = Bun.randomUUIDv7();
    const path = `${recons(A)}/category`;
    expect((await call("POST", path, { token: t.op, body: { ids: [kai], categoryId: c.id } })).status).toBe(403);
    expect((await call("POST", path, { token: t.mk, body: { ids: [kai], filter: {}, categoryId: c.id } })).status).toBe(400);
    expect((await call("POST", path, { token: t.mk, body: { ids: [kai] } })).status).toBe(400);
    const res = await json<BulkResult>(call("POST", path, { token: t.mk, body: { ids: [kai, garuda, bonds, unknown, "x", kai], categoryId: c.id } }));
    expect(res).toEqual({ done: [kai, garuda], skipped: [{ id: bonds, code: "not_found" }, { id: unknown, code: "not_found" }, { id: "x", code: "not_found" }] });
    expect(await acts()).toEqual([{ action: "recon.category_set", targetType: "recon", targetId: kai, targetLabel: "KAI", before: { categoryId: null, categoryName: null }, after: { categoryId: c.id, categoryName: "Biller" } }]);
    expect((await db.select({ c: reconConfigs.categoryId }).from(reconConfigs).where(eq(reconConfigs.id, bonds)))[0]!.c).toBeNull();
    expect((await call("POST", path, { token: t.mk, body: { ids: [kai], categoryId: Bun.randomUUIDv7() } })).status).toBe(400);
  });

  it("bulk Set category by the list's filter: every recon of the space it matches (Uncategorized here), nothing of another space", async () => {
    const c = await make("Biller"), other = await make("Securities");
    const kai = await recon(A, "kai"), garuda = await recon(A, "garuda"), sec = await recon(A, "bonds", other.id);
    await recon(B, "indovision");
    const res = await json<BulkResult>(call("POST", `${recons(A)}/category`, { token: t.mk, body: { filter: { category: "none" }, categoryId: c.id } }));
    expect(new Set(res.done)).toEqual(new Set([kai, garuda]));
    expect(res.skipped).toEqual([]);
    const now = await db.select({ id: reconConfigs.id, c: reconConfigs.categoryId }).from(reconConfigs);
    expect(now.filter((r) => r.c === c.id).map((r) => r.id).sort()).toEqual([kai, garuda].sort());
    expect(now.find((r) => r.id === sec)!.c).toBe(other.id);
    expect(now.filter((r) => r.c === null)).toHaveLength(1); // B's stays
  });

  it(`bulk Set category by a filter matching more than ${BULK_ALL_MAX} recons is 400 and changes nothing`, async () => {
    const c = await make("Biller");
    await db.insert(reconConfigs).values(Array.from({ length: BULK_ALL_MAX + 1 }, (_, i) => ({ id: Bun.randomUUIDv7(), spaceId: A, code: `r${i}`, name: `R${i}` })));
    await db.delete(activity);
    const r = await call("POST", `${recons(A)}/category`, { token: t.mk, body: { filter: {}, categoryId: c.id } });
    expect(await failure(r)).toEqual([400, { code: "bad_request", message: `More than ${BULK_ALL_MAX.toLocaleString("en-US")} recons match. Narrow the search or filters.` }]);
    expect(await db.select({ id: reconConfigs.id }).from(reconConfigs).where(eq(reconConfigs.categoryId, c.id))).toEqual([]);
    expect(await acts()).toEqual([]);
  });
});

describe("the recons list: category on each row, filter, facets, sort", () => {
  it("rows carry { id, name } or null; category filters by ids and none; facets count per category with the search applied", async () => {
    const biller = await make("Biller"), sec = await make("Securities");
    await reorder([sec.id, biller.id]);
    await recon(A, "kai", biller.id);
    await recon(A, "garuda", biller.id);
    await recon(A, "bonds", sec.id);
    await recon(A, "misc");
    await recon(B, "indovision", biller.id);
    const page = (qs: string) => json<Page<ReconRowDto>>(call("GET", `${recons(A)}?${qs}`, { token: t.op }));
    const codes = async (qs: string) => (await page(qs)).items.map((r) => r.code);
    expect((await page("q=kai")).items[0]!.category).toEqual({ id: biller.id, name: "Biller" });
    expect((await page("q=misc")).items[0]!.category).toBeNull();
    expect(await codes(`category=${biller.id}`)).toEqual(["garuda", "kai"]);
    expect(await codes(`category=${sec.id}&category=none`)).toEqual(["bonds", "misc"]);
    expect(await codes("category=none")).toEqual(["misc"]);
    // the catalog's order (Securities first), Uncategorized last both ways
    expect(await codes("sort=category")).toEqual(["bonds", "garuda", "kai", "misc"]); // inside a category by name A–Z
    expect(await codes("sort=-category")).toEqual(["garuda", "kai", "bonds", "misc"]); // categories reversed, names still A–Z, Uncategorized last
    expect((await call("GET", `${recons(A)}?category=bogus`, {})).status).toBe(400);
    const facets = (qs: string) => json<FacetsDto>(call("GET", `${recons(A)}/facets?${qs}`, { token: t.op }));
    expect(await facets(`category=${biller.id}`)).toEqual({ category: { [biller.id]: 2, [sec.id]: 1, none: 1 } });
    expect(await facets("q=a")).toEqual({ category: { [biller.id]: 2 } });
    expect((await call("GET", `${recons(A)}/facets`, { token: t.adm })).status).toBe(403);
  });
});

describe("the sources list: used by recons of a category", () => {
  it("keeps the sources the space's published recons of those categories read; facets count them per category", async () => {
    const biller = await make("Biller"), sec = await make("Securities");
    const src = async (spaceId: string, c: string) => {
      const id = Bun.randomUUIDv7();
      await db.insert(sources).values({ id, spaceId, code: c, name: c, kind: "file_inbox" });
      return id;
    };
    const [kaiFile, core, bondFile, idle] = [await src(A, "kai-file"), await src(A, "core"), await src(A, "bond-file"), await src(A, "idle")];
    const use = async (spaceId: string, configId: string, sourceId: string, fields = ["ext_ref", "amount_minor"]) =>
      db.insert(reconSourceUses).values(fields.map((field) => ({ spaceId, configId, sourceSpaceId: A, sourceId, field, configName: "x" })));
    const kai = await recon(A, "kai", biller.id), bonds = await recon(A, "bonds", sec.id), misc = await recon(A, "misc");
    await use(A, kai, kaiFile);
    await use(A, kai, core);
    await use(A, bonds, bondFile);
    await use(A, misc, core);
    // a recon of B on A's source (B's own category) never shows from A
    const other = await recon(B, "indovision", sec.id);
    await use(B, other, kaiFile);
    const codes = async (qs: string) => (await json<Page<SourceRowDto>>(call("GET", `/v1/spaces/${A}/sources?${qs}`, { token: t.op }))).items.map((s) => s.code);
    expect(await codes(`category=${biller.id}`)).toEqual(["core", "kai-file"]);
    expect(await codes(`category=${sec.id}`)).toEqual(["bond-file"]);
    expect(await codes("category=none")).toEqual(["core"]);
    expect(await codes(`category=${sec.id}&category=none`)).toEqual(["bond-file", "core"]);
    expect(await codes("")).toEqual(["bond-file", "core", "idle", "kai-file"]);
    const facets = (qs: string) => json<FacetsDto>(call("GET", `/v1/spaces/${A}/sources/facets?${qs}`, { token: t.op }));
    expect(await facets(`category=${biller.id}`)).toEqual({ category: { [biller.id]: 2, [sec.id]: 1, none: 1 } });
    expect(await facets("q=kai")).toEqual({ category: { [biller.id]: 1 } });
    expect((await call("GET", `/v1/spaces/${A}/sources/facets?category=x`)).status).toBe(400);
    // owner, 10 Dec: `recon` keeps the sources that one recon's published version reads, with the other filters
    expect(await codes(`recon=${kai}`)).toEqual(["core", "kai-file"]);
    expect(await codes(`recon=${bonds}`)).toEqual(["bond-file"]);
    expect(await codes(`recon=${kai}&q=core`)).toEqual(["core"]);
    expect(await codes(`recon=${kai}&category=${sec.id}`)).toEqual([]);
    // a recon of another space reads nothing here, a recon that doesn't exist neither; not a UUID is 400 before the guard
    expect(await codes(`recon=${other}`)).toEqual([]);
    expect(await codes(`recon=${Bun.randomUUIDv7()}`)).toEqual([]);
    expect((await call("GET", `/v1/spaces/${A}/sources?recon=x`)).status).toBe(400);
    void idle;
  });
});

describe("reconsOfSources (for Import Monitoring)", () => {
  it("one row per recon and source (fields deduplicated), with its category, only for the scope's spaces, under row level security", async () => {
    const biller = await make("Biller");
    const s1 = Bun.randomUUIDv7(), s2 = Bun.randomUUIDv7();
    await db.insert(sources).values([{ id: s1, spaceId: A, code: "s1", name: "S1", kind: "file_inbox" }, { id: s2, spaceId: A, code: "s2", name: "S2", kind: "file_inbox" }]);
    const kai = await recon(A, "kai", biller.id), misc = await recon(A, "misc"), other = await recon(B, "indovision", biller.id);
    const uses = [[A, kai, s1], [A, kai, s2], [A, misc, s1], [B, other, s1]] as const;
    for (const [spaceId, configId, sourceId] of uses) {
      await db.insert(reconSourceUses).values(["ext_ref", "amount_minor"].map((field) => ({ spaceId, configId, sourceSpaceId: A, sourceId, field, configName: "x" })));
    }
    const read = (spaceIds: string[]) => withSpace({ spaceIds, userId: null }, async (tx) => {
      await asAppRole(tx);
      return reconsOfSources(tx, spaceIds, [s1, s2]);
    });
    const pair = (a: string, b: string) => [a, b].sort().join(" ");
    expect((await read([A])).sort((x, y) => pair(x.reconId, x.sourceId).localeCompare(pair(y.reconId, y.sourceId)))).toEqual([
      { reconId: kai, reconName: "KAI", spaceId: A, sourceId: s1, category: { id: biller.id, name: "Biller" } },
      { reconId: kai, reconName: "KAI", spaceId: A, sourceId: s2, category: { id: biller.id, name: "Biller" } },
      { reconId: misc, reconName: "MISC", spaceId: A, sourceId: s1, category: null },
    ].sort((x, y) => pair(x.reconId, x.sourceId).localeCompare(pair(y.reconId, y.sourceId))));
    // B's recon on A's source: the source's owner space reads the use rows, never B's recon
    expect((await read([A])).some((r) => r.reconId === other)).toBe(false);
    expect((await read([A, B])).filter((r) => r.reconId === other)).toEqual([{ reconId: other, reconName: "INDOVISION", spaceId: B, sourceId: s1, category: { id: biller.id, name: "Biller" } }]);
    expect(await read([])).toEqual([]);
  });
});
