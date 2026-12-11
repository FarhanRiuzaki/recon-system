import { filterQueryValues } from "@starterkit/shared/filter-selection";
import "server-only";
import { type DehydratedState, dehydrate, QueryClient, type QueryKey } from "@tanstack/react-query";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import type { z } from "zod";
import { Hydrate } from "@/lib/client/hydrate";
import { ApprovalListQuery } from "@starterkit/shared/contracts/approvals";
import { ImportCheckListQuery, ImportFeedListQuery, ImportHistoryListQuery, ImportMonitorFeedQuery, ImportMonitorReconQuery, ImportRunListQuery } from "@starterkit/shared/contracts/imports";
import { InboxFileListQuery } from "@starterkit/shared/contracts/inbox";
import { CallListQuery, ConnectorListQuery, PostingGroupListQuery } from "@starterkit/shared/contracts/integrations";
import { ActionRunListQuery } from "@starterkit/shared/contracts/breaks";
import { WorkflowListQuery } from "@starterkit/shared/contracts/workflows";
import { ResultListQuery } from "@starterkit/shared/contracts/results";
import { ActivityQuery, AuthLogQuery, TargetActivityQuery } from "@starterkit/shared/contracts/audit";
import { BreakCandidateQuery, BreakListQuery } from "@starterkit/shared/contracts/breaks";
import { SessionListQuery } from "@starterkit/shared/contracts/me";
import { ProjectListQuery } from "@starterkit/shared/contracts/projects";
import { ReconCategoryListQuery } from "@starterkit/shared/contracts/recon-categories";
import { ReconActivityQuery, ReconListQuery, ReconRunItemQuery, ReconVersionListQuery, SignoffListQuery } from "@starterkit/shared/contracts/recon";
import { IngestListQuery, RecordListQuery, SourceListQuery, SourceVersionListQuery } from "@starterkit/shared/contracts/sources";
import { ReportDatabaseListQuery, ReportDestinationListQuery, ReportFileListQuery, ReportListQuery, ReportSendListQuery, ReportTemplateListQuery } from "@starterkit/shared/contracts/reports";
import { SpaceMemberListQuery } from "@starterkit/shared/contracts/spaces";
import { PermissionListQuery, RoleListQuery } from "@starterkit/shared/contracts/rbac";
import { UserListQuery } from "@starterkit/shared/contracts/users";
import { ACTION_RUNS, ACTIVITY, AUTH_LOG, activityEntry, CONNECTOR_CALLS, CONNECTOR_OPTIONS, connectorDetail, CONNECTORS, dashboardRead, ME_KEY, reconDashboardRead, MY_DEVICES, MY_SESSIONS, PERMISSIONS_TABLE, POSTING_GROUPS, postingGroup, projectDetail, PROJECTS, SPACE_MEMBERS, spaceDetail, spaceOptions, roleKey, roleOptions, reconCategoryOptions, roleUrl, ROLES, SUPERADMINS, sideSourceOptions, sourceActivity, sourceDetail, sourceFiles, sourcePullsFirst, sourceQuarantine, sourceRecords, SOURCES, sourceSnapshots, sourceSummary, sourceVersion, sourceVersions, type TableDef, userDetail as userDetailQuery, userDevices as userDevicesQuery, USERS, userSessions as userSessionsTable, userSpaces as userSpacesQuery, INBOX_FILES, inboxFolders } from "@/lib/shared/queries";
import { REPORT_DATABASES, REPORT_FILES, REPORT_TEMPLATES, REPORT_DESTINATIONS, REPORT_SENDS, REPORTS, reportDeliverySummary, reportItem, reportTemplate, reportVersions } from "@/lib/shared/queries-reports";
import { hostConnection, IMPORT_FEEDS, IMPORT_MONITOR_FEEDS, IMPORT_MONITOR_RECONS, monitorViewOf, importChecks, importFeed, importFeedMonitor, importHistory, type ImportLog, importLogOf, importMonitoring, importMonitorSections, importRuns, monthOf } from "@/lib/shared/queries-imports";
import { APPROVALS, BREAKS, breakActivity, breakSummaryUrl, myApprovals, reconOpenSummary, reconReasons, breakCandidates, breakDetail, draftSimulations, reconActivity, reconDetail, reconRun, reconLastTick, reconLive, reconRunItems, reconRunsFirst, reconSignoffs, reconTrend, RECONS, spaceWorkflow, WORKFLOWS, reconVersion, reconVersions, spaceToday, RESULTS, resultColumns, resultCountsUrl, reconOptions, RECON_CATEGORIES } from "@/lib/shared/queries-recon";
import { facetsRequest, readTable, tableRequest } from "@/lib/shared/table-state";
import { backendJson, v1Path } from "./backend";
import { getSession } from "./session";

