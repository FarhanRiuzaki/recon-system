"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";
import { BlockedButton, EmptyState, Facts, Failure, Notice, Panel, RelativeTime, StatusChip } from "@starterkit/ui/ds";
import { APP_TIME_ZONE_LABEL, appDayStart, formatDate, formatDateTime, formatTime } from "@starterkit/ui/lib/format";
import { cn } from "@starterkit/ui/lib/cn";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon, NetworkIcon, TimeIcon, UploadIcon } from "@starterkit/ui/ui/icons";
import { BRAND } from "@starterkit/shared/brand";
import type { ImportCalendarDayDto, ImportFeedMonitorDto } from "@starterkit/shared/contracts/imports";
import { DetailNotFound } from "@/components/detail-not-found";
import { LoadingShape } from "@/components/route-skeleton";
import { PageHeader } from "@/components/shell/page-header";
import { errorText, isNotFound } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { monthOf } from "@/lib/shared/queries-imports";
import { UNCATEGORIZED_LABEL } from "@/lib/shared/recon-categories";
import { PathLine } from "./attention-panel";
import { FeedLogs } from "./feed-logs";
import { FeedStrip, Punctuality, StripHelp } from "./feed-strip";
import { DATE_LEGEND, dateChip, feedHref, SCHEDULER_DESCRIPTION, schedulerChip } from "./import-model";
import { clockText, dayNote, MANAGE_REASON, monthLabel, monthNav, monthWeeks, pathParts, runNowHref } from "./monitoring-model";
import { FEED_MONITOR_SHAPE } from "./shapes";
import { NOT_SET_UP_NOTE, notSetUp, useFeedMonitor } from "./use-imports";

/** Opened on a day's click only: the dialog loads then, outside the page's first load. */
const DateDialog = dynamic(() => import("./date-dialog").then((m) => m.DateDialog), { ssr: false });

const LINK = "font-medium text-fg hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const day = (d: string) => formatDate(appDayStart(d));
/** States worth their message on the day itself (the others say it with the chip). */
const SAYS_WHY = new Set(["failed", "missing", "not_ready"]);

/**
 * /imports/monitoring/[feedId]: one feed watched (spec §6.4): where it sits (Category › Recon › Feed), its month
 * calendar (the month in the URL; a day opens its dialog with Retry, Rerun and Release), its punctuality and
 * scheduler, the recons that read it and its logs (every run, check and staging batch). Read on the server first
 * (page.tsx); every minute again, and on the top bar's refresh.
 */
export function FeedMonitorPage({ id }: { id: string }) {
  const sp = useSearchParams();
  const q = useFeedMonitor(id, monthOf(sp.get("month")));
  const skeleton = useDelayedFlag(!q.data && !q.error);
  if (isNotFound(q.error)) return <DetailNotFound title="Feed" noun="feed" list={{ href: "/imports/monitoring", label: "Monitoring" }} />;
  if (q.error && !q.data && notSetUp(q.error)) {
    return <div className="grid gap-section"><PageHeader title="Feed" /><Panel><EmptyState icon={UploadIcon} title="Staging isn't set up" description={`${errorText(q.error)} ${NOT_SET_UP_NOTE}`} /></Panel></div>;
  }
  if (q.error && !q.data) return <div className="grid gap-section"><PageHeader title="Feed" /><Panel><Failure title="Couldn't load this feed" error={q.error} source={BRAND.name} onRetry={() => void q.refetch()} /></Panel></div>;
  if (!q.data) return <LoadingShape sections={FEED_MONITOR_SHAPE} shown={skeleton} />;
  return <Feed d={q.data} stale={q.error} busy={q.isPlaceholderData} />;
}

