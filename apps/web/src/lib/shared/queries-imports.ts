// Reads of the Import screens (DEC-066): apart from queries.ts so the other routes don't carry them in their first load
// (bundle budget, DEC-040), as queries-recon.ts. Keys start with the module (queries.test.ts reads this file too); the
// module key and the sidebar's badge query stay in queries.ts.
import { IMPORT_CHECK_SORTS, IMPORT_FEED_SORTS, IMPORT_HISTORY_SORTS, IMPORT_MONITOR_FEED_SORTS, IMPORT_MONITOR_RECON_SORTS, IMPORT_RUN_SORTS } from "@starterkit/shared/paging";
import { selectionValues } from "@starterkit/shared/filter-selection";
import { IMPORTS_KEY, type TableDef } from "./queries";
import { isoDate, multiChoice, oneOf, readTable, tableRequest, text } from "./table-state";

// ---- Monitoring by exception (DEC-067): /imports/monitoring and a feed's page under it.

/** Monitoring's overview: D-1 at a glance, Needs attention and the connections (GET /api/imports/monitoring). */
export const importMonitoring = { key: [...IMPORTS_KEY, "monitoring"] as const, url: "/api/imports/monitoring" };
/** Today's arrivals of D-1, every feed, by due time. */
export const importTimeline = { key: [...IMPORTS_KEY, "monitoring", "timeline"] as const, url: "/api/imports/monitoring/timeline" };

/** The recons table's URL filters: search, D-1 state, scheduler state and recon category (ids and "none"). */
export type ImportMonitorFilters = { q: string; state: string; scheduler: string; category: string };
/** Monitoring's table by recon (default) or by feed (`?view=feed`), in the URL and in saved views; the filters are shared. */
export const MONITOR_VIEWS = [{ value: "recon", label: "By recon" }, { value: "feed", label: "By feed" }] as const;
export type MonitorView = (typeof MONITOR_VIEWS)[number]["value"];
export const monitorViewOf = (raw: string | null): MonitorView => (raw === "feed" ? "feed" : "recon");
/** The view, kept when either table pages, sorts or filters (each table's own keys are the plain ones). */
const MONITOR_PAGE_STATE = ["view"] as const;
const monitorFilters = { q: text(200), state: multiChoice(), scheduler: multiChoice(), category: multiChoice() };
/** Recons that read a feed, grouped by category; worst first by default (the API's order). */
export const IMPORT_MONITOR_RECONS: TableDef<ImportMonitorFilters> = {
  key: IMPORTS_KEY[0], path: "/api/imports/monitoring/recons", facets: true, transient: MONITOR_PAGE_STATE,
  spec: { sorts: IMPORT_MONITOR_RECON_SORTS, defaultSort: "worst", search: ["q"], filters: monitorFilters },
};
/** Every feed, flat (By feed); worst D-1 first by default. */
export const IMPORT_MONITOR_FEEDS: TableDef<ImportMonitorFilters> = {
  key: IMPORTS_KEY[0], path: "/api/imports/monitoring/by-feed", facets: true, transient: MONITOR_PAGE_STATE,
  spec: { sorts: IMPORT_MONITOR_FEED_SORTS, defaultSort: "worst", search: ["q"], filters: monitorFilters },
};
/**
 * The two sections under the recons table ("Not in a recon you can see", "No source reads it yet"), with the table's
 * search, state and scheduler filters from the URL (no category: their feeds are in no recon the viewer sees).
 */
export function importMonitorSections(sp: URLSearchParams | string) {
  const f = readTable(new URLSearchParams(sp), IMPORT_MONITOR_RECONS.spec);
  const q = new URLSearchParams();
  if (f.q) q.set("q", f.q);
  for (const k of ["state", "scheduler"] as const) for (const v of selectionValues(f[k])) q.append(k, v);
  const url = `/api/imports/monitoring/feeds${q.size ? `?${q}` : ""}`;
  return { key: [...IMPORTS_KEY, "monitoring", "sections", url] as const, url };
}
/** A feed's month (`YYYY-MM`) from the URL; "" = the API's default, D-1's month. */
export const monthOf = (raw: string | null): string => (raw && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : "");
/** A feed's page: its monitoring part and the month calendar of `month` ("" = D-1's). */
export const importFeedMonitor = (id: string, month = "") => {
  const url = `/api/imports/monitoring/feeds/${encodeURIComponent(id)}${month ? `?${new URLSearchParams({ month })}` : ""}`;
  return { key: [...IMPORTS_KEY, "monitoring", "feed", id, month] as const, url };
};

