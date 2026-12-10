// Port of apps/web/src/app/api/roles/rbac-routes.test.ts against /v1/roles, /v1/permissions and /v1/users/roles.
// Not ported: the csrf-token case (the web checks CSRF, Task 9). Role ids are UUIDs now: `idOf` looks them up by name.
import { beforeEach, describe, expect, it } from "bun:test";
import type { Page } from "@starterkit/shared/contracts/common";
import type { PermissionDto, RoleDetailDto, RoleDto } from "@starterkit/shared/contracts/rbac";
import { PERMISSIONS, type PermissionName } from "@starterkit/shared/permissions";
import { and, asc, eq, sql } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { holdTx, lockWaiters, rows } from "../../../../../test/helpers/db";
import { db } from "../../../../kernel/db";
import { activity } from "../../../audit";
import { spaceMembers, spaces } from "../../../spaces";
import { users } from "../../../users";
import { permissions, rolePermissions, roles as roleTable, userRoles } from "../../schema"; // tests name a helper `roles`

const code = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;
const idOf = async (name: string): Promise<string> => (await rows(db.select({ id: roleTable.id }).from(roleTable).where(eq(roleTable.name, name))))[0].id;
const roleNames = async (): Promise<string[]> => (await db.select({ name: roleTable.name }).from(roleTable).orderBy(roleTable.name)).map((r) => r.name);
const permsOf = async (id: string): Promise<string[]> =>
  (await db.select({ permission: rolePermissions.permission }).from(rolePermissions).innerJoin(permissions, eq(permissions.name, rolePermissions.permission))
    .where(eq(rolePermissions.roleId, id)).orderBy(permissions.position)).map((r) => r.permission);
/** Activity written by this test (beforeEach empties the table). */
const acts = async (action?: string): Promise<{ action: string; targetType: string; targetId: string; targetLabel: string; before: unknown; after: unknown }[]> =>
  db.select({ action: activity.action, targetType: activity.targetType, targetId: activity.targetId, targetLabel: activity.targetLabel, before: activity.before, after: activity.after })
    .from(activity).where(action === undefined || action === "" ? undefined : eq(activity.action, action)).orderBy(asc(activity.at), asc(activity.id));

/** A role "Custom" with exactly `perms`, the only role of `username`. */
async function giveOnlyRole(username: string, perms: PermissionName[]) {
  const id = Bun.randomUUIDv7();
  await db.insert(roleTable).values({ id, name: "Custom" });
  if (perms.length) await db.insert(rolePermissions).values(perms.map((permission) => ({ roleId: id, permission })));
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.username, username));
  await db.delete(userRoles).where(eq(userRoles.userId, u!.id));
  await db.insert(userRoles).values({ userId: u!.id, roleId: id });
  return id;
}

/** Fills the catalog with `audit.x<i>` names up to `total`. */
async function fillCatalog(total: number) {
  const n = await db.$count(permissions);
  await db.insert(permissions).values(Array.from({ length: total - n }, (_, i) => ({ name: `audit.x${i + 1}`, position: n + i + 1 })));
}

/** Every role after the system and demo seeds, name A–Z: the app's, and the seven built-in space roles (DEC-071; Viewer is both). */
const ALL_ROLES = ["Admin", "Approver", "Config checker", "Config maker", "Maker", "Open API admin", "Open API operator", "Operator", "Reviewer", "Source admin", "Space admin", "Superadmin", "Viewer"];
/** Viewer as seeded: the demo's app rights, then the built-in role's space rights (catalog order). */
const VIEWER = ["user.view", "audit.view", "inbox.view", "report.view", "monitoring.view"];

let sa: string;
it("permission modules use OR within the group, AND with search, and validate all raw selections before guard", async () => {
  await resetData();
  const token = await signIn("superadmin");
  const response = await call("GET", "/v1/permissions?module=user&module=project&q=view", { token });
  expect(response.status).toBe(200);
  const result = (await response.json()) as Page<PermissionDto>;
  expect(result.items.map((item: { name: string }) => item.name).sort()).toEqual(["project.view", "user.view"]);
  expect(result.total).toBe(2);
  for (const query of ["module=user&module=unknown", Array(51).fill("module=user").join("&")]) expect((await call("GET", `/v1/permissions?${query}`)).status).toBe(400);
});
beforeEach(async () => {
  await resetData();
  await db.delete(activity);
  sa = await signIn("superadmin");
});

