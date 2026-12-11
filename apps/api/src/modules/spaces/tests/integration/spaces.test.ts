// /v1/spaces*: the per-space guard ({ space, or }), check order, membership, the last space_admin, activity entries.
import { beforeEach, describe, expect, it } from "bun:test";
import type { Page } from "@starterkit/shared/contracts/common";
import type { SpaceCandidateDto, SpaceMemberDto, SpaceRoleDto, SpaceRowDto, UserSpaceDto } from "@starterkit/shared/contracts/spaces";
import { ANY_MEMBER, SPACE_ACTION, SPACE_ROLES, type SpaceRole } from "@starterkit/shared/spaces";
import { and, asc, eq, inArray } from "drizzle-orm";
import { api, call, platformAdmin, request, resetData, signIn } from "../../../../../test/helpers/app";
import { holdTx, lockWaiters } from "../../../../../test/helpers/db";
import { db } from "../../../../kernel/db";
import { xactLock } from "../../../../kernel/locks";
import { activity } from "../../../audit";
import { guard } from "../../../auth";
import { rolePermissions, roles, userRoles } from "../../../rbac";
import { users } from "../../../users";
import { spaceMembers, spaces } from "../../schema";

const code = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;
const idOf = async (username: string) => (await db.select({ id: users.id }).from(users).where(eq(users.username, username)))[0]!.id;
const rolesIn = async (spaceId: string, userId: string) =>
  (await db.select({ role: spaceMembers.role }).from(spaceMembers).where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, userId)))).map((r) => r.role).sort();
const admins = async (spaceId: string) => db.$count(spaceMembers, and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.role, "space_admin")));
const acts = () => db.select({ action: activity.action, targetType: activity.targetType, targetId: activity.targetId, before: activity.before, after: activity.after })
  .from(activity).orderBy(asc(activity.at), asc(activity.id));

let A: string, B: string, sa: string;
const space = async (code: string, name: string) => {
  const id = Bun.randomUUIDv7();
  await db.insert(spaces).values({ id, code, name });
  return id;
};
const member = (spaceId: string, userId: string, ...roles: SpaceRole[]) => db.insert(spaceMembers).values(roles.map((role) => ({ spaceId, userId, role })));

beforeEach(async () => {
  await resetData();
  await db.delete(activity);
  await db.delete(spaces); // the demo spaces: these tests make their own (members go with them)
  A = await space("treasury", "Treasury");
  B = await space("ctop", "CTOP");
  sa = await platformAdmin(); // space.manage, no space role, not a Superadmin (a Superadmin opens every space: own tests below)
});

const get = (path: string, token?: string) => call("GET", path, { token });
const put = (s: string, u: string, body: unknown, token: string) => call("PUT", `/v1/spaces/${s}/members/${u}`, { token, body });
const del = (s: string, u: string, token: string) => call("DELETE", `/v1/spaces/${s}/members/${u}`, { token });
const listCodes = async (token: string) => ((await (await get("/v1/spaces", token)).json()) as Page<SpaceRowDto>).items.map((s) => [s.code, s.roles]);

describe("GET /v1/spaces", () => {
  it("a member lists only their spaces; space.view lists all", async () => {
    await member(A, await idOf("viewer"), "viewer", "operator");
    expect(await listCodes(await signIn("viewer"))).toEqual([["treasury", ["operator", "viewer"]]]);
    expect(await listCodes(await signIn("google"))).toEqual([]);
    expect(await listCodes(sa)).toEqual([["ctop", []], ["treasury", []]]);
    expect((await get("/v1/spaces")).status).toBe(401);
  });

  it.each([["sort=code"], ["pageSize=10"], ["page=1001"]])("rejects %s with 400 before the guard", async (qs) => {
    expect((await get(`/v1/spaces?${qs}`)).status).toBe(400);
    expect((await get(`/v1/spaces/${A}/members?${qs}`)).status).toBe(400);
  });

  it("q matches code or name; sort -name", async () => {
    const page = async (qs: string) => ((await (await get(`/v1/spaces?${qs}`, sa)).json()) as Page<SpaceRowDto>).items.map((s) => s.code);
    expect(await page("q=TREAS")).toEqual(["treasury"]);
    expect(await page("sort=-name")).toEqual(["treasury", "ctop"]);
  });
});

