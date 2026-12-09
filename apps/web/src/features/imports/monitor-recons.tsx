"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { type ReactNode, useMemo } from "react";
import { type Column, ColumnsMenu, DataTable, Failure, FilterChecks, FilterLayout, FilterSearch, Notice, Panel, Segmented, StatusChip, Toolbar, Truncate } from "@starterkit/ui/ds";
import { APP_TIME_ZONE_LABEL, appDayStart, formatDate, formatDateTime, formatNumber } from "@starterkit/ui/lib/format";
import { CELL_TRUNCATE } from "@starterkit/ui/ui/table";
import { NetworkIcon, UploadIcon } from "@starterkit/ui/ui/icons";
import { BRAND } from "@starterkit/shared/brand";
import type { ImportMonitorFeedDto, ImportMonitorFeedRowDto, ImportMonitorReconDto, ImportMonitorSectionsDto } from "@starterkit/shared/contracts/imports";
import { ARRIVED_STATES, DATE_STATES_WORST_FIRST, type DateState, SCHEDULER_STATES } from "@starterkit/shared/imports";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { errorText } from "@/lib/client/api";
import { useReconCategories } from "@/lib/client/use-recon-categories";
import { useTableQuery } from "@/lib/client/use-table-query";
import { IMPORT_MONITOR_FEEDS, IMPORT_MONITOR_RECONS, type ImportMonitorFilters, MONITOR_VIEWS, type MonitorView, monitorViewOf } from "@/lib/shared/queries-imports";
import { categoryFilterOptions, categoryValueLabel, UNCATEGORIZED_LABEL } from "@/lib/shared/recon-categories";
import { withCounts } from "@/lib/shared/table-state";
import { FeedStrip, Punctuality, StripHelp, StripKey } from "./feed-strip";
import { DATE_LEGEND, dateChip, runChip, SCHEDULER_DESCRIPTION, schedulerChip } from "./import-model";
import { arrivalText, monitorFeedHref } from "./monitoring-model";
import { MONITOR_POLL_MS, useMonitorSections } from "./use-imports";

const poll = () => MONITOR_POLL_MS;
/**
 * Monitoring's two tables (by recon, by feed: `?view=`), each read only while shown and again every minute; they share
 * the URL's filters. The page holds them, so the summary card filters the one shown.
 */
export function useMonitorTables() {
  const view = monitorViewOf(useSearchParams().get("view"));
  const recons = useTableQuery<ImportMonitorReconDto, ImportMonitorFilters>(IMPORT_MONITOR_RECONS, view === "recon", poll);
  const feeds = useTableQuery<ImportMonitorFeedRowDto, ImportMonitorFilters>(IMPORT_MONITOR_FEEDS, view === "feed", poll);
  return { view, recons, feeds, shown: view === "feed" ? feeds : recons };
}
export type MonitorTables = ReturnType<typeof useMonitorTables>;
/** The id of the shown table's region: a summary part scrolls and moves focus to it. */
export const MONITOR_TABLE_ID = "monitor-table";

const LINK = "font-medium text-fg hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const NONE = <span className="text-fg-3">–</span>;
/** One feed's line: the same height in every feed column, so a recon's feeds read across as rows (one block on a phone). */
const LINE = "flex h-9 min-w-0 items-center";
const TOP = "align-top";
export const FILTER_DEFAULTS: ImportMonitorFilters = { q: "", state: "", scheduler: "", category: "" };
const STATE_OPTIONS = DATE_STATES_WORST_FIRST.map((s) => ({ value: s, label: dateChip(s).label }));
const SCHEDULER_OPTIONS = SCHEDULER_STATES.map((s) => ({ value: s, label: schedulerChip(s).label }));
const stateLabel = (v: string) => STATE_OPTIONS.find((o) => o.value === v)?.label ?? v;
const schedulerLabel = (v: string) => SCHEDULER_OPTIONS.find((o) => o.value === v)?.label ?? v;
/** "Date 29 Nov", or "latest date" when the overview names no one date (feeds' latest dates differ: today for a file due on its own date; or not read yet). */
const misName = (date: string | null) => (date ? `Date ${formatDate(appDayStart(date))}` : "latest date");

/** A recon's group: its category, Uncategorized last (the API sorts the list by them). */
export const reconGroup = (r: Pick<ImportMonitorReconDto, "category">) => ({ key: r.category?.id ?? "none", label: r.category?.name ?? UNCATEGORIZED_LABEL });