/**
 * One first-page read of a screen: the browser hook's query key and the `/api/...` URL the hook fetches (null = the
 * request would be the route's 400: nothing to prefetch).
 */
/** `also`: reads that go with it (a list's filter counts), prefetched beside it. */
export type Read = { key: QueryKey; path: string | null; also?: readonly Read[] };

export type SearchParams = Record<string, string | string[] | undefined>;
/** Next's `searchParams` prop → URLSearchParams (`get` = the first value, as in the browser). */
export function toSearch(sp: SearchParams): URLSearchParams {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) for (const x of Array.isArray(v) ? v : v == null ? [] : [v]) out.append(k, x);
  return out;
}

/**
 * The first page of a server table at the URL state `sp`: the key and request useTableQuery builds (tableRequest).
 * A request the route's schema would reject (400) reads nothing.
 */
export function table<F extends Record<string, string>, Q>(def: TableDef<F>, sp: URLSearchParams, schema: z.ZodType<Q>, more: readonly ((filterQuery: string) => string)[] = []): Read {
  const { url, filterQuery } = tableRequest(def.path, readTable(sp, def.spec), def.spec, def.params, { search: sp, keys: def.rawFilters ?? [] });
  const ok = schema.safeParse(filterQueryValues(new URL(url, "http://local").searchParams)).success;
  // its filter counts and `more` reads under the same filters (a summary): the screen reads them beside the rows, no request after hydration
  const also = [...(def.facets ? [facetsRequest(def.path, filterQuery)] : []), ...more.map((m) => m(filterQuery))].map((u) => ({ key: [def.key, u], path: ok ? u : null }));
  return { key: [def.key, url], path: ok ? url : null, ...(also.length ? { also } : {}) };
}

