// Spaces: the space scope of a transaction (row level security), a user's roles in a space, and the logic of
// /v1/spaces*: 404 → rules → change → activity entry, in one transaction per change.
import type { Page } from "@starterkit/shared/contracts/common";
import type {
  CreateSpaceBody, SetSpaceMemberBody, SpaceCandidateDto, SpaceCandidateListQuery, SpaceDto, SpaceListQuery, SpaceMemberDto, SpaceMemberListQuery,
  SpaceRoleDto, SpaceRoleListQuery, SpaceRowDto, SpaceStatus, UpdateSpaceBody, UserSpaceDto, UserSpaceListQuery,
} from "@starterkit/shared/contracts/spaces";
import { SPACE_ACTION, SPACE_ROLES, type SpaceCan } from "@starterkit/shared/spaces";
import { isSpacePermission, isSuperadmin, SUPERADMIN_ROLE } from "@starterkit/shared/permissions";
import { and, eq, exists, ilike, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { db, type InTx, type Tx } from "../../kernel/db";
import { ApiError, errorDetail, isUniqueViolation, notFound } from "../../kernel/errors";
import { ensureSpaceRoot } from "../../kernel/inbox-root";
import { log } from "../../kernel/log";
import { xactLock } from "../../kernel/locks";
import { likeEscape, one, pageQuery, sortSql } from "../../kernel/pagination";
import { isUuid } from "../../kernel/parse";
import { recordActivity } from "../audit";
import { actorPermissions, type Ctx } from "../auth";
import { permissions, rolePermissions, roles } from "../rbac";
import { users } from "../users";
import { canManageMembers, connectRoleChanged, inRoleOrder } from "./rules";
import { spaceMembers, spaces } from "./schema";

/**
 * Runs `fn` in a transaction on `on` that sees only rows of `spaceIds` in tables whose policy is
 * `recon_space_visible(space_id)` (drizzle/0007_space_rls.sql, 0008). `userId` null (a job) sets app.user_id to ''.
 * A job handler passes `workerDb` (kernel/worker-db.ts) as `on`; this module never imports it, so the API process
 * never opens the worker pool. The settings are transaction-local: once it ends, the pooled connection is back to ''
 * and sees nothing. Ids must be UUIDs: they travel comma-joined, so a comma in one would add a space.
 */
export function withSpace<T>(scope: { spaceIds: string[]; userId: string | null }, fn: (tx: InTx) => Promise<T>, on: Tx = db): Promise<T> {
  if (!scope.spaceIds.every(isUuid) || (scope.userId !== null && !isUuid(scope.userId))) {
    return Promise.reject(new Error("withSpace: space and user ids must be UUIDs"));
  }
  return on.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.space_ids', ${scope.spaceIds.join(",")}, true), set_config('app.user_id', ${scope.userId ?? ""}, true)`);
    return fn(tx);
  });
}

/**
 * The roles `userId` holds in `spaceId` (their keys, inRoleOrder); [] = not a member. A plain read, no row lock: a
 * member change re-reads it after the space-admin lock (memberChange).
 */
export async function spaceRolesOf(tx: Tx, userId: string, spaceId: string): Promise<string[]> {
  const rows = await tx.select({ role: spaceMembers.role }).from(spaceMembers)
    .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, userId)));
  return inRoleOrder(rows.map((r) => r.role));
}

/** What a member may do in a space: their roles there and the space permissions those roles hold (DEC-071). */
export type SpaceAccess = { roles: string[]; can: Set<SpaceCan> };

/**
 * `userId`'s access in `spaceId`, read per request by the space guard: the roles they hold there and those roles'
 * space permissions as the Roles page has them now, so a role edit or a removed member applies on the next request.
 * No roles = not a member.
 */
export async function spaceAccessOf(tx: Tx, userId: string, spaceId: string): Promise<SpaceAccess> {
  const rows = await tx.select({ role: spaceMembers.role, permission: rolePermissions.permission }).from(spaceMembers)
    .innerJoin(roles, eq(roles.key, spaceMembers.role)).leftJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, userId)));
  return { roles: inRoleOrder(rows.map((r) => r.role)), can: new Set(spaceCan(rows.map((r) => r.permission))) };
}

