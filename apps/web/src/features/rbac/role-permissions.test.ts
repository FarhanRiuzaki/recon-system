import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@starterkit/ui/ui/tooltip";
import { MODULES, PERMISSIONS } from "@starterkit/shared/permissions";
import type { Edit } from "@/lib/shared/matrix";
import { RolePermissions } from "./role-permissions";

const render = (value: string[], o: { allowed?: string[]; onChange?: (e: Edit) => void } = {}) =>
  renderToStaticMarkup(h(TooltipProvider, null, h(RolePermissions, {
    label: "Permissions of Operator", value: new Set(value), catalog: [...PERMISSIONS], allowed: o.allowed ? new Set(o.allowed) : undefined, onChange: o.onChange,
  })));
const box = (html: string, name: string) => new RegExp(`<button[^>]*role="checkbox"[^>]*aria-label="${name}"[^>]*>`).exec(html)?.[0] ?? "";

describe("RolePermissions: a role's permissions by menu group and module (DEC-071)", () => {
  it("groups in the sidebar's order, a card per module with where it applies, every permission once in words with its name", () => {
    const html = render(["unmatch.work"], { onChange: () => {} });
    expect([...html.matchAll(/<h3[^>]*>([^<]+)<\/h3>/g)].map((m) => m[1])).toEqual(["Work", "Setup", "Import", "Space", "Access", "Audit", "Other"]);
    expect(html.match(/role="checkbox"/g)!.length).toBe(PERMISSIONS.length + MODULES.length); // one per permission, one per module
    for (const p of PERMISSIONS) expect(html, p).toContain(`>${p}<`);
    expect(html).toContain("Roll back a run");
    expect(html).toContain("Per space");
    expect(html).toContain("All spaces");
    expect(box(html, "Everything in Unmatch")).toContain('aria-checked="mixed"');
    expect(box(html, "Everything in Recons")).toContain('aria-checked="false"');
  });

  it("read-only without onChange; a permission the actor lacks is read-only with the reason", () => {
    expect(box(render(["recon.run"]), "Run a recon now")).toContain('aria-readonly="true"');
    const html = render([], { allowed: ["recon.run"], onChange: () => {} });
    expect(box(html, "Run a recon now")).not.toContain("aria-readonly");
    expect(box(html, "Roll back a run")).toContain('aria-readonly="true"');
    expect(html).toContain("Your role doesn&#x27;t hold this permission");
    // a module the actor holds nothing of can't be switched as a whole
    expect(box(html, "Everything in Sources")).toContain('aria-readonly="true"');
    expect(box(html, "Everything in Recons")).not.toContain("aria-readonly");
  });
});