/** What each screen reads first (app/(main)/** page.tsx lists its own), each the GET its browser hook sends. */
export const reads = {
  dashboard: (sp = new URLSearchParams()): Read => dashboardRead(sp),
  reconDashboard: (sp = new URLSearchParams()): Read => reconDashboardRead(sp),
  me: (): Read => ({ key: ME_KEY, path: "/api/me" }),
  mySessions: (sp: URLSearchParams) => table(MY_SESSIONS, sp, SessionListQuery),
  myDevices: (): Read => ({ key: MY_DEVICES.key, path: MY_DEVICES.url }),
  users: (sp: URLSearchParams) => table(USERS, sp, UserListQuery),
  roleOptions: (): Read => ({ key: roleOptions().key, path: roleOptions().url }),
  superadmins: (): Read => ({ key: SUPERADMINS.key, path: SUPERADMINS.url }),
  user: (id: string): Read => ({ key: userDetailQuery(id).key, path: userDetailQuery(id).url }),
  userSessions: (id: string, sp: URLSearchParams) => table(userSessionsTable(id), sp, SessionListQuery),
  userDevices: (id: string): Read => ({ key: userDevicesQuery(id).key, path: userDevicesQuery(id).url }),
  userSpaces: (id: string): Read => ({ key: userSpacesQuery(id).key, path: userSpacesQuery(id).url }),
  roles: (sp: URLSearchParams) => table(ROLES, sp, RoleListQuery),
  connectors: (sp: URLSearchParams) => table(CONNECTORS, sp, ConnectorListQuery),
  connectorCalls: (sp: URLSearchParams) => table(CONNECTOR_CALLS, sp, CallListQuery),
  connectorOptions: (): Read => ({ key: CONNECTOR_OPTIONS.key, path: CONNECTOR_OPTIONS.url }),
  actionRuns: (spaceId: string, sp: URLSearchParams) => table(ACTION_RUNS(spaceId), sp, ActionRunListQuery),
  postingGroups: (spaceId: string, configId: string, sp: URLSearchParams) => table(POSTING_GROUPS(spaceId, configId), sp, PostingGroupListQuery),
  postingGroup: (spaceId: string, configId: string, id: string): Read => ({ key: postingGroup(spaceId, configId, id).key, path: postingGroup(spaceId, configId, id).url }),
  connector: (id: string): Read => ({ key: connectorDetail(id).key, path: connectorDetail(id).url }),
  role: (id: string): Read => ({ key: roleKey(id), path: roleUrl(id) }),
  permissions: (sp: URLSearchParams) => table(PERMISSIONS_TABLE, sp, PermissionListQuery),
  activityEntry: (id: string): Read => ({ key: activityEntry(id).key, path: activityEntry(id).url }),
  activity: (sp: URLSearchParams) => table(ACTIVITY, sp, ActivityQuery),
  authLog: (sp: URLSearchParams) => table(AUTH_LOG, sp, AuthLogQuery),
  projects: (sp: URLSearchParams) => table(PROJECTS, sp, ProjectListQuery),
  project: (id: string): Read => ({ key: projectDetail(id).key, path: projectDetail(id).url }),
  /** Monitoring: D-1 at a glance, Needs attention and the connections. */
  importMonitoring: (): Read => ({ key: importMonitoring.key, path: importMonitoring.url }),
  /** Monitoring's recons table at the URL's filters, page and sort, with its filter counts. */
  importMonitorRecons: (sp: URLSearchParams) => table(IMPORT_MONITOR_RECONS, sp, ImportMonitorReconQuery),
  /** Monitoring by feed (`?view=feed`): every feed, at the URL's filters, page and sort, with its filter counts. */
  importMonitorFeeds: (sp: URLSearchParams) => table(IMPORT_MONITOR_FEEDS, sp, ImportMonitorFeedQuery),
  /** The feeds outside the recons table, under the table's search and filters. */
  importMonitorSections: (sp: URLSearchParams): Read => ({ key: importMonitorSections(sp).key, path: importMonitorSections(sp).url }),
  /** A feed's page under Monitoring: the feed and the calendar of the URL's month. */
  importFeedMonitor: (id: string, sp: URLSearchParams): Read => {
    const r = importFeedMonitor(id, monthOf(sp.get("month")));
    return { key: r.key, path: r.url };
  },
  importFeeds: (sp: URLSearchParams) => table(IMPORT_FEEDS, sp, ImportFeedListQuery),
  importFeed: (id: string): Read => ({ key: importFeed(id).key, path: importFeed(id).url }),
  /** The shared host connection (a 404 before one is saved: the hook then reads it in the browser and finds none). */
  importHostConnection: (): Read => ({ key: hostConnection.key, path: hostConnection.url }),
  /** One feed's log on its page under Monitoring (Runs, Checks or History), its first page at the URL's sort and page. */
  importLog: (feedId: string, log: ImportLog, sp: URLSearchParams): Read =>
    (log === "checks" ? table(importChecks(feedId), sp, ImportCheckListQuery)
      : log === "history" ? table(importHistory(feedId), sp, ImportHistoryListQuery)
        : table(importRuns(feedId), sp, ImportRunListQuery)),
  spaceOptions: (): Read => ({ key: spaceOptions().key, path: spaceOptions().url }),
  space: (id: string): Read => ({ key: spaceDetail(id).key, path: spaceDetail(id).url }),
  spaceMembers: (id: string, sp: URLSearchParams) => table(SPACE_MEMBERS(id), sp, SpaceMemberListQuery),
  inboxFolders: (spaceId: string): Read => ({ key: inboxFolders(spaceId).key, path: inboxFolders(spaceId).url }),
  inboxFiles: (spaceId: string, folder: string, sp: URLSearchParams) => table(INBOX_FILES(spaceId, folder), sp, InboxFileListQuery),
  sources: (spaceId: string, sp: URLSearchParams) => table(SOURCES(spaceId), sp, SourceListQuery),
  reportRows: (spaceId: string, sp: URLSearchParams) => table(REPORTS(spaceId), sp, ReportListQuery),
  reportItem: (spaceId: string, id: string): Read => ({ key: reportItem(spaceId, id).key, path: reportItem(spaceId, id).url }),
  reportDestinations: (spaceId: string, sp: URLSearchParams) => table(REPORT_DESTINATIONS(spaceId), sp, ReportDestinationListQuery),
  reportDatabases: (spaceId: string, sp: URLSearchParams) => table(REPORT_DATABASES(spaceId), sp, ReportDatabaseListQuery),
  reportSends: (spaceId: string, reportId: string, sp: URLSearchParams) => table(REPORT_SENDS(spaceId, reportId), sp, ReportSendListQuery),
  reportDeliverySummary: (spaceId: string): Read => ({ key: reportDeliverySummary(spaceId).key, path: reportDeliverySummary(spaceId).url }),
  reportFiles: (spaceId: string, reportId: string, sp: URLSearchParams) => table(REPORT_FILES(spaceId, reportId), sp, ReportFileListQuery),
  reportTemplates: (spaceId: string, sp: URLSearchParams) => table(REPORT_TEMPLATES(spaceId), sp, ReportTemplateListQuery),
  reportTemplate: (spaceId: string, id: string): Read => ({ key: reportTemplate(spaceId, id).key, path: reportTemplate(spaceId, id).url }),
  reportVersions: (spaceId: string, id: string): Read => ({ key: reportVersions(spaceId, id).key, path: reportVersions(spaceId, id).url }),
  sourceSummary: (spaceId: string): Read => ({ key: sourceSummary(spaceId).key, path: sourceSummary(spaceId).url }),
  source: (spaceId: string, id: string): Read => ({ key: sourceDetail(spaceId, id).key, path: sourceDetail(spaceId, id).url }),
  sourceFiles: (spaceId: string, id: string, sp: URLSearchParams) => table(sourceFiles(spaceId, id), sp, IngestListQuery),
  sourceSnapshots: (spaceId: string, id: string, sp: URLSearchParams) => table(sourceSnapshots(spaceId, id), sp, IngestListQuery),
  sourceQuarantine: (spaceId: string, id: string, sp: URLSearchParams) => table(sourceQuarantine(spaceId, id), sp, IngestListQuery),
  sourcePulls: (spaceId: string, id: string): Read => ({ key: sourcePullsFirst(spaceId, id).key, path: sourcePullsFirst(spaceId, id).url }),
  sourceRecords: (spaceId: string, id: string, sp: URLSearchParams) => table(sourceRecords(spaceId, id), sp, RecordListQuery),
  sourceVersions: (spaceId: string, id: string, sp: URLSearchParams) => table(sourceVersions(spaceId, id), sp, SourceVersionListQuery),
  sourceActivity: (spaceId: string, id: string, sp: URLSearchParams) => table(sourceActivity(spaceId, id), sp, IngestListQuery),
  sourceVersion: (spaceId: string, id: string, versionId: string): Read => ({ key: sourceVersion(spaceId, id, versionId).key, path: sourceVersion(spaceId, id, versionId).url }),
  approvals: (spaceId: string, sp: URLSearchParams) => table(APPROVALS(spaceId), sp, ApprovalListQuery),
  breaks: (spaceId: string, sp: URLSearchParams) => table(BREAKS(spaceId), sp, BreakListQuery, [(fq) => breakSummaryUrl(spaceId, fq)]),
  break: (spaceId: string, id: string): Read => ({ key: breakDetail(spaceId, id).key, path: breakDetail(spaceId, id).url }),
  breakCandidates: (spaceId: string, id: string, sp: URLSearchParams) => table(breakCandidates(spaceId, id), sp, BreakCandidateQuery),
  breakActivity: (spaceId: string, id: string, sp: URLSearchParams) => table(breakActivity(spaceId, id), sp, TargetActivityQuery),
  recons: (spaceId: string, sp: URLSearchParams) => table(RECONS(spaceId), sp, ReconListQuery),
  /** The Recon categories page's list (DEC-067). */
  reconCategories: (sp: URLSearchParams) => table(RECON_CATEGORIES, sp, ReconCategoryListQuery),
  /** The catalog in its order: the category pickers and filters (recons, sources, Operation result, the new recon wizard). */
  reconCategoryOptions: (): Read => ({ key: reconCategoryOptions.key, path: reconCategoryOptions.url }),
  recon: (spaceId: string, id: string): Read => ({ key: reconDetail(spaceId, id).key, path: reconDetail(spaceId, id).url }),
  reconVersions: (spaceId: string, id: string, sp: URLSearchParams) => table(reconVersions(spaceId, id), sp, ReconVersionListQuery),
  reconActivity: (spaceId: string, id: string, sp: URLSearchParams) => table(reconActivity(spaceId, id), sp, ReconActivityQuery),
  reconSignoffs: (spaceId: string, id: string, sp: URLSearchParams) => table(reconSignoffs(spaceId, id), sp, SignoffListQuery),
  workflows: (spaceId: string, sp: URLSearchParams) => table(WORKFLOWS(spaceId), sp, WorkflowListQuery),
  spaceWorkflow: (spaceId: string, id: string): Read => ({ key: spaceWorkflow(spaceId, id).key, path: spaceWorkflow(spaceId, id).url }),
  reconVersion: (spaceId: string, id: string, versionId: string): Read => ({ key: reconVersion(spaceId, id, versionId).key, path: reconVersion(spaceId, id, versionId).url }),
  draftSimulations: (spaceId: string, id: string, versionId: string): Read => ({ key: draftSimulations(spaceId, id, versionId).key, path: draftSimulations(spaceId, id, versionId).url }),
  reconRun: (spaceId: string, id: string, runId: string): Read => ({ key: reconRun(spaceId, id, runId).key, path: reconRun(spaceId, id, runId).url }),
  reconRunItems: (spaceId: string, id: string, runId: string, sp: URLSearchParams, passes: readonly { accept: string; cardinality: string; side?: string }[]) =>
    table(reconRunItems(spaceId, id, runId, passes), sp, ReconRunItemQuery),
  spaceToday: (spaceId: string): Read => ({ key: spaceToday(spaceId).key, path: spaceToday(spaceId).url }),
  myApprovals: (spaceId: string): Read => ({ key: myApprovals(spaceId).key, path: myApprovals(spaceId).url }),
  reconLive: (spaceId: string, id: string): Read => ({ key: reconLive(spaceId, id).key, path: reconLive(spaceId, id).url }),
  reconTrend: (spaceId: string, id: string): Read => ({ key: reconTrend(spaceId, id).key, path: reconTrend(spaceId, id).url }),
  reconOpenSummary: (spaceId: string, id: string): Read => ({ key: reconOpenSummary(spaceId, id).key, path: reconOpenSummary(spaceId, id).url }),
  reconReasons: (spaceId: string, id: string): Read => ({ key: reconReasons(spaceId, id).key, path: reconReasons(spaceId, id).url }),
  reconRunsFirst: (spaceId: string, id: string): Read => ({ key: reconRunsFirst(spaceId, id).key, path: reconRunsFirst(spaceId, id).url }),
  reconLastTick: (spaceId: string, id: string): Read => ({ key: reconLastTick(spaceId, id).key, path: reconLastTick(spaceId, id).url }),
  sideSourceOptions: (spaceId: string): Read => ({ key: sideSourceOptions(spaceId).key, path: sideSourceOptions(spaceId).url }),
  reconOptions: (spaceId: string): Read => ({ key: reconOptions(spaceId).key, path: reconOptions(spaceId).url }),
  resultColumns: (spaceId: string, configId: string): Read => ({ key: resultColumns(spaceId, configId).key, path: resultColumns(spaceId, configId).url }),
  results: (spaceId: string, configId: string, sp: URLSearchParams) => table(RESULTS(spaceId, configId), sp, ResultListQuery, [(fq) => resultCountsUrl(spaceId, configId, fq)]),
};