/** A Superadmin's access in every space that exists (owner rule, 22 Nov): every built-in role's key, every space permission of the catalog. */
export async function fullSpaceAccess(tx: Tx): Promise<SpaceAccess> {
  const all = await tx.select({ name: permissions.name }).from(permissions);
  return { roles: [...SPACE_ROLES], can: new Set(spaceCan(all.map((p) => p.name))) };
}

/** Space `spaceId` is archived (false for no such space: the guard has answered 403 for it already). */
export async function isSpaceArchived(tx: Tx, spaceId: string): Promise<boolean> {
  const [r] = await tx.select({ status: spaces.status }).from(spaces).where(eq(spaces.id, spaceId));
  return r?.status === "archived";
}

/** The names of spaces `ids`, by id (the owner of a source shared to another space). */
export async function spaceNames(tx: Tx, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  return new Map((await tx.select({ id: spaces.id, name: spaces.name }).from(spaces).where(inArray(spaces.id, [...new Set(ids)]))).map((r) => [r.id, r.name]));
}

const NOW = sql`now()`;
const DUPLICATE = () => new ApiError("duplicate", "Another space already has this code. Use a different one.");

type Row = typeof spaces.$inferSelect;
const dto = (r: Row): SpaceDto => ({
  id: r.id, code: r.code, name: r.name, status: r.status as SpaceStatus, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});
const inOrder = inRoleOrder;
/**
 * Every role by its key (roles are few, one read per answer): `names(keys)` = the roles' names in the order of the
 * keys (an answer's `roleNames`), `can(keys)` = the space permissions those roles hold together.
 */
async function roleBook(tx: Tx): Promise<{ names: (keys: readonly string[]) => string[]; can: (keys: readonly string[]) => SpaceCan[] }> {
  const rows = await tx.select({ key: roles.key, name: roles.name, permission: rolePermissions.permission })
    .from(roles).leftJoin(rolePermissions, eq(rolePermissions.roleId, roles.id));
  const names = new Map<string, string>(), held = new Map<string, string[]>();
  for (const r of rows) {
    names.set(r.key, r.name);
    if (r.permission) held.set(r.key, [...(held.get(r.key) ?? []), r.permission]);
  }
  return { names: (keys) => keys.map((k) => names.get(k) ?? k), can: (keys) => spaceCan(keys.flatMap((k) => held.get(k) ?? [])) };
}

/** The space permissions among catalog names, sorted: the one place a held permission becomes a SpaceCan. */
function spaceCan(names: readonly (string | null)[] | null | undefined): SpaceCan[] {
  return [...new Set((names ?? []).filter((n): n is string => !!n && isSpacePermission(n)))].sort() as SpaceCan[];
}

/**
 * One page of spaces (GET /v1/spaces) with the caller's roles in each and what those roles let them do there (`can`):
 * the spaces they are a member of, or every space with `space.view` (a space without a role still gives no access to
 * its data). A Superadmin sees every space with full access (isSuperadmin). Name A–Z unless `sort` says otherwise.
 */
export async function spacePage(ctx: Ctx, q: SpaceListQuery): Promise<Page<SpaceRowDto>> {
  const mine = db.select({ spaceId: spaceMembers.spaceId, roles: sql<string[]>`array_agg(${spaceMembers.role})`.as("roles") })
    .from(spaceMembers).where(eq(spaceMembers.userId, ctx.user.id)).groupBy(spaceMembers.spaceId).as("mine");
  const like = q.q?.trim() ? `%${likeEscape(q.q.trim())}%` : null;
  const all = isSuperadmin(ctx.user.roles) ? await fullSpaceAccess(db) : null;
  const book = await roleBook(db);
  const where = and(
    like ? or(ilike(spaces.code, like), ilike(spaces.name, like)) : undefined,
    all || ctx.perms.has("space.view") ? undefined : isNotNull(mine.spaceId),
  );
  return pageQuery({
    rows: db.select({ s: spaces, roles: mine.roles }).from(spaces).leftJoin(mine, eq(mine.spaceId, spaces.id)).where(where).$dynamic(),
    count: db.select(one).from(spaces).leftJoin(mine, eq(mine.spaceId, spaces.id)).where(where).$dynamic(),
    orderBy: sortSql(q.sort, { name: sql`lower(${spaces.name})`, createdAt: spaces.createdAt }, "name", spaces.id),
    query: q,
    map: (r) => {
      const keys = inOrder(r.roles);
      return all ? { ...dto(r.s), roles: all.roles, roleNames: [SUPERADMIN_ROLE], can: [...all.can].sort() } : { ...dto(r.s), roles: keys, roleNames: book.names(keys), can: book.can(keys) };
    },
  });
}

