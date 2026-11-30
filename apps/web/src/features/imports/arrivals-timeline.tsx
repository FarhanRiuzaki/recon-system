"use client";

import { EmptyState, Failure, Notice, Panel, StatusIcon } from "@starterkit/ui/ds";
import { APP_TIME_ZONE_LABEL, appDayStart, formatDate, formatTime } from "@starterkit/ui/lib/format";
import { errorText } from "@/lib/client/api";
import { cn } from "@starterkit/ui/lib/cn";
import { Skeleton } from "@starterkit/ui/ui/skeleton";
import { TimeIcon } from "@starterkit/ui/ui/icons";
import { BRAND } from "@starterkit/shared/brand";
import type { ImportTimelineDto } from "@starterkit/shared/contracts/imports";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { DATE_LEGEND, dateChip } from "./import-model";
import { type TimelineMark, type TimelineRow, timelineLayout } from "./monitoring-model";
import { useTimeline } from "./use-imports";

const ROW = "grid items-center gap-x-3 gap-y-1 max-md:grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_7rem]";
const pct = (at: number) => `${at * 100}%`;

/**
 * Today's arrivals (spec §6.6): 06:00 to 17:00 today (WIB), the day yesterday's MIS date is due; per feed its due line
 * and the mark of when it arrived, in its state's shape and colour; a late or overdue stretch is filled from the due
 * line on. Each row is one sentence for assistive tech (the drawing is hidden from it); the time arrived is also text.
 */
export function ArrivalsTimeline() {
  const q = useTimeline();
  const skeleton = useDelayedFlag(!q.data && !q.error);
  const t = q.data;
  const title = t ? `Arrivals of ${formatDate(appDayStart(t.date))}` : "Arrivals";
  return (
    <Panel icon={TimeIcon} title={title} legend={DATE_LEGEND}
      description={`When yesterday's MIS date arrived for each feed today, against its due time (${APP_TIME_ZONE_LABEL}). A late or overdue feed shows the stretch past its due time; the solid line is now.`}>
      {q.error && !t ? <Failure title="Couldn't load today's arrivals" error={q.error} source={BRAND.name} onRetry={() => void q.refetch()} />
        : !t ? <div aria-hidden="true" className={cn("grid gap-3", !skeleton && "invisible")}>{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-6 w-full" />)}</div>
          : t.feeds.length === 0 ? <EmptyState icon={TimeIcon} title="No feed is due today" description="Feeds appear here once their first MIS date is due." />
            : <>
              {q.error ? <Notice tone="warn" live>Couldn&apos;t refresh today&apos;s arrivals; showing what was loaded at {formatTime(Date.parse(t.now))}. {errorText(q.error)}</Notice> : null}
              <Timeline t={t} />
            </>}
    </Panel>
  );
}

function Timeline({ t }: { t: ImportTimelineDto }) {
  const l = timelineLayout(t);
  return (
    <div className="grid gap-2">
      {/* the hour axis; every other hour on a phone */}
      <div aria-hidden="true" className={ROW}>
        <span className="max-md:hidden" />
        <div className="relative h-5 max-md:col-span-2">
          {l.hours.map((h, i) => (
            <span key={h.label} className={cn("absolute top-0 -translate-x-1/2 text-caption tabular text-fg-3", i % 2 === 1 && "max-md:hidden", i === 0 && "translate-x-0", i === l.hours.length - 1 && "-translate-x-full")}
              style={{ left: pct(h.at) }}>{h.label}</span>
          ))}
        </div>
        <span className="max-md:hidden" />
      </div>
      <ol aria-label={`Arrivals of ${formatDate(appDayStart(t.date))}`} className="grid gap-1">
        {l.rows.map((r) => <Row key={r.id} r={r} now={l.now} nowAt={l.nowAt} hours={l.hours.map((h) => h.at)} />)}
      </ol>
    </div>
  );
}

function Row({ r, now, nowAt, hours }: { r: TimelineRow; now: number | null; nowAt: number; hours: number[] }) {
  const chip = dateChip(r.state);
  // the stretch past due: to the arrival, or to now (held to the axis) while it hasn't arrived
  const end = r.arrival ? r.arrival.at : r.late ? nowAt : null;
  const stretch = r.late && end !== null && end > r.due.at ? { left: pct(r.due.at), width: pct(end - r.due.at) } : null;
  return (
    <li className="rounded-sm py-1 hover:bg-tray/60">
      <span className="sr-only">{r.text}</span>
      <div aria-hidden="true" className={ROW}>
        <span className="truncate text-body-sm text-fg" title={r.name}>{r.name}</span>
        <span className={cn("text-right text-caption tabular md:order-last", r.arrival ? "text-fg-2" : r.late ? "text-down-ink" : "text-fg-3")}>
          {r.arrival ? r.arrival.time : r.late ? "Not arrived" : "Not yet"}
        </span>
        <div className="relative h-6 max-md:col-span-2">
          {hours.map((h) => <span key={h} className="absolute inset-y-0 w-px bg-line" style={{ left: pct(h) }} />)}
          <span className="absolute inset-x-0 top-1/2 h-px bg-line" />
          {stretch && <span className={cn("absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full", r.arrival ? "bg-degraded-soft" : "bg-down-soft")} style={stretch} />}
          <span className="absolute inset-y-0.5 border-l border-dashed border-fg-3" style={{ left: pct(r.due.at) }} />
          <Beyond m={r.due} />
          {r.arrival && <Beyond m={r.arrival} />}
          {now !== null && <span className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-primary" style={{ left: pct(now) }} />}
          {r.arrival && (
            <span className="absolute top-1/2 grid size-4 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-card" style={{ left: pct(r.arrival.at) }}>
              <StatusIcon health={chip.health} />
            </span>
          )}
        </div>
      </div>
    </li>
  );
}

/** A mark whose time is off the axis sits at its end; an arrow there says it goes on (its time is in the row's text). */
function Beyond({ m }: { m: TimelineMark }) {
  if (!m.clamp) return null;
  return <span className={cn("absolute top-1/2 -translate-y-1/2 text-caption leading-none text-fg-3", m.clamp === "before" ? "-left-3" : "-right-3")}>{m.clamp === "before" ? "‹" : "›"}</span>;
}
