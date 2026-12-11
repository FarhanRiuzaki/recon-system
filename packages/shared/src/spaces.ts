// A space's access (owner, 10 Dec 2026, DEC-071): a member holds one or more roles of the Roles page in a space, and may do
// there what those roles' space permissions say. Nothing about a role is set on the Members page. Zod-free for client code.
import type { PermissionName } from "./permissions";

/**
 * The keys of the seven built-in space roles (`roles.key`): seeded with BUILT_IN_ROLE_ACTIONS, then edited like any role
 * on the Roles page. A member's role is any role's key; a role made on the Roles page has its id as its key.
 */
export const SPACE_ROLES = ["space_admin", "source_admin", "config_maker", "config_checker", "operator", "reviewer", "viewer"] as const;
export type SpaceRole = (typeof SPACE_ROLES)[number];

/** A space guard that lets every member in (any role, whatever it holds): the reads of a space. */
export const ANY_MEMBER = "member";

/**
 * Each space action's permission: the API's `{ space }` guards name these (or ANY_MEMBER) and the web asks `mayDo` for
 * the same, so a screen offers an action to exactly the members the API lets in
 * (`apps/api/test/architecture/space-guards.test.ts`).
 */
export const SPACE_ACTION = {
  /** Take, set state, match, close and request postings, force matches, write-offs and undo (Unmatch item, Explain). */
  work: "unmatch.work",
  /** Assign items, and lead the queue: act on items someone else took, see every request. */
  assign: "unmatch.assign",
  /** See a posting request's full payload on an unmatch item (also `integration.view`). */
  viewPostingPayload: "unmatch.posting_payload",
  signOff: "recon.sign_off",
  runRecon: "recon.run",
  /** Roll a run back with every live run after it; its dates then run again. */
  rollbackRun: "recon.rollback",
  /** Create a recon, edit, send and delete its draft versions. */
  editRecon: "recon.edit",
  simulate: "recon.simulate",
  deleteRecon: "recon.delete",
  resultColumns: "recon.columns",
  /** A recon version's posting payload from a break's data: who sets up or reviews the recon. */
  previewPosting: "recon.preview_posting",
  /** Approve or reject a recon or source version someone else made. */
  approveVersion: "version.approve",
  /** Create and delete sources, their connection and credentials, read the server's catalog. */
  connectSource: "source.connect",
  /** Pull a source now (or check its folder, or take a date's snapshot), outside its schedule (owner, 10 Dec). */
  pullSource: "source.pull",
  /** Roll a watermark pull back with every later one; the next pull reads those rows again (owner, 10 Dec). */
  rollbackPull: "source.rollback_pull",
  /** A source version's fields and mapping. */
  editSource: "source.edit",
  previewSource: "source.preview",
  shareSource: "source.share",
  /** See which server and database a source lookup reads. */
  viewLookupServers: "source.lookup_servers",
  /** See the space's inbox folders and files and download a file (Inbox files). */
  viewInbox: "inbox.view",
  /** Upload a file into a folder of the space's inbox (owner, 25 Nov). */
  uploadInbox: "inbox.upload",
  /** Create and delete the inbox's folders, delete a file no source has read yet. */
  manageInbox: "inbox.manage",
  /** The space's name, its members and their roles (with `or: "space.manage"`). */
  manageMembers: "member.manage",
  /** The space's workflows (with `or: "workflow.manage"`). */
  editWorkflows: "approval_rule.manage",
  /** See report templates and files, download a masked file (the report generator). */
  viewReports: "report.view",
  /** Create report templates, edit, test and send their drafts, retire a template. */
  editReports: "report.edit",
  /** Add, rename and delete reports, ask for a report's file over its dates. */
  generateReports: "report.generate",
  /** Download a file that holds full customer data (owner, 25 Nov). */
  downloadFullReports: "report.download_full",
  /** Set up the servers reports are sent to, a report's delivery (Manual / Automatic), send a file again (DEC-072). */
  deliverReports: "report.deliver",
  /** Import monitoring of the feeds the recons of one's spaces read (a page outside a space: `sessionPermissions`). */
  viewMonitoring: "monitoring.view",
} as const satisfies Record<string, PermissionName>;
export type SpaceAction = keyof typeof SPACE_ACTION;
export type SpacePermission = (typeof SPACE_ACTION)[SpaceAction];

