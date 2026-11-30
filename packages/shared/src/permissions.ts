export type Action = "view" | "create" | "edit" | "delete" | "manage" | "debug";

export const MODULES: { key: "user" | "role" | "permission" | "audit" | "project" | "space" | "workflow" | "integration" | "import" | "recon_category"; actions: Action[] }[] = [
  { key: "user", actions: ["view", "create", "edit", "delete"] },
  { key: "role", actions: ["view", "create", "edit", "delete"] },
  { key: "permission", actions: ["view", "create"] },
  { key: "audit", actions: ["view"] },
  { key: "project", actions: ["view", "create", "edit", "delete"] },
  /** `space.view` lists every space; `space.manage` creates spaces and manages any space's members (no data access, recon spec §11). */
  { key: "space", actions: ["view", "manage"] },
  /** `workflow.view` reads the workflow library; `workflow.manage` creates and edits it and any space's approval rules (DEC-052; a space admin edits its own space's rules). */
  { key: "workflow", actions: ["view", "manage"] },
  /**
   * `integration.view` reads the Open API connectors and their call log (masked); `integration.manage` creates and edits
   * them and their credentials (DEC-053); `integration.debug` reads a logged call's full request and response.
   */
  { key: "integration", actions: ["view", "manage", "debug"] },
  /**
   * `import.view` opens the Import section: monitoring, feeds, history, previews; `import.manage` changes feeds, the host
   * connection and staging tables and starts runs (DEC-066).
   */
  { key: "import", actions: ["view", "manage"] },
  /**
   * `recon_category.manage` creates, renames, reorders and deletes the global Recon categories (DEC-067). No `view`:
   * every session reads the catalog, so a view permission would gate nothing.
   */
  { key: "recon_category", actions: ["manage"] },
];

export type PermissionName =
  | "user.view" | "user.create" | "user.edit" | "user.delete"
  | "role.view" | "role.create" | "role.edit" | "role.delete"
  | "permission.view" | "permission.create"
  | "audit.view"
  | "project.view" | "project.create" | "project.edit" | "project.delete"
  | "space.view" | "space.manage"
  | "workflow.view" | "workflow.manage"
  | "integration.view" | "integration.manage" | "integration.debug"
  | "import.view" | "import.manage"
  | "recon_category.manage";

/**
 * A permission name: `<module>.<action>`, a module of lowercase letters and underscores (`recon_category`), an action of
 * lowercase letters, digits or underscores (the module is checked against MODULES separately).
 */
export const PERMISSION_KEY = /^[a-z][a-z_]*\.[a-z][a-z0-9_]{0,31}$/;

/** UI label of a module key or an action: "user" → "User", "view" → "View", "recon_category" → "Recon category". */
export const permissionLabel = (part: string): string => (part.charAt(0).toUpperCase() + part.slice(1)).replaceAll("_", " ");

export const PERMISSIONS: readonly PermissionName[] = MODULES.flatMap((m) =>
  m.actions.map((a) => `${m.key}.${a}` as PermissionName),
);

/**
 * `perms` plus the module's `view` for any other action of that module (`user.edit` → `user.view`): a screen that
 * edits a list must be able to open it. Role saves (server and matrix) apply it, so a role never holds one without view.
 */
export function withViews<P extends string>(perms: Iterable<P>): Set<P> {
  const out = new Set(perms);
  for (const p of out) {
    const view = `${p.split(".")[0]}.view` as P & PermissionName;
    if (PERMISSIONS.includes(view)) out.add(view);
  }
  return out;
}

/** The locked built-in role that holds every permission. */
export const SUPERADMIN_ROLE = "Superadmin";
/**
 * Owner rule (22 Nov 2026): a Superadmin may do everything and open everything: every space as if holding every space
 * role, and the maker-checker rule (maker ≠ checker) doesn't stop them. Every action is still in the activity log.
 */
export const isSuperadmin = (roles: readonly string[]): boolean => roles.includes(SUPERADMIN_ROLE);