function Feed({ d, stale, busy }: { d: ImportFeedMonitorDto; stale: unknown; busy: boolean }) {
  const { can } = useAuth();
  const f = d.feed;
  const first = d.recons[0];
  const parts = pathParts({ category: first ? first.category?.name ?? UNCATEGORIZED_LABEL : null, recon: first?.name ?? null, moreRecons: Math.max(0, d.recons.length - 1), feed: f.name });
  const where = first ? <PathLine parts={parts} /> : d.hidden ? "Not in a recon you can see." : "No source reads it yet.";
  const chip = schedulerChip(f.scheduler.state);
  return (
    <div className="grid gap-section">
      <PageHeader title={f.name} status={<StatusChip {...chip} label={`Scheduler: ${chip.label.toLowerCase()}`} description={SCHEDULER_DESCRIPTION[f.scheduler.state]} />}
        description={where}
        // Run now is the feed's Schedule tab's form, where the dates are chosen (as on the feed's own page)
        actions={can("import.manage")
          ? <Button asChild variant="secondary"><Link href={runNowHref(f.id)}>Run now</Link></Button>
          : <BlockedButton variant="secondary" reason={MANAGE_REASON.run}>Run now</BlockedButton>}
        more={[{ label: "Open feed settings", href: feedHref(f.id) }]} />
      {stale ? <Notice tone="warn" live>Couldn&apos;t refresh this feed; showing what was loaded at {formatTime(Date.parse(d.now))}. {errorText(stale)}</Notice> : null}
      <FeedCalendar d={d} busy={busy} />
      <div className="grid gap-section md:grid-cols-2">
        <Panel icon={TimeIcon} title="Punctuality and scheduler" className="h-full"
          description="Over the last 30 MIS dates: the share that arrived by the due time, and when they arrived.">
          <Facts items={[
            { label: "On time", value: <Punctuality p={f.punctuality} /> },
            { label: "Median arrival", value: f.punctuality.medianMinutes === null ? "No arrival yet" : `${clockText(f.punctuality.medianMinutes)} (${APP_TIME_ZONE_LABEL}), the day after the MIS date` },
            { label: "Due", value: `${formatTime(Date.parse(f.current.due))} (${APP_TIME_ZONE_LABEL}), the day after the MIS date` },
            { label: "Last arrival", value: f.lastArrivalAt ? <RelativeTime at={Date.parse(f.lastArrivalAt)} /> : "None in the last 30 MIS dates" },
            { label: "Last 14 MIS dates", value: <span className="inline-flex items-center gap-1"><FeedStrip strip={f.strip} /><StripHelp /></span> },
            { label: "Scheduler", value: (
              <span className="grid justify-items-start gap-1">
                <StatusChip {...chip} description={SCHEDULER_DESCRIPTION[f.scheduler.state]} />
                {f.scheduler.message && <span className="text-caption wrap-anywhere text-fg-3">{f.scheduler.message}</span>}
              </span>
            ) },
            { label: "Next run", value: f.scheduler.nextRun ? formatDateTime(Date.parse(f.scheduler.nextRun)) : f.schedulerOn ? "Not planned yet" : "None: the scheduler is off" },
            { label: "History source", value: <span className="font-mono">{f.historySource}</span> },
          ]} />
        </Panel>
        <Panel icon={NetworkIcon} title="Recons that read it" count={d.recons.length} className="h-full"
          description="Published recons, in spaces you can open, that use a source reading this feed's table.">
          {d.recons.length === 0 ? (
            <p className="text-body-sm text-fg-3">
              {d.hidden ? "A published source reads this feed, but no recon in a space you can open uses it." : "No recon reads this feed yet. Recons appear here once a published source reads its table and a published recon uses that source."}
            </p>
          ) : (
            <ul className="grid divide-y divide-line">
              {d.recons.map((r) => (
                <li key={r.id} className="grid gap-0.5 py-2.5 first:pt-0 last:pb-0">
                  <span className="min-w-0 truncate"><Link href={`/spaces/${encodeURIComponent(r.space.id)}/recons/${encodeURIComponent(r.id)}`} className={LINK}>{r.name}</Link></span>
                  <span className="text-caption text-fg-3">{r.category?.name ?? UNCATEGORIZED_LABEL} · {r.space.name}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      <FeedLogs feed={{ id: f.id, name: f.name }} />
    </div>
  );
}

/**
 * The feed's MIS dates of one month (the old date grid, for one feed): a 7-day grid from 768 px, a list of the judged
 * days on a phone, one DOM switched in CSS. Each judged day says its state, rows and arrival, and opens its dialog.
 * The month lives in the URL (`?month=`), changed in place (Back undoes it); the month on screen stays, dimmed, while
 * the next loads.
 */
function FeedCalendar({ d, busy }: { d: ImportFeedMonitorDto; busy: boolean }) {
  const pathname = usePathname();
  const sp = useSearchParams();
  const [open, setOpen] = useState<string | null>(null);
  const nav = monthNav(d.month, d.date, d.days);
  const showBusy = useDelayedFlag(busy);
  const go = (month: string) => {
    const q = new URLSearchParams(sp.toString());
    if (month === d.date.slice(0, 7)) q.delete("month"); else q.set("month", month);
    window.history.pushState(null, "", q.size ? `${pathname}?${q}` : pathname);
  };
  const weeks = monthWeeks(d.days);
  const judged = d.days.some((x) => x.state !== null);
  return (
    <Panel icon={CalendarIcon} title={monthLabel(d.month)} legend={DATE_LEGEND}
      description="Each MIS date of the month, yesterday's outlined. Open a date for its batches and checks, and to retry, rerun or release it."
      actions={<div className="flex items-center gap-1">
        <BlockedButton type="button" variant="ghost" size="icon-sm" aria-label="Previous month" caption={false} reason={nav.prev.reason} onClick={() => go(nav.prev.month)}><Icon icon={ChevronLeftIcon} /></BlockedButton>
        <BlockedButton type="button" variant="ghost" size="icon-sm" aria-label="Next month" caption={false} reason={nav.next.reason} onClick={() => go(nav.next.month)}><Icon icon={ChevronRightIcon} /></BlockedButton>
      </div>}>
      <div aria-busy={showBusy || undefined} className={cn("grid gap-1 transition-opacity duration-(--dur-fast)", showBusy && "opacity-60")}>
        <div aria-hidden="true" className="grid grid-cols-7 gap-1 max-md:hidden">
          {WEEK.map((w) => <span key={w} className="px-2 text-caption text-fg-3">{w}</span>)}
        </div>
        {!judged && <p className="text-body-sm text-fg-3 md:hidden">No MIS date of this feed falls in this month.</p>}
        <ol aria-label={`MIS dates of ${monthLabel(d.month)}`} className="grid gap-1 md:grid-cols-7">
          {weeks.flat().map((x, i) => (x === null
            ? <li key={`pad-${i}`} aria-hidden="true" className="max-md:hidden" />
            : <Day key={x.date} x={x} newest={x.date === d.date} onOpen={() => setOpen(x.date)} />))}
        </ol>
      </div>
      {open && <DateDialog feedId={d.feed.id} feedName={d.feed.name} date={open} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

function Day({ x, newest, onOpen }: { x: ImportCalendarDayDto; newest: boolean; onOpen: () => void }) {
  const num = Number(x.date.slice(8));
  if (!x.state) {
    // before the feed's first MIS date, or not due yet: a quiet cell on the grid, left out of the phone's list
    return <li className="min-h-24 rounded-md px-2 py-1.5 text-caption tabular text-fg-3 max-md:hidden"><span className="sr-only">{day(x.date)}: no MIS date to judge</span><span aria-hidden="true">{num}</span></li>;
  }
  const chip = dateChip(x.state);
  const note = dayNote(x);
  const why = x.message && SAYS_WHY.has(x.state) ? x.message : null;
  return (
    <li className="min-w-0">
      <button type="button" onClick={onOpen} aria-label={`${day(x.date)}: ${chip.label}${note ? `, ${note}` : ""}${why ? `. ${why}` : ""}. Open the date.`}
        className={cn("grid h-full w-full min-w-0 cursor-pointer content-start justify-items-start gap-1 rounded-md border bg-card px-2 py-1.5 text-left hover:bg-tray focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary md:min-h-24",
          "max-md:grid-cols-[4.5rem_auto_minmax(0,1fr)] max-md:items-center max-md:gap-x-3",
          newest ? "border-primary" : "border-line")}>
        <span className="text-caption tabular text-fg-2"><span className="md:hidden">{day(x.date)}</span><span className="max-md:hidden">{num}</span></span>
        <StatusChip {...chip} interactive={false} />
        {(note || why) && (
          <span className="grid min-w-0 gap-0.5 text-caption text-fg-3">
            {note && <span>{note}</span>}
            {why && <span className="line-clamp-2 wrap-anywhere">{why}</span>}
          </span>
        )}
      </button>
    </li>
  );
}