const get = (path: string, token?: string) => call("GET", path, { token });
const create = (body: unknown, token = sa) => call("POST", "/v1/roles", { token, body });
const patch = async (name: string, body: unknown, token = sa) => call("PATCH", `/v1/roles/${await idOf(name)}`, { token, body });
const del = async (name: string, token = sa) => call("DELETE", `/v1/roles/${await idOf(name)}`, { token });
const rolePage = async (qs = "") => (await (await get(`/v1/roles?${qs}`, sa)).json()) as Page<RoleDto>;
const roles = async (qs = "pageSize=100") => (await rolePage(qs)).items;
const permPage = async (qs = "") => (await (await get(`/v1/permissions?${qs}`, sa)).json()) as Page<PermissionDto>;
const perms = async (qs = "pageSize=100") => (await permPage(qs)).items;
const addPerms = (body: unknown, token = sa) => call("POST", "/v1/permissions", { token, body });
const roleOptions = async (token: string) => ((await (await get("/v1/users/roles", token)).json()) as Page<{ name: string }>).items.map((r) => r.name);

describe("GET /v1/roles and /v1/roles/{id}", () => {
  it("needs a session and role.view; Admin and Viewer don't have it", async () => {
    expect((await get("/v1/roles")).status).toBe(401);
    expect((await get("/v1/roles", await signIn("admin"))).status).toBe(403);
    expect((await get("/v1/roles", await signIn("viewer"))).status).toBe(403);
  });

  it("lists roles as a page, name A–Z by default, with user counts that match the users", async () => {
    const page = await rolePage();
    expect(page).toMatchObject({ total: ALL_ROLES.length, page: 1, pageSize: 15 });
    expect(page.items.map((r) => r.name)).toEqual(ALL_ROLES);
    for (const r of page.items) {
      const n = await db.$count(userRoles, eq(userRoles.roleId, r.id));
      expect(r.userCount).toBe(n);
    }
    expect(page.items.find((r) => r.name === "Superadmin")).toMatchObject({ id: await idOf("Superadmin"), locked: true, permissions: [...PERMISSIONS] });
  });

  it("sorts by permissions and users, searches the name, pages past the end empty", async () => {
    expect((await roles("sort=-permissions")).map((r) => r.name).slice(0, 2)).toEqual(["Superadmin", "Admin"]);
    const byUsers = await roles("sort=users");
    expect(byUsers.map((r) => r.userCount)).toEqual([...byUsers.map((r) => r.userCount)].sort((a, b) => a - b));
    expect((await roles("q=ADM")).map((r) => r.name)).toEqual(["Admin", "Open API admin", "Source admin", "Space admin", "Superadmin"]);
    expect(await rolePage("page=2")).toMatchObject({ items: [], total: ALL_ROLES.length, page: 2 });
  });

  it("q with % and _ matches literally", async () => {
    await create({ name: "50% off_x" });
    await create({ name: "50 offsx" });
    expect((await roles("q=50%25")).map((r) => r.name)).toEqual(["50% off_x"]);
    expect((await roles("q=_x")).map((r) => r.name)).toEqual(["50% off_x"]);
    expect((await perms("q=%25")).length).toBe(0);
  });

  it.each([["pageSize=10"], ["page=1001"], ["sort=locked"], ["sort=-userCount"]])("rejects %s with 400 before the guard", async (qs) => {
    expect((await get(`/v1/roles?${qs}`)).status).toBe(400);
  });

  it("GET one role, 404 for an unknown id", async () => {
    expect(await (await get(`/v1/roles/${await idOf("Viewer")}`, sa)).json()).toMatchObject({ name: "Viewer", key: "viewer", permissions: VIEWER });
    for (const id of [Bun.randomUUIDv7(), "role-nope", "1"]) {
      const r = await get(`/v1/roles/${id}`, sa);
      expect(r.status).toBe(404);
      expect(await code(r)).toBe("not_found");
    }
  });

  it("/v1/users/roles (user.view) answers the same names from the same source", async () => {
    await create({ name: "Auditor" });
    expect(await roleOptions(await signIn("viewer"))).toEqual([...ALL_ROLES, "Auditor"].sort());
    expect((await get("/v1/users/roles?q=VIEW", await signIn("viewer"))).status).toBe(200);
    expect((await get("/v1/users/roles?sort=id", sa)).status).toBe(400);
    expect((await get("/v1/users/roles")).status).toBe(401);
  });
});