/**
 * The spaces whose data the caller may read, by name, with their roles there: those they hold a role in, or every
 * space for a Superadmin (DEC-051, with every role); `space.view` alone gives none (no data access). The recon
 * dashboard's scope. ponytail: unbounded, spaces are few; page it if a fleet holds hundreds.
 */
export async function viewerSpaces(ctx: Ctx): Promise<{ id: string; name: string; roles: string[]; can: Set<SpaceCan> }[]> {
  const all = isSuperadmin(ctx.user.roles) ? await fullSpaceAccess(db) : null;
  const mine = sql<string[] | null>`array_agg(${spaceMembers.role}) filter (where ${spaceMembers.role} is not null)`;
  const book = all ? null : await roleBook(db);
  const rows = await db.select({ id: spaces.id, name: spaces.name, roles: mine })
    .from(spaces).leftJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.userId, ctx.user.id)))
    .groupBy(spaces.id, spaces.name).orderBy(sql`lower(${spaces.name})`, spaces.id);
  return rows.flatMap((r) => (all ? [{ id: r.id, name: r.name, roles: all.roles, can: all.can }]
    : r.roles?.length ? [{ id: r.id, name: r.name, roles: inOrder(r.roles), can: new Set(book!.can(r.roles)) }] : []));
}

/** New space without members; the code is unique ignoring letter case. */
export async function createSpace(ctx: Ctx, b: CreateSpaceBody): Promise<SpaceDto> {
  const s = await db.transaction(async (tx) => {
    let row: Row;
    try {
      [row] = await tx.insert(spaces).values({ id: Bun.randomUUIDv7(), code: b.code, name: b.name }).returning() as [Row];
    } catch (e) {
      throw isUniqueViolation(e) ? DUPLICATE() : e; // the only unique key a new id can hit is lower(code)
    }
    const s = dto(row);
    await recordActivity(tx, ctx, { action: "space.create", target: { type: "space", id: s.id, label: s.name }, after: s });
    return s;
  });
  // its inbox root (Inbox files, owner 25 Nov), after the commit; a failure is logged and the janitor makes it later
  await ensureSpaceRoot(s.code).catch((err: unknown) => log.warn({ err: errorDetail(err), space: s.id }, "inbox root not made"));
  return s;
}

/** Space `id`, row-locked when `forUpdate`; 404 when missing. */
async function spaceRow(tx: Tx, id: string, forUpdate = false): Promise<Row> {
  const q = tx.select().from(spaces).where(eq(spaces.id, id));
  const [r] = forUpdate ? await q.for("update") : await q;
  if (!r) throw notFound("space");
  return r;
}

/** Changes the fields sent; one `space.update` entry with the changed fields only. Nothing to change → the space, no entry. */
export async function updateSpace(ctx: Ctx, id: string, b: UpdateSpaceBody): Promise<SpaceDto> {
  return db.transaction(async (tx) => {
    const cur = dto(await spaceRow(tx, id, true));
    const keys = (["name", "status"] as const).filter((k) => b[k] !== undefined && b[k] !== cur[k]);
    if (!keys.length) return cur;
    const pick = (o: Pick<SpaceDto, "name" | "status">) => Object.fromEntries(keys.map((k) => [k, o[k]]));
    const after = pick({ name: b.name ?? cur.name, status: b.status ?? cur.status });
    const [row] = await tx.update(spaces).set({ ...after, updatedAt: NOW }).where(eq(spaces.id, id)).returning() as [Row];
    const s = dto(row);
    await recordActivity(tx, ctx, { action: "space.update", target: { type: "space", id, label: s.name }, before: pick(cur), after });
    return s;
  });
}