type SpecHolder = { id?: string; spec?: { sides?: { source_id: string }[] }; draft?: SpecHolder | null; published?: SpecHolder | null };
/**
 * What a recon page shows beside the recon (the recon, or its version `versionId`): read once on the server to learn
 * which sources the spec names, so the builder's field names render filled on the first paint; on the recon's own
 * page also its open draft with the names of the people it names (the maker beside "Draft vN").
 */
export async function reconSourceReads(spaceId: string, configId: string, versionId?: string): Promise<Read[]> {
  const s = await getSession();
  const path = v1Path(versionId ? reconVersion(spaceId, configId, versionId).url : reconDetail(spaceId, configId).url);
  if (!s.token || !path) return [];
  const { data } = await backendJson<SpecHolder>(path, { token: s.token, req: { headers: await headers() } });
  const sides = (data?.spec ?? data?.draft?.spec ?? data?.published?.spec)?.sides;
  // the open draft: its people, and its latest simulation for the simulation bar
  const draft = !versionId && data?.draft?.id ? [reads.reconVersion(spaceId, configId, data.draft.id), reads.draftSimulations(spaceId, configId, data.draft.id)] : [];
  return [...sourceReads(spaceId, sides), ...draft];
}
/** The sources a spec's sides read, once each. */
const sourceReads = (spaceId: string, sides: { source_id: string }[] = []) => [...new Set(sides.map((x) => x.source_id))].map((id) => reads.source(spaceId, id));