describe("POST /v1/roles", () => {
  it("Admin gets 403 and nothing is created", async () => {
    expect((await create({ name: "Auditor" }, await signIn("admin"))).status).toBe(403);
    expect(await roleNames()).toHaveLength(ALL_ROLES.length);
  });

  it("creates an empty role, 201, one activity entry", async () => {
    const r = await create({ name: "  Auditor " });
    expect(r.status).toBe(201);
    const dto = (await r.json()) as RoleDto;
    expect(dto).toMatchObject({ name: "Auditor", locked: false, permissions: [], userCount: 0 });
    expect(await idOf("Auditor")).toBe(dto.id);
    const a = await acts("role.create");
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ targetType: "role", targetId: dto.id, targetLabel: "Auditor", after: { name: "Auditor", added: [], removed: [] } });
  });

  it("a taken name (case-insensitive) is 409 duplicate; a bad name or unknown permission is 400", async () => {
    expect(await code(await create({ name: "admin" }))).toBe("duplicate");
    expect((await create({ name: "A" })).status).toBe(400);
    expect((await create({ name: "Ok", permissions: ["user.fly"] })).status).toBe(400);
    expect((await call("POST", "/v1/roles", { token: sa, body: null })).status).toBe(400);
    expect(await roleNames()).toHaveLength(ALL_ROLES.length);
  });

  it("a taken name with permissions answers 409 from the unique index and writes nothing (no role, permissions or activity)", async () => {
    const grants = await db.$count(rolePermissions);
    const r = await create({ name: "VIEWER", permissions: ["user.view"] });
    expect(r.status).toBe(409);
    expect(await code(r)).toBe("duplicate");
    expect(await roleNames()).toHaveLength(ALL_ROLES.length);
    expect(await db.$count(rolePermissions)).toBe(grants);
    expect(await acts("role.create")).toEqual([]);
  });

  it("can't create a role carrying a permission the actor lacks", async () => {
    await giveOnlyRole("admin", ["role.view", "role.create"]);
    const admin = await signIn("admin");
    expect((await create({ name: "Ops", permissions: ["role.view"] }, admin)).status).toBe(201);
    expect(await code(await create({ name: "Ops2", permissions: ["user.delete"] }, admin))).toBe("forbidden");
  });
});

