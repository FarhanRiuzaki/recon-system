import { describe, expect, it } from "vitest";
import { APP_PERMISSIONS, MODULES, PERMISSIONS } from "./permissions";
import { APP_MODULE_LABEL, APP_PERMISSION_TEXT, PERMISSION_GROUPS, permissionGroups, permissionText } from "./permission-groups";

describe("permissionGroups: a role's page lists every permission once, the way the sidebar lists the pages", () => {
  it("every module is in exactly one group, and every permission of the catalog is listed once", () => {
    const placed = PERMISSION_GROUPS.flatMap((g) => g.modules);
    expect([...placed].sort()).toEqual(MODULES.map((m) => m.key).sort());
    expect(new Set(placed).size).toBe(placed.length);
    const listed = permissionGroups([...PERMISSIONS]).flatMap((g) => g.modules.flatMap((m) => m.permissions.map((p) => p.name)));
    expect([...listed].sort()).toEqual([...PERMISSIONS].sort());
  });
  it("every app permission has its words and every app module its label; a module says whether it applies per space", () => {
    expect(Object.keys(APP_PERMISSION_TEXT).sort()).toEqual([...APP_PERMISSIONS].sort());
    expect(Object.keys(APP_MODULE_LABEL).sort()).toEqual(MODULES.filter((m) => m.scope !== "space").map((m) => m.key).sort());
    const groups = permissionGroups([...PERMISSIONS]);
    const mod = (key: string) => groups.flatMap((g) => g.modules).find((m) => m.key === key)!;
    expect([mod("recon").scope, mod("monitoring").scope, mod("import").scope, mod("user").scope]).toEqual(["space", "space", "app", "app"]);
    expect(groups.map((g) => g.label)).toEqual(["Work", "Setup", "Import", "Space", "Access", "Audit", "Other"]);
    expect(groups.find((g) => g.key === "import")!.modules.map((m) => m.label)).toEqual(["Import monitoring", "Import feeds"]);
  });
  it("a name added on the Permissions page joins its module after the module's own, with its action as its words", () => {
    const audit = permissionGroups([...PERMISSIONS, "audit.export"]).flatMap((g) => g.modules).find((m) => m.key === "audit")!;
    expect(audit.permissions).toEqual([{ name: "audit.view", text: "See the activity log and the sign-in log" }, { name: "audit.export", text: "Export" }]);
    expect(permissionText("recon.rollback")).toBe("Roll back a run");
  });
});