/**
 * What the seven built-in roles hold when they are first made (the system seed, and the migration that turned the
 * fixed space roles into roles, drizzle/0108): the rights each had before DEC-071. Later edits on the Roles page stay.
 */
export const BUILT_IN_ROLE_ACTIONS = {
  work: ["space_admin", "operator", "reviewer"],
  assign: ["space_admin", "reviewer"],
  viewPostingPayload: ["space_admin"],
  signOff: ["space_admin", "reviewer"],
  runRecon: ["space_admin", "config_maker", "operator"],
  rollbackRun: ["space_admin"],
  editRecon: ["config_maker"],
  simulate: ["config_maker"],
  deleteRecon: ["space_admin", "config_maker"],
  resultColumns: ["space_admin", "config_maker"],
  previewPosting: ["space_admin", "config_maker", "config_checker"],
  approveVersion: ["config_checker"],
  connectSource: ["source_admin"],
  pullSource: ["source_admin"],
  rollbackPull: ["source_admin"],
  editSource: ["source_admin", "config_maker"],
  previewSource: ["source_admin", "config_maker", "config_checker"],
  shareSource: ["space_admin"],
  viewLookupServers: ["source_admin", "config_checker"],
  viewInbox: ["space_admin", "source_admin", "config_maker", "config_checker", "operator", "reviewer", "viewer"],
  uploadInbox: ["operator", "source_admin"],
  manageInbox: ["source_admin"],
  manageMembers: ["space_admin"],
  editWorkflows: ["space_admin"],
  viewReports: ["space_admin", "source_admin", "config_maker", "config_checker", "operator", "reviewer", "viewer"],
  editReports: ["config_maker"],
  generateReports: ["space_admin", "config_maker", "operator", "reviewer"],
  downloadFullReports: ["space_admin", "reviewer", "config_checker"],
  deliverReports: ["space_admin"],
  viewMonitoring: ["space_admin", "source_admin", "config_maker", "config_checker", "operator", "reviewer", "viewer"],
} as const satisfies Record<SpaceAction, readonly SpaceRole[]>;
/** The permissions a built-in role is seeded with. */
export const builtInPermissions = (role: SpaceRole): SpacePermission[] =>
  (Object.keys(SPACE_ACTION) as SpaceAction[]).filter((a) => (BUILT_IN_ROLE_ACTIONS[a] as readonly string[]).includes(role)).map((a) => SPACE_ACTION[a]);

/**
 * A space permission a member holds in one space. Its own type, so a list of role keys (also strings) can't be passed
 * where held permissions are asked: only the API's space guard and `SpaceRowDto.can` make one.
 */
export type SpaceCan = string & { readonly __spaceCan: true };

/** What the built-in `roles` hold together as seeded (a role's set can change on the Roles page afterwards): the seeds' and the tests' value. */
export const builtInCan = (...roles: SpaceRole[]): SpaceCan[] => [...new Set(roles.flatMap(builtInPermissions))] as string[] as SpaceCan[];

/**
 * Whether a member who holds the space permissions `can` (the caller's in a space: `SpaceRowDto.can`, the API's
 * `ctx.space.can`) may do `action`: the web offers an action to exactly the members its API guard lets in, never a
 * role name of its own (`apps/web/src/test/architecture.test.ts` "a space permission decision …").
 */
export const mayDo = (can: Iterable<SpaceCan>, action: SpaceAction): boolean => {
  for (const p of can) if (p === SPACE_ACTION[action]) return true;
  return false;
};