describe("PATCH /v1/roles/{id}", () => {
  it("Superadmin is 409 superadmin_locked, even for the Superadmin user", async () => {
    const r = await patch("Superadmin", { name: "Root" });
    expect(r.status).toBe(409);
    expect(await code(r)).toBe("superadmin_locked");
    expect(await roleNames()).toContain("Superadmin");
  });

  it("Admin without role.edit is 403 and the role is unchanged", async () => {
    expect((await patch("Viewer", { remove: ["user.view"] }, await signIn("admin"))).status).toBe(403);
    expect(await permsOf(await idOf("Viewer"))).toEqual(VIEWER);
  });

  it("unknown permission or bad body is 400; unknown id is 404; taken name is 409", async () => {
    expect((await patch("Viewer", { add: ["audit.create"] })).status).toBe(400);
    expect((await patch("Viewer", { add: ["user.edit"], remove: ["user.edit"] })).status).toBe(400);
    expect((await patch("Viewer", { permissions: ["user.view"] })).status).toBe(400);
    expect((await patch("Viewer", { name: "" })).status).toBe(400);
    expect((await call("PATCH", `/v1/roles/${Bun.randomUUIDv7()}`, { token: sa, body: { name: "X1" } })).status).toBe(404);
    expect((await call("PATCH", "/v1/roles/1", { token: sa, body: { name: "X1" } })).status).toBe(404);
    expect(await code(await patch("Viewer", { name: "ADMIN" }))).toBe("duplicate");
  });

  it("no escalation: adding or removing a permission the actor lacks is 403; held ones go through", async () => {
    await giveOnlyRole("admin", ["role.view", "role.edit", "user.view"]);
    const admin = await signIn("admin");
    // Viewer = user.view + audit.view; the actor lacks audit.view and user.delete
    expect(await code(await patch("Viewer", { add: ["user.delete"] }, admin))).toBe("forbidden");
    expect(await code(await patch("Viewer", { remove: ["audit.view"] }, admin))).toBe("forbidden");
    // checked on what is asked, even when it would change nothing
    expect(await code(await patch("Viewer", { add: ["audit.view"] }, admin))).toBe("forbidden");
    expect(await permsOf(await idOf("Viewer"))).toEqual(VIEWER);
    const ok = await patch("Viewer", { add: ["role.view"], remove: ["user.view"] }, admin);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as RoleDto).permissions).toEqual(["role.view", "audit.view", "inbox.view", "report.view", "monitoring.view"]);
  });

  it("after PATCH, userCount, PermissionDto.roles and the users' own permissions agree", async () => {
    const before = (await roles()).find((r) => r.name === "Viewer")!.userCount;
    const dto = (await (await patch("Viewer", { add: ["user.create", "user.view"] })).json()) as RoleDto;
    expect(dto.userCount).toBe(before);
    expect((await perms()).find((p) => p.name === "user.create")!.roles).toContain("Viewer");
    expect((await perms()).find((p) => p.name === "user.view")!.roles).toEqual(["Admin", "Approver", "Maker", "Superadmin", "Viewer"]);
    const [entry] = await acts("role.update");
    expect(entry).toMatchObject({ targetType: "role", targetId: await idOf("Viewer"), targetLabel: "Viewer", before: { name: "Viewer" }, after: { name: "Viewer", added: ["user.create"], removed: [] } });
  });

  it("rename carries the users along: same count, new name on their records and in the role list", async () => {
    const count = (await roles()).find((r) => r.name === "Viewer")!.userCount;
    const viewer = await signIn("viewer");
    const dto = (await (await patch("Viewer", { name: "Reader" })).json()) as RoleDto;
    expect(dto).toMatchObject({ name: "Reader", userCount: count });
    expect((await db.select({ one: sql`1` }).from(userRoles).innerJoin(roleTable, eq(roleTable.id, userRoles.roleId)).where(eq(roleTable.name, "Viewer")))).toHaveLength(0);
    // a renamed role still grants its permissions on the next request
    expect(await roleOptions(viewer)).toEqual([...ALL_ROLES.filter((r) => r !== "Viewer"), "Reader"].sort());
  });

  it("removing a permission takes effect on the holder's next request", async () => {
    await giveOnlyRole("admin", ["role.view", "role.edit"]);
    const admin = await signIn("admin");
    expect((await get("/v1/roles", admin)).status).toBe(200);
    expect((await patch("Custom", { remove: ["role.view", "role.edit"] })).status).toBe(200);
    expect((await get("/v1/roles", admin)).status).toBe(403);
  });
});

describe("the actor's permissions are read inside the transaction", () => {
  // guard (fresh per request) already passed with the permission held; the revoke commits while the PATCH waits for the role lock.
  it("a PATCH that was waiting on the role lock can't add a permission revoked from the actor meanwhile", async () => {
    const custom = await giveOnlyRole("admin", ["role.view", "role.edit", "user.view", "user.create"]);
    const admin = await signIn("admin");
    const viewer = await idOf("Viewer");
    const holder = await holdTx((tx) => tx.select({ one: sql`1` }).from(roleTable).where(eq(roleTable.id, viewer)).for("update"));
    try {
      const pending = call("PATCH", `/v1/roles/${viewer}`, { token: admin, body: { add: ["user.create"] } });
      if (!(await lockWaiters(1, "%for update%"))) throw new Error("the PATCH never waited on the role lock");
      await holder.commit((tx) => tx.delete(rolePermissions).where(and(eq(rolePermissions.roleId, custom), eq(rolePermissions.permission, "user.create"))));
      expect(await code(await pending)).toBe("forbidden");
    } finally {
      await holder.rollback().catch(() => {});
    }
    expect(await permsOf(await idOf("Viewer"))).toEqual(VIEWER);
    expect(await acts("role.update")).toHaveLength(0);
  });
  // ponytail: no POST variant: POST /roles locks no row the test could hold, so the race can't be staged deterministically.
});

