// Audit log vocabulary and pure helpers shared by the routes (filters, CSV) and the screens (labels, diff, ranges).
// No zod and no React: the screens import this in their first load.
import { appDate, shiftDate } from "@starterkit/ui/lib/format";
import type { AuthLogDto } from "./contracts/audit";

/**
 * Sign-in log events. A full sign-in is `login_success` (no second factor) or `2fa_success`; `password_ok` = the
 * password step of a 2FA account passed and the code is still due; `password_reset` = a new password set by a reset or
 * invitation link (every session of the user ends).
 */
export const AUTH_EVENTS = ["login_success", "password_ok", "login_failed", "logout", "2fa_success", "2fa_failed", "password_reset", "device_trusted", "device_revoked"] as const;
/** Events that complete a sign-in (dashboard "sign-ins per day"). */
export const FULL_SIGN_INS: readonly (typeof AUTH_EVENTS)[number][] = ["login_success", "2fa_success"];
export const AUTH_METHODS = ["password", "ldap", "google", "apple", "device"] as const;
/** Sort keys each log's endpoint accepts (`sortParam`). */
export const ACTIVITY_SORTS = ["at", "actor", "action"] as const;
export const AUTH_LOG_SORTS = ["at", "login", "event"] as const;

/** Longest from–to span the audit endpoints accept, both days included. */
export const MAX_RANGE_DAYS = 92;
/** Most rows one CSV export returns (newest first). */
export const CSV_MAX_ROWS = 10_000;

