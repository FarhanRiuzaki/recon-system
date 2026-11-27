// Reads of the Import screens (DEC-066): apart from queries.ts so the other routes don't carry them in their first load
// (bundle budget, DEC-040), as queries-recon.ts. Keys start with the module (queries.test.ts reads this file too); the
// module key and the sidebar's badge query stay in queries.ts.
import { IMPORT_CHECK_SORTS, IMPORT_FEED_SORTS, IMPORT_HISTORY_SORTS, IMPORT_RUN_SORTS } from "@starterkit/shared/paging";
import { IMPORTS_KEY, type TableDef } from "./queries";
import { isoDate, oneOf, text } from "./table-state";

/** Monitoring: every feed's scheduler and its last 14 MIS dates (the newest = yesterday, WIB). */
export const importMonitor = { key: [...IMPORTS_KEY, "monitor"] as const, url: "/api/imports/monitor" };
export type ImportFeedFilters = { q: string };
export const IMPORT_FEEDS: TableDef<ImportFeedFilters> = {
  key: IMPORTS_KEY[0], path: "/api/imports/feeds",
  spec: { sorts: IMPORT_FEED_SORTS, defaultSort: "name", search: ["q"], filters: { q: text(200) } },
};
export const importFeed = (id: string) => ({ key: [...IMPORTS_KEY, "feed", id] as const, url: `/api/imports/feeds/${encodeURIComponent(id)}` });
const feedPath = (id: string, tail: string) => `/api/imports/feeds/${encodeURIComponent(id)}/${tail}` as const;
/** A feed's run log, check log and staging history (its Monitor and History tabs). */
export const importRuns = (id: string): TableDef<{ status: string }> => ({
  key: IMPORTS_KEY[0], path: feedPath(id, "runs"), spec: { sorts: IMPORT_RUN_SORTS, defaultSort: "-startedAt", filters: { status: oneOf(["", "running", "done", "failed", "crashed"], "") } },
});
export const importChecks = (id: string): TableDef<{ date: string }> => ({
  key: IMPORTS_KEY[0], path: feedPath(id, "checks"), spec: { sorts: IMPORT_CHECK_SORTS, defaultSort: "-at", filters: { date: isoDate } },
});
export const importHistory = (id: string): TableDef<{ date: string; status: string }> => ({
  key: IMPORTS_KEY[0], path: feedPath(id, "history"),
  spec: { sorts: IMPORT_HISTORY_SORTS, defaultSort: "-createdAt", filters: { date: isoDate, status: oneOf(["", "PROCESSING", "IMPORTED", "FAILED", "SUPERSEDED", "RERUN"], "") } },
});
/** Monitoring's feed logs: which log of which feed the page shows (`?feed=<id>&log=runs|checks|history`), runs by default. */
export const IMPORT_LOGS = [{ value: "runs", label: "Runs" }, { value: "checks", label: "Checks" }, { value: "history", label: "History" }] as const;
export type ImportLog = (typeof IMPORT_LOGS)[number]["value"];
export const importLogOf = (value: string | null): ImportLog => IMPORT_LOGS.find((l) => l.value === value)?.value ?? "runs";
export const hostConnection = { key: [...IMPORTS_KEY, "host-connection"] as const, url: "/api/imports/connections/host" };
export const importDate = (id: string, date: string) => ({ key: [...IMPORTS_KEY, "date", id, date] as const, url: `/api/imports/feeds/${encodeURIComponent(id)}/dates/${encodeURIComponent(date)}` });

