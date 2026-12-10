import { describe, expect, it } from "vitest";
import { MODULES, SPACE_PERMISSIONS } from "./permissions";
import {
  BUILT_IN_ROLE_ACTIONS, builtInCan, builtInPermissions, mayDo, SPACE_ACTION, SPACE_MODULE_LABEL, SPACE_PERMISSION_TEXT, SPACE_ROLES, type SpaceAction, type SpaceCan,
  spaceRightsText,
} from "./spaces";

const ACTIONS = Object.keys(SPACE_ACTION) as SpaceAction[];

describe("mayDo: the web offers a space action to exactly the members its API guard lets in", () => {
  it("an action is done by whoever holds its permission, and by no one else", () => {
    for (const a of ACTIONS) {
      expect(mayDo([SPACE_ACTION[a] as string as SpaceCan], a), a).toBe(true);
      expect(mayDo([], a), a).toBe(false);
      const others = ACTIONS.filter((o) => SPACE_ACTION[o] !== SPACE_ACTION[a]).map((o) => SPACE_ACTION[o] as string as SpaceCan);
      expect(mayDo(others, a), a).toBe(false);
    }
  });
  it("a role key is not a permission: a member's role names never pass", () => {
    for (const a of ACTIONS) expect(mayDo([...SPACE_ROLES] as string[] as SpaceCan[], a), a).toBe(false);
  });
});

describe("space permissions (DEC-071): one catalog, set on the Roles page", () => {
  it("every space action names a space permission of the catalog, and every one but the members' read is an action", () => {
    const named = new Set<string>(Object.values(SPACE_ACTION));
    for (const p of named) expect(SPACE_PERMISSIONS as readonly string[], p).toContain(p);
    expect([...SPACE_PERMISSIONS].filter((p) => !named.has(p))).toEqual([]);
  });
  it("every space permission has its words and every space module its label", () => {
    expect(Object.keys(SPACE_PERMISSION_TEXT).sort()).toEqual([...SPACE_PERMISSIONS].sort());
    expect(Object.keys(SPACE_MODULE_LABEL).sort()).toEqual(MODULES.filter((m) => m.scope === "space").map((m) => m.key).sort());
  });
  it("the built-in roles are seeded with what the fixed roles could do before: an action goes to the roles its list names", () => {
    for (const a of ACTIONS) for (const r of SPACE_ROLES) expect(mayDo(builtInCan(r), a), `${r} ${a}`).toBe((BUILT_IN_ROLE_ACTIONS[a] as readonly string[]).includes(r));
    expect(builtInPermissions("viewer")).toEqual(["inbox.view", "report.view", "monitoring.view"]);
    expect(mayDo(builtInCan("viewer", "operator"), "work")).toBe(true);
  });
  it("a role's rights in a few words: the modules it changes, in catalog order; none reads", () => {
    expect(spaceRightsText([])).toBe("Reads the space");
    expect(spaceRightsText(["inbox.view", "report.view"])).toBe("Reads the space");
    expect(spaceRightsText(["report.generate", "unmatch.work"])).toBe("Changes Unmatch, Reports");
  });
});