describe("PATCH applies add/remove to the current set", () => {
  it("concurrent revoke is not undone by a stale save that adds another permission", async () => {
    // two pages loaded Viewer = user.view + audit.view; the first revokes audit.view
    expect((await patch("Viewer", { remove: ["audit.view"] })).status).toBe(200);
    // the stale page only added user.create; it must not send audit.view back
    const dto = (await (await patch("Viewer", { add: ["user.create"] })).json()) as RoleDto;
    expect(dto.permissions).toEqual(["user.view", "user.create", "inbox.view", "report.view", "monitoring.view"]);
    expect((await acts("role.update")).at(-1)!.after).toEqual({ name: "Viewer", added: ["user.create"], removed: [] });
  });

  it("two concurrent PATCH add/remove on one role keep both changes", async () => {
    const id = await idOf("Viewer");
    const rs = await Promise.all([
      call("PATCH", `/v1/roles/${id}`, { token: sa, body: { add: ["role.delete"] } }),
      call("PATCH", `/v1/roles/${id}`, { token: sa, body: { remove: ["audit.view"] } }),
      call("PATCH", `/v1/roles/${id}`, { token: sa, body: { add: ["permission.create"] } }),
    ]);
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await permsOf(id)).toEqual(["user.view", "role.view", "role.delete", "permission.view", "permission.create", "inbox.view", "report.view", "monitoring.view"]);
    const changes = (await acts("role.update")).map((a) => a.after as { added: string[]; removed: string[] });
    expect(changes.flatMap((c) => c.removed)).toEqual(["audit.view"]);
    expect(changes.flatMap((c) => c.added).sort()).toEqual(["permission.create", "permission.view", "role.delete", "role.view"]);
  });

  it("activity records only the effective change", async () => {
    await patch("Viewer", { add: ["user.view", "user.edit"], remove: ["role.view"] });
    expect((await acts("role.update"))[0]!.after).toEqual({ name: "Viewer", added: ["user.edit"], removed: [] });
  });

  it("a PATCH that changes nothing is 200 with the role and writes no activity", async () => {
    for (const body of [{}, { name: "Viewer" }, { add: ["user.view"] }, { remove: ["role.view"] }]) {
      const r = await patch("Viewer", body);
      expect(r.status).toBe(200);
      expect(((await r.json()) as RoleDto).permissions).toEqual(VIEWER);
    }
    expect(await acts()).toHaveLength(0);
  });

  it("the Superadmin name can't be taken by create or rename (409 duplicate)", async () => {
    expect(await code(await create({ name: "Superadmin" }))).toBe("duplicate");
    expect(await code(await create({ name: "superadmin" }))).toBe("duplicate");
    expect(await code(await patch("Viewer", { name: "SUPERADMIN" }))).toBe("duplicate");
    expect(await roleNames()).toHaveLength(ALL_ROLES.length);
  });
});

describe("DELETE /v1/roles/{id}", () => {
  it("a role someone holds in a space is 409 role_in_use too, and its memberCount says how many people (DEC-071)", async () => {
    const id = ((await (await create({ name: "Settlement lead" })).json()) as RoleDto).id;
    expect((await roles()).find((r) => r.id === id)).toMatchObject({ key: id, userCount: 0, memberCount: 0 });
    const [space] = await db.select({ id: spaces.id }).from(spaces).limit(1);
    const people = await db.select({ id: users.id }).from(users).limit(2);
    await db.insert(spaceMembers).values(people.map((u) => ({ spaceId: space!.id, userId: u.id, role: id })));
    expect((await roles()).find((r) => r.id === id)!.memberCount).toBe(2);
    const r = await del("Settlement lead");
    expect([r.status, await code(r)]).toEqual([409, "role_in_use"]);
    await db.delete(spaceMembers).where(eq(spaceMembers.role, id));
    expect((await del("Settlement lead")).status).toBe(200);
    // a built-in space role keeps its slug as its key, whatever it is renamed to
    expect((await (await patch("Operator", { name: "Ops" })).json()) as RoleDto).toMatchObject({ name: "Ops", key: "operator" });
  });

  it("Superadmin is 409 superadmin_locked; a role in use is 409 role_in_use; Admin is 403", async () => {
    expect((await del("Viewer", await signIn("admin"))).status).toBe(403);
    expect(await code(await del("Superadmin"))).toBe("superadmin_locked");
    const r = await del("Viewer");
    expect(r.status).toBe(409);
    expect(await code(r)).toBe("role_in_use");
    expect(await roleNames()).toContain("Viewer");
  });

  it("deletes an unused role with one activity entry; then 404", async () => {
    const { id } = (await (await create({ name: "Temp", permissions: ["user.view"] })).json()) as RoleDto;
    expect((await call("DELETE", `/v1/roles/${id}`, { token: sa })).status).toBe(200);
    expect(await roleNames()).not.toContain("Temp");
    expect((await acts("role.delete"))[0]).toMatchObject({ targetId: id, targetLabel: "Temp", before: { name: "Temp", permissions: ["user.view"] } });
    expect((await call("DELETE", `/v1/roles/${id}`, { token: sa })).status).toBe(404);
  });
});