describe("POST /v1/spaces and PATCH /v1/spaces/:spaceId", () => {
  it("POST /v1/spaces without space.manage is 403 before the body is read", async () => {
    const viewer = await signIn("viewer");
    const r = await call("POST", "/v1/spaces", { token: viewer, body: "{oops" });
    expect([r.status, await code(r)]).toEqual([403, "forbidden"]);
    expect((await call("POST", "/v1/spaces", { body: { code: "fico", name: "FICO" } })).status).toBe(401);
    expect(await db.$count(spaces)).toBe(2);
  });

  it("creates with 201 and an entry; a bad body is 400; a duplicate code in any case is 409", async () => {
    const r = await call("POST", "/v1/spaces", { token: sa, body: { code: "fico", name: "FICO" } });
    expect(r.status).toBe(201);
    const s = (await r.json()) as { id: string; code: string; status: string };
    expect(s).toMatchObject({ code: "fico", status: "active" });
    for (const body of [{ code: "f", name: "x" }, { code: "has space", name: "x" }, { code: "ok", name: "" }, { code: "x".repeat(33), name: "x" }]) {
      expect((await call("POST", "/v1/spaces", { token: sa, body })).status).toBe(400);
    }
    const dup = await call("POST", "/v1/spaces", { token: sa, body: { code: "TREASURY", name: "Other" } });
    expect([dup.status, await code(dup)]).toEqual([409, "duplicate"]);
    expect(await acts()).toEqual([{ action: "space.create", targetType: "space", targetId: s.id, before: null, after: expect.objectContaining({ code: "fico" }) }]);
  });

  it("PATCH: space_admin or space.manage; changed fields only in the entry; nothing to change = no entry", async () => {
    const viewer = await idOf("viewer");
    await member(A, viewer, "viewer");
    const t = await signIn("viewer");
    expect((await call("PATCH", `/v1/spaces/${A}`, { token: t, body: { name: "X" } })).status).toBe(403);
    await member(A, viewer, "space_admin");
    const r = await call("PATCH", `/v1/spaces/${A}`, { token: t, body: { name: "Treasury Ops", status: "active" } });
    expect(r.status).toBe(200);
    expect(await call("PATCH", `/v1/spaces/${A}`, { token: sa, body: { name: "Treasury Ops" } }).then((x) => x.status)).toBe(200);
    expect((await call("PATCH", `/v1/spaces/${A}`, { token: sa, body: { color: "red" } })).status).toBe(400);
    expect((await call("PATCH", `/v1/spaces/${Bun.randomUUIDv7()}`, { token: sa, body: { name: "X" } })).status).toBe(404);
    expect(await acts()).toEqual([{ action: "space.update", targetType: "space", targetId: A, before: { name: "Treasury" }, after: { name: "Treasury Ops" } }]);
  });
});

