export type Action = "view" | "create" | "edit" | "delete" | "manage" | "debug"
  // actions of the space modules
  | "work" | "assign" | "posting_payload" | "simulate" | "run" | "rollback" | "columns" | "sign_off" | "preview_posting"
  | "approve" | "connect" | "pull" | "rollback_pull" | "preview" | "share" | "lookup_servers" | "upload" | "generate" | "download_full" | "deliver";

/**
 * `scope: "space"` (owner, 10 Dec 2026, DEC-071): a permission of work inside a space. A role holds it like any other,
 * set on the Roles page; it applies in the spaces where a user is a member with that role (Members), never through a
 * role given on the Users page. The other modules are the app's own (users, roles, the logs, Import …): they apply
 * through the roles a user holds on the Users page.
 */
export const MODULES: {
  key: "user" | "role" | "permission" | "audit" | "project" | "space" | "workflow" | "integration" | "import" | "recon_category"
    | "unmatch" | "recon" | "version" | "source" | "inbox" | "report" | "member" | "approval_rule" | "monitoring";
  actions: Action[]; scope?: "space";
}[] = [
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
   * `import.view` opens the Import section: monitoring of every feed, feeds, history, previews (it includes `monitoring.view`); `import.manage` changes feeds, the host
   * connection and staging tables and starts runs (DEC-066).
   */
  { key: "import", actions: ["view", "manage"] },
  /**
   * `recon_category.manage` creates, renames, reorders and deletes the global Recon categories (DEC-067). No `view`:
   * every session reads the catalog, so a view permission would gate nothing.
   */
  { key: "recon_category", actions: ["manage"] },
  // In a space. Every member reads the space's recons, sources, unmatch items and operation result; these are the changes.
  /** Take, set state, match, close and request postings (`work`); assign items and lead the queue (`assign`); see a posting's full payload. */
  { key: "unmatch", actions: ["work", "assign", "posting_payload"], scope: "space" },
  { key: "recon", actions: ["edit", "simulate", "delete", "run", "rollback", "columns", "sign_off", "preview_posting"], scope: "space" },
  /** Approve or reject a recon, source or report template version someone else made. */
  { key: "version", actions: ["approve"], scope: "space" },
  { key: "source", actions: ["edit", "preview", "connect", "pull", "rollback_pull", "share", "lookup_servers"], scope: "space" },
  { key: "inbox", actions: ["view", "upload", "manage"], scope: "space" },
  { key: "report", actions: ["view", "edit", "generate", "download_full", "deliver"], scope: "space" },
  /** The space's name, its members and their roles. */
  { key: "member", actions: ["manage"], scope: "space" },
  /** The space's approval workflows. */
  { key: "approval_rule", actions: ["manage"], scope: "space" },
  /**
   * Import monitoring for a member (owner, 10 Dec): the feeds that the recons of their own spaces read, so they know
   * when data is late or incomplete; no feed settings, no connections. `import.view` sees every feed and includes it.
   */
  { key: "monitoring", actions: ["view"], scope: "space" },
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
  | "recon_category.manage"
  | "unmatch.work" | "unmatch.assign" | "unmatch.posting_payload"
  | "recon.edit" | "recon.simulate" | "recon.delete" | "recon.run" | "recon.rollback" | "recon.columns" | "recon.sign_off" | "recon.preview_posting"
  | "version.approve"
  | "source.edit" | "source.preview" | "source.connect" | "source.pull" | "source.rollback_pull" | "source.share" | "source.lookup_servers"
  | "inbox.view" | "inbox.upload" | "inbox.manage"
  | "report.view" | "report.edit" | "report.generate" | "report.download_full" | "report.deliver"
  | "member.manage"
  | "approval_rule.manage"
  | "monitoring.view";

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

/** The permissions of work inside a space (`scope: "space"`), and the app's own. */
export const SPACE_PERMISSIONS: readonly PermissionName[] = MODULES.filter((m) => m.scope === "space").flatMap((m) => m.actions.map((a) => `${m.key}.${a}` as PermissionName));
export const APP_PERMISSIONS: readonly PermissionName[] = PERMISSIONS.filter((p) => !SPACE_PERMISSIONS.includes(p));
const SPACE_MODULE_KEYS: readonly string[] = MODULES.filter((m) => m.scope === "space").map((m) => m.key);
/** Whether a catalog name (the app's, or one added on the Permissions page) belongs to a space module. */
export const isSpacePermission = (name: string): boolean => SPACE_MODULE_KEYS.includes(name.split(".")[0]!);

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

/**
 * The permissions a session acts with: those of the user's roles (Users page), plus `monitoring.view` when a role they
 * hold in any space holds it (`memberMonitoring`), or when they hold `import.view` (which sees every feed). The one
 * space permission that opens a page outside a space, so it is settled here once and guards name it like any other.
 */
export function sessionPermissions<P extends string>(held: Iterable<P>, memberMonitoring: boolean): Set<P | PermissionName> {
  const out = new Set<P | PermissionName>(held);
  // a space permission acts only through a membership: held through a Users-page role alone it opens nothing
  out.delete("monitoring.view");
  if (memberMonitoring || out.has("import.view")) out.add("monitoring.view");
  return out;
}
/** Whether a holder of `perms` sees every feed in Import monitoring (`import.view`; a Superadmin holds it), not only those of their spaces. */
export const seesEveryFeed = (perms: { has: (p: PermissionName) => boolean }): boolean => perms.has("import.view");

/** The locked built-in role that holds every permission. */
export const SUPERADMIN_ROLE = "Superadmin";
/**
 * Owner rule (22 Nov 2026): a Superadmin may do everything and open everything: every space as if holding every space
 * role, and the maker-checker rule (maker ≠ checker) doesn't stop them. Every action is still in the activity log.
 */
export const isSuperadmin = (roles: readonly string[]): boolean => roles.includes(SUPERADMIN_ROLE);
