import { builtInCan } from "@starterkit/shared/spaces";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.SESSION_SECRET = "s".repeat(40);
  process.env.INTERNAL_API_TOKEN = "i".repeat(40);
});
const jar = vi.hoisted(() => new Map<string, string>());
const path = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined), set: () => undefined }),
  headers: async () => new Headers(path.value ? { "x-pathname": path.value } : {}),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  notFound: () => { throw new Error("not-found"); },
}));

import type { PermissionName } from "@starterkit/shared/permissions";
import { fakeApi, pathOf, sealCookie, TEST_CSRF, TEST_TOKEN } from "@/test/session";
import { guardedTitle, requirePagePermission, spaceDataPage, spacePageRefused, workflowAccess } from "./page-guard";

const user = { id: "0199f0a0-0000-7000-8000-000000000001", name: "Viewer User", username: "viewer", email: "viewer@example.com" };
/** The API's /v1/auth/context: `perms` for TEST_TOKEN, 401 for any other bearer. */
const contextApi = (perms: PermissionName[]) => fakeApi((r) => (r.headers.get("authorization") === `Bearer ${TEST_TOKEN}`
  ? Response.json({ user, permissions: perms })
  : Response.json({ error: { code: "unauthenticated", message: "Sign in to continue." } }, { status: 401 })));

beforeEach(() => {
  jar.clear();
  path.value = null;
});
afterEach(() => vi.unstubAllGlobals());

describe("requirePagePermission", () => {
  it("no session → sign-in that returns to the requested internal path, without asking the API", async () => {
    const seen = contextApi([]);
    path.value = "/users?page=2";
    await expect(requirePagePermission("user.view")).rejects.toThrow("redirect:/login?next=%2Fusers%3Fpage%3D2");
    await sealCookie(jar, { challenge: "pending" }); // a sign-in waiting for its second factor is not signed in
    await expect(requirePagePermission(null)).rejects.toThrow(/^redirect:/);
    expect(seen).toEqual([]);
  });

  it("external, traversal or missing paths fall back to plain /login", async () => {
    for (const p of ["//evil.com", "/\\evil", "/a/..//evil", null]) {
      path.value = p;
      await expect(requirePagePermission(null), String(p)).rejects.toThrow(/^redirect:\/login$/);
    }
  });

  it("a session the API no longer knows (ended, expired, user deactivated: 401) → sign-in", async () => {
    contextApi(["user.view"]);
    await sealCookie(jar, { token: "ended", csrf: TEST_CSRF });
    await expect(requirePagePermission(null)).rejects.toThrow(/^redirect:/);
  });

  it("the API down → an error, not the sign-in page", async () => {
    fakeApi(() => Response.json({ error: { code: "internal", message: "x" } }, { status: 500 }));
    await sealCookie(jar);
    await expect(requirePagePermission(null)).rejects.toThrow("auth context answered 500");
  });

  it("missing permission → not found", async () => {
    contextApi(["user.view", "audit.view"]);
    await sealCookie(jar);
    await expect(requirePagePermission("role.create")).rejects.toThrow("not-found");
  });

  it("allowed: the API's user and permissions, the cookie's csrf token; one context call with the session token", async () => {
    const seen = contextApi(["user.view", "audit.view"]);
    await sealCookie(jar);
    expect(await requirePagePermission("user.view")).toEqual({ user, perms: ["user.view", "audit.view"], csrf: TEST_CSRF });
    expect(seen.map(pathOf)).toEqual(["/v1/auth/context"]);
  });
});

describe("spaceDataPage", () => {
  it("a space's sources and below need a role in it; members, other pages and look-alikes don't", () => {
    for (const p of ["/spaces/s-1/sources", "/spaces/s-1/sources/x", "/spaces/s-1/sources?tab=quarantine"]) expect(spaceDataPage(p), p).toBe(true);
    for (const p of ["/spaces/s-1/members", "/spaces", "/sources", "/spaces/s-1/sourcesx", "/users/sources"]) expect(spaceDataPage(p), p).toBe(false);
  });
});

describe("workflows without a role in the space (the API's or: workflow.view / workflow.manage)", () => {
  const member = { roles: ["viewer"], can: builtInCan("viewer") }, admin = { roles: ["space_admin"], can: builtInCan("space_admin") }, outsider = { roles: [], can: [] }; // outsider: a space.view holder
  it("the frame lets a workflow.view holder into a space's workflows they can't open, nothing else of it", () => {
    for (const p of ["/spaces/s-1/workflows", "/spaces/s-1/workflows/w-1", "/spaces/s-1/workflows?page=2"]) {
      expect(spacePageRefused(p, null, ["workflow.view"]), p).toBe(false);
      expect(spacePageRefused(p, null, ["workflow.manage"]), p).toBe(true); // the API's reads need workflow.view
      expect(spacePageRefused(p, null, []), p).toBe(true);
    }
    for (const p of ["/spaces/s-1/members", "/spaces/s-1/workflowsx", "/spaces/s-1/recons"]) expect(spacePageRefused(p, null, ["workflow.view"]), p).toBe(true);
    expect(spacePageRefused("/spaces/s-1/sources", outsider, ["workflow.view"])).toBe(true);
    expect(spacePageRefused("/spaces/s-1/sources", member, [])).toBe(false);
    expect(spacePageRefused("/spaces/s-1/members", outsider, [])).toBe(false);
  });
  it("reads: any member or workflow.view; edits: a member whose roles hold SPACE_ACTION.editWorkflows or workflow.manage, who also reads", () => {
    expect(workflowAccess(null, [])).toEqual({ read: false, manage: false });
    expect(workflowAccess(outsider, [])).toEqual({ read: false, manage: false });
    expect(workflowAccess(null, ["workflow.view"])).toEqual({ read: true, manage: false });
    expect(workflowAccess(null, ["workflow.view", "workflow.manage"])).toEqual({ read: true, manage: true });
    expect(workflowAccess(null, ["workflow.manage"])).toEqual({ read: false, manage: false });
    expect(workflowAccess(member, [])).toEqual({ read: true, manage: false });
    expect(workflowAccess(member, ["workflow.manage"])).toEqual({ read: true, manage: true });
    expect(workflowAccess(admin, [])).toEqual({ read: true, manage: true });
  });
});

describe("guardedTitle", () => {
  it("names the page only for a viewer who may open it", async () => {
    contextApi(["user.view", "audit.view"]);
    await sealCookie(jar);
    path.value = "/roles";
    expect(await guardedTitle("Roles")).toEqual({ title: "Page not found" });
    path.value = "/users/x/edit";
    expect(await guardedTitle("Edit user")).toEqual({ title: "Page not found" });
    path.value = "/users?page=2";
    expect(await guardedTitle("Users")).toEqual({ title: "Users" });
    contextApi(["role.view"]);
    path.value = "/roles";
    expect(await guardedTitle("Roles")).toEqual({ title: "Roles" });
  });
});