/** Space `spaceId` exists (any status). */
export async function spaceExists(tx: Tx, spaceId: string): Promise<boolean> {
  return (await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).limit(1)).length > 0;
}

/** Space `id` with the caller's roles in it and what they let them do (GET /v1/spaces/:spaceId; none when let in through `space.view`); 404 when missing. */
export async function spaceDetail(ctx: Ctx, id: string): Promise<SpaceRowDto> {
  const access = ctx.space!;
  const roleNames = isSuperadmin(ctx.user.roles) ? [SUPERADMIN_ROLE] : (await roleBook(db)).names(access.roles);
  return { ...dto(await spaceRow(db, id)), roles: [...access.roles], roleNames, can: [...access.can].sort() };
}

/**
 * One page of the roles a member can be given (GET /v1/spaces/:spaceId/roles): every role of the Roles page but the
 * locked Superadmin (it opens every space already), each with the space permissions it holds; name A–Z.
 */
export async function spaceRolePage(spaceId: string, q: SpaceRoleListQuery): Promise<Page<SpaceRoleDto>> {
  await spaceRow(db, spaceId);
  const like = q.q?.trim() ? `%${likeEscape(q.q.trim())}%` : null;
  const where = and(eq(roles.locked, false), like ? ilike(roles.name, like) : undefined);
  const rp = db.select({ roleId: rolePermissions.roleId, held: sql<string[]>`array_agg(${rolePermissions.permission})`.as("held") })
    .from(rolePermissions).groupBy(rolePermissions.roleId).as("rp");
  return pageQuery({
    rows: db.select({ key: roles.key, name: roles.name, can: rp.held }).from(roles).leftJoin(rp, eq(rp.roleId, roles.id)).where(where).$dynamic(),
    count: db.select(one).from(roles).where(where).$dynamic(),
    orderBy: sortSql(q.sort, { name: sql`lower(${roles.name})` }, "name", roles.id),
    query: q,
    map: (r) => ({ key: r.key, name: r.name, can: spaceCan(r.can) }),
  });
}

/** The member fields that come from the user's account, `lastSignInAt` = `last_login_at` (a function: `users` is another module's export). */
const memberUser = () => ({ userId: users.id, name: users.name, username: users.username, active: users.isActive, lastSignInAt: users.lastLoginAt });
const iso = (d: Date | null) => d?.toISOString() ?? null;

/** `q` (trimmed) as a name-or-username match. */
const nameOrUsername = (q: string | undefined) => {
  const like = q?.trim() ? `%${likeEscape(q.trim())}%` : null;
  return like ? or(ilike(users.name, like), ilike(users.username, like)) : undefined;
};

/** One page of a space's members (404 for no such space), each with every role they hold there; name A–Z. */
export async function memberPage(spaceId: string, q: SpaceMemberListQuery): Promise<Page<SpaceMemberDto>> {
  await spaceRow(db, spaceId);
  const named = (await roleBook(db)).names;
  const where = and(eq(spaceMembers.spaceId, spaceId), nameOrUsername(q.q));
  return pageQuery({
    rows: db.select({ ...memberUser(), roles: sql<string[]>`array_agg(${spaceMembers.role})` })
      .from(spaceMembers).innerJoin(users, eq(users.id, spaceMembers.userId)).where(where).groupBy(users.id).$dynamic(),
    count: db.select(one).from(spaceMembers).innerJoin(users, eq(users.id, spaceMembers.userId)).where(where).groupBy(users.id).$dynamic(),
    orderBy: sortSql(q.sort, { name: sql`lower(${users.name})` }, "name", users.id),
    query: q,
    map: (r) => ({ ...r, roles: inOrder(r.roles), roleNames: named(inOrder(r.roles)), lastSignInAt: iso(r.lastSignInAt) }),
  });
}

/** One page of the app's users (404 for no such space), each marked `member` when they hold a role in the space; name A–Z. */
export async function candidatePage(spaceId: string, q: SpaceCandidateListQuery): Promise<Page<SpaceCandidateDto>> {
  await spaceRow(db, spaceId);
  const where = nameOrUsername(q.q);
  const member = exists(db.select(one).from(spaceMembers).where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, users.id))));
  return pageQuery({
    rows: db.select({ userId: users.id, name: users.name, username: users.username, active: users.isActive, member: sql<boolean>`${member}` })
      .from(users).where(where).$dynamic(),
    count: db.select(one).from(users).where(where).$dynamic(),
    orderBy: sortSql(q.sort, { name: sql`lower(${users.name})` }, "name", users.id),
    query: q,
    map: (r) => r,
  });
}