/**
 * What a run's page shows: the run, its version (the passes name the tabs and decide the table's request) with its
 * sides' sources, and the items of the tab in the URL. Read once on the server for the version id and its passes.
 */
export async function reconRunReads(spaceId: string, configId: string, runId: string, sp: URLSearchParams): Promise<Read[]> {
  const s = await getSession();
  const path = v1Path(reconRun(spaceId, configId, runId).url);
  if (!s.token || !path) return [];
  const req = { headers: await headers() };
  const { data: run } = await backendJson<{ versionId: string }>(path, { token: s.token, req });
  if (!run) return [reads.reconRun(spaceId, configId, runId)];
  const vPath = v1Path(reconVersion(spaceId, configId, run.versionId).url);
  const { data: v } = vPath
    ? await backendJson<{ spec?: { passes?: { accept: string; cardinality: string; side?: string }[]; sides?: { source_id: string }[] } }>(vPath, { token: s.token, req }) : { data: null };
  return [
    reads.reconRun(spaceId, configId, runId), reads.reconVersion(spaceId, configId, run.versionId),
    reads.reconRunItems(spaceId, configId, runId, sp, v?.spec?.passes ?? []), ...sourceReads(spaceId, v?.spec?.sides),
  ];
}

/**
 * What Monitoring shows: the monitor and the log in the URL (`?feed=&log=`) of its feed, the first feed's when the URL
 * names none (the monitor is read once here to learn it), so the logs card renders filled on the first paint.
 */
