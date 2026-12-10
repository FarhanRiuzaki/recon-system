// A role's page lists every permission the way the sidebar lists the pages (owner, 10 Dec, DEC-071): the menu group,
// then the module, then each permission in words. Pure data, zod-free (client code imports it as values).
import { isSpacePermission, MODULES, permissionLabel, type PermissionName } from "./permissions";
import { SPACE_MODULE_LABEL, SPACE_PERMISSION_TEXT } from "./spaces";

/** The app modules' names on screen (the space modules': SPACE_MODULE_LABEL). */
export const APP_MODULE_LABEL: Record<string, string> = {
  user: "Users", role: "Roles", permission: "Permissions", audit: "Activity and sign-in logs", project: "Projects", space: "Spaces",
  workflow: "Workflows of every space", integration: "Open API", import: "Import feeds", recon_category: "Recon categories",
};

/** What each app permission lets a user do. */
export const APP_PERMISSION_TEXT: Record<string, string> = {
  "user.view": "See users and their roles",
  "user.create": "Create users",
  "user.edit": "Edit users, their roles and status, reset passwords",
  "user.delete": "Delete users",
  "role.view": "See roles and what they hold",
  "role.create": "Create roles",
  "role.edit": "Rename roles and change what they hold",
  "role.delete": "Delete roles nobody holds",
  "permission.view": "See the permission catalog",
  "permission.create": "Add permissions to the catalog",
  "audit.view": "See the activity log and the sign-in log",
  "project.view": "See projects",
  "project.create": "Create projects",
  "project.edit": "Edit projects",
  "project.delete": "Delete projects",
  "space.view": "See every space and its members, without its data",
  "space.manage": "Create spaces, manage any space's members, grant roles that connect sources",
  "workflow.view": "See the workflows of every space",
  "workflow.manage": "Set up and approve the workflows of every space",
  "integration.view": "See Open API connectors and their calls",
  "integration.manage": "Set up Open API connectors and their secrets",
  "integration.debug": "See a call's full request and response",
  "import.view": "See every feed: monitoring, settings, history and previews",
  "import.manage": "Create and change feeds, connections and staging tables, start runs",
  "recon_category.manage": "Create, rename, reorder and delete Recon categories",
};

/** The role page's groups, in the sidebar's order, each with its modules (MODULES keys) in the order shown. */
export const PERMISSION_GROUPS: readonly { key: string; label: string; modules: readonly string[] }[] = [
  { key: "work", label: "Work", modules: ["unmatch", "version", "report"] },
  { key: "setup", label: "Setup", modules: ["recon", "source", "inbox", "recon_category"] },
  { key: "import", label: "Import", modules: ["monitoring", "import"] },
  { key: "space", label: "Space", modules: ["member", "approval_rule", "space", "workflow"] },
  { key: "access", label: "Access", modules: ["user", "role", "permission", "integration"] },
  { key: "audit", label: "Audit", modules: ["audit"] },
  { key: "other", label: "Other", modules: ["project"] },
];

export type PermissionModule = {
  key: string; label: string;
  /** "space": applies in the spaces where someone is a member with the role; "app": applies to users who hold the role on the Users page. */
  scope: "space" | "app";
  permissions: { name: string; text: string }[];
};

/** The words of a permission: the app's own, or "Action" for a name added on the Permissions page. */
export const permissionText = (name: string): string =>
  (SPACE_PERMISSION_TEXT as Record<string, string>)[name] ?? APP_PERMISSION_TEXT[name] ?? permissionLabel(name.slice(name.indexOf(".") + 1));

/**
 * Every permission of `catalog` (the app's PERMISSIONS plus any added on the Permissions page) by group and module: a
 * module's own actions in MODULES order, then the names added to it in catalog order. A group without a permission is left out.
 */
export function permissionGroups(catalog: readonly string[]): { key: string; label: string; modules: PermissionModule[] }[] {
  return PERMISSION_GROUPS.map((g) => ({
    key: g.key, label: g.label,
    modules: g.modules.flatMap((key): PermissionModule[] => {
      const m = MODULES.find((x) => x.key === key);
      if (!m) return [];
      const own = m.actions.map((a) => `${key}.${a}`);
      const names = [...own, ...catalog.filter((n) => n.startsWith(`${key}.`) && !own.includes(n))];
      const scope = m.scope === "space" ? "space" : "app";
      return [{ key, scope, label: (scope === "space" ? SPACE_MODULE_LABEL[key] : APP_MODULE_LABEL[key]) ?? permissionLabel(key), permissions: names.map((name) => ({ name, text: permissionText(name) })) }];
    }),
  })).filter((g) => g.modules.length > 0);
}

/** Type guard kept beside the data: every app permission has its words (permission-groups.test.ts). */
export const isAppPermission = (name: string): name is PermissionName => !isSpacePermission(name);