/** "Ready", or how many of its feeds arrived: "2 of 3 feeds arrived". */
export function readyText(r: Pick<ImportMonitorReconDto, "ready" | "feeds">): string {
  if (r.ready) return "Ready";
  const arrived = r.feeds.filter((f) => f.current.state !== null && (ARRIVED_STATES as readonly DateState[]).includes(f.current.state)).length;
  return `${formatNumber(arrived)} of ${formatNumber(r.feeds.length)} feeds arrived`;
}

/** A feed's scheduler chip, its meaning in the tooltip. */
const Scheduler = ({ f }: { f: ImportMonitorFeedDto }) => <StatusChip {...schedulerChip(f.scheduler.state)} description={SCHEDULER_DESCRIPTION[f.scheduler.state]} />;
const FeedState = ({ f }: { f: ImportMonitorFeedDto }) => (f.current.state ? <StatusChip {...dateChip(f.current.state)} /> : <span className="text-caption text-fg-3">Not started</span>);
/** A feed's last arrival: its date and clock time (WIB). */
const Arrived = ({ f }: { f: ImportMonitorFeedDto }) => (f.lastArrivalAt
  ? <time dateTime={f.lastArrivalAt} className="tabular">{arrivalText(f.lastArrivalAt)}</time>
  : <span className="text-fg-3">None yet</span>);

/** A feed's last run (owner, 9 Dec): when it started and how it ended. */
const LastRun = ({ f }: { f: ImportMonitorFeedDto }) => {
  const r = f.scheduler.lastRun;
  if (!r) return <span className="text-fg-3">None yet</span>;
  return (
    <span className="flex items-center gap-2 whitespace-nowrap">
      <time dateTime={r.startedAt} className="tabular">{formatDateTime(Date.parse(r.startedAt))}</time><StatusChip {...runChip(r.status)} />
    </span>
  );
};

/** One cell per feed column: a line per feed, in the recon's feed order. */
const lines = (render: (f: ImportMonitorFeedDto) => ReactNode) => function FeedLines(r: ImportMonitorReconDto) {
  return <ul className="grid">{r.feeds.map((f) => <li key={f.id} className={LINE}>{render(f)}</li>)}</ul>;
};

/** The feed column: its name on a line; on a phone the whole feed (its state, strip, scheduler, last arrival, punctuality). */
function FeedNames({ r }: { r: ImportMonitorReconDto }) {
  return (
    <ul className="grid max-md:gap-2">
      {r.feeds.map((f) => (
        <li key={f.id} className="flex h-9 min-w-0 items-center max-md:grid max-md:h-auto max-md:gap-1.5 max-md:rounded-md max-md:border max-md:border-line max-md:p-2">
          <Truncate title={f.name}><Link href={monitorFeedHref(f.id)} className={LINK}>{f.name}</Link></Truncate>
          <span className="flex flex-wrap items-center gap-2 md:hidden">
            <FeedState f={f} /><FeedStrip strip={f.strip} kind={f.kind} /><Scheduler f={f} />
          </span>
          <span className="flex flex-wrap gap-x-3 text-caption text-fg-3 md:hidden">
            <span>Last arrival <Arrived f={f} /></span>
            <Punctuality p={f.punctuality} kind={f.kind} inline />
          </span>
        </li>
      ))}
    </ul>
  );
}

