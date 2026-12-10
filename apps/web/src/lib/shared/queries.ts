// What a screen reads first, as query keys and API URLs: the browser hooks (features/*) and the server prefetch
// (lib/server/prefetch.tsx) both build their keys here, so a server-prefetched query is exactly the one the hook asks
// for and the browser never fetches it again. Pure (no React, no zod).
// Key scheme: the first element is the module that owns the data (users, rbac, me, audit, dashboard, projects, spaces, sources,
// ingest), then what
// identifies the read (a table's URL, "detail" + id, …), so invalidating a module's key refreshes all of it.
import { isTimeExpression, resolveTimeRange } from "@starterkit/ui/lib/time-range";
import { ACTIVITY_ID_PATTERN } from "@starterkit/shared/audit-investigation";
import { ACTION_OPTIONS, ACTIVITY_SORTS, AUDIT_RANGES, AUTH_LOG_SORTS, presetRange, rangeProblem } from "@starterkit/shared/audit";
import { appDate } from "@starterkit/ui/lib/format";
import { ACTION_RUN_SORTS, CALL_SORTS, CONNECTOR_SORTS, PERMISSION_SORTS, POSTING_GROUP_SORTS, PROJECT_SORTS, ROLE_SORTS, SOURCE_SORTS, SOURCE_VERSION_SORTS, SPACE_MEMBER_SORTS, SESSION_SORTS, USER_SORTS, INBOX_FILE_SORTS, REPORT_FILE_SORTS, REPORT_TEMPLATE_SORTS } from "@starterkit/shared/paging";
import { SOURCE_STATE_FILTERS, type SourceStateFilter } from "@starterkit/shared/sources";
import { MODULES } from "@starterkit/shared/permissions";
import { selectionState } from "@starterkit/shared/filter-selection";
import { timeRange } from "./time-controls";
import { type FilterParser, isoDate, multiChoice, oneOf, type TableSpec, type TableState, text } from "./table-state";

/** A server-driven table: query-key prefix, API path, URL state spec, and (optionally) URL filters → API params. */
export type TableDef<F extends Record<string, string>> = {
  key: string; path: `/api/${string}`; spec: TableSpec<F>; transient?: readonly string[]; rawFilters?: readonly string[]; params?: (filters: F) => Record<string, string>;
  edit?: (source: URLSearchParams, patch: Partial<TableState<F>>) => URLSearchParams | null;
  /** The list answers its filter counts at `${path}/facets` (useTableQuery's `facets`; the standard of a list with check filters). */
  facets?: true;
};
export type NoFilters = Record<never, string>;

