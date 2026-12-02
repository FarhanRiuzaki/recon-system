import { InfoTip } from "@starterkit/ui/ds";
import { appDayStart, formatDate } from "@starterkit/ui/lib/format";
import { cn } from "@starterkit/ui/lib/cn";
import type { ImportMonitorFeedDto, ImportPunctualityDto } from "@starterkit/shared/contracts/imports";
import { DATE_STATES, type DateState } from "@starterkit/shared/imports";
import { dateChip, markColor, STRIP_NOTE, STRIP_TICK } from "./import-model";
import { MIXED_TERM, punctualityText, stripText } from "./monitoring-model";
import { batchDateTerm, type FeedKind } from "@starterkit/shared/import-files";

const HEIGHT = { full: "h-4", three: "h-3", half: "h-2", quarter: "h-1" } as const;

/** One state's tick: its height and fill (STRIP_TICK) in its status mark. */
function Tick({ state, title }: { state: DateState | null; title?: string }) {
  if (!state) return <span aria-hidden="true" title={title} className="h-px w-1.5 bg-line-strong" />;
  const t = STRIP_TICK[state];
  const color = markColor(dateChip(state).health);
  return (
    <span aria-hidden="true" title={title} data-tick={state} className={cn("w-1.5 rounded-tick", HEIGHT[t.height], t.fill === "hollow" && "border")}
      style={t.fill === "solid" ? { backgroundColor: color } : { borderColor: color }} />
  );
}

/**
 * A feed's last batch dates (MIS or File dates, by its kind) as thin ticks, oldest first, the newest (its latest date: D-1, or today when due on its own File date) at the right: each tick's height and fill name
 * its state (STRIP_TICK), in the state's status mark; hovering one gives its date and state. One image for assistive
 * tech, its text the counts by state and the newest date's state (stripText). StripKey explains the ticks.
 */
export function FeedStrip({ strip, kind, className }: { strip: ImportMonitorFeedDto["strip"]; kind?: FeedKind; className?: string }) {
  const term = kind ? batchDateTerm(kind) : MIXED_TERM;
  return (
    <span role="img" aria-label={stripText(strip, term)} data-slot="feed-strip" className={cn("inline-flex h-4 shrink-0 items-end gap-0.5", className)}>
      {strip.map((d) => <Tick key={d.date} state={d.state} title={`${formatDate(appDayStart(d.date))}: ${d.state ? dateChip(d.state).label : `before its first ${term.lower}`}`} />)}
    </span>
  );
}

/** The strip's key: each state's tick and name, and how to read it. */
export function StripKey() {
  return (
    <span className="grid gap-2">
      <span>{STRIP_NOTE}</span>
      <span className="grid grid-cols-2 gap-x-4 gap-y-1.5">
        {DATE_STATES.map((s) => (
          <span key={s} className="flex items-center gap-2"><span className="inline-flex h-4 w-1.5 items-end"><Tick state={s} /></span>{dateChip(s).label}</span>
        ))}
        <span className="flex items-center gap-2"><span className="inline-flex h-4 w-1.5 items-end"><Tick state={null} /></span>Before its first date</span>
      </span>
    </span>
  );
}

/** The strip's key behind an ⓘ, for a place without a column header (a card's actions, a fact). */
export const StripHelp = ({ label = "Last 14 dates" }: { label?: string }) => <InfoTip label={label}><StripKey /></InfoTip>;

/** A feed's punctuality: the share on time, its basis and the median arrival on one line each; "Not judged yet" before any date is due. */
export function Punctuality({ p, kind, inline = false }: { p: ImportPunctualityDto; kind?: FeedKind; inline?: boolean }) {
  const t = punctualityText(p, kind ? batchDateTerm(kind) : MIXED_TERM);
  if (!t) return <span className="text-fg-3">Not judged yet</span>;
  if (inline) return <span>{t.share} <span className="text-fg-3">· {t.median}</span></span>;
  return (
    <span className="grid gap-0.5">
      <span>{t.share} <span className="text-caption text-fg-3">({t.basis})</span></span>
      <span className="text-caption text-fg-3">{t.median}</span>
    </span>
  );
}