/** One page of the spaces `userId` is a member of (404 for no such user), each with every role they hold there; name A–Z. */
export async function userSpacePage(userId: string, q: UserSpaceListQuery): Promise<Page<UserSpaceDto>> {
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId));
  if (!user) throw notFound("user");
  const named = (await roleBook(db)).names;
  const where = eq(spaceMembers.userId, userId);
  return pageQuery({
    rows: db.select({ spaceId: spaces.id, code: spaces.code, name: spaces.name, status: spaces.status, roles: sql<string[]>`array_agg(${spaceMembers.role})` })
      .from(spaceMembers).innerJoin(spaces, eq(spaces.id, spaceMembers.spaceId)).where(where).groupBy(spaces.id).$dynamic(),
    count: db.select(one).from(spaceMembers).innerJoin(spaces, eq(spaces.id, spaceMembers.spaceId)).where(where).groupBy(spaces.id).$dynamic(),
    orderBy: sortSql(q.sort, { name: sql`lower(${spaces.name})` }, "name", spaces.id),
    query: q,
    map: (r) => ({ ...r, status: r.status as SpaceStatus, roles: inOrder(r.roles), roleNames: named(inOrder(r.roles)) }),
  });
}

/** The keys of the roles that hold space permission `permission` now. */
const rolesWith = (tx: Tx, permission: string) => tx.select({ key: roles.key }).from(roles)
  .innerJoin(rolePermissions, eq(rolePermissions.roleId, roles.id)).where(eq(rolePermissions.permission, permission));

/**
 * Takes the space-admin lock, then reads what the change depends on: the space (404), the user (404), the actor's
 * right to manage members (403, read now: the guard's read may be stale), whether the actor holds `space.manage`, the
 * user's current roles, and which roles manage members and which connect sources as the Roles page has them now.
 */
async function memberChange(tx: Tx, ctx: Ctx, spaceId: string, userId: string) {
  await xactLock(tx, "spaceAdmins");
  const space = await spaceRow(tx, spaceId);
  const [user] = await tx.select(memberUser()).from(users).where(eq(users.id, userId));
  if (!user) throw notFound("user");
  const manage = isSuperadmin(ctx.user.roles) || (await actorPermissions(tx, ctx.user.id)).has("space.manage");
  if (!canManageMembers((await spaceAccessOf(tx, ctx.user.id, spaceId)).can, manage)) throw new ApiError("forbidden");
  const keys = async (permission: string) => new Set((await rolesWith(tx, permission)).map((r) => r.key));
  return { space, user, manage, roles: await spaceRolesOf(tx, userId, spaceId), admins: await keys(SPACE_ACTION.manageMembers), connects: await keys(SPACE_ACTION.connectSource) };
}

const CONNECT_ROLE_ONLY = () => new ApiError("forbidden", "Only an administrator with space.manage can grant or remove a role that connects sources.");
const holdsOne = (keys: readonly string[], of: ReadonlySet<string>) => keys.some((k) => of.has(k));

/**
 * 409 when no other active user manages the space's members (holds a role with `member.manage` there; counted under
 * the space-admin lock). Called for an active target only: removing or demoting an inactive one does not lower the count.
 */
async function keepAnAdmin(tx: Tx, spaceId: string, userId: string, admins: ReadonlySet<string>): Promise<void> {
  const [other] = admins.size ? await tx.select(one).from(spaceMembers).innerJoin(users, eq(users.id, spaceMembers.userId))
    .where(and(eq(spaceMembers.spaceId, spaceId), inArray(spaceMembers.role, [...admins]), eq(users.isActive, true), ne(spaceMembers.userId, userId))).limit(1) : [];
  if (!other) throw new ApiError("last_space_admin");
}