describe("/v1/permissions", () => {
  it("GET needs permission.view; lists the catalog with the roles holding each", async () => {
    expect((await get("/v1/permissions")).status).toBe(401);
    expect((await get("/v1/permissions", await signIn("admin"))).status).toBe(403);
    expect(await permPage()).toMatchObject({ total: PERMISSIONS.length, page: 1, pageSize: 15 });
    const list = await perms();
    expect(list.map((p) => p.name)).toEqual([...PERMISSIONS]); // default sort: catalog (module) order
    expect(list.every((p) => p.id === p.name)).toBe(true);
    expect(list.find((p) => p.name === "role.edit")!.roles).toEqual(["Superadmin"]);
    expect(list.find((p) => p.name === "audit.view")!.roles).toEqual(["Admin", "Approver", "Maker", "Superadmin", "Viewer"]);
  });

  it("filters by module, searches the name, sorts by name and action", async () => {
    expect((await perms("module=role")).map((p) => p.name)).toEqual(["role.view", "role.create", "role.edit", "role.delete"]);
    expect((await perms("q=CREATE")).map((p) => p.name)).toEqual(PERMISSIONS.filter((p) => p.endsWith(".create")));
    const byName = (await perms("sort=-name")).map((p) => p.name);
    expect(byName).toEqual([...byName].sort().reverse());
    expect((await perms("module=user&sort=action")).map((p) => p.name)).toEqual(["user.create", "user.delete", "user.edit", "user.view"]);
  });

  it.each([["module=billing"], ["pageSize=7"], ["sort=roles"]])("GET rejects %s with 400 before the guard", async (qs) => {
    expect((await get(`/v1/permissions?${qs}`)).status).toBe(400);
  });

  it.each([[["foo"]], [["billing.view"]], [["user."]], [["User.view"]], [["user.view.x"]], [["user.vi ew"]], [[]], [null]])("POST %j is 400", async (names) => {
    expect((await addPerms({ names })).status).toBe(400);
  });

  it("POST is 400 when the catalog would pass 500 names; nothing is added", async () => {
    await fillCatalog(499);
    expect((await addPerms({ names: ["audit.one", "audit.two"] })).status).toBe(400);
    expect(await db.$count(permissions)).toBe(499);
    expect((await addPerms({ names: ["audit.one", "user.view"] })).status).toBe(200);
    expect(await db.$count(permissions)).toBe(500);
  });

  it("concurrent POSTs can't pass 500 names", async () => {
    await fillCatalog(498);
    const rs = await Promise.all(["a", "b", "c", "d"].map((s) => addPerms({ names: [`audit.${s}1`, `audit.${s}2`] })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 400)).toHaveLength(3);
    expect(await db.$count(permissions)).toBe(500);
  });

  it("POST needs permission.create; adds new names, skips existing ones, logs only the added", async () => {
    await giveOnlyRole("admin", ["permission.view"]);
    expect((await addPerms({ names: ["audit.export"] }, await signIn("admin"))).status).toBe(403);
    const r = await addPerms({ names: ["audit.export", "user.view", "audit.export"] });
    expect(await r.json()).toEqual({ created: ["audit.export"], skipped: ["user.view"] });
    // Superadmin holds every permission: a new name joins it at once (so it can be granted onward, see below).
    expect((await perms()).find((p) => p.name === "audit.export")).toEqual({ id: "audit.export", name: "audit.export", roles: ["Superadmin"], roleCount: 1 });
    expect((await perms()).at(-1)!.name).toBe("audit.export"); // new names go after the current last
    const entries = await acts("permission.create");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ targetId: "audit.export", targetLabel: "audit.export", after: { created: ["audit.export"] } });
  });
});