const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`);

/** What is wrong with an optional from–to pair of "YYYY-MM-DD" dates (already format-checked), or null. */
export function rangeProblem(from: string | undefined, to: string | undefined): "pair" | "order" | "span" | null {
  if (!from !== !to) return "pair";
  if (!from || !to) return null;
  if (from > to) return "order";
  return (dayMs(to) - dayMs(from)) / 86_400_000 + 1 > MAX_RANGE_DAYS ? "span" : null;
}

/** Range presets of the audit screens. */
export const AUDIT_RANGES = ["7d", "30d", "90d"] as const;
export type AuditRange = (typeof AUDIT_RANGES)[number];
const RANGE_DAYS: Record<AuditRange, number> = { "7d": 7, "30d": 30, "90d": 90 };
export const RANGE_LABEL: Record<AuditRange, string> = { "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days" };

/** The last N calendar days in the app time zone, today included. */
export function presetRange(range: AuditRange, now: number): { from: string; to: string } {
  const to = appDate(now);
  return { from: shiftDate(to, -(RANGE_DAYS[range] - 1)), to };
}

/** The activity action vocabulary (docs/api/README.md generates its action table from these keys). */
export const ACTION_LABEL = {
  "user.create": "User created", "user.update": "User updated", "user.activate": "User activated", "user.deactivate": "User deactivated",
  "user.delete": "User deleted", "user.assign_role": "Role assigned", "user.reset_password": "Password reset by admin",
  "user.session_end": "User session ended", "user.device_revoke": "User trusted device removed",
  "role.create": "Role created", "role.update": "Role updated", "role.delete": "Role deleted", "permission.create": "Permissions added",
  "me.update": "Profile updated", "me.password": "Own password changed", "me.connect": "Account connected", "me.disconnect": "Account disconnected",
  "me.session_end": "Own session ended", "me.device_revoke": "Own trusted device removed", "me.2fa_setup": "Two-factor setup started", "me.2fa_enable": "Two-factor turned on",
  "me.2fa_disable": "Two-factor turned off",
  "project.create": "Project created", "project.update": "Project updated", "project.delete": "Project deleted",
  "space.create": "Space created", "space.update": "Space updated", "space.member_set": "Space roles set", "space.member_remove": "Space member removed",
  "source.create": "Source created", "source.connection_set": "Source connection set", "source.lookup_connection_create": "Source lookup connection added", "source.version_create": "Source version drafted",
  "source.version_update": "Source version edited", "source.version_submit": "Source version submitted", "source.version_approve": "Source version approved",
  "source.version_reject": "Source version rejected", "source.share": "Source shared", "source.unshare": "Source share removed", "source.discard": "Draft source deleted", "source.delete": "Source deleted", "source.rename": "Source renamed",
  "source.run": "Source pull started", "source.rollback": "Source pulls rolled back",
  "recon.create": "Recon created", "recon.version_create": "Recon version drafted", "recon.version_update": "Recon version edited",
  "recon.version_submit": "Recon version submitted", "recon.version_approve": "Recon version approved", "recon.version_reject": "Recon version rejected",
  "recon.discard": "Draft recon deleted", "recon.version_discard": "Recon draft discarded", "recon.run": "Recon run started", "recon.run_rollback": "Recon runs rolled back", "recon.simulate": "Recon simulation started",
  "recon.result_columns": "Operation result columns changed", "recon.category_set": "Recon category set",
  "recon_category.create": "Recon category created", "recon_category.update": "Recon category updated", "recon_category.reorder": "Recon categories reordered", "recon_category.delete": "Recon category deleted",
  "inbox.upload": "Inbox file uploaded", "inbox.folder_create": "Inbox folder created", "inbox.folder_delete": "Inbox folder deleted",
  "inbox.file_delete": "Inbox file deleted",
  "report.template.create": "Report design created", "report.template.rename": "Report design renamed", "report.template.delete": "Report design deleted", "report.version.create": "Report draft made", "report.version.save": "Report draft saved", "report.version.discard": "Report draft discarded", "report.version.submit": "Report version activated",
  // approvals of report versions ended 11 Dec 2026 (owner): these two only name entries written before
  "report.version.approve": "Report version approved", "report.version.reject": "Report version rejected", "report.template.retire": "Report design retired",
  "report.destination.create": "Report connection added", "report.destination.update": "Report connection changed", "report.destination.delete": "Report connection deleted",
  "report.database.create": "Report database added", "report.database.update": "Report database changed", "report.database.delete": "Report database deleted",
  "report.delivery": "Report delivery changed", "report.send": "Report file sent again",
  "report.create": "Report added", "report.rename": "Report renamed", "report.delete": "Report deleted",
  "report.make": "Report file asked for", "report.download": "Report file downloaded",
  "break.assign": "Unmatch item assigned", "break.take": "Unmatch item taken", "break.state": "Unmatch item state changed", "break.match": "Unmatch item matched", "break.close": "Unmatch item closed", "break.request": "Unmatch change requested", "break.approve": "Unmatch request approved", "break.reject": "Unmatch request rejected", "break.override": "Unmatch request overridden", "break.cancel": "Unmatch request cancelled", "workflow.save": "Workflow draft saved", "workflow.submit": "Workflow sent for approval", "workflow.publish": "Workflow published", "workflow.reject": "Workflow sent back", "workflow.discard": "Workflow draft discarded", "workflow.create": "Workflow created", "workflow.archive": "Workflow archived", "integration.create": "Connector created", "integration.save": "Connector draft saved", "integration.submit": "Connector sent for approval", "integration.publish": "Connector published", "integration.reject": "Connector sent back", "integration.discard": "Connector draft discarded", "integration.secrets": "Connector credentials replaced", "integration.disable": "Connector turned off", "integration.enable": "Connector turned on", "integration.try": "Connector operation tried", "integration.token_check": "Connector token checked", "integration.call_reveal": "Connector call shown in full", "rules.save": "Approval rules draft saved", "rules.submit": "Approval rules sent for approval", "rules.publish": "Approval rules published", "rules.reject": "Approval rules sent back", "rules.discard": "Approval rules draft discarded", "day.prepare": "Day prepared for sign-off", "day.sign": "Day signed off",
  "import.feed_create": "Import feed created", "import.feed_update": "Import feed updated", "import.feed_delete": "Import feed deleted",
  "import.connection_save": "Host connection saved", "import.file_connection_save": "Feed server saved", "import.table_create": "Import table created", "import.table_adopt": "Import table adopted",
  "import.table_column": "Import table column added", "import.table_revisions": "Import table prepared for revisions", "import.table_members": "Import table prepared for zip members", "import.table_dedupe": "Import table dedupe key changed", "import.feed_schedule": "Import scheduler turned on or off", "import.run": "Import run started",
  "import.rerun": "Import date set to rerun", "import.retry": "Import date released for retry", "import.release": "Import run or lock released",
} satisfies Record<string, string>;
/** An action of the vocabulary (what the API records). */
export type ActivityAction = keyof typeof ACTION_LABEL;
/** Readable name of an activity action; an action this build doesn't know shows as recorded. */
export const actionLabel = (action: string) => Object.hasOwn(ACTION_LABEL, action) ? (ACTION_LABEL as Record<string, string>)[action]! : action;
/** Actions the activity filter offers, in label order. */
export const ACTION_OPTIONS = Object.entries(ACTION_LABEL).map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));

export const EVENT_LABEL: Record<AuthLogDto["event"], string> = {
  login_success: "Signed in", password_ok: "Password accepted, waiting for 2FA", login_failed: "Sign-in failed", logout: "Signed out",
  "2fa_success": "One-time code accepted", "2fa_failed": "One-time code rejected", password_reset: "Password reset by link",
  device_trusted: "Device trusted", device_revoked: "Trusted device removed",
};
export const METHOD_LABEL: Record<AuthLogDto["method"], string> = { password: "Password", ldap: "Directory (LDAP)", google: "Google", apple: "Apple", device: "Trusted device" };

/** Shown in place of any value whose field name says it is a credential. */
export const MASK = "••••";
/** Field names whose values are credentials: masked when recorded (apps/api/src/modules/audit/rules.ts) and when shown. */
export const SECRET_KEY = /password|secret|token|recovery/i;
const SECRET = SECRET_KEY;
export type DiffRow = { field: string; before: string; after: string };

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** JSON text with credential-named fields masked at every depth. */
const masked = (v: unknown) => JSON.stringify(v, (k, x: unknown) => (k && SECRET.test(k) ? MASK : x));
function show(v: unknown): string {
  if (v === undefined || v === null || v === "") return "–";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number")) return v.length ? v.join(", ") : "–";
  return masked(v);
}

/**
 * Field-by-field change between an entry's `before` and `after` (top-level keys, `before`'s first): only fields whose
 * value differs. A credential-named field (password, secret, token, recovery…) shows `MASK` for any value it had;
 * nested credential fields are masked inside the JSON text. Non-object sides count as empty.
 */
export function diffFields(before: unknown, after: unknown): DiffRow[] {
  const b = record(before), a = record(after);
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])];
  // Compared as given, shown masked. Stored entries hold credential-named fields already masked (apps/api/src/modules/audit/rules.ts
  // snapshot), so for them a credential changed from one value to another compares equal (MASK on both sides) and is
  // not listed; set ↔ unset still shows.
  return keys.filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k])).map((k) => SECRET.test(k)
    ? { field: k, before: b[k] == null ? "–" : MASK, after: a[k] == null ? "–" : MASK }
    : { field: k, before: show(b[k]), after: show(a[k]) });
}

/** The diff on one line, for the CSV: "name: Old → New; roles: Admin → Admin, Viewer". */
export const changeText = (before: unknown, after: unknown) => diffFields(before, after).map((d) => `${d.field}: ${d.before} → ${d.after}`).join("; ");
