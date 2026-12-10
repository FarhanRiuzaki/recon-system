"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { BlockedButton, EmptyState, Facts, Failure, Notice, Panel, StatusChip } from "@starterkit/ui/ds";
import { APP_TIME_ZONE_LABEL, appDayStart, formatDate, formatDateTime, formatTime, plural } from "@starterkit/ui/lib/format";
import { cn } from "@starterkit/ui/lib/cn";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { CalendarIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, InfoIcon, NetworkIcon, SpinnerIcon, TimeIcon, UploadIcon } from "@starterkit/ui/ui/icons";
import { BRAND } from "@starterkit/shared/brand";
import type { ImportCalendarDayDto, ImportFeedMonitorDto } from "@starterkit/shared/contracts/imports";
import type { DateState } from "@starterkit/shared/imports";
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
import { arrivalText, clockText, DATES_PARAM, dueAfter, datesLabel, datesOf, dayBlock, dayNote, MANAGE_REASON, monthLabel, monthNav, monthWeeks, pathParts, pickDays } from "./monitoring-model";
import { RUN_UNDER_WAY, RunWatchers, useRunPhase } from "./run-watch";
import { FEED_MONITOR_SHAPE } from "./shapes";
import { NOT_SET_UP_NOTE, notSetUp, useFeedMonitor } from "./use-imports";
import { batchDateTerm } from "@starterkit/shared/import-files";