function columns(date: string | null): Column<ImportMonitorReconDto>[] {
  return [
    { key: "name", header: "Recon", sortable: true, mobile: "title", className: `${TOP} min-w-48`, cell: (r) => (
      <span className="grid min-w-0 max-w-80">
        <span className={LINE}><Truncate title={r.name}><Link href={`/spaces/${encodeURIComponent(r.space.id)}/recons/${encodeURIComponent(r.id)}`} className={LINK}>{r.name}</Link></Truncate></span>
        <span className="truncate text-caption text-fg-3">{r.space.name}</span>
      </span>
    ) },
    { key: "worst", header: "State", sortable: true, mobile: "meta", className: TOP,
      help: `The worst state among its feeds for ${date ? misName(date) : "each feed's latest date"}. Ready once every feed's date has arrived, on time or late.`,
      cell: (r) => (
        <span className="grid justify-items-start">
          <span className={LINE}><StatusChip {...dateChip(r.state)} /></span>
          <span className={r.ready ? "text-caption text-healthy-ink" : "text-caption text-fg-3"}>{readyText(r)}</span>
        </span>
      ) },
    { key: "feeds", header: "Feeds", hideable: false, mobile: "meta", className: `${TOP} min-w-40 max-md:w-full ${CELL_TRUNCATE}`, cell: (r) => <FeedNames r={r} /> },
    { key: "feedState", header: "Feed state", mobile: "hidden", className: TOP, help: `Each feed's ${misName(date)}.`, cell: lines((f) => <FeedState f={f} />) },
    { key: "strip", header: "Last 14 dates", mobile: "hidden", className: TOP, help: <StripKey />, cell: lines((f) => <FeedStrip strip={f.strip} kind={f.kind} />) },
    { key: "arrival", header: "Last arrival", mobile: "hidden", className: `${TOP} whitespace-nowrap`, cell: lines((f) => <Arrived f={f} />) },
    { key: "scheduler", header: "Scheduler", mobile: "hidden", className: TOP, cell: lines((f) => <Scheduler f={f} />) },
    { key: "nextRun", header: "Next run", mobile: "hidden", defaultHidden: true, className: `${TOP} whitespace-nowrap`, cell: lines((f) => (f.scheduler.nextRun ? formatDateTime(Date.parse(f.scheduler.nextRun)) : NONE)) },
    { key: "punctuality", header: "On time", mobile: "hidden", className: `${TOP} whitespace-nowrap`,
      help: `The share of the last 30 dates that arrived by their due time, and their median arrival (${APP_TIME_ZONE_LABEL}, the day after the date).`,
      cell: lines((f) => <Punctuality p={f.punctuality} kind={f.kind} inline />) },
  ];
}

/**
 * Monitoring's recons table (spec §6.3) and the two sections beside it, under one set of filters: one row per recon
 * that reads a feed, grouped by Recon category (a header row on each change: the API sorts grouped), worst first; its
 * feeds as lines across the feed columns (one block per feed on a phone). Then the feeds outside the table: those no
 * recon the viewer sees reads, and those no source reads yet. `t` is the page's table query (the summary card filters it too).
 */
