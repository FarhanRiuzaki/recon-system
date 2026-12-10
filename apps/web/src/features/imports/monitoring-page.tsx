"use client";

import Link from "next/link";
import { BlockedButton, EmptyState, Failure, FilterSurface, Notice, Panel } from "@starterkit/ui/ds";
import { BreakdownCard } from "@starterkit/ui/charts";
import { formatTime } from "@starterkit/ui/lib/format";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { ActivityIcon, AddIcon, CalendarIcon, UploadIcon } from "@starterkit/ui/ui/icons";
import { BRAND } from "@starterkit/shared/brand";
import type { ImportMonitoringDto } from "@starterkit/shared/contracts/imports";
import { selectionState, selectionValues } from "@starterkit/shared/filter-selection";
import { DATE_STATES, type DateState } from "@starterkit/shared/imports";
import { LoadingShape } from "@/components/route-skeleton";
import { PageHeader } from "@/components/shell/page-header";
import { errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { AttentionPanel } from "./attention-panel";
import { ConnectionsPanel } from "./connections-panel";
import { dateChip, markColor, NEW_FEED_REASON } from "./import-model";
import { summaryText, summaryTitle } from "./monitoring-model";
import { MONITOR_TABLE_ID, MonitorRecons, type MonitorTables, useMonitorTables } from "./monitor-recons";
import { RunWatchers } from "./run-watch";
import { MONITORING_SHAPE } from "./shapes";
import { NOT_SET_UP_NOTE, notSetUp, useMonitoring } from "./use-imports";

const HEAD = { title: "Monitoring", description: "Whether each feed's latest date has arrived (a host feed's MIS date of yesterday, a file feed's File date of yesterday or, when its file comes the same day, today), what needs attention now, and how each recon's feeds are doing." };
/** The summary's parts (spec §6.1): Imported · Late · Waiting · Not ready · Missing · Failed, and Rerun while a date is set to load again. */
const SUMMARY_STATES: readonly DateState[] = ["imported", "late", "waiting", "not_ready", "missing", "failed", "rerun"];

/**
 * /imports/monitoring, by exception (DEC-067, spec 2026-11-30 §6): each feed's latest date at a glance (its parts filter
 * the recons table), Needs attention, the recons table by category with the feeds outside it and, last, the
 * connections. Every first read comes from the server (page.tsx); each region reads again every minute and on
 * the top bar's refresh (refreshScope: the imports module).
 */
export function MonitoringPage() {
  const { can } = useAuth();
  const q = useMonitoring();
  const tables = useMonitorTables();
  const skeleton = useDelayedFlag(!q.data && !q.error);
  if (q.error && !q.data && notSetUp(q.error)) {
    return <div className="grid gap-section">
      <PageHeader {...HEAD} />
      <Panel><EmptyState icon={ActivityIcon} title="Staging isn't set up" description={`${errorText(q.error)} ${NOT_SET_UP_NOTE}`} /></Panel>
    </div>;
  }
  if (!q.data && !q.error) return <LoadingShape sections={MONITORING_SHAPE} shown={skeleton} />;
  const m = q.data;
  // with import.view every feed, the sections outside one's recons and the connections; a member (monitoring.view)
  // sees the feeds their spaces' recons read
  const every = can("import.view");
  if (m && m.feeds === 0) return every ? <NoFeeds /> : <NoneOfMine />;
  return (
    <div className="grid gap-section">
      <PageHeader {...HEAD} />
      {m && q.error ? <Notice tone="warn" live>Couldn&apos;t refresh monitoring; showing what was loaded at {formatTime(Date.parse(m.now))}. {errorText(q.error)}</Notice> : null}
      {m ? <>
        <div className="grid gap-section md:grid-cols-2">
          <Summary m={m} t={tables.shown} />
          <AttentionPanel m={m} />
        </div>
      </> : (
        <Panel><Failure title="Couldn't load monitoring" error={q.error} source={BRAND.name} onRetry={() => void q.refetch()} /></Panel>
      )}
      <FilterSurface>
        <MonitorRecons tables={tables} date={m?.date ?? null} />
      </FilterSurface>
      {/* the database connections last (owner, 2 Dec): the feeds come straight after the summary */}
      {m && every ? <ConnectionsPanel connections={m.connections} /> : null}
      <RunWatchers />
    </div>
  );
}

/**
 * Each feed's latest date over every feed (spec §6.1): yesterday's, or today's for a file feed due on its own File date
 * (owner, 2 Dec). Titled with the date when every feed's is the same, else "Latest dates" (the API's `date` is null). In the spec's order and never folded (the smallest part, Missing or
 * Failed, is the one to act on): a part shows the recons with a feed in that state (the table's State filter); a state
 * selected that now counts none keeps its pressed row at 0.
 */
function Summary({ m, t }: { m: ImportMonitoringDto; t: MonitorTables["shown"] }) {
  const selected = selectionValues(t.state.state);
  const parts = SUMMARY_STATES.filter((s) => s !== "rerun" || m.summary.rerun || selected.includes(s)).map((s) => {
    const chip = dateChip(s);
    return { id: s, label: chip.label, value: m.summary[s] ?? 0, color: markColor(chip.health) };
  });
  function pick(id: string) {
    const adding = !selected.includes(id);
    const next = adding ? [...selected, id] : selected.filter((v) => v !== id);
    t.set({ state: selectionState(DATE_STATES.filter((s) => next.includes(s))) });
    // a state added: the recons it shows, with focus there; one removed leaves focus on the card
    if (adding) {
      const table = document.getElementById(MONITOR_TABLE_ID);
      table?.scrollIntoView({ block: "start" });
      table?.focus({ preventScroll: true });
    }
  }
  return (
    <BreakdownCard className="h-full" icon={CalendarIcon} title={summaryTitle(m.date)} unit="feeds" order="given" otherLabel="Other states"
      description={`${summaryText(m.date)} Select a state to show only the recons, or feeds, in it.`}
      parts={parts} onSelect={pick} selected={selected}
      empty={{ title: "No feed is due yet", description: "Feeds appear here once their first date has passed." }} />
  );
}

/** A member whose spaces' recons read no feed yet. */
function NoneOfMine() {
  return (
    <div className="grid gap-section">
      <PageHeader {...HEAD} />
      <Panel>
        <EmptyState icon={UploadIcon} title="No feeds for your spaces yet" description="Feeds appear here once a published recon in one of your spaces reads a source that loads from an Import feed." />
      </Panel>
    </div>
  );
}

/** No feed exists: where one is made, or who makes it. */
function NoFeeds() {
  const { can } = useAuth();
  return (
    <div className="grid gap-section">
      <PageHeader {...HEAD} />
      <Panel>
        <EmptyState icon={UploadIcon} title="No feeds yet" description="Monitoring appears here once a feed is created, with its dates, its scheduler and the recons that read it."
          action={can("import.manage")
            ? <Button variant="create-solid" asChild><Link href="/imports/feeds/new"><Icon icon={AddIcon} />Create feed</Link></Button>
            : <BlockedButton variant="create-solid" reason={NEW_FEED_REASON}><Icon icon={AddIcon} />Create feed</BlockedButton>} />
      </Panel>
    </div>
  );
}