describe("members", () => {
  it("a viewer of space A gets 403 on PUT member in space A; a space_admin gets 200 and an activity entry space.member_set", async () => {
    const [viewer, google, apple] = [await idOf("viewer"), await idOf("google"), await idOf("apple")];
    await member(A, viewer, "viewer");
    await member(A, google, "space_admin");
    const r403 = await put(A, apple, { roles: ["operator"] }, await signIn("viewer"));
    expect([r403.status, await code(r403)]).toEqual([403, "forbidden"]);
    expect(await rolesIn(A, apple)).toEqual([]);

    const g = await signIn("google");
    const r = await put(A, apple, { roles: ["operator", "viewer"] }, g);
    expect(r.status).toBe(200);
    expect((await r.json()) as SpaceMemberDto).toMatchObject({ userId: apple, roles: ["operator", "viewer"] });
    expect((await put(A, apple, { roles: ["reviewer"] }, g)).status).toBe(200); // replaces the set
    expect(await rolesIn(A, apple)).toEqual(["reviewer"]);
    expect((await put(A, apple, { roles: ["reviewer"] }, g)).status).toBe(200); // same set: no entry
    expect(await acts()).toEqual([
      { action: "space.member_set", targetType: "space", targetId: A, before: { user: { id: apple, name: "Apple User" }, roles: [] }, after: { user: { id: apple, name: "Apple User" }, roles: ["operator", "viewer"] } },
      { action: "space.member_set", targetType: "space", targetId: A, before: { user: { id: apple, name: "Apple User" }, roles: ["operator", "viewer"] }, after: { user: { id: apple, name: "Apple User" }, roles: ["reviewer"] } },
    ]);
    // a space_admin of A is nobody in B
    expect((await put(B, apple, { roles: ["viewer"] }, g)).status).toBe(403);
  });

  it("the body is 400 after the guard and before the 404: empty, repeated, unknown or more than 7 roles", async () => {
    const apple = await idOf("apple");
    expect((await put(A, apple, { roles: ["what"] }, await signIn("viewer"))).status).toBe(403);
    for (const roles of [[], ["viewer", "viewer"], ["admin"], [...SPACE_ROLES, "viewer"]]) expect((await put(A, apple, { roles }, sa)).status).toBe(400);
    expect((await put(A, Bun.randomUUIDv7(), { roles: ["viewer"] }, sa)).status).toBe(404);
    expect((await put(A, "nope", { roles: ["viewer"] }, sa)).status).toBe(404);
    expect((await put(Bun.randomUUIDv7(), apple, { roles: ["viewer"] }, sa)).status).toBe(404); // space.manage, no such space
    expect((await put(A, apple, { roles: [...SPACE_ROLES] }, sa)).status).toBe(200);
  });

  it("GET members: any role in the space or space.manage; paged with each user's roles", async () => {
    const [viewer, apple] = [await idOf("viewer"), await idOf("apple")];
    await member(A, viewer, "viewer");
    await member(A, apple, "operator", "space_admin");
    const page = (await (await get(`/v1/spaces/${A}/members`, await signIn("viewer"))).json()) as Page<SpaceMemberDto>;
    expect(page.items.map((m) => [m.name, m.roles])).toEqual([["Apple User", ["space_admin", "operator"]], ["Viewer User", ["viewer"]]]);
    expect(page.total).toBe(2);
    expect((await get(`/v1/spaces/${B}/members`, await signIn("viewer"))).status).toBe(403);
    expect((await get(`/v1/spaces/${B}/members`, sa)).status).toBe(200);
    expect((await get(`/v1/spaces/${Bun.randomUUIDv7()}/members`, sa)).status).toBe(404);
  });

  it("a user removed from space A gets 403 on the next request to /v1/spaces/A/members", async () => {
    const viewer = await idOf("viewer");
    await member(A, viewer, "viewer");
    const t = await signIn("viewer");
    expect((await get(`/v1/spaces/${A}/members`, t)).status).toBe(200);
    const r = await del(A, viewer, sa);
    expect(r.status).toBe(200);
    expect((await get(`/v1/spaces/${A}/members`, t)).status).toBe(403);
    expect(await acts()).toEqual([{ action: "space.member_remove", targetType: "space", targetId: A, before: { user: { id: viewer, name: "Viewer User" }, roles: ["viewer"] }, after: null }]);
    expect((await del(A, viewer, sa)).status).toBe(404); // no longer a member
  });

  it("a non-UUID spaceId is 404 without a query", async () => {
    // a uuid comparison with "abc" would fail in PostgreSQL (500); 404 for a signed-in non-member means no lookup ran
    const t = await signIn("viewer");
    for (const r of [await get("/v1/spaces/abc/members", t), await put("abc", await idOf("apple"), { roles: ["viewer"] }, t), await del("1", await idOf("apple"), t)]) {
      expect([r.status, await code(r)]).toEqual([404, "not_found"]);
    }
    expect((await get("/v1/spaces/abc/members")).status).toBe(401);
  });

  it("removing the last space_admin is 409 last_space_admin; two concurrent removals of the last two admins leave one", async () => {
    const [viewer, google] = [await idOf("viewer"), await idOf("google")];
    await member(A, viewer, "space_admin", "operator");
    const r = await del(A, viewer, sa);
    expect([r.status, await code(r)]).toEqual([409, "last_space_admin"]);
    const r2 = await put(A, viewer, { roles: ["operator"] }, sa); // dropping the role is a removal too
    expect([r2.status, await code(r2)]).toEqual([409, "last_space_admin"]);
    expect(await rolesIn(A, viewer)).toEqual(["operator", "space_admin"]);

    // two space.manage holders remove the last two admins at once: a held lock lets both pass the guard first
    await member(A, google, "space_admin");
    const holder = await holdTx((tx) => xactLock(tx, "spaceAdmins"));
    let rs: Response[];
    let waited = false;
    try {
      const both = Promise.all([del(A, viewer, sa), del(A, google, await signIn("admin"))]);
      waited = await lockWaiters(2, "%pg_advisory_xact_lock%");
      await holder.commit();
      rs = await both;
    } finally {
      await holder.rollback();
    }
    expect(waited).toBe(true);
    expect(rs.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await admins(A)).toBe(1);
    expect(await code(rs.find((x) => x.status === 409)!)).toBe("last_space_admin");
  });

  it("two space_admins removing each other at once: the second actor is no longer an admin (403), one stays", async () => {
    const [viewer, google] = [await idOf("viewer"), await idOf("google")];
    await member(A, viewer, "space_admin");
    await member(A, google, "space_admin");
    const [tv, tg] = [await signIn("viewer"), await signIn("google")];
    const holder = await holdTx((tx) => xactLock(tx, "spaceAdmins"));
    let rs: Response[];
    try {
      const both = Promise.all([del(A, google, tv), del(A, viewer, tg)]);
      await lockWaiters(2, "%pg_advisory_xact_lock%");
      await holder.commit();
      rs = await both;
    } finally {
      await holder.rollback();
    }
    expect(rs.map((x) => x.status).sort()).toEqual([200, 403]);
    expect(await admins(A)).toBe(1);
  });

  it("only space.manage grants or removes source_admin: a space_admin gets 403 with nothing changed", async () => {
    const [viewer, google, apple] = [await idOf("viewer"), await idOf("google"), await idOf("apple")];
    await member(A, google, "space_admin");
    await member(A, viewer, "source_admin", "viewer");
    await member(A, apple, "source_admin");
    const g = await signIn("google");
    const forbidden = async (r: Response) => [r.status, await code(r)];
    const fresh = await idOf("admin"); // no role in A

    expect(await forbidden(await put(A, fresh, { roles: ["source_admin"] }, g))).toEqual([403, "forbidden"]); // grant
    expect(await rolesIn(A, fresh)).toEqual([]);
    expect(await forbidden(await put(A, viewer, { roles: ["viewer"] }, g))).toEqual([403, "forbidden"]); // revoke
    expect(await rolesIn(A, viewer)).toEqual(["source_admin", "viewer"]);
    expect(await forbidden(await del(A, apple, g))).toEqual([403, "forbidden"]); // removal takes source_admin too
    expect(await rolesIn(A, apple)).toEqual(["source_admin"]);
    expect(await acts()).toEqual([]);
    expect((await put(A, apple, { roles: ["source_admin", "viewer"] }, g)).status).toBe(200); // source_admin kept

    // the same three with space.manage
    expect((await put(A, fresh, { roles: ["source_admin"] }, sa)).status).toBe(200);
    expect((await put(A, viewer, { roles: ["viewer"] }, sa)).status).toBe(200);
    expect((await del(A, apple, sa)).status).toBe(200);
    expect([await rolesIn(A, fresh), await rolesIn(A, viewer), await rolesIn(A, apple)]).toEqual([["source_admin"], ["viewer"], []]);
  });

  it("space.manage without membership can manage members but GET /v1/spaces lists the space without data access", async () => {
    const apple = await idOf("apple");
    expect((await put(A, apple, { roles: ["space_admin"] }, sa)).status).toBe(200);
    expect(await listCodes(sa)).toEqual([["ctop", []], ["treasury", []]]); // listed, no role in either
    // a space route that doesn't name `or` (every data route of Plan 2+) is 403 for a platform admin without a role
    const state = { ran: false, ctx: null as unknown };
    const app = api().use(guard).get("/v1/spaces/:spaceId/data", ({ ctx }) => {
      state.ran = true;
      state.ctx = ctx;
      return { ok: true };
    }, { guard: { space: ANY_MEMBER } });
    const go = (token: string) => request(app, `/v1/spaces/${A}/data`, { headers: { "X-Internal-Token": process.env.INTERNAL_API_TOKEN!, Authorization: `Bearer ${token}` } });
    const r = await go(sa);
    expect([r.status, await code(r)]).toEqual([403, "forbidden"]);
    expect(state.ran).toBe(false);
    expect((await go(await signIn("apple"))).status).toBe(200);
    expect(state.ctx).toMatchObject({ user: { id: apple }, space: { id: A, roles: ["space_admin"] } });
  });
});


