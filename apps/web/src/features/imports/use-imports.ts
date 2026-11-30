import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ImportDateDto, ImportFeedDto, ImportFeedMonitorDto, ImportMonitoringDto, ImportMonitorSectionsDto, ImportTableStatusDto, ImportTimelineDto } from "@starterkit/shared/contracts/imports";
import { api, ApiError, retryUnlessNotFound } from "@/lib/client/api";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { importDate, importFeed, importFeedMonitor, importMonitoring, importMonitorSections, importTableStatus, importTimeline } from "@/lib/shared/queries-imports";

export { IMPORTS_KEY };

/** Whether an error is the API's "staging isn't set up" (409 invalid_state): a Monitoring page explains instead of failing. */
export const notSetUp = (e: unknown) => e instanceof ApiError && e.code === "invalid_state";
/** What a Monitoring page says while staging isn't set up (the API's reason goes first). */
export const NOT_SET_UP_NOTE = "Monitoring appears once the API and the worker have the staging database.";

/** How often Monitoring reads again while open (late data and stuck schedulers show up without a reload). */
export const MONITOR_POLL_MS = 60_000;
const live = { refetchInterval: MONITOR_POLL_MS, refetchOnWindowFocus: true } as const;

/** GET /api/imports/monitoring: D-1 at a glance, Needs attention and the connections; every minute and on focus. */
export function useMonitoring() {
  return useQuery({ queryKey: importMonitoring.key, queryFn: () => api<ImportMonitoringDto>(importMonitoring.url), ...live });
}

/** The feeds outside the recons table, under the table's search and filters (`sp` = the page's URL); the previous ones stay while the next load. */
export function useMonitorSections(sp: URLSearchParams) {
  const { key, url } = importMonitorSections(sp);
  return useQuery({ queryKey: key, queryFn: () => api<ImportMonitorSectionsDto>(url), placeholderData: keepPreviousData, ...live });
}

/** Today's arrivals of D-1 (the timeline). */
export function useTimeline() {
  return useQuery({ queryKey: importTimeline.key, queryFn: () => api<ImportTimelineDto>(importTimeline.url), ...live });
}

/** A feed's page under Monitoring at `month` ("" = D-1's); a 404 is final; the previous month stays while the next loads. */
export function useFeedMonitor(id: string, month: string) {
  const { key, url } = importFeedMonitor(id, month);
  return useQuery({
    queryKey: key, queryFn: () => api<ImportFeedMonitorDto>(url), retry: retryUnlessNotFound, ...live,
    // another month of the same feed keeps the one on screen; another feed never shows this one's
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[3] === id ? prev : undefined),
  });
}

/** One feed; a 404 is final. */
export function useFeed(id: string, enabled = true) {
  const { key, url } = importFeed(id);
  return useQuery({ queryKey: key, queryFn: () => api<ImportFeedDto>(url), enabled, retry: retryUnlessNotFound });
}

/** Whether the feed's staging table exists and is prepared for revisions (read from staging when the table panel opens). */
export function useTableStatus(id: string, enabled = true) {
  const { key, url } = importTableStatus(id);
  return useQuery({ queryKey: key, queryFn: () => api<ImportTableStatusDto>(url), enabled });
}

/** One MIS date of a feed opened (its calendar day): its checks and history versions. */
export function useFeedDate(id: string, date: string) {
  const { key, url } = importDate(id, date);
  return useQuery({ queryKey: key, queryFn: () => api<ImportDateDto>(url), retry: retryUnlessNotFound });
}