describe("names added to the catalog can be granted", () => {
  it("a new name is held by Superadmin at once and can be granted to a role, which then lists it", async () => {
    expect((await addPerms({ names: ["user.export"] })).status).toBe(200);
    expect(await permsOf(await idOf("Superadmin"))).toContain("user.export");
    const r = await patch("Admin", { add: ["user.export"] });
    expect(r.status).toBe(200);
    expect(((await r.json()) as RoleDto).permissions).toContain("user.export");
    expect(await permsOf(await idOf("Admin"))).toContain("user.export");
    const created = await call("POST", "/v1/roles", { token: sa, body: { name: "Exporter", permissions: ["user.export"] } });
    expect(created.status).toBe(201);
    expect(((await created.json()) as RoleDto).permissions).toEqual(["user.view", "user.export"]); // its module's view comes with it
  });

  it("a role's page reads the whole catalog with it (GET and PATCH /v1/roles/{id}), the added names after the app's", async () => {
    await addPerms({ names: ["user.export"] });
    const got = (await (await get(`/v1/roles/${await idOf("Viewer")}`, sa)).json()) as RoleDetailDto;
    expect(got.catalog).toEqual([...PERMISSIONS, "user.export"]);
    const patched = (await (await patch("Viewer", { add: ["user.export"] })).json()) as RoleDetailDto;
    expect(patched.catalog).toEqual([...PERMISSIONS, "user.export"]);
    expect(patched.permissions).toContain("user.export");
  });

  it("a well-formed name that isn't in the catalog is 400 and changes nothing", async () => {
    const r = await patch("Admin", { add: ["user.export"] });
    expect(r.status).toBe(400);
    expect(await code(r)).toBe("bad_request");
    expect(await permsOf(await idOf("Admin"))).not.toContain("user.export");
    expect((await call("POST", "/v1/roles", { token: sa, body: { name: "Exporter", permissions: ["user.export"] } })).status).toBe(400);
    expect(await roleNames()).not.toContain("Exporter");
  });

  it("no escalation: an actor whose role lacks the new name can't grant it", async () => {
    await addPerms({ names: ["user.export"] });
    await giveOnlyRole("admin", ["role.view", "role.edit", "user.view"]);
    const r = await patch("Viewer", { add: ["user.export"] }, await signIn("admin"));
    expect(r.status).toBe(403);
    expect(await permsOf(await idOf("Viewer"))).not.toContain("user.export");
  });
});

describe("a module's view comes with its other actions", () => {
  it("create and PATCH add the module's view when any other action of it is on; removing view alone keeps it", async () => {
    const c = await create({ name: "Editors", permissions: ["user.edit", "permission.create"] });
    expect(((await c.json()) as RoleDto).permissions).toEqual(["user.view", "user.edit", "permission.view", "permission.create"]);
    const p = await patch("Editors", { add: ["role.delete"], remove: ["user.view"] });
    expect(((await p.json()) as RoleDto).permissions).toEqual(["user.view", "user.edit", "role.view", "role.delete", "permission.view", "permission.create"]);
    expect((await acts("role.update")).at(-1)!.after).toEqual({ name: "Editors", added: ["role.view", "role.delete"], removed: [] });
  });

  it("the implied view counts for the escalation check", async () => {
    await giveOnlyRole("admin", ["role.view", "role.create", "audit.view", "user.edit"]);
    expect(await code(await create({ name: "Editors", permissions: ["user.edit"] }, await signIn("admin")))).toBe("forbidden"); // would carry user.view
  });
});

describe("PermissionDto: role names are capped", () => {
  it("roles lists at most 10 names, A–Z; roleCount is the real number", async () => {
    for (let i = 0; i < 12; i++) await create({ name: `Readers ${String(i).padStart(2, "0")}`, permissions: ["audit.view"] });
    const p = (await perms()).find((x) => x.name === "audit.view")!;
    expect(p.roleCount).toBe(17);
    expect(p.roles).toEqual(["Admin", "Approver", "Maker", "Readers 00", "Readers 01", "Readers 02", "Readers 03", "Readers 04", "Readers 05", "Readers 06"]);
  });
});

describe("role names in lookups are case-insensitive", () => {
  it("a rename that only changes letter case is allowed and moves the holders", async () => {
    expect((await patch("Viewer", { name: "VIEWER" })).status).toBe(200);
    const [row] = await rows(db.select({ name: roleTable.name }).from(users).innerJoin(userRoles, eq(userRoles.userId, users.id)).innerJoin(roleTable, eq(roleTable.id, userRoles.roleId))
      .where(eq(users.username, "viewer")));
    expect(row.name).toBe("VIEWER");
  });
});