/**
 * 409 `last_space_admin`, naming the space (name and code), when deleting or deactivating every user of `userIds` would
 * leave a space with no active member who manages its members (users/service.ts: delete, deactivate, bulk). Takes the
 * space-admin lock first; a caller that also locks user rows takes this lock before them (a member change holds it
 * while its foreign key check share-locks a user row).
 */
export async function assertNotLastSpaceAdmin(tx: Tx, userIds: string[]): Promise<void> {
  await xactLock(tx, "spaceAdmins");
  if (!userIds.length) return;
  const admins = (await rolesWith(tx, SPACE_ACTION.manageMembers)).map((r) => r.key);
  if (!admins.length) return;
  const admin = inArray(spaceMembers.role, admins);
  // The spaces where one of them is an active admin, kept only when every active admin there is one of them.
  const [hit] = await tx.select({ spaceId: spaceMembers.spaceId }).from(spaceMembers).innerJoin(users, eq(users.id, spaceMembers.userId))
    .where(and(admin, eq(users.isActive, true), inArray(spaceMembers.spaceId, tx.select({ id: spaceMembers.spaceId }).from(spaceMembers)
      .where(and(admin, inArray(spaceMembers.userId, userIds))))))
    .groupBy(spaceMembers.spaceId).having(sql`bool_and(${inArray(spaceMembers.userId, userIds)})`).limit(1);
  if (!hit) return;
  const [s] = await tx.select({ code: spaces.code, name: spaces.name }).from(spaces).where(eq(spaces.id, hit.spaceId));
  throw new ApiError("last_space_admin", `This user is the only active member who manages the members of ${s!.name} (${s!.code}). Give another member a role that manages members first.`);
}

/**
 * Replaces the user's role set in the space with roles of the Roles page (their keys; an unknown one or the locked
 * Superadmin is 400); one `space.member_set` entry. The same set → no entry. Gaining or losing a role that connects
 * sources needs `space.manage` (403 for a space admin without it).
 */
export async function setMember(ctx: Ctx, spaceId: string, userId: string, b: SetSpaceMemberBody): Promise<SpaceMemberDto> {
  return db.transaction(async (tx) => {
    const { space, user, manage, roles: before, admins, connects } = await memberChange(tx, ctx, spaceId, userId);
    const next = inOrder(b.roles);
    const known = await tx.select({ key: roles.key, name: roles.name }).from(roles).where(and(inArray(roles.key, next), eq(roles.locked, false)));
    if (known.length !== next.length) throw new ApiError("bad_request", "A role doesn't exist any more, or can't be given in a space. Reload and pick again.");
    const byKey = new Map(known.map((r) => [r.key, r.name]));
    const member = { ...user, lastSignInAt: iso(user.lastSignInAt), roles: next, roleNames: next.map((k) => byKey.get(k)!) };
    if (next.join() === before.join()) return member;
    if (!manage && connectRoleChanged(before, next, connects)) throw CONNECT_ROLE_ONLY();
    if (user.active && holdsOne(before, admins) && !holdsOne(next, admins)) await keepAnAdmin(tx, spaceId, userId, admins);
    const of = and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, userId));
    await tx.delete(spaceMembers).where(of);
    await tx.insert(spaceMembers).values(next.map((role) => ({ spaceId, userId, role })));
    const who = { id: userId, name: user.name };
    await recordActivity(tx, ctx, { action: "space.member_set", target: { type: "space", id: spaceId, label: space.name }, before: { user: who, roles: before }, after: { user: who, roles: next } });
    return member;
  });
}

/**
 * Removes the user from the space (404 when not a member); one `space.member_remove` entry. Removing a member who
 * holds a role that connects sources needs `space.manage`.
 */
export async function removeMember(ctx: Ctx, spaceId: string, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const { space, user, manage, roles: held, admins, connects } = await memberChange(tx, ctx, spaceId, userId);
    if (!held.length) throw notFound("member");
    if (!manage && holdsOne(held, connects)) throw CONNECT_ROLE_ONLY();
    if (user.active && holdsOne(held, admins)) await keepAnAdmin(tx, spaceId, userId, admins);
    await tx.delete(spaceMembers).where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, userId)));
    await recordActivity(tx, ctx, { action: "space.member_remove", target: { type: "space", id: spaceId, label: space.name }, before: { user: { id: userId, name: user.name }, roles: held } });
  });
}