describe("space detail, member status, candidates", () => {
  it("GET /v1/spaces/:spaceId gives a member the space and their roles; a non-member 403; non-UUID 404", async () => {
    await member(A, await idOf("viewer"), "viewer", "operator");
    const t = await signIn("viewer");
    const r = await get(`/v1/spaces/${A}`, t);
    expect(r.status).toBe(200);
    expect((await r.json()) as SpaceRowDto).toMatchObject({ id: A, code: "treasury", name: "Treasury", status: "active", roles: ["operator", "viewer"] });
    expect(await code(await get(`/v1/spaces/${B}`, t))).toBe("forbidden");
    expect(((await (await get(`/v1/spaces/${B}`, sa)).json()) as SpaceRowDto)).toMatchObject({ id: B, roles: [] }); // space.manage
    for (const r of [await get("/v1/spaces/abc", t), await get(`/v1/spaces/${Bun.randomUUIDv7()}`, sa)]) expect([r.status, await code(r)]).toEqual([404, "not_found"]);
    expect((await get(`/v1/spaces/${A}`)).status).toBe(401);
  });

  it("space.view without a role in the space reads the space and its members; candidates, PUT and DELETE stay 403", async () => {
    const [google, viewer] = [await idOf("google"), await idOf("viewer")];
    const roleId = Bun.randomUUIDv7();
    await db.insert(roles).values({ id: roleId, name: "Space reader" });
    await db.insert(rolePermissions).values({ roleId, permission: "space.view" });
    await db.insert(userRoles).values({ userId: google, roleId });
    await member(A, viewer, "space_admin");
    const t = await signIn("google");
    expect(((await (await get(`/v1/spaces/${A}`, t)).json()) as SpaceRowDto)).toMatchObject({ id: A, roles: [] });
    expect(((await (await get(`/v1/spaces/${A}/members`, t)).json()) as Page<SpaceMemberDto>).items.map((m) => [m.name, m.roles])).toEqual([["Viewer User", ["space_admin"]]]);
    for (const r of [await get(`/v1/spaces/${A}/candidates`, t), await put(A, viewer, { roles: ["viewer"] }, t), await del(A, viewer, t),
      await call("PATCH", `/v1/spaces/${A}`, { token: t, body: { name: "X" } })]) expect([r.status, await code(r)]).toEqual([403, "forbidden"]);
    expect(await rolesIn(A, viewer)).toEqual(["space_admin"]);
    // without space.view and without a role in the space: still 403
    expect(await code(await get(`/v1/spaces/${A}/members`, await signIn("apple")))).toBe("forbidden");
  });

  it("members carry active and lastSignInAt (null before any sign-in, the user's last_login_at after)", async () => {
    const [viewer, apple] = [await idOf("viewer"), await idOf("apple")];
    await member(A, viewer, "viewer");
    await member(A, apple, "space_admin");
    await db.update(users).set({ isActive: false, lastLoginAt: null }).where(eq(users.id, viewer));
    await db.update(users).set({ lastLoginAt: null }).where(eq(users.id, apple));
    const page = async () => ((await (await get(`/v1/spaces/${A}/members`, sa)).json()) as Page<SpaceMemberDto>).items.map((m) => [m.name, m.active, m.lastSignInAt]);
    expect(await page()).toEqual([["Apple User", true, null], ["Viewer User", false, null]]);
    await db.update(users).set({ lastLoginAt: new Date("2026-01-02T08:00:00.000Z") }).where(eq(users.id, apple));
    expect(await page()).toEqual([["Apple User", true, "2026-01-02T08:00:00.000Z"], ["Viewer User", false, null]]);
    const set = (await (await put(A, viewer, { roles: ["operator"] }, sa)).json()) as SpaceMemberDto;
    expect(set).toEqual({ userId: viewer, name: "Viewer User", username: "viewer", roles: ["operator"], roleNames: ["Operator"], active: false, lastSignInAt: null });
  });

  it("candidates: space_admin sees app users with member flags; operator 403; q matches name and username", async () => {
    const [viewer, apple] = [await idOf("viewer"), await idOf("apple")];
    await member(A, apple, "space_admin");
    await member(A, viewer, "operator");
    const t = await signIn("apple");
    const cands = async (qs: string, token = t) => (await (await get(`/v1/spaces/${A}/candidates?${qs}`, token)).json()) as Page<SpaceCandidateDto>;
    const all = await cands("pageSize=100");
    expect(all.total).toBe(await db.$count(users));
    expect((await cands("q=user")).items.map((c) => [c.name, c.member])).toEqual([
      ["Admin User", false], ["Apple User", true], ["Directory User", false], ["Google User", false], ["Inactive User", false], ["Viewer User", true],
    ]);
    expect((await cands("q=APPLE")).items).toEqual([{ userId: apple, name: "Apple User", username: "apple", active: true, member: true }]);
    expect((await cands("q=ldap")).items).toEqual([{ userId: await idOf("ldap"), name: "Directory User", username: "ldap", active: true, member: false }]); // username only
    expect((await cands("q=inactive%20user")).items.map((c) => [c.username, c.active])).toEqual([["inactive", false]]);
    expect((await cands("q=%25")).total).toBe(0); // % is literal
    expect(await code(await get(`/v1/spaces/${A}/candidates`, await signIn("viewer")))).toBe("forbidden");
    expect((await get(`/v1/spaces/${A}/candidates`, sa)).status).toBe(200);
    expect((await get(`/v1/spaces/${Bun.randomUUIDv7()}/candidates`, sa)).status).toBe(404);
    expect((await get(`/v1/spaces/${A}/candidates?sort=email`, t)).status).toBe(400);
  });

  it("an inactive second space_admin does not count: removing the last active one is 409", async () => {
    const [viewer, google] = [await idOf("viewer"), await idOf("google")];
    await member(A, viewer, "space_admin");
    await member(A, google, "space_admin");
    await db.update(users).set({ isActive: false }).where(eq(users.id, google));
    const r = await del(A, viewer, sa);
    expect([r.status, await code(r)]).toEqual([409, "last_space_admin"]);
    const r2 = await put(A, viewer, { roles: ["viewer"] }, sa);
    expect([r2.status, await code(r2)]).toEqual([409, "last_space_admin"]);
    expect(await rolesIn(A, viewer)).toEqual(["space_admin"]);
    await db.update(users).set({ isActive: true }).where(eq(users.id, google));
    expect((await del(A, viewer, sa)).status).toBe(200);
    expect(await acts()).toHaveLength(1);
  });

  it("an inactive space_admin with no active admin beside them can be removed or demoted", async () => {
    const [viewer, google] = [await idOf("viewer"), await idOf("google")];
    await member(A, viewer, "space_admin", "operator");
    await member(B, google, "space_admin");
    await db.update(users).set({ isActive: false }).where(inArray(users.id, [viewer, google]));
    expect((await put(A, viewer, { roles: ["operator"] }, sa)).status).toBe(200);
    expect(await rolesIn(A, viewer)).toEqual(["operator"]);
    expect((await del(B, google, sa)).status).toBe(200);
    expect(await rolesIn(B, google)).toEqual([]);
  });
});

