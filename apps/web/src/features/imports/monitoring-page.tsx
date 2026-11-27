"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { ActionMenu, BlockedButton, type Column, DataTable, EmptyState, Failure, Notice, Panel, RelativeTime, StatTile, StatTiles, StatusChip, Truncate } from "@starterkit/ui/ds";
import { appDayStart, formatDate, formatDateTime, formatNumber, formatTime } from "@starterkit/ui/lib/format";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { ActivityIcon, AddIcon, CalendarIcon, FailedIcon, SuccessIcon, TimeIcon, UploadIcon } from "@starterkit/ui/ui/icons";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@starterkit/ui/ui/table";
import { BRAND } from "@starterkit/shared/brand";
import type { ImportCellDto, ImportMonitorDto } from "@starterkit/shared/contracts/imports";
import { LoadingShape } from "@/components/route-skeleton";
import { PageHeader } from "@/components/shell/page-header";
import { ApiError, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { FeedLogs, ReleaseDialog, type ReleaseTarget } from "./feed-logs";
import { BAD_SCHEDULERS, DATE_LEGEND, dateChip, feedHref, NEW_FEED_REASON, runChip, SCHEDULER_LEGEND, schedulerChip, triggerLabel } from "./import-model";
import { MONITORING_SHAPE } from "./shapes";
import { useMonitor } from "./use-imports";

/** Opened on a cell's click only: the dialog loads then, outside the page's first load. */
const DateDialog = dynamic(() => import("./date-dialog").then((m) => m.DateDialog), { ssr: false });

const HEAD = { title: "Monitoring", description: "Which dates each feed has loaded into staging, which are late or missing, and whether each scheduler runs." };
const LINK = "font-medium text-fg hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const day = (date: string) => formatDate(appDayStart(date));
const NONE = <span className="text-fg-3">–</span>;
type Feed = ImportMonitorDto["feeds"][number];

/** Whether an error is the API's "staging isn't set up" (409 invalid_state): the page explains instead of failing. */
const notSetUp = (e: unknown) => e instanceof ApiError && e.code === "invalid_state";

/**
 * The Import section's monitoring (DEC-066): today's dates in four tiles, each feed's scheduler, the last 14 MIS dates
 * of every feed and one feed's logs. Read on the server with the log in the URL (page.tsx), polled every minute, and
 * refreshed from the top bar's refresh (refreshScope: the imports module).
 */
export function MonitoringPage() {
  const q = useMonitor();
  const skeleton = useDelayedFlag(!q.data && !q.error);
  if (q.error && !q.data) {
    return <div className="grid gap-section">
      <PageHeader {...HEAD} />
      <Panel>
        {notSetUp(q.error)
          ? <EmptyState icon={ActivityIcon} title="Staging isn't set up" description={`${errorText(q.error)} Monitoring appears once the API and the worker have the staging database.`} />
          : <Failure title="Couldn't load monitoring" error={q.error} source={BRAND.name} onRetry={() => void q.refetch()} />}
      </Panel>
    </div>;
  }
  if (!q.data || skeleton) return <LoadingShape sections={MONITORING_SHAPE} shown={skeleton} />;
  return <Monitor m={q.data} stale={q.error} />;
}

function Monitor({ m, stale }: { m: ImportMonitorDto; stale: unknown }) {
  const { can } = useAuth();
  const [open, setOpen] = useState<{ feedId: string; feedName: string; date: string } | null>(null);
  const newest = m.dates.at(-1)!;
  const badSchedulers = m.feeds.filter((f) => BAD_SCHEDULERS.includes(f.scheduler.state)).length;
  const anyOn = m.feeds.some((f) => f.schedulerOn);
  const of = `MIS date ${day(newest)}`;
  return (
    <div className="grid gap-section">
      <PageHeader {...HEAD} />
      {stale ? <Notice tone="warn" live>Couldn&apos;t refresh monitoring; showing what was loaded at {formatTime(Date.parse(m.now))}. {errorText(stale)}</Notice> : null}
      {!m.workerAlive && anyOn && (
        <Notice tone="warn" live>The worker hasn&apos;t checked in for over 3 minutes, so no scheduled run can start. Check that the worker is running.</Notice>
      )}
      {m.feeds.length === 0 ? (
        <Panel>
          <EmptyState icon={UploadIcon} title="No feeds yet" description="Feeds appear here once one is created, with their dates and their scheduler."
            action={can("import.manage")
              ? <Button variant="create-solid" asChild><Link href="/imports/feeds/new"><Icon icon={AddIcon} />Create feed</Link></Button>
              : <BlockedButton variant="create-solid" reason={NEW_FEED_REASON}><Icon icon={AddIcon} />Create feed</BlockedButton>} />
        </Panel>
      ) : <>
        <StatTiles>
          <StatTile icon={SuccessIcon} label="Imported" value={formatNumber(m.today.imported)} caption={`of ${formatNumber(m.feeds.length)} feeds, ${of}`} />
          <StatTile icon={TimeIcon} label="Late" value={formatNumber(m.today.late)} caption={of} />
          <StatTile icon={FailedIcon} label="Missing or failed" value={formatNumber(m.today.missing + m.today.failed)} caption={of} />
          <StatTile icon={ActivityIcon} label="Schedulers with an issue" value={formatNumber(badSchedulers)} caption={`of ${formatNumber(m.feeds.length)} feeds`} />
        </StatTiles>
        <Schedulers m={m} />
        <DateGrid m={m} onOpen={setOpen} />
        <FeedLogs feeds={m.feeds} />
      </>}
      {open && <DateDialog feedId={open.feedId} feedName={open.feedName} date={open.date} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** A scheduler's last run: when, its status chip and who started it. */
function LastRun({ f }: { f: Feed }) {
  const last = f.scheduler.lastRun;
  if (!last) return <span className="text-fg-3">No run yet</span>;
  return (
    <span className="grid justify-items-start gap-1">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1"><StatusChip {...runChip(last.status)} /><RelativeTime at={Date.parse(last.startedAt)} /></span>
      <span className="text-caption text-fg-3">{triggerLabel(last)}</span>
    </span>
  );
}

const SCHEDULER_COLUMNS: Column<Feed>[] = [
  { key: "name", header: "Feed", mobile: "title", className: "min-w-48", cell: (f) => <Truncate title={f.name}><Link href={feedHref(f.id)} className={LINK}>{f.name}</Link></Truncate> },
  { key: "state", header: "Scheduler", mobile: "meta", cell: (f) => <StatusChip {...schedulerChip(f.scheduler.state)} /> },
  { key: "last", header: "Last run", mobile: "meta", cell: (f) => <LastRun f={f} /> },
  { key: "next", header: "Next run", mobile: "meta", cell: (f) => (f.scheduler.nextRun ? formatDateTime(Date.parse(f.scheduler.nextRun)) : NONE) },
  { key: "note", header: "Note", mobile: "meta", className: "min-w-64 max-w-96 whitespace-normal text-body-sm text-fg-2", cell: (f) => f.scheduler.message ?? NONE },
];

/** Every feed's scheduler as Monitoring judges it; a manager releases a stuck run or a lock left from the row's menu. */
function Schedulers({ m }: { m: ImportMonitorDto }) {
  const { can } = useAuth();
  const pathname = usePathname();
  const [releasing, setReleasing] = useState<ReleaseTarget | null>(null);
  /** Shows the feed's runs in the logs card below (in the URL, as the card's own picker does) and scrolls to it. */
  function showRuns(f: Feed) {
    window.history.pushState(null, "", `${pathname}?${new URLSearchParams({ feed: f.id, log: "runs" })}`);
    document.getElementById("feed-logs")?.scrollIntoView({ block: "start" });
  }
  return (
    <Panel flush icon={ActivityIcon} title="Schedulers" count={m.feeds.length} legend={SCHEDULER_LEGEND}>
      <DataTable label="Schedulers" columns={SCHEDULER_COLUMNS} rows={m.feeds} rowKey={(f) => f.id}
        empty={{ icon: ActivityIcon, title: "No feeds yet", description: "A feed's scheduler appears here once the feed is created." }}
        rowActions={(f) => {
          const last = f.scheduler.lastRun;
          const lockDate = f.scheduler.lockDate;
          return <ActionMenu label={`Actions for ${f.name}`} actions={[
            { id: "runs", label: "Show runs", onSelect: () => showRuns(f) },
            ...(can("import.manage") && f.scheduler.state === "stuck" && last
              ? [{ id: "release", label: "Release stuck run", onSelect: () => setReleasing({ feedId: f.id, feedName: f.name, run: last }) }] : []),
            ...(can("import.manage") && f.scheduler.state === "lock_left" && lockDate
              ? [{ id: "lock", label: `Release the lock of ${day(lockDate)}`, onSelect: () => setReleasing({ feedId: f.id, feedName: f.name, lockDate }) }] : []),
          ]} />;
        }} />
      {releasing && <ReleaseDialog target={releasing} onClose={() => setReleasing(null)} />}
    </Panel>
  );
}

/** A cell's second line: rows loaded and when, or when it was last looked at. */
function cellNote(c: ImportCellDto): string | null {
  if (c.rows !== null && c.at) return `${formatNumber(c.rows)} rows, ${formatTime(Date.parse(c.at))}`;
  if (c.at) return formatTime(Date.parse(c.at));
  return null;
}

/**
 * The last 14 MIS dates (rows, newest first) of every feed (columns): a matrix, not a list, so a plain table that
 * scrolls inside its card with the date column held at the left edge. Each cell opens the date's dialog.
 */
function DateGrid({ m, onOpen }: { m: ImportMonitorDto; onOpen: (o: { feedId: string; feedName: string; date: string }) => void }) {
  const dates = [...m.dates].reverse();
  return (
    <Panel flush icon={CalendarIcon} title="Dates" description="Newest MIS date first. Open a date for its checks and history." legend={DATE_LEGEND}>
      <div className="scroll-quiet overflow-x-auto">
        <Table aria-label="Dates by feed">
          <TableHeader>
            <TableRow><TableHead className="sticky left-0 z-1 bg-card">MIS date</TableHead>{m.feeds.map((f) => <TableHead key={f.id}>{f.name}</TableHead>)}</TableRow>
          </TableHeader>
          <TableBody>
            {dates.map((d) => (
              <TableRow key={d}>
                <TableCell className="sticky left-0 z-1 bg-card whitespace-nowrap">{day(d)}</TableCell>
                {m.feeds.map((f) => {
                  const c = f.cells.find((x) => x.date === d);
                  if (!c) return <TableCell key={f.id}><span className="text-fg-3">Before start</span></TableCell>;
                  const chip = dateChip(c.state);
                  const note = cellNote(c);
                  return (
                    <TableCell key={f.id} className="p-1">
                      <button type="button" onClick={() => onOpen({ feedId: f.id, feedName: f.name, date: d })}
                        aria-label={`${f.name}, ${day(d)}: ${chip.label}${note ? `, ${note}` : ""}. Open the date.`}
                        className="grid w-full min-w-36 justify-items-start gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-tray focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                        <StatusChip {...chip} interactive={false} />
                        {note && <span className="text-caption text-fg-3">{note}</span>}
                      </button>
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </Panel>
  );
}