export function MonitorRecons({ tables, date }: { tables: MonitorTables; date: string | null }) {
  const { view, recons, feeds } = tables;
  const t = tables.shown;
  const f = t.state;
  const pathname = usePathname();
  const sp = useSearchParams();
  const categories = useReconCategories().data?.items;
  const categoryOptions = useMemo(() => categoryFilterOptions(categories ?? []), [categories]);
  const fields = useMemo(() => [
    { key: "q", label: "Search" },
    { key: "state", label: "State", multiple: true, format: stateLabel },
    { key: "scheduler", label: "Scheduler", multiple: true, format: schedulerLabel },
    { key: "category", label: "Category", multiple: true, format: (v: string) => categoryValueLabel(categories, v) },
  ] as const, [categories]);
  const reconCols = useMemo(() => columns(date), [date]);
  const feedCols = useMemo(() => feedColumns(date), [date]);
  const filtered = f.q !== "" || f.state !== "" || f.scheduler !== "" || f.category !== "";
  /** Another view: the same filters and sort, from its first page (a history entry, as a filter: Back undoes it). */
  const show = (next: MonitorView) => {
    const q = new URLSearchParams(sp.toString());
    q.delete("page");
    if (next === "feed") q.set("view", "feed"); else q.delete("view");
    window.history.pushState(null, "", q.size ? `${pathname}?${q}` : pathname);
  };
  const switcher = <Segmented label="Show" value={view} onChange={show} options={MONITOR_VIEWS} />;
  return (
    <>
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the {view === "feed" ? "feeds" : "recons"}; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      {t.viewNotRemembered && <Notice>This filter selection works at this URL, but is too long to remember in navigation. Save a named view to reopen it.</Notice>}
      <FilterLayout<ImportMonitorFilters> busy={t.paging.busy} values={{ q: f.q, state: f.state, scheduler: f.scheduler, category: f.category }} defaults={FILTER_DEFAULTS} fields={fields}
        description={view === "feed"
          ? "Narrow the feeds to the ones you need. Category keeps the feeds a recon of that category reads."
          : "Narrow the recons to the ones you need. Search, state and scheduler also narrow the feeds outside them; category doesn't, since those feeds are in no recon you can see."}
        onApply={(values, options) => t.set(values, options)} filters={(draft, patch) => <>
          <FilterSearch label={view === "feed" ? "Search feeds" : "Search recons and feeds"} value={draft.q} onChange={(q) => patch({ q })} placeholder="Recon, category or feed" />
          <FilterChecks label="State" value={draft.state} options={withCounts(STATE_OPTIONS, t.facets?.state)} onChange={(state) => patch({ state })} />
          <FilterChecks label="Scheduler" value={draft.scheduler} options={withCounts(SCHEDULER_OPTIONS, t.facets?.scheduler)} onChange={(scheduler) => patch({ scheduler })} />
          <FilterChecks label="Category" value={draft.category} options={withCounts(categoryOptions, t.facets?.category)} onChange={(category) => patch({ category })} />
        </>}>
        {({ summary }) => (
          <div className="grid gap-section">
            <section id={MONITOR_TABLE_ID} aria-label={view === "feed" ? "Feeds" : "Recons"} tabIndex={-1} className="grid min-w-0 scroll-mt-20 outline-none">
              {view === "feed" ? (
                <Panel flush icon={UploadIcon} title="All feeds" count={feeds.count} legend={DATE_LEGEND}
                  description={`Every feed with its ${misName(date)} and the recons that read it, the worst first.`}
                  toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={feedCols} hidden={feeds.hidden} onChange={feeds.setHidden} /></>}>{switcher}</Toolbar>}>
                  {summary}
                  <DataTable label="Feeds" rowHeight="identity" columns={feedCols} hidden={feeds.hidden} rows={feeds.rows} rowKey={(r) => r.id} loading={feeds.loading}
                    sort={feeds.sort} onSortChange={feeds.onSortChange} paging={feeds.paging}
                    error={feeds.loadError ? { title: "Couldn't load feeds", cause: errorText(feeds.loadError), onRetry: () => void feeds.query.refetch() } : null}
                    empty={filtered
                      ? { icon: UploadIcon, title: "No feeds match", description: "Change the search or filters, or clear them to see every feed." }
                      : { icon: UploadIcon, title: "No feeds yet", description: "Feeds appear here once one is created." }} />
                </Panel>
              ) : (
                <Panel flush icon={NetworkIcon} title="Recons by category" count={recons.count} legend={DATE_LEGEND}
                  description={`Each recon that reads a feed, with its feeds' ${misName(date)}, the worst first.`}
                  toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={reconCols} hidden={recons.hidden} onChange={recons.setHidden} /></>}>{switcher}</Toolbar>}>
                  {summary}
                  <DataTable label="Recons" columns={reconCols} hidden={recons.hidden} rows={recons.rows} rowKey={(r) => r.id} loading={recons.loading} group={reconGroup}
                    sort={recons.sort} onSortChange={recons.onSortChange} paging={recons.paging}
                    error={recons.loadError ? { title: "Couldn't load recons", cause: errorText(recons.loadError), onRetry: () => void recons.query.refetch() } : null}
                    empty={filtered
                      ? { icon: NetworkIcon, title: "No recons match", description: "Change the search or filters, or clear them to see every recon." }
                      : { icon: NetworkIcon, title: "No recon reads a feed yet", description: "A recon appears here once it is published with a source that reads a feed's table." }} />
                </Panel>
              )}
            </section>
            {/* by feed, every feed is in the table: the sections would repeat it */}
            {view === "recon" && <MonitorSections filtered={f.q !== "" || f.state !== "" || f.scheduler !== ""} />}
          </div>
        )}
      </FilterLayout>
    </>
  );
}

/** Where a feed is read, by feed: "Category › Recon" a line each, or why none. */
function ReconsOf({ f }: { f: ImportMonitorFeedRowDto }) {
  if (!f.recons.length) return <span className="text-fg-3">{f.reach === "hidden" ? "Not in a recon you can see" : "No source reads it yet"}</span>;
  return (
    <ul className="grid gap-0.5">
      {f.recons.map((r) => (
        <li key={r.id} className="min-w-0">
          <Truncate title={`${r.category?.name ?? UNCATEGORIZED_LABEL} › ${r.name}`}>
            <span className="text-fg-3">{r.category?.name ?? UNCATEGORIZED_LABEL} › </span>
            <Link href={`/spaces/${encodeURIComponent(r.space.id)}/recons/${encodeURIComponent(r.id)}`} className={LINK}>{r.name}</Link>
          </Truncate>
        </li>
      ))}
    </ul>
  );
}