describe("GET /v1/users/:id/spaces", () => {
  const spacesOf = (userId: string, token?: string, qs = "") => get(`/v1/users/${userId}/spaces${qs}`, token);
  const rows = async (r: Response) => ((await r.json()) as Page<UserSpaceDto>).items.map((s) => [s.code, s.name, s.status, s.roles]);

  it("space.view lists the user's spaces with their roles there, name A–Z or by sort; a user in no space gets an empty page", async () => {
    const [viewer, google] = [await idOf("viewer"), await idOf("google")];
    await member(A, viewer, "viewer", "operator");
    await member(B, viewer, "reviewer");
    const admin = await signIn("admin"); // space.view, no role in either space
    const r = await spacesOf(viewer, admin);
    expect(r.status).toBe(200);
    expect(((await r.clone().json()) as Page<UserSpaceDto>).total).toBe(2);
    expect(await rows(r)).toEqual([["ctop", "CTOP", "active", ["reviewer"]], ["treasury", "Treasury", "active", ["operator", "viewer"]]]);
    expect(((await (await spacesOf(viewer, sa)).json()) as Page<UserSpaceDto>).items[0]).toEqual({ spaceId: B, code: "ctop", name: "CTOP", status: "active", roles: ["reviewer"], roleNames: ["Reviewer"] });
    expect(await rows(await spacesOf(viewer, sa, "?sort=-name"))).toEqual([["treasury", "Treasury", "active", ["operator", "viewer"]], ["ctop", "CTOP", "active", ["reviewer"]]]);
    const none = (await (await spacesOf(google, sa)).json()) as Page<UserSpaceDto>;
    expect([none.items, none.total]).toEqual([[], 0]);
  });

  it("without space.view 403 (even for the user's own spaces); signed out 401; a bad query 400 before the guard; a non-UUID or unknown user 404", async () => {
    const viewer = await idOf("viewer");
    await member(A, viewer, "space_admin");
    const t = await signIn("viewer");
    const r = await spacesOf(viewer, t);
    expect([r.status, await code(r)]).toEqual([403, "forbidden"]);
    expect((await spacesOf(viewer)).status).toBe(401);
    for (const qs of ["?sort=code", "?pageSize=10", "?page=1001"]) expect((await spacesOf(viewer, undefined, qs)).status).toBe(400);
    for (const bad of [await spacesOf("abc", sa), await spacesOf(Bun.randomUUIDv7(), sa)]) expect([bad.status, await code(bad)]).toEqual([404, "not_found"]);
  });
});

