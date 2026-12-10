import { describe, expect, it } from "bun:test";
import { builtInCan, SPACE_ROLES, type SpaceCan } from "@starterkit/shared/spaces";
import { canManageMembers, connectRoleChanged, inRoleOrder, isSpaceRole } from "../../rules";

const can = (...names: string[]) => new Set(names as SpaceCan[]);

describe("canManageMembers", () => {
  it("a member whose roles hold member.manage, or anyone with space.manage", () => {
    expect(canManageMembers(can("member.manage"), false)).toBe(true);
    expect(canManageMembers(new Set(builtInCan("operator", "space_admin")), false)).toBe(true);
    expect(canManageMembers(can(), true)).toBe(true);
  });

  it("no other permission manages members: every built-in role but Space admin, as seeded", () => {
    expect(canManageMembers(can(), false)).toBe(false);
    expect(canManageMembers(new Set(builtInCan(...SPACE_ROLES.filter((r) => r !== "space_admin"))), false)).toBe(false);
    // a role key is not a permission
    expect(canManageMembers(can("space_admin"), false)).toBe(false);
  });
});

describe("isSpaceRole", () => {
  it("the seven built-in keys, nothing else", () => {
    expect(SPACE_ROLES).toEqual(["space_admin", "source_admin", "config_maker", "config_checker", "operator", "reviewer", "viewer"]);
    expect(SPACE_ROLES.every(isSpaceRole)).toBe(true);
    for (const x of ["Space_Admin", "admin", "", " viewer", null, undefined, 1, ["viewer"], "toString", "constructor"]) expect(isSpaceRole(x)).toBe(false);
  });
});

describe("connectRoleChanged", () => {
  const connects = new Set(["source_admin", "0190-custom"]);
  it("true only when a role that connects sources is gained or lost", () => {
    expect(connectRoleChanged([], ["source_admin"], connects)).toBe(true);
    expect(connectRoleChanged(["source_admin", "viewer"], ["viewer"], connects)).toBe(true);
    expect(connectRoleChanged(["viewer"], ["viewer", "0190-custom"], connects)).toBe(true);
    expect(connectRoleChanged(["source_admin"], ["source_admin", "viewer"], connects)).toBe(false);
    expect(connectRoleChanged(["viewer"], ["space_admin", "operator"], connects)).toBe(false);
    expect(connectRoleChanged([], [], connects)).toBe(false);
  });
  it("no role connects sources: nothing is ever gained or lost", () => {
    expect(connectRoleChanged([], ["source_admin"], new Set())).toBe(false);
  });
});

describe("inRoleOrder", () => {
  it("the built-in keys first in their order, then the others by key, each once; nothing → []", () => {
    expect(inRoleOrder(["viewer", "zz", "space_admin", "aa", "viewer"])).toEqual(["space_admin", "viewer", "aa", "zz"]);
    expect(inRoleOrder(null)).toEqual([]);
  });
});