/** Monitoring by feed: one row per feed, its name the way to its page. */
function feedColumns(date: string | null): Column<ImportMonitorFeedRowDto>[] {
  return [
    { key: "name", header: "Feed", sortable: true, mobile: "title", className: "min-w-48", cell: (f) => (
      <span className="grid min-w-0 max-w-80">
        <Truncate title={f.name}><Link href={monitorFeedHref(f.id)} className={LINK}>{f.name}</Link></Truncate>
        {f.table && <span className="truncate font-mono text-caption text-fg-3">{f.table}</span>}
      </span>
    ) },
    { key: "recons", header: "Recons", mobile: "meta", className: "min-w-48 max-w-80", cell: (f) => <ReconsOf f={f} /> },
    { key: "worst", header: "State", sortable: true, mobile: "meta", help: `The feed's ${misName(date)}.`, cell: (f) => <FeedState f={f} /> },
    { key: "strip", header: "Last 14 dates", mobile: "hidden", help: <StripKey />, cell: (f) => <FeedStrip strip={f.strip} kind={f.kind} /> },
    // owner, 9 Dec: last arrival, scheduler, last run, next run, in that order
    { key: "arrival", header: "Last arrival", mobile: "hidden", className: "whitespace-nowrap", cell: (f) => <Arrived f={f} /> },
    { key: "scheduler", header: "Scheduler", mobile: "meta", cell: (f) => <Scheduler f={f} /> },
    { key: "lastRun", header: "Last run", mobile: "hidden", help: "When the feed's last run started and how it ended.", cell: (f) => <LastRun f={f} /> },
    { key: "nextRun", header: "Next run", mobile: "hidden", className: "whitespace-nowrap", cell: (f) => (f.scheduler.nextRun ? formatDateTime(Date.parse(f.scheduler.nextRun)) : NONE) },
    { key: "punctuality", header: "On time", mobile: "meta", className: "whitespace-nowrap",
      help: `The share of the last 30 dates that arrived by their due time, and their median arrival (${APP_TIME_ZONE_LABEL}, the day after the date).`,
      cell: (f) => <Punctuality p={f.punctuality} kind={f.kind} inline /> },
  ];
}

/**
 * The feeds outside the recons table, in two compact cards side by side (one above the other on a phone), under the
 * table's search, state and scheduler (no category: their feeds are in no recon the viewer sees). One request for
 * both: one failure, one notice.
 */
function MonitorSections({ filtered }: { filtered: boolean }) {
  const sp = useSearchParams();
  const q = useMonitorSections(useMemo(() => new URLSearchParams(sp.toString()), [sp]));
  const s: ImportMonitorSectionsDto | undefined = q.data;
  if (q.error && !s) return <Panel><Failure title="Couldn't load the feeds outside the recons" error={q.error} source={BRAND.name} onRetry={() => void q.refetch()} /></Panel>;
  return (
    <div className="grid gap-section">
      {q.error && s ? <Notice tone="warn" live>Couldn&apos;t refresh the feeds outside the recons; showing the ones loaded before. {errorText(q.error)}</Notice> : null}
      <div className="grid gap-section md:grid-cols-2">
        <FeedSection title="Not in a recon you can see" feeds={s?.hidden} loading={!s}
          description="A published source reads these feeds, but no recon in a space you can open uses it."
          empty={filtered ? "No feed here matches the search, state or scheduler." : "Every feed a source reads is in a recon you can see."} />
        <FeedSection title="No source reads it yet" feeds={s?.unread} loading={!s}
          description="No published source of any space reads these feeds' tables yet, so no recon waits for them."
          empty={filtered ? "No feed here matches the search, state or scheduler." : "A source reads every feed. A new feed appears here until one does."} />
      </div>
    </div>
  );
}

function FeedSection({ title, description, feeds, empty, loading }: {
  title: string; description: string; feeds: readonly ImportMonitorFeedDto[] | undefined; empty: string; loading: boolean;
}) {
  return (
    <section aria-label={title} className="grid min-w-0">
      <Panel icon={UploadIcon} title={title} description={description} count={feeds?.length} className="h-full" actions={feeds?.length ? <StripHelp /> : undefined}>
        {loading ? <div className="h-24" aria-hidden="true" />
          : !feeds?.length ? <p className="text-body-sm text-fg-3">{empty}</p>
            : (
              <ul className="grid divide-y divide-line">
                {feeds.map((f) => (
                  <li key={f.id} className="grid gap-1.5 py-2.5 first:pt-0 last:pb-0">
                    <span className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                      <span className="min-w-0 truncate"><Link href={monitorFeedHref(f.id)} className={LINK}>{f.name}</Link></span>
                      <FeedState f={f} />
                    </span>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-fg-3">
                      <FeedStrip strip={f.strip} kind={f.kind} /><Scheduler f={f} /><span>Last arrival <Arrived f={f} /></span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
      </Panel>
    </section>
  );
}