/**
 * /imports/monitoring: the overview, the table of the URL's view (by recon: its first page and counts, and the two
 * sections; by feed: every feed's first page and counts) and the category names.
 */
export const importMonitoringReads = (sp: URLSearchParams): Read[] => [
  reads.importMonitoring(),
  ...(monitorViewOf(sp.get("view")) === "feed" ? [reads.importMonitorFeeds(sp)] : [reads.importMonitorRecons(sp), reads.importMonitorSections(sp)]),
  reads.reconCategoryOptions(),
];

/** /imports/monitoring/[feedId]: the feed and its month, and the log the URL names at its sort and page. */
export const importFeedMonitorReads = (id: string, sp: URLSearchParams): Read[] =>
  [reads.importFeedMonitor(id, sp), reads.importLog(id, importLogOf(sp.get("log")), sp)];

/**
 * Sends every read to the API (`/api/x` → `/v1/x`) with the session token, all at once, and puts each 200 answer under
 * its key in a dehydrated React Query cache. Anything else (403, 404, the API down) is left out: the browser then
 * fetches it and shows its own forbidden, not-found or error state.
 */
export async function prefetchState(token: string, list: readonly Read[], req?: { headers: Headers }): Promise<DehydratedState> {
  const client = new QueryClient();
  const answers = await Promise.all(list.map((r) => {
    const path = r.path && v1Path(r.path);
    return path ? backendJson(path, { token, req }) : null;
  }));
  answers.forEach((a, i) => {
    if (a?.status === 200) client.setQueryData(list[i]!.key, a.data);
  });
  return dehydrate(client);
}

/**
 * Server half of the no-flicker standard: a page wraps its screen in `<Prefetch reads={[…]}>`, so its first data is
 * read on the server from the same API endpoints the browser hooks call and handed to React Query; the page renders
 * filled on the first paint and the browser doesn't fetch it again. Without a full session nothing is read (the
 * layout sends the browser to sign-in).
 */
export async function Prefetch({ reads, children }: { reads: readonly Read[]; children: ReactNode }) {
  const list = reads.flatMap((r) => [r, ...(r.also ?? [])]);
  const s = await getSession();
  const state = s.token && s.csrf ? await prefetchState(s.token, list, { headers: await headers() }) : undefined;
  return <Hydrate state={state}>{children}</Hydrate>;
}