/** Opened on a press only: each dialog loads then, outside the page's first load. */
const DateDialog = dynamic(() => import("./date-dialog").then((m) => m.DateDialog), { ssr: false });
const RunDialog = dynamic(() => import("./run-dialog").then((m) => m.RunDialog), { ssr: false });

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
  const f = d.feed;
  const term = batchDateTerm(f.kind);
  const first = d.recons[0];
  const parts = pathParts({ category: first ? first.category?.name ?? UNCATEGORIZED_LABEL : null, recon: first?.name ?? null, moreRecons: Math.max(0, d.recons.length - 1), feed: f.name });
  const where = first ? <PathLine parts={parts} /> : d.hidden ? "Not in a recon you can see." : "No source reads it yet.";
  const chip = schedulerChip(f.scheduler.state);
  // a member watching their spaces' feeds (monitoring.view) has no feed settings to open
  const settings = useAuth().can("import.view");
  return (
    <div className="grid gap-section">
      <PageHeader title={f.name} status={<StatusChip {...chip} label={`Scheduler: ${chip.label.toLowerCase()}`} description={SCHEDULER_DESCRIPTION[f.scheduler.state]} />}
        description={where}
        more={settings ? [{ label: "Open feed settings", href: feedHref(f.id) }] : undefined} />
      {stale ? <Notice tone="warn" live>Couldn&apos;t refresh this feed; showing what was loaded at {formatTime(Date.parse(d.now))}. {errorText(stale)}</Notice> : null}
      <FeedCalendar d={d} busy={busy} />
      <div className="grid gap-section md:grid-cols-2">
        <Panel icon={TimeIcon} title="Punctuality and scheduler" className="h-full"
          description={`Over the last 30 ${term.plural}: the share that arrived by the due time, and when they arrived.`}>
          <Facts items={[
            { label: "On time", value: <Punctuality p={f.punctuality} kind={f.kind} /> },
            { label: "Median arrival", value: f.punctuality.medianMinutes === null ? "No arrival yet" : `${clockText(f.punctuality.medianMinutes, term)} (${APP_TIME_ZONE_LABEL}), the day after the ${term.lower}` },
            { label: "Due", value: `${formatTime(Date.parse(f.current.due))} (${APP_TIME_ZONE_LABEL}), ${dueAfter(f.current.date, f.current.due, term)}` },
            { label: "Last arrival", value: f.lastArrivalAt ? <time dateTime={f.lastArrivalAt} className="tabular">{arrivalText(f.lastArrivalAt)}</time> : `None in the last 30 ${term.plural}` },
            { label: `Last 14 ${term.plural}`, value: <span className="inline-flex items-center gap-1"><FeedStrip strip={f.strip} kind={f.kind} /><StripHelp label={`Last 14 ${term.plural}`} /></span> },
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
      <FeedLogs feed={{ id: f.id, name: f.name, kind: f.kind }} />
      <RunWatchers />
    </div>
  );
}

/**
 * The feed's MIS dates of one month (the old date grid, for one feed): a 7-day grid from 768 px, a list of the judged
 * days on a phone, one DOM switched in CSS. The month lives in the URL (`?month=`), changed in place (Back undoes it);
 * the month on screen stays, dimmed, while the next loads. A manager chooses dates to run here (a press toggles a day,
 * Shift extends from the last one pressed; the choice stays across months) and runs them in one go (RunDialog); each
 * day's details (its batches and checks, Release of a held batch) open from its corner. Anyone else opens the details
 * with a press.
 */
function FeedCalendar({ d, busy }: { d: ImportFeedMonitorDto; busy: boolean }) {
  const pathname = usePathname();
  const sp = useSearchParams();
  const manage = useAuth().can("import.manage");
  const phase = useRunPhase(d.feed.id);
  const [open, setOpen] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  // Needs attention opens the page with its dates chosen (?dates=…): read once into the choice, then off the URL
  const [selected, setSelected] = useState<ReadonlyMap<string, DateState | null>>(() =>
    new Map(manage ? datesOf(sp.get(DATES_PARAM)).map((date) => [date, d.days.find((x) => x.date === date)?.state ?? null] as const) : []));
  useEffect(() => {
    if (!sp.has(DATES_PARAM)) return;
    const q = new URLSearchParams(sp.toString());
    q.delete(DATES_PARAM);
    window.history.replaceState(null, "", q.size ? `${pathname}?${q}` : pathname);
  }, [sp, pathname]);
  const [anchor, setAnchor] = useState<string | null>(null);
  const term = batchDateTerm(d.feed.kind);
  const nav = monthNav(d.month, d.date, d.days, term);
  const showBusy = useDelayedFlag(busy);
  const lockDate = d.feed.scheduler.state === "lock_left" ? d.feed.scheduler.lockDate : null;
  const blockOf = (x: { date: string; state: DateState | null }) => dayBlock(x, d.date, lockDate, term);
  const go = (month: string) => {
    const q = new URLSearchParams(sp.toString());
    if (month === d.date.slice(0, 7)) q.delete("month"); else q.set("month", month);
    window.history.pushState(null, "", q.size ? `${pathname}?${q}` : pathname);
  };
  const press = (date: string, range: boolean) => {
    setSelected((s) => pickDays(s, d.days, date, anchor, range, (x) => !blockOf(x)));
    setAnchor(date);
  };
  const weeks = monthWeeks(d.days);
  const judged = d.days.some((x) => x.state !== null);
  // a chosen date of this month reads its state as the calendar shows it now (it may have changed since it was chosen)
  const chosen = [...selected].map(([date, state]) => ({ date, state: d.days.find((x) => x.date === date)?.state ?? state }));
  const runReason = d.runBlocked ?? (phase ? RUN_UNDER_WAY : chosen.length === 0 ? `Choose the ${term.plural} to run on the calendar: press a date, Shift and press another for a range.` : null);
  // catch-up without Shift: this month's dates not loaded or failed
  const todo = d.days.filter((x) => (x.state === "missing" || x.state === "failed" || x.state === "not_ready") && !blockOf(x));
  const chooseTodo = () => setSelected((s) => new Map([...s, ...todo.map((x) => [x.date, x.state] as const)]));
  return (
    <Panel icon={CalendarIcon} title={monthLabel(d.month)} legend={DATE_LEGEND}
      description={manage
        ? `Each ${term.lower} of the month, the newest (${day(d.date)}) outlined. Choose dates to run them now, or open a date's details for its batches and checks.`
        : `Each ${term.lower} of the month, the newest (${day(d.date)}) outlined. Open a date for its batches and checks.`}
      actions={<div className="flex items-center gap-1">
        <BlockedButton type="button" variant="ghost" size="icon-sm" aria-label="Previous month" caption={false} reason={nav.prev.reason} onClick={() => go(nav.prev.month)}><Icon icon={ChevronLeftIcon} /></BlockedButton>
        <BlockedButton type="button" variant="ghost" size="icon-sm" aria-label="Next month" caption={false} reason={nav.next.reason} onClick={() => go(nav.next.month)}><Icon icon={ChevronRightIcon} /></BlockedButton>
      </div>}>
      <div className="grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <BlockedButton type="button" reason={manage ? runReason : MANAGE_REASON.run} aria-busy={phase ? true : undefined} onClick={() => setRunning(true)}>
            {phase && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}
            {phase === "running" ? "Running…" : phase === "queued" ? "Queued…" : chosen.length ? `Run ${datesLabel(chosen, term)}…` : "Run dates…"}
          </BlockedButton>
          {manage && <>
            <span role="status" className="text-body-sm text-fg-3">{chosen.length ? `${plural(chosen.length, "date", "dates")} chosen${chosen.some((c) => !d.days.some((x) => x.date === c.date)) ? ", some in other months" : ""}` : ""}</span>
            {todo.length > 0 && !d.runBlocked && <Button type="button" variant="ghost" size="sm" onClick={chooseTodo}>Choose missing and failed this month</Button>}
            {chosen.length > 0 && <Button type="button" variant="ghost" size="sm" onClick={() => { setSelected(new Map()); setAnchor(null); }}>Clear choice</Button>}
          </>}
        </div>
        <div aria-busy={showBusy || undefined} className={cn("grid gap-1 transition-opacity duration-(--dur-fast)", showBusy && "opacity-60")}>
          <div aria-hidden="true" className="grid grid-cols-7 gap-1 max-md:hidden">
            {WEEK.map((w) => <span key={w} className="px-2 text-caption text-fg-3">{w}</span>)}
          </div>
          {!judged && <p className="text-body-sm text-fg-3 md:hidden">No {term.lower} of this feed falls in this month.</p>}
          <ol aria-label={`${term.label}s of ${monthLabel(d.month)}`} className="grid gap-1 md:grid-cols-7">
            {weeks.flat().map((x, i) => (x === null
              ? <li key={`pad-${i}`} aria-hidden="true" className="max-md:hidden" />
              : <Day key={x.date} x={x} newest={x.date === d.date} block={blockOf(x)} manage={manage} chosen={selected.has(x.date)}
                  onPress={(range) => press(x.date, range)} onOpen={() => setOpen(x.date)} />))}
          </ol>
        </div>
      </div>
      {open && <DateDialog feedId={d.feed.id} feedName={d.feed.name} kind={d.feed.kind} date={open} onClose={() => setOpen(null)} />}
      {running && <RunDialog feedId={d.feed.id} feedName={d.feed.name} kind={d.feed.kind} dates={chosen} onClose={() => setRunning(false)}
        onStarted={() => { setSelected(new Map()); setAnchor(null); }} />}
    </Panel>
  );
}

const CELL = "grid h-full w-full min-w-0 content-start justify-items-start gap-1 rounded-md border px-2 py-1.5 text-left md:min-h-24 max-md:grid-cols-[4.5rem_auto_minmax(0,1fr)] max-md:items-center max-md:gap-x-3";
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

/**
 * One day. A manager's press chooses it (`aria-pressed`, the selected tint and a check), Shift extends the choice;
 * its details open from the corner button. A day that can't be chosen says why (its title and its text for assistive
 * tech). Anyone else opens the details with a press.
 */
function Day({ x, newest, block, manage, chosen, onPress, onOpen }: {
  x: ImportCalendarDayDto; newest: boolean; block: string | null; manage: boolean; chosen: boolean; onPress: (range: boolean) => void; onOpen: () => void;
}) {
  const num = Number(x.date.slice(8));
  if (!x.state) {
    // before the feed's first MIS date, or not due yet: a quiet cell on the grid, left out of the phone's list
    return (
      <li title={block ?? undefined} className="min-h-24 rounded-md px-2 py-1.5 text-caption tabular text-fg-3 max-md:hidden">
        <span className="sr-only">{day(x.date)}: {block}</span><span aria-hidden="true">{num}</span>
      </li>
    );
  }
  const chip = dateChip(x.state);
  const note = dayNote(x);
  const why = x.message && SAYS_WHY.has(x.state) ? x.message : null;
  const summary = `${day(x.date)}: ${chip.label}${note ? `, ${note}` : ""}${why ? `. ${why}` : ""}`;
  const body = <>
    <span className="flex items-center gap-1 text-caption tabular text-fg-2">
      {chosen && <Icon icon={CheckIcon} className="size-3.5 text-primary" />}
      <span className="md:hidden">{day(x.date)}</span><span className="max-md:hidden">{num}</span>
    </span>
    <StatusChip {...chip} interactive={false} />
    {(note || why || block) && (
      <span className="grid min-w-0 gap-0.5 text-caption text-fg-3">
        {note && <span>{note}</span>}
        {why && <span className="line-clamp-2 wrap-anywhere">{why}</span>}
        {manage && block && <span className="text-degraded-ink">Held: release it first</span>}
      </span>
    )}
  </>;
  const tone = cn(chosen ? "border-primary bg-row-selected" : newest ? "border-primary bg-card" : "border-line bg-card");
  if (!manage) {
    return (
      <li className="min-w-0">
        <button type="button" onClick={onOpen} aria-label={`${summary}. Open the date.`} className={cn(CELL, tone, FOCUS, "cursor-pointer hover:bg-tray")}>{body}</button>
      </li>
    );
  }
  return (
    <li className="relative min-w-0">
      <button type="button" aria-pressed={chosen} aria-disabled={block ? true : undefined} title={block ?? undefined}
        aria-label={`${summary}.${block ? ` ${block}` : chosen ? " Chosen to run." : " Choose to run."}`}
        onClick={(e) => { if (!block) onPress(e.shiftKey); }}
        className={cn(CELL, tone, FOCUS, "pr-9 pointer-coarse:pr-12", block ? "cursor-not-allowed" : "cursor-pointer hover:bg-tray", chosen && "hover:bg-row-selected")}>{body}</button>
      {/* its own 44 px target on a touch screen, beside the day's (not over it) */}
      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Details of ${day(x.date)}`} onClick={onOpen}
        className="absolute top-1 right-1 text-fg-3 hover:text-fg pointer-coarse:size-11"><Icon icon={InfoIcon} /></Button>
    </li>
  );
}