describe("the space guard: roles without a row lock, archived spaces", () => {
  /** A data route of Plan 2+ (no `or`): a GET and a POST that note whether they ran. */
  const dataRoutes = () => {
    const ran: string[] = [];
    const app = api().use(guard)
      .get("/v1/spaces/:spaceId/data", () => (ran.push("GET"), { ok: true }), { guard: { space: ANY_MEMBER } })
      .post("/v1/spaces/:spaceId/data", () => (ran.push("POST"), { ok: true }), { guard: { space: SPACE_ACTION.work } });
    const go = (method: string, token: string, s = A) =>
      request(app, `/v1/spaces/${s}/data`, { method, headers: { "X-Internal-Token": process.env.INTERNAL_API_TOKEN!, Authorization: `Bearer ${token}` } });
    return { ran, go };
  };

  it("the guard reads the caller's roles without locking them: a member row locked by a change does not hold up a request", async () => {
    const viewer = await idOf("viewer");
    await member(A, viewer, "viewer");
    const t = await signIn("viewer");
    const holder = await holdTx((tx) => tx.select().from(spaceMembers).where(eq(spaceMembers.userId, viewer)).for("update"));
    let answer: string;
    try {
      answer = await Promise.race([get(`/v1/spaces/${A}`, t).then((r) => `status ${r.status}`), Bun.sleep(1000).then(() => "still waiting")]);
    } finally {
      await holder.rollback();
    }
    expect(answer).toBe("status 200");
  });

  it("an archived space: a data change is 409 space_archived before the handler; reads, management routes and unarchiving still work", async () => {
    const viewer = await idOf("viewer");
    await member(A, viewer, "operator", "space_admin");
    const t = await signIn("viewer");
    const { ran, go } = dataRoutes();
    expect((await go("POST", t)).status).toBe(200);
    await db.update(spaces).set({ status: "archived" }).where(eq(spaces.id, A));
    const r = await go("POST", t);
    expect([r.status, await code(r)]).toEqual([409, "space_archived"]);
    expect((await go("GET", t)).status).toBe(200);
    expect(ran).toEqual(["POST", "GET"]);
    // a non-member learns nothing about the space: 403 as before, not 409
    const other = await go("POST", await signIn("apple"));
    expect([other.status, await code(other)]).toEqual([403, "forbidden"]);
    // management routes (they name `or` and touch no data) still work, so the space can be set straight and reopened
    expect((await put(A, await idOf("google"), { roles: ["viewer"] }, t)).status).toBe(200);
    expect((await call("PATCH", `/v1/spaces/${A}`, { token: t, body: { status: "active" } })).status).toBe(200);
    expect((await go("POST", t)).status).toBe(200);
  });
});