export type ImportFeedFilters = { q: string };
export const IMPORT_FEEDS: TableDef<ImportFeedFilters> = {
  key: IMPORTS_KEY[0], path: "/api/imports/feeds",
  spec: { sorts: IMPORT_FEED_SORTS, defaultSort: "name", search: ["q"], filters: { q: text(200) } },
};
export const importFeed = (id: string) => ({ key: [...IMPORTS_KEY, "feed", id] as const, url: `/api/imports/feeds/${encodeURIComponent(id)}` });
const feedPath = (id: string, tail: string) => `/api/imports/feeds/${encodeURIComponent(id)}/${tail}` as const;
/** The feed page's own URL state the logs keep when they page or sort: the log shown and the calendar's month. */
const FEED_PAGE_STATE = ["log", "month"] as const;
/** A feed's run log, check log and staging history (its page under Monitoring). */
export const importRuns = (id: string): TableDef<{ status: string }> => ({
  key: IMPORTS_KEY[0], path: feedPath(id, "runs"), transient: FEED_PAGE_STATE,
  spec: { sorts: IMPORT_RUN_SORTS, defaultSort: "-startedAt", filters: { status: oneOf(["", "running", "done", "failed", "crashed"], "") } },
});
export const importChecks = (id: string): TableDef<{ date: string }> => ({
  key: IMPORTS_KEY[0], path: feedPath(id, "checks"), transient: FEED_PAGE_STATE, spec: { sorts: IMPORT_CHECK_SORTS, defaultSort: "-at", filters: { date: isoDate } },
});
export const importHistory = (id: string): TableDef<{ date: string; status: string }> => ({
  key: IMPORTS_KEY[0], path: feedPath(id, "history"), transient: FEED_PAGE_STATE,
  spec: { sorts: IMPORT_HISTORY_SORTS, defaultSort: "-createdAt", filters: { date: isoDate, status: oneOf(["", "PROCESSING", "IMPORTED", "FAILED", "SUPERSEDED", "RERUN"], "") } },
});
/** Whether a feed's staging table exists and is prepared for revisions (spec 2026-11-30 §8: it has deleted_at). */
export const importTableStatus = (id: string) => ({ key: [...IMPORTS_KEY, "table-status", id] as const, url: `/api/imports/feeds/${encodeURIComponent(id)}/table/status` });
/** What a run of `dates` would do now (the Run dialog's list), and why the feed can't run yet. */
export const importRunPlan = (id: string, dates: readonly string[]) => {
  const list = [...dates].sort().join(",");
  return { key: [...IMPORTS_KEY, "run-plan", id, list] as const, url: `/api/imports/feeds/${encodeURIComponent(id)}/run-plan?${new URLSearchParams({ dates: list })}` };
};
/**
 * A feed's newest runs (its Runs log's first page at its defaults, under the same key, so watching a run started from
 * Monitoring refreshes that log too).
 */
export const latestRuns = (id: string) => {
  const def = importRuns(id);
  const { url } = tableRequest(def.path, readTable(new URLSearchParams(), def.spec), def.spec);
  return { key: [def.key, url] as const, url };
};
/** A feed page's logs: which log it shows (`?log=runs|checks|history`), runs by default. */
export const IMPORT_LOGS = [{ value: "runs", label: "Runs" }, { value: "checks", label: "Checks" }, { value: "history", label: "History" }] as const;
export type ImportLog = (typeof IMPORT_LOGS)[number]["value"];
/**
 * Monitoring's logs moved to each feed's page (DEC-067): an older `/imports/monitoring?feed=<id>&log=…` (a link, a
 * remembered or saved view) goes to `/imports/monitoring/<id>`, on the same log; null = no such link.
 */
export function legacyFeedLogHref(search: Pick<URLSearchParams, "get"> | string): string | null {
  const sp = typeof search === "string" ? new URLSearchParams(search) : search;
  const feed = sp.get("feed");
  if (!feed || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(feed)) return null;
  const log = importLogOf(sp.get("log"));
  return `/imports/monitoring/${feed}${log === "runs" ? "" : `?log=${log}`}`;
}
export const importLogOf = (value: string | null): ImportLog => IMPORT_LOGS.find((l) => l.value === value)?.value ?? "runs";
export const hostConnection = { key: [...IMPORTS_KEY, "host-connection"] as const, url: "/api/imports/connections/host" };
/** A file feed's own FTP / SFTP server (never its secret); 404 before one is saved. */
export const importFeedConnection = (id: string) => ({ key: [...IMPORTS_KEY, "feed-connection", id] as const, url: `/api/imports/feeds/${encodeURIComponent(id)}/connection` });
export const importDate = (id: string, date: string) => ({ key: [...IMPORTS_KEY, "date", id, date] as const, url: `/api/imports/feeds/${encodeURIComponent(id)}/dates/${encodeURIComponent(date)}` });