export const DASHBOARD_KEY = ["dashboard"] as const;
export function dashboardRead(sp: Pick<URLSearchParams, "get">) {
  if (!sp.get("range") && !sp.get("from") && !sp.get("to") && !sp.get("start") && !sp.get("end")) return { key: DASHBOARD_KEY, path: "/api/dashboard" };
  const { params } = timeRange(sp);
  const path = `/api/dashboard?${new URLSearchParams(params)}`;
  return { key: [...DASHBOARD_KEY, path], path };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * The recon dashboard (`/`): the URL's `space` and `recon` (ids; anything else is left out) and the header's period
 * (none = the API's default, the last 7 days ending today, so the server and the browser ask the same URL).
 */
export function reconDashboardRead(sp: Pick<URLSearchParams, "get">) {
  const params = new URLSearchParams();
  for (const k of ["space", "recon"]) { const v = sp.get(k); if (v && UUID.test(v)) params.set(k, v); }
  if (sp.get("range") || sp.get("from") || sp.get("to") || sp.get("start") || sp.get("end")) {
    const { range } = timeRange(sp, 7);
    params.set("from", range.from);
    params.set("to", range.to);
  }
  const path = `/api/dashboard/recon${params.size ? `?${params}` : ""}`;
  return { key: [...DASHBOARD_KEY, "recon", path], path };
}

/** The signed-in user; own sessions live under the same prefix, so one invalidation refreshes both. */
export const ME_KEY = ["me"] as const;
export const SESSIONS_SPEC: TableSpec<NoFilters> = { sorts: SESSION_SORTS, defaultSort: "-lastSeenAt", filters: {} };
export const MY_SESSIONS: TableDef<NoFilters> = { key: ME_KEY[0], path: "/api/me/sessions", spec: SESSIONS_SPEC };
/**
 * The signed-in user's trusted devices (DEC-065): at most 5 per user, so one page of 15 holds them all; under "me", so
 * a password change or 2FA change refreshes it too.
 */
export const MY_DEVICES = { key: [...ME_KEY, "devices"] as const, url: "/api/me/devices?pageSize=15" };
/** The signed-in user's saved views of list page `path` (at most 20, so one page of 25 holds them all). */
export const savedViews = (path: string) => ({ key: [...ME_KEY, "views", path] as const, url: `/api/me/views?${new URLSearchParams({ path, pageSize: "25" })}` });

export const USERS_KEY = ["users"] as const;
export const USER_STATUSES = ["", "active", "inactive"] as const;
export type UserFilters = { q: string; role: string; status: string };
export const USERS: TableDef<UserFilters> = {
  facets: true,
  key: USERS_KEY[0], path: "/api/users",
  spec: { sorts: USER_SORTS, defaultSort: "name", search: ["q"], filters: { q: text(200), role: multiChoice(), status: multiChoice() } },
};
export const userDetail = (id: string) => ({ key: [...USERS_KEY, "detail", id] as const, url: `/api/users/${encodeURIComponent(id)}` });
/** A user's trusted devices (DEC-065): at most 5, one page of 15. */
export const userDevices = (id: string) => ({ key: [...USERS_KEY, "devices", id] as const, url: `/api/users/${encodeURIComponent(id)}/devices?pageSize=15` });
export const userSessions = (id: string): TableDef<NoFilters> => ({ key: USERS_KEY[0], path: `/api/users/${encodeURIComponent(id)}/sessions`, spec: SESSIONS_SPEC });
/** Role pickers ask for one page of 100 (name A–Z), or the roles matching `q`. */
export const roleOptions = (q = "", page = 1) => ({
  key: [...USERS_KEY, "roles", q, ...(page === 1 ? [] : [page])] as const, url: `/api/users/roles?${new URLSearchParams({ pageSize: "100", ...(q ? { q } : {}), ...(page === 1 ? {} : { page: String(page) }) })}`,
});
/** Active Superadmins, to know whether one is the last (it can't be deactivated or deleted). */
export const SUPERADMINS = { key: [...USERS_KEY, "superadmins"] as const, url: "/api/users?role=Superadmin&status=active" };

export const RBAC_KEY = ["rbac"] as const;
export const roleUrl = (id: string) => `/api/roles/${encodeURIComponent(id)}`;
export const roleKey = (id: string) => [...RBAC_KEY, "role", id] as const;
export const ROLES: TableDef<{ q: string }> = {
  key: RBAC_KEY[0], path: "/api/roles", spec: { sorts: ROLE_SORTS, defaultSort: "name", search: ["q"], filters: { q: text(200) } },
};
export const PERMISSION_MODULES = ["", ...MODULES.map((m) => m.key)];
export const PERMISSIONS_TABLE: TableDef<{ q: string; module: string }> = {
  facets: true,
  key: RBAC_KEY[0], path: "/api/permissions",
  spec: { sorts: PERMISSION_SORTS, defaultSort: "module", search: ["q"], filters: { q: text(200), module: multiChoice() } },
};

export const PROJECTS_KEY = ["projects"] as const;
export const PROJECT_STATUSES = ["", "active", "archived"] as const;
export type ProjectFilters = { q: string; status: string };
export const PROJECTS: TableDef<ProjectFilters> = {
  facets: true,
  key: PROJECTS_KEY[0], path: "/api/projects",
  spec: { sorts: PROJECT_SORTS, defaultSort: "name", search: ["q"], filters: { q: text(200), status: multiChoice() } },
};
export const projectDetail = (id: string) => ({ key: [...PROJECTS_KEY, "detail", id] as const, url: `/api/projects/${encodeURIComponent(id)}` });

// The Import section (DEC-066): module `imports`.
export const IMPORTS_KEY = ["imports"] as const;
/** The Monitoring badge (the sidebar reads it on every page; the Import screens' reads are in queries-imports.ts). */
export const importIssues = { key: [...IMPORTS_KEY, "issues"] as const, url: "/api/imports/issues" };
export const SPACES_KEY = ["spaces"] as const;
/** The switcher's list: all the caller's spaces, not the URL state of any table. */
export const spaceOptions = () => ({ key: [...SPACES_KEY, "options"] as const, url: "/api/spaces?pageSize=100" });
export const spaceDetail = (id: string) => ({ key: [...SPACES_KEY, "detail", id] as const, url: `/api/spaces/${encodeURIComponent(id)}` });
/** One spec object for every space (useTableQuery memoizes on it); `q` matches the name or the username. */
const SPACE_MEMBERS_SPEC: TableSpec<{ q: string }> = { sorts: SPACE_MEMBER_SORTS, defaultSort: "name", search: ["q"], filters: { q: text(200) } };
/** The inbox module's reads (Inbox files): a space's folders, and one folder's files as a server table. */
export const INBOX_KEY = ["inbox"] as const;
export const inboxFolders = (spaceId: string) => ({ key: [...INBOX_KEY, "folders", spaceId] as const, url: `/api/spaces/${encodeURIComponent(spaceId)}/inbox/folders` as const });
const INBOX_FILES_SPEC: TableSpec<{ q: string }> = { sorts: INBOX_FILE_SORTS, defaultSort: "-modifiedAt", search: ["q"], filters: { q: text(200) } };
export const INBOX_FILES = (spaceId: string, folder: string): TableDef<{ q: string }> => ({ key: INBOX_KEY[0], path: `/api/spaces/${encodeURIComponent(spaceId)}/inbox/folders/${encodeURIComponent(folder)}/files`, spec: INBOX_FILES_SPEC, transient: ["folder"] });

export const SPACE_MEMBERS = (id: string): TableDef<{ q: string }> => ({ key: SPACES_KEY[0], path: `/api/spaces/${encodeURIComponent(id)}/members`, spec: SPACE_MEMBERS_SPEC });
/** The spaces a user is in, with their roles there (user detail's Spaces panel): one page of 100, name A–Z. */
export const userSpaces = (userId: string) => ({
  key: [...SPACES_KEY, "user", userId] as const, url: `/api/users/${encodeURIComponent(userId)}/spaces?pageSize=100`,
});
/**
 * The roles a member can hold in a space (every role of the Roles page, name A–Z; a fleet keeps far fewer than 100),
 * each with the space permissions it holds: the role pickers of Members and Users, the assignee and approver pickers.
 */
export const spaceRoleOptions = (id: string) => ({ key: [...SPACES_KEY, "roles", id] as const, url: `/api/spaces/${encodeURIComponent(id)}/roles?pageSize=100` });
/** Add-member picker: one page of 100 users (name A–Z), or those matching `q`, each flagged when already a member. */
export const spaceCandidates = (id: string, q = "") => ({
  key: [...SPACES_KEY, "candidates", id, q] as const,
  url: `/api/spaces/${encodeURIComponent(id)}/candidates?${new URLSearchParams({ pageSize: "100", ...(q ? { q } : {}) })}`,
});

export const SOURCES_KEY = ["sources"] as const;
export type SourceFilters = { q: string; state: "" | SourceStateFilter; category: string; recon: string };
const uuidOnly: FilterParser<string> = raw => raw && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw) ? raw.toLowerCase() : "";
const SOURCES_SPEC: TableSpec<SourceFilters> = {
  sorts: SOURCE_SORTS, defaultSort: "name", search: ["q"], filters: { q: text(200), state: oneOf(["", ...SOURCE_STATE_FILTERS], ""), category: multiChoice(), recon: uuidOnly },
};
const sourcesPath = (spaceId: string) => `/api/spaces/${encodeURIComponent(spaceId)}/sources` as const;
/**
 * A space's sources and those shared to it; `q` matches the code or the name, `state` keeps one summary state,
 * `category` the sources read by a published recon of a Recon category (ids, "none" = Uncategorized), with counts,
 * `recon` the sources one recon's published version reads.
 */
export const SOURCES = (spaceId: string): TableDef<SourceFilters> => ({ key: SOURCES_KEY[0], path: sourcesPath(spaceId), spec: SOURCES_SPEC, facets: true });
/** How many of them are in each state (the list's summary tiles). */
export const sourceSummary = (spaceId: string) => ({ key: [...SOURCES_KEY, "summary", spaceId] as const, url: `${sourcesPath(spaceId)}/summary` });
export const sourceDetail = (spaceId: string, id: string) => ({
  key: [...SOURCES_KEY, "detail", spaceId, id] as const, url: `${sourcesPath(spaceId)}/${encodeURIComponent(id)}`,
});
/**
 * What a source's ingest did (the ingest module's routes), newest first: the API takes no sort, so the spec has none.
 * `tab` stays when the table pages (the source detail's tabs live in the URL).
 */
export const INGEST_KEY = ["ingest"] as const;
const INGEST_SPEC: TableSpec<NoFilters> = { sorts: [], defaultSort: "", filters: {} };
// the quarantine shares the Records tab with the records list: its own paging keys (qr.page)
const QUARANTINE_SPEC: TableSpec<NoFilters> = { ...INGEST_SPEC, ns: "qr" };
const ingestTable = (what: "files" | "snapshots" | "quarantine") => (spaceId: string, id: string): TableDef<NoFilters> =>
  ({ key: INGEST_KEY[0], path: `${sourcesPath(spaceId)}/${encodeURIComponent(id)}/${what}`, spec: what === "quarantine" ? QUARANTINE_SPEC : INGEST_SPEC, transient: ["tab"] });
export const sourceFiles = ingestTable("files");
export const sourceSnapshots = ingestTable("snapshots");
export const sourceQuarantine = ingestTable("quarantine");
/** A watermark source's newest pulls, the Pull history card's first page (older pages load as it scrolls). */
export const PULL_PAGE = 25;
export const sourcePullsFirst = (spaceId: string, id: string) => ({
  key: [INGEST_KEY[0], "pulls", spaceId, id, "first"] as const, url: `${sourcesPath(spaceId)}/${encodeURIComponent(id)}/pulls?page=1&pageSize=${PULL_PAGE}`,
});
/** A source's current records (the Records tab): `q` the start of a reference or account, `businessDate` one date. */
export type RecordFilters = { q: string; businessDate: string };
const RECORDS_SPEC: TableSpec<RecordFilters> = { sorts: [], defaultSort: "", search: ["q"], filters: { q: text(200), businessDate: isoDate } };
export const sourceRecords = (spaceId: string, id: string): TableDef<RecordFilters> =>
  ({ key: INGEST_KEY[0], path: `${sourcesPath(spaceId)}/${encodeURIComponent(id)}/records`, spec: RECORDS_SPEC, transient: ["tab"] });
/** A source's versions, newest first (`tab` stays when the table pages). */
const SOURCE_VERSIONS_SPEC: TableSpec<NoFilters> = { sorts: SOURCE_VERSION_SORTS, defaultSort: "-version", filters: {}, ns: "v" };
export const sourceVersions = (spaceId: string, id: string): TableDef<NoFilters> =>
  ({ key: SOURCES_KEY[0], path: `${sourcesPath(spaceId)}/${encodeURIComponent(id)}/versions`, spec: SOURCE_VERSIONS_SPEC, transient: ["tab"] });
/** A source's own activity (read through the sources module), newest first; the API takes no sort. */
export const sourceActivity = (spaceId: string, id: string): TableDef<TrailFilters> =>
  ({ key: SOURCES_KEY[0], path: `${sourcesPath(spaceId)}/${encodeURIComponent(id)}/activity`, spec: TRAIL_SPEC, params: auditParams, transient: ["tab"] });
/** One version of a source, with the names of the people it names. */
export const sourceVersion = (spaceId: string, id: string, versionId: string) => ({
  key: [...SOURCES_KEY, "version", spaceId, id, versionId] as const,
  url: `${sourcesPath(spaceId)}/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}`,
});

// Open API connectors (DEC-053): the integrations module.
export const INTEGRATIONS_KEY = ["integrations"] as const;
export const CONNECTORS: TableDef<{ q: string }> = {
  key: INTEGRATIONS_KEY[0], path: "/api/integrations/connectors", spec: { sorts: CONNECTOR_SORTS, defaultSort: "name", search: ["q"], filters: { q: text(200) } },
};
export type PostingFilters = { q: string; status: string; kind: string; show: string; recon: string; dateFrom: string; dateTo: string };
/** The results that need someone (audit §5.3): what the Posting list shows until the viewer picks statuses or shows all. */
export const POSTING_ATTENTION = ["failed", "timeout", "not_sent"] as const;
/**
 * A space's approval action runs (stage 4), newest first: `status` every ticked value, `kind` posting or notify, `q` a
 * reference, `recon` and `dateFrom`/`dateTo` (the day it finished; the dashboard's links); `show` attention (the default) asks for POSTING_ATTENTION while no status is ticked, all for every status.
 */
export const ACTION_RUNS = (spaceId: string): TableDef<PostingFilters> => ({
  key: INTEGRATIONS_KEY[0], path: `/api/spaces/${encodeURIComponent(spaceId)}/action-runs`,
  spec: { sorts: ACTION_RUN_SORTS, defaultSort: "-createdAt", search: ["q"], filters: { q: text(200), status: multiChoice(), kind: oneOf(["", "posting", "notify"], ""), show: oneOf(["attention", "all"], "attention"), recon: multiChoice(), dateFrom: isoDate, dateTo: isoDate } },
  params: (f) => ({ q: f.q, kind: f.kind, recon: f.recon, dateFrom: f.dateFrom, dateTo: f.dateTo, status: f.status || f.show === "all" ? f.status : selectionState([...POSTING_ATTENTION]) }),
});
/** A recon's posting groups (stage 5), newest period first, on its Posting groups tab; `group` (the one open) stays when paging. */
export const POSTING_GROUPS = (spaceId: string, configId: string): TableDef<{ status: string }> => ({
  key: INTEGRATIONS_KEY[0], path: `/api/spaces/${encodeURIComponent(spaceId)}/recons/${encodeURIComponent(configId)}/posting-groups`,
  spec: { sorts: POSTING_GROUP_SORTS, defaultSort: "-period", filters: { status: multiChoice() }, ns: "g" }, transient: ["tab", "group"],
});
export const postingGroup = (spaceId: string, configId: string, id: string) => ({
  key: [...INTEGRATIONS_KEY, "posting-group", spaceId, configId, id] as const,
  url: `/api/spaces/${encodeURIComponent(spaceId)}/recons/${encodeURIComponent(configId)}/posting-groups/${encodeURIComponent(id)}` as const,
});
/** The connectors as the call log's connector filter lists them: one page of 100, name A–Z. */
export const CONNECTOR_OPTIONS = { key: [...INTEGRATIONS_KEY, "connector-options"] as const, url: "/api/integrations/connectors?pageSize=100" as const };
/** One logged call, masked (the call log's dialog); its full call is a POST (reveal), never cached. */
export const connectorCall = (id: string) => ({ key: [...INTEGRATIONS_KEY, "call", id] as const, url: `/api/integrations/calls/${encodeURIComponent(id)}` as const });
export const connectorDetail = (id: string) => ({ key: [...INTEGRATIONS_KEY, "connector", id] as const, url: `/api/integrations/connectors/${encodeURIComponent(id)}` as const });

export const RECON_KEY = ["recon"] as const;
export const ENGINE_KEY = ["engine"] as const;
export const APPROVALS_KEY = ["approvals"] as const;
/**
 * The Recon categories catalog in its order (DEC-067; the recon module's, any session reads it), first 100 (a catalog
 * keeps far fewer): the category pickers and filters of Recons, Sources and Operation result. Here, not in
 * queries-recon, so the sources screens don't carry the recon reads.
 */
export const reconCategoryOptions = { key: [...RECON_KEY, "categories", "options"] as const, url: "/api/recon-categories?pageSize=100&sort=position" as const };
/**
 * The sidebar's counts for a space (GET …/nav-counts), in every route's shell, so here and not in queries-recon. Under
 * ENGINE_KEY (taking, resolving a break refreshes it); useNavCounts also refetches it when APPROVALS_KEY is invalidated.
 */
export const navCountsQuery = (spaceId: string) => ({ key: [...ENGINE_KEY, "nav-counts", spaceId] as const, url: `/api/spaces/${encodeURIComponent(spaceId)}/nav-counts` as const });
export const sideSourceOptions = (spaceId: string) => ({ key: [...SOURCES_KEY, "options", spaceId] as const, url: `${sourcesPath(spaceId)}?pageSize=100` });

export const AUDIT_KEY = ["audit"] as const;
/** Entry identity is independent of list state; only validated, normalized UUIDs become BFF paths. */
export const activityEntry = (id: string) => ({
  key: [...AUDIT_KEY, "entry", id.toLowerCase()] as const,
  url: ACTIVITY_ID_PATTERN.test(id) ? `/api/audit/activity/${id.toLowerCase()}` as const : null,
});


/** Filters both audit logs share: who (free text, debounced) and the range: a preset, or a custom from–to pair that wins when valid. */
export type AuditFilters = { user: string; range: (typeof AUDIT_RANGES)[number]; from: string; to: string; start: string; end: string };
const timeExpression: FilterParser<string> = raw => raw && isTimeExpression(raw) ? raw : "";
const AUDIT_FILTERS = { start: timeExpression, end: timeExpression, user: text(64), range: oneOf(AUDIT_RANGES, "7d"), from: isoDate, to: isoDate } satisfies { [K in keyof AuditFilters]: FilterParser<AuditFilters[K]> };
export const customRange = (f: { from: string; to: string }) => (f.from && f.to && rangeProblem(f.from, f.to) === null ? { from: f.from, to: f.to } : null);
/** API parameters: a valid custom from–to, else the preset as from/to calendar dates (app time zone, today included). */
const auditParams = ({ range, from, to, start, end, ...rest }: Omit<AuditFilters, "user"> & Record<string, string>) =>
  ({ ...rest, ...(resolveTimeRange({ start, end }, Date.now()) ? { start, end } : customRange({ from, to }) ?? presetRange(range, Date.now())) });

/**
 * A record's own trail (a source's, a recon's Activity tab): the header's range as the logs read it (start–end, from–to
 * or a preset), the last 90 days by default (owner, 22 Nov: the header's date filter on every module with dated rows; a
 * week would hide most of a config's history).
 */
export type TrailFilters = Omit<AuditFilters, "user">;
const TRAIL_SPEC: TableSpec<TrailFilters> = { sorts: [], defaultSort: "", ns: "a", filters: { start: timeExpression, end: timeExpression, range: oneOf(AUDIT_RANGES, "90d"), from: isoDate, to: isoDate } };
/** The default range of a trail, for the header's label. */
export const TRAIL_DAYS = 90;
/** A record's own trail as a table (a recon's, a break's: queries-recon.ts): the header's range, its own paging keys (a.page). */
export const trailTable = (key: string, path: `/api/${string}`, transient: readonly string[] = []): TableDef<TrailFilters> =>
  ({ key, path, spec: TRAIL_SPEC, params: auditParams, transient });

export type ActivityFilters = AuditFilters & { action: string; actorId: string; targetType: string; targetId: string };
const exact: FilterParser<string> = raw => raw ?? "";
export const ACTIONS = [{ value: "", label: "Any" }, ...ACTION_OPTIONS];
export const ACTIVITY: TableDef<ActivityFilters> = {
  facets: true,
  key: AUDIT_KEY[0], path: "/api/audit/activity", params: auditParams, transient: ["entry"], rawFilters: ["actorId", "targetType", "targetId"],
  spec: { sorts: ACTIVITY_SORTS, defaultSort: "-at", search: ["user"], filters: { ...AUDIT_FILTERS, action: multiChoice(), actorId: exact, targetType: exact, targetId: exact } },
};
export type AuthLogFilters = AuditFilters & { event: string; method: string };
export const AUTH_LOG: TableDef<AuthLogFilters> = {
  facets: true,
  key: AUDIT_KEY[0], path: "/api/audit/auth", params: auditParams,
  spec: {
    sorts: AUTH_LOG_SORTS, defaultSort: "-at", search: ["user"],
    filters: { ...AUDIT_FILTERS, event: multiChoice(), method: multiChoice() },
  },
};

/** The connector call log's filters: the header's range (start–end or from–to), one connector, checks, search. */
export type CallFilters = { q: string; connector: string; environment: string; outcome: string; origin: string; start: string; end: string; from: string; to: string };
/**
 * The connector call log (Open API), newest first; `call` (the one open in the dialog) stays while paging. Without a
 * range in the URL it reads today (app time zone), as the header's date control says.
 */
export const CONNECTOR_CALLS: TableDef<CallFilters> = {
  facets: true, key: INTEGRATIONS_KEY[0], path: "/api/integrations/calls", transient: ["call"],
  spec: { sorts: CALL_SORTS, defaultSort: "-startedAt", search: ["q"], filters: { q: text(200), connector: uuidOnly, environment: multiChoice(), outcome: multiChoice(), origin: multiChoice(), start: timeExpression, end: timeExpression, from: isoDate, to: isoDate } },
  params: ({ start, end, from, to, ...rest }) => ({ ...rest, ...(resolveTimeRange({ start, end }, Date.now()) ? { start, end } : customRange({ from, to }) ?? { from: appDate(Date.now()), to: appDate(Date.now()) }) }),
};

/**
 * The reports module's reads (the report generator, DEC-060): a space's report files (newest first, Final / Not
 * final, status and maker filters with counts; `recon`, `template` and `run` narrow it from a recon or a run) and its
 * templates.
 */
export const REPORTS_KEY = ["reports"] as const;
const reportsPath = (spaceId: string) => `/api/spaces/${encodeURIComponent(spaceId)}/reports` as const;
export type ReportFileFilters = { final: string; status: string; madeBy: string; recon: string; template: string; run: string };
const REPORT_FILES_SPEC: TableSpec<ReportFileFilters> = {
  sorts: REPORT_FILE_SORTS, defaultSort: "-madeAt",
  filters: { final: multiChoice(), status: multiChoice(), madeBy: multiChoice(), recon: text(36), template: text(36), run: text(36) },
};
export const REPORT_FILES = (spaceId: string): TableDef<ReportFileFilters> => ({ key: REPORTS_KEY[0], path: `${reportsPath(spaceId)}/files`, spec: REPORT_FILES_SPEC, facets: true });
export type ReportTemplateFilters = { q: string; recon: string };
const REPORT_TEMPLATES_SPEC: TableSpec<ReportTemplateFilters> = { sorts: REPORT_TEMPLATE_SORTS, defaultSort: "name", search: ["q"], filters: { q: text(200), recon: text(36) } };
export const REPORT_TEMPLATES = (spaceId: string): TableDef<ReportTemplateFilters> => ({ key: REPORTS_KEY[0], path: `${reportsPath(spaceId)}/templates`, spec: REPORT_TEMPLATES_SPEC });
export const reportTemplate = (spaceId: string, id: string) => ({ key: [...REPORTS_KEY, "template", spaceId, id] as const, url: `${reportsPath(spaceId)}/templates/${encodeURIComponent(id)}` });
export const reportVersions = (spaceId: string, id: string) => ({ key: [...REPORTS_KEY, "versions", spaceId, id] as const, url: `${reportsPath(spaceId)}/templates/${encodeURIComponent(id)}/versions?pageSize=100` });
/** The report files a run made (the run page's link to them); the first page is enough for its count. */
export const reportFilesOfRun = (spaceId: string, runId: string) => ({ key: [...REPORTS_KEY, "run", spaceId, runId] as const, url: `${reportsPath(spaceId)}/files?run=${encodeURIComponent(runId)}` });