describe("roles are global (DEC-071): the Roles page decides what a role may do, in every space alike", () => {
  /** A role made on the Roles page (its key is its id) holding `perms`. */
  const role = async (name: string, ...perms: string[]) => {
    const id = Bun.randomUUIDv7();
    await db.insert(roles).values({ id, key: id, name });
    if (perms.length) await db.insert(rolePermissions).values(perms.map((permission) => ({ roleId: id, permission })));
    return id;
  };
  /** A data route guarded by one space permission (unmatch.work), noting whether it ran. */
  const work = () => {
    const app = api().use(guard).post("/v1/spaces/:spaceId/data", ({ ctx }) => ({ roles: ctx.space!.roles, can: [...ctx.space!.can].sort() }), { guard: { space: SPACE_ACTION.work } });
    return (token: string, s = A) => request(app, `/v1/spaces/${s}/data`, { method: "POST", headers: { "X-Internal-Token": process.env.INTERNAL_API_TOKEN!, Authorization: `Bearer ${token}` } });
  };

  it("GET …/roles lists every role but the locked Superadmin, name A–Z, each with the space permissions it holds; any member or space.view reads it", async () => {
    const lead = await role("Settlement lead", "unmatch.work", "user.view");
    await member(A, await idOf("viewer"), "viewer");
    const page = (await (await get(`/v1/spaces/${A}/roles?pageSize=100`, await signIn("viewer"))).json()) as Page<SpaceRoleDto>;
    expect(page.items.map((r) => r.name)).not.toContain("Superadmin");
    expect(page.items.map((r) => r.name)).toEqual([...page.items.map((r) => r.name)].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
    // an app permission the role also holds is not a space permission
    expect(page.items.find((r) => r.key === lead) as unknown).toEqual({ key: lead, name: "Settlement lead", can: ["unmatch.work"] });
    expect(page.items.find((r) => r.key === "operator")!.can as string[]).toContain("unmatch.work");
    expect(((await (await get(`/v1/spaces/${A}/roles?q=settle`, sa)).json()) as Page<SpaceRoleDto>).items.map((r) => r.name)).toEqual(["Settlement lead"]);
    expect((await get(`/v1/spaces/${A}/roles`, await signIn("google"))).status).toBe(403);
    expect((await get(`/v1/spaces/${A}/roles?sort=key`)).status).toBe(400);
    expect((await get(`/v1/spaces/${A}/roles`)).status).toBe(401);
  });

  it("an operations role: source.pull starts a pull, source.rollback_pull rolls one back, neither needs source.connect (owner, 10 Dec)", async () => {
    const viewer = await idOf("viewer");
    const none = Bun.randomUUIDv7();
    const run = (t: string) => call("POST", `/v1/spaces/${A}/sources/${none}/run`, { token: t, body: {} });
    const back = (t: string) => call("POST", `/v1/spaces/${A}/sources/${none}/pulls/${none}/rollback`, { token: t });
    const create = (t: string) => call("POST", `/v1/spaces/${A}/sources/connection-test`, { token: t, body: {} });
    // past the guard an unknown source is 404; before it, 403
    await put(A, viewer, { roles: [await role("Puller", "source.pull")] }, sa);
    let t = await signIn("viewer");
    expect([(await run(t)).status, (await back(t)).status, (await create(t)).status]).toEqual([404, 403, 403]);
    await put(A, viewer, { roles: [await role("Roller", "source.rollback_pull")] }, sa);
    t = await signIn("viewer");
    expect([(await run(t)).status, (await back(t)).status, (await create(t)).status]).toEqual([403, 404, 403]);
    await put(A, viewer, { roles: ["operator"] }, sa);
    t = await signIn("viewer");
    expect([(await run(t)).status, (await back(t)).status]).toEqual([403, 403]);
    await put(A, viewer, { roles: ["source_admin"] }, sa);
    t = await signIn("viewer");
    expect([(await run(t)).status, (await back(t)).status]).toEqual([404, 404]);
  });

  it("a role made on the Roles page is given in a space by its key; the member does what it holds there, and only there", async () => {
    const lead = await role("Settlement lead", "unmatch.work");
    const viewer = await idOf("viewer");
    const set = (await (await put(A, viewer, { roles: [lead, "viewer"] }, sa)).json()) as SpaceMemberDto;
    expect([set.roles, set.roleNames]).toEqual([["viewer", lead], ["Viewer", "Settlement lead"]]);
    const t = await signIn("viewer");
    const go = work();
    const r = await go(t);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ roles: ["viewer", lead], can: ["inbox.view", "monitoring.view", "report.view", "unmatch.work"] });
    // the same person is no member of CTOP: the role opens nothing there
    expect((await go(t, B)).status).toBe(403);
    const row = ((await (await get("/v1/spaces", t)).json()) as Page<SpaceRowDto>).items;
    expect(row.map((x) => [x.code, x.roleNames, x.can])).toEqual([["treasury", ["Viewer", "Settlement lead"], ["inbox.view", "monitoring.view", "report.view", "unmatch.work"]]]);
  });

  it("a permission taken from a role, or given to it, applies to every member on the next request", async () => {
    const lead = await role("Settlement lead");
    await member(A, await idOf("viewer"), lead as SpaceRole);
    const t = await signIn("viewer");
    const go = work();
    expect((await go(t)).status).toBe(403);
    await db.insert(rolePermissions).values({ roleId: lead, permission: "unmatch.work" });
    expect((await go(t)).status).toBe(200);
    await db.delete(rolePermissions).where(eq(rolePermissions.roleId, lead));
    expect((await go(t)).status).toBe(403);
    // still a member: reads stay
    expect((await get(`/v1/spaces/${A}`, t)).status).toBe(200);
  });

  it("a role held on the Users page opens no space: its space permissions act only through a membership", async () => {
    const lead = await role("Settlement lead", "unmatch.work", "member.manage");
    const google = await idOf("google");
    await db.insert(userRoles).values({ userId: google, roleId: lead });
    const t = await signIn("google");
    expect((await work()(t)).status).toBe(403);
    expect((await get(`/v1/spaces/${A}`, t)).status).toBe(403);
    expect((await put(A, await idOf("apple"), { roles: ["viewer"] }, t)).status).toBe(403);
    expect(await listCodes(t)).toEqual([]);
  });

  it("a key that is no role is 400 and nothing changes; the locked Superadmin can't be given in a space", async () => {
    const viewer = await idOf("viewer");
    const [locked] = await db.select({ key: roles.key }).from(roles).where(eq(roles.locked, true));
    for (const keys of [["nope"], ["viewer", Bun.randomUUIDv7()], [locked!.key]]) {
      const r = await put(A, viewer, { roles: keys }, sa);
      expect([r.status, await code(r)]).toEqual([400, "bad_request"]);
    }
    expect(await rolesIn(A, viewer)).toEqual([]);
  });

  it("member.manage on any role manages members; source.connect on any role needs space.manage to grant or remove", async () => {
    const lead = await role("Settlement lead", "member.manage");
    const feeder = await role("Feeder", "source.connect");
    const [viewer, apple] = [await idOf("viewer"), await idOf("apple")];
    await member(A, viewer, lead as SpaceRole);
    const t = await signIn("viewer");
    expect((await put(A, apple, { roles: ["operator"] }, t)).status).toBe(200);
    const r = await put(A, apple, { roles: ["operator", feeder] }, t);
    expect([r.status, await code(r)]).toEqual([403, "forbidden"]);
    expect((await put(A, apple, { roles: ["operator", feeder] }, sa)).status).toBe(200);
    expect([(await del(A, apple, t)).status, (await put(A, apple, { roles: ["operator"] }, t)).status]).toEqual([403, 403]);
    // the space's only manager can't drop the role that manages, whatever its name
    const last = await put(A, viewer, { roles: ["viewer"] }, t);
    expect([last.status, await code(last)]).toEqual([409, "last_space_admin"]);
    expect(await rolesIn(A, viewer)).toEqual([lead]);
  });
});

describe("a Superadmin (owner rule, 22 Nov: does everything, opens everything)", () => {
  it("lists every space with every role, opens one's data without being a member; a space that doesn't exist is 403", async () => {
    const su = await signIn("superadmin");
    expect(await listCodes(su)).toEqual([["ctop", [...SPACE_ROLES]], ["treasury", [...SPACE_ROLES]]]);
    expect(((await (await get(`/v1/spaces/${A}`, su)).json()) as SpaceRowDto).roles).toEqual([...SPACE_ROLES]);
    expect((await get(`/v1/spaces/${A}/recons`, su)).status).toBe(200);
    expect((await get(`/v1/spaces/${A}/sources`, su)).status).toBe(200);
    expect((await get(`/v1/spaces/${Bun.randomUUIDv7()}/recons`, su)).status).toBe(403);
  });
});
