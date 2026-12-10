import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@starterkit/ui/ui/tooltip";
import type { SpaceRoleDto } from "@starterkit/shared/contracts/spaces";
import { builtInCan, ROLE_LABEL, SPACE_ROLES, type SpaceCan } from "@starterkit/shared/spaces";
import { RoleChecklist, toggleRole } from "./role-checklist";

const SOURCE_REASON = "Only an app admin can grant or remove a role that connects sources.";
/** The built-in roles as the API lists them, then a role made on the Roles page (its key is its id). */
const OPTIONS: SpaceRoleDto[] = [
  ...SPACE_ROLES.map((r) => ({ key: r, name: ROLE_LABEL[r], can: builtInCan(r) })),
  { key: "0190-custom", name: "Settlement lead", can: ["unmatch.work", "member.manage"] as string[] as SpaceCan[] },
];
const role = (key: string) => OPTIONS.find((o) => o.key === key)!;
const render = (value: string[], canSourceAdmin: boolean, lockedSpaceAdmin = false, options: SpaceRoleDto[] | "loading" = OPTIONS) =>
  renderToStaticMarkup(h(TooltipProvider, null, h(RoleChecklist, { legend: "Roles in Treasury", options: options === "loading" ? undefined : options, value, onChange: () => {}, canSourceAdmin, lockedSpaceAdmin })));
/** The checkbox button of the role named `name` (its aria-label). */
const box = (html: string, name: string) => new RegExp(`<button[^>]*role="checkbox"[^>]*aria-label="${name}"[^>]*>`).exec(html)?.[0] ?? "";

describe("RoleChecklist (Figma 01 Dialog/Change roles; roles of the Roles page, DEC-071)", () => {
  it("one checkbox per role the API lists, in its order, each with what it changes in a space, the legend and the caption", () => {
    const html = render(["operator"], true);
    expect([...html.matchAll(/role="checkbox"[^>]*aria-label="([^"]+)"/g)].map((m) => m[1])).toEqual(OPTIONS.map((o) => o.name));
    expect(html).toContain("Roles in Treasury");
    expect(html).toContain("Reads the space"); // Viewer
    expect(html).toContain("Changes Unmatch, Members"); // the custom role
    expect(html).toContain("What each role can do is set on the Roles page and is the same in every space.");
    expect(box(html, "Operator")).toContain('aria-checked="true"');
    expect(box(html, "Viewer")).toContain('aria-checked="false"');
  });

  it("while the roles load it says so; no role yet says when they appear", () => {
    expect(render([], true, false, "loading")).toContain("Loading roles…");
    expect(render([], true, false, [])).toContain("Roles appear here once one is created on the Roles page.");
  });

  it("without space.manage, a role that connects sources is read-only with its reason, and stays checked when the member holds it", () => {
    const off = render(["source_admin", "viewer"], false);
    expect(box(off, "Source admin")).toContain('aria-readonly="true"');
    expect(box(off, "Source admin")).toContain('aria-checked="true"');
    expect(off).toContain(SOURCE_REASON);
    expect(box(render([], false), "Source admin")).toContain('aria-checked="false"');
    const on = render(["source_admin"], true);
    expect(box(on, "Source admin")).not.toContain("aria-readonly");
    expect(on).not.toContain(SOURCE_REASON);
  });

  it("toggling never changes a locked role; the rest toggle in the list's order", () => {
    const opts = { canSourceAdmin: false, lockedSpaceAdmin: false };
    const t = (value: string[], key: string, l = opts) => toggleRole(value, role(key), OPTIONS, l);
    expect(t(["source_admin", "viewer"], "source_admin")).toEqual(["source_admin", "viewer"]);
    expect(t(["viewer"], "source_admin")).toEqual(["viewer"]);
    expect(t(["viewer"], "source_admin", { ...opts, canSourceAdmin: true })).toEqual(["source_admin", "viewer"]);
    expect(t(["space_admin", "viewer"], "space_admin", { ...opts, lockedSpaceAdmin: true })).toEqual(["space_admin", "viewer"]);
    expect(t(["space_admin", "viewer"], "space_admin")).toEqual(["viewer"]);
    expect(t(["viewer"], "operator")).toEqual(["operator", "viewer"]);
    expect(t(["viewer"], "0190-custom")).toEqual(["viewer", "0190-custom"]);
    // a role the list no longer offers stays in the set: the server's check answers for it
    expect(t(["gone", "viewer"], "operator")).toEqual(["operator", "viewer", "gone"]);
  });

  it("the space's only manager: their one role that manages members is checked and read-only, saying why; with two such roles either can go", () => {
    const html = render(["space_admin", "reviewer"], true, true);
    expect(box(html, "Space admin")).toContain('aria-checked="true"');
    expect(box(html, "Space admin")).toContain('aria-readonly="true"');
    expect(html).toContain("A space needs at least one active member who can manage its members.");
    expect(box(render(["space_admin"], true), "Space admin")).not.toContain("aria-readonly");
    const two = render(["space_admin", "0190-custom"], true, true);
    expect(box(two, "Space admin")).not.toContain("aria-readonly");
    expect(box(two, "Settlement lead")).not.toContain("aria-readonly");
  });
});