export const SPACE_STATUSES = ["active", "archived"] as const;
export type SpaceStatus = (typeof SPACE_STATUSES)[number];
export const SPACE_NAME_MAX = 100;
/** A space code: 2–32 of a-z, 0-9 and "-" (sent in any case, stored lower case). */
export const SPACE_CODE = /^[a-z0-9-]{2,32}$/;

/** The built-in roles' names (the system seed makes them under these; a role's name on the Roles page is what screens show). */
export const ROLE_LABEL: Record<SpaceRole, string> = {
  space_admin: "Space admin", source_admin: "Source admin", config_maker: "Config maker", config_checker: "Config checker",
  operator: "Operator", reviewer: "Reviewer", viewer: "Viewer",
};
/** The space modules' names on screen (the Roles page's "In a space" list, a role's summary on Members). */
export const SPACE_MODULE_LABEL: Record<string, string> = {
  unmatch: "Unmatch", recon: "Recons", version: "Versions", source: "Sources", inbox: "Inbox files", report: "Reports", member: "Members", approval_rule: "Workflows", monitoring: "Import monitoring",
};
/** What each space permission lets a member do, in the catalog's order: the Roles page's "In a space" list. */
export const SPACE_PERMISSION_TEXT: Record<SpacePermission, string> = {
  "unmatch.work": "Take items, set their state, match, close and request postings, force matches, write-offs and undo matches",
  "unmatch.assign": "Assign items to someone, work items someone else took and see every request",
  "unmatch.posting_payload": "See a posting request's full payload",
  "recon.edit": "Create recons, edit and send their drafts for approval",
  "recon.simulate": "Run a simulation",
  "recon.delete": "Delete a recon that was never approved",
  "recon.run": "Run a recon now",
  "recon.rollback": "Roll back a run",
  "recon.columns": "Choose the operation result columns",
  "recon.sign_off": "Sign off a business day",
  "recon.preview_posting": "Preview a posting request",
  "version.approve": "Approve or reject a recon, source or report version someone else made",
  "source.edit": "Edit a source's fields and mapping and send them for approval",
  "source.preview": "Preview a source version's rows",
  "source.connect": "Create and delete sources, set connections and credentials",
  "source.pull": "Pull a source now",
  "source.rollback_pull": "Roll back a pull",
  "source.share": "Share a source with another space",
  "source.lookup_servers": "See which server a source lookup reads",
  "inbox.view": "See and download inbox files",
  "inbox.upload": "Upload a file to the inbox",
  "inbox.manage": "Create and delete inbox folders, delete unread files",
  "report.view": "See reports and report designs, download masked files",
  "report.edit": "Set up report designs",
  "report.generate": "Add reports and make their files",
  "report.download_full": "Download a report with full customer data",
  "report.deliver": "Set up where reports are sent, turn on automatic sending and send a file again",
  "member.manage": "Add and remove members, change their roles, rename and archive the space",
  "approval_rule.manage": "Set up the space's workflows",
  "monitoring.view": "See Import monitoring for the feeds their spaces' recons read",
};
/** A role's space rights in a few words, by module: "Unmatch, Recons, Reports"; none → "Reads the space". */
export function spaceRightsText(can: readonly string[]): string {
  const modules = Object.keys(SPACE_MODULE_LABEL).filter((m) => can.some((p) => p.startsWith(`${m}.`) && !p.endsWith(".view")));
  return modules.length ? `Changes ${modules.map((m) => SPACE_MODULE_LABEL[m]).join(", ")}` : "Reads the space";
}

/** Why a member action is off (Build notes 01 final copy): the role checklist and the members page show them. */
export const SOURCE_ADMIN_REASON = "Only an app admin can grant or remove a role that connects sources.";
export const LAST_SPACE_ADMIN = "A space needs at least one active member who can manage its members.";
/** Most roles one member holds in a space. */
export const MEMBER_ROLES_MAX = 20;
/** The sidebar's counts of a space (GET …/nav-counts) stop at this; past it the answer says `capped`. */
export const NAV_COUNT_CAP = 1000;
