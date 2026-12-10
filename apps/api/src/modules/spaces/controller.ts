// /v1/spaces*, and GET /v1/users/:id/spaces (this module's data under the users path; `:id`, not `:userId`: the router
// refuses two names for one segment, and /v1/users/:id is the users module's). Query 400 → guard 401/403 (a SpaceGuard:
// 404 for a non-UUID :spaceId, then what the caller's roles in that space hold) → body 400 → 404 → rules → change → activity (the last four
// in service.ts).
import { Elysia } from "elysia";
import { CreateSpaceBody, SetSpaceMemberBody, SpaceCandidateListQuery, SpaceListQuery, SpaceMemberListQuery, SpaceRoleListQuery, UpdateSpaceBody, UserSpaceListQuery } from "@starterkit/shared/contracts/spaces";
import { ANY_MEMBER, SPACE_ACTION } from "@starterkit/shared/spaces";
import { body, idParam } from "../../kernel/parse";
import { guard } from "../auth";
import { candidatePage, createSpace, memberPage, removeMember, setMember, spaceDetail, spacePage, spaceRolePage, updateSpace, userSpacePage } from "./service";

/** The routes of /v1/spaces* and the user's spaces. */
export const spacesController = () =>
  new Elysia()
    .use(guard)
    /** The caller's spaces with their roles in each; every space with `space.view`. */
    .get("/v1/spaces", ({ ctx, query }) => spacePage(ctx, query), { query: SpaceListQuery, guard: null })
    .post("/v1/spaces", async (c) => {
      const s = await createSpace(c.ctx, await body(c, CreateSpaceBody));
      c.set.status = 201;
      return s;
    }, { guard: "space.manage" })
    /** The space with the caller's roles in it ([] when let in through `space.view`, which `space.manage` implies). */
    .get("/v1/spaces/:spaceId", ({ ctx }) => spaceDetail(ctx, ctx.space!.id), { guard: { space: ANY_MEMBER, or: "space.view" } })
    .patch("/v1/spaces/:spaceId", async (c) => updateSpace(c.ctx, c.ctx.space!.id, await body(c, UpdateSpaceBody)), { guard: { space: SPACE_ACTION.manageMembers, or: "space.manage" } })
    /** Who is in the space: management data, readable by `space.view` (which lists the space anyway); no RLS data. */
    .get("/v1/spaces/:spaceId/members", ({ ctx, query }) => memberPage(ctx.space!.id, query), { query: SpaceMemberListQuery, guard: { space: ANY_MEMBER, or: "space.view" } })
    /** The roles a member can be given, with what each lets them do in a space (the role picker and the chips of the Members screen). */
    .get("/v1/spaces/:spaceId/roles", ({ ctx, query }) => spaceRolePage(ctx.space!.id, query), { query: SpaceRoleListQuery, guard: { space: ANY_MEMBER, or: "space.view" } })
    /** The app's users, each marked when already a member: who the Members screen can add. */
    .get("/v1/spaces/:spaceId/candidates", ({ ctx, query }) => candidatePage(ctx.space!.id, query), { query: SpaceCandidateListQuery, guard: { space: SPACE_ACTION.manageMembers, or: "space.manage" } })
    .put("/v1/spaces/:spaceId/members/:userId", async (c) => {
      const b = await body(c, SetSpaceMemberBody);
      return setMember(c.ctx, c.ctx.space!.id, idParam(c.params.userId, "user"), b);
    }, { guard: { space: SPACE_ACTION.manageMembers, or: "space.manage" } })
    .delete("/v1/spaces/:spaceId/members/:userId", async ({ ctx, params }) => {
      await removeMember(ctx, ctx.space!.id, idParam(params.userId, "user"));
      return { ok: true };
    }, { guard: { space: SPACE_ACTION.manageMembers, or: "space.manage" } })
    /** The spaces a user is a member of, with their roles in each (the user detail's Spaces panel). */
    .get("/v1/users/:id/spaces", ({ params, query }) => userSpacePage(idParam(params.id, "user"), query), { query: UserSpaceListQuery, guard: "space.view" });
