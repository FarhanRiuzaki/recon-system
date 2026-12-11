// Table paging limits shared by the contracts (zod, server) and the browser's table state (no zod in client bundles).

/** Rows per page a list endpoint accepts; the first is the default. */
export const PAGE_SIZES = [15, 25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_PAGE_SIZE: PageSize = 15;
/** Deepest page a list serves; deeper is 400 (narrow the filters instead). */
export const MAX_PAGE = 1000;

// Sort keys each list endpoint whitelists (the zod contracts take them through `sortParam`; screens put them in their
// TableSpec). The audit logs keep theirs in audit.ts.
export const USER_SORTS = ["name", "email", "lastLoginAt", "createdAt"] as const;
export const ROLE_SORTS = ["name", "permissions", "users"] as const;
/** GET /api/users/roles (role options for pickers). */
export const ROLE_OPTION_SORTS = ["name"] as const;
/** `module` = catalog order (module by module, as the matrix lists them). */
export const PERMISSION_SORTS = ["module", "name", "action"] as const;
export const SESSION_SORTS = ["lastSeenAt", "device"] as const;
export const TRUSTED_DEVICE_SORTS = ["lastUsedAt", "label"] as const;
export const PROJECT_SORTS = ["name", "createdAt"] as const;
export const SPACE_SORTS = ["name", "createdAt"] as const;
export const SPACE_MEMBER_SORTS = ["name"] as const;
export const SPACE_CANDIDATE_SORTS = ["name"] as const;
export const SPACE_ROLE_SORTS = ["name"] as const;
export const USER_SPACE_SORTS = ["name"] as const;
export const INBOX_FILE_SORTS = ["name", "modifiedAt", "size"] as const;
export const SAVED_VIEW_SORTS = ["name", "createdAt"] as const;
export const SOURCE_SORTS = ["name", "createdAt"] as const;
/** GET /api/spaces/{spaceId}/sources/{sourceId}/versions (newest version first by default). */
export const SOURCE_VERSION_SORTS = ["version", "updatedAt"] as const;
/** GET /api/spaces/{spaceId}/recons. */
export const RECON_SORTS = ["name", "createdAt", "category"] as const;
/** GET /api/recon-categories (the catalog's own order, `position`, by default). */
export const RECON_CATEGORY_SORTS = ["position", "name"] as const;
/** GET /api/spaces/{spaceId}/recons/{configId}/versions (newest version first by default). */
export const RECON_VERSION_SORTS = ["version", "updatedAt"] as const;
/** GET /api/spaces/{spaceId}/breaks (oldest business date first by the API; the screen opens on the largest amount, -amount). */
export const BREAK_SORTS = ["businessDate", "amount", "state"] as const;
/** GET /api/workflows (the workflow library, by name by default). */
export const WORKFLOW_SORTS = ["name", "createdAt"] as const;
export const CONNECTOR_SORTS = ["name", "createdAt"] as const;
export const ACTION_RUN_SORTS = ["createdAt"] as const;
/** GET /api/integrations/calls (the connector call log, newest first by default). */
export const CALL_SORTS = ["startedAt", "durationMs"] as const;
/** GET /api/spaces/{spaceId}/recons/{configId}/posting-groups (newest period first by default). */
export const POSTING_GROUP_SORTS = ["period"] as const;
/** GET /api/spaces/{spaceId}/approvals (waiting longest first by default). */
export const APPROVAL_SORTS = ["submittedAt", "name"] as const;
/** A recon's closed days to sign off (Plan 5 Task 4): newest first by default (`-date`). */
export const SIGNOFF_SORTS = ["date"] as const;
/** GET /api/spaces/{spaceId}/recons/{configId}/runs (newest first by default). */
export const RECON_RUN_SORTS = ["startedAt"] as const;
/** GET …/runs/{runId}/items. */
export const RECON_RUN_ITEM_SORTS = ["businessDate"] as const;
/** GET /api/spaces/{spaceId}/recons/{configId}/results (by business date, then id, by default). */
export const RESULT_SORTS = ["businessDate", "status", "amountA", "ref"] as const;
export const REPORT_TEMPLATE_SORTS = ["name", "updatedAt"] as const;
export const REPORT_FILE_SORTS = ["madeAt", "from"] as const;
export const REPORT_SORTS = ["name", "updatedAt"] as const;
export const REPORT_DESTINATION_SORTS = ["name", "updatedAt"] as const;
export const REPORT_SEND_SORTS = ["at"] as const;
export const REPORT_DATABASE_SORTS = ["name", "updatedAt"] as const;
/** GET /api/imports/feeds (by name by default). */
export const IMPORT_FEED_SORTS = ["name", "updatedAt"] as const;
/** GET /api/imports/feeds/{feedId}/runs and /checks (newest first by default). */
export const IMPORT_RUN_SORTS = ["startedAt"] as const;
export const IMPORT_CHECK_SORTS = ["at"] as const;
/** GET /api/imports/feeds/{feedId}/history (newest first by default). */
export const IMPORT_HISTORY_SORTS = ["createdAt", "fileDate"] as const;
/**
 * Monitoring's recons (DEC-067): `worst` (default) = grouped by Recon category, the group holding the worst recon first,
 * then the worst recon first in each; `name` = categories in the catalog's order, recons A–Z. "-" reverses either.
 */
export const IMPORT_MONITOR_RECON_SORTS = ["worst", "name"] as const;
/** Monitoring by feed (DEC-067): `worst` (default) = the worst D-1 state first, then A–Z; `name` = A–Z. "-" reverses either. */
export const IMPORT_MONITOR_FEED_SORTS = ["worst", "name"] as const;
