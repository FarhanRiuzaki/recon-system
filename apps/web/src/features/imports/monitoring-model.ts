// Monitoring by exception (DEC-067, spec 2026-11-30 §6), the screen's pure parts: what a Needs attention item offers,
// a feed's path and strip in words, punctuality, today's timeline and a feed's month calendar. No React: the screens
// and their tests read it.
import type { ImportAttentionDto, ImportCalendarDayDto, ImportFeedPath, ImportMonitorFeedDto, ImportPunctualityDto, ImportTimelineDto } from "@starterkit/shared/contracts/imports";
import { DATE_STATES, type DateState, type RunPlan, SIGNED_OFF_REASON } from "@starterkit/shared/imports";
import { appDate, appDayStart, formatDate, formatDateTime, formatNumber, formatPercent, formatTime, LOCALE, plural, shiftDate } from "@starterkit/ui/lib/format";
import { dateChip } from "./import-model";
import { batchDateTerm, type BatchDateTerm } from "@starterkit/shared/import-files";

const day = (d: string) => formatDate(appDayStart(d));

/** A feed's page under Monitoring (its calendar, punctuality, logs and recons). */
export const monitorFeedHref = (id: string) => `/imports/monitoring/${encodeURIComponent(id)}`;
/** The Connections panel's anchor on Monitoring. */
export const CONNECTIONS_ID = "connections";

/** Why a viewer without import.manage sees an action off. */
export const MANAGE_REASON = {
  run: "Only someone who manages imports runs dates.",
  release: "Only someone who manages imports releases a run or a lock.",
} as const;

/** What a release frees: a run that stopped answering (its id and start), or a date's batch held by a run that stopped. */
export type ReleaseTarget = { feedId: string; feedName: string } & ({ run: { id: string; startedAt: string } } | { lockDate: string });

// ---- Running dates (DEC-067): one action loads, retries or revises each date, as its state asks (spec 2026-11-30 §8).

/** A date to run and its state as the screen knows it (null = nothing judged: not loaded). */
export type RunDate = { date: string; state: DateState | null };
/** What a run will do with a date of this state, as the API plans it (RUN_PLANS; `held` and `signed_off` are the API's to find). */
export function planOf(state: DateState | null): Exclude<RunPlan, "held" | "signed_off"> {
  if (state === "failed") return "retry";
  if (state === "imported" || state === "late" || state === "rerun") return "revise";
  return "load";
}
/** Each plan in words, for the Run dialog's list and its toast. */
export const PLAN_TEXT: Record<RunPlan, string> = {
  load: "Loaded from the DWH.",
  retry: "Read again after its failed load; if it was loaded before, only what changed is written.",
  revise: "Read again: changed rows updated, new ones added, rows the DWH no longer has marked deleted.",
  held: "A batch of it is still loading: the run skips it while that batch is live.",
  signed_off: SIGNED_OFF_REASON,
};
/** The dates of a run in words: "27 Nov", or "3 MIS dates". */
/** The batch date a host feed's screens say (MIS date); a file feed's say File date (batchDateTerm); lists mixing both say date. */
export const HOST_TERM: BatchDateTerm = batchDateTerm("db_host");
export const MIXED_TERM: BatchDateTerm = { label: "Date", lower: "date", plural: "dates" };
export const datesLabel = (dates: readonly { date: string }[], term: BatchDateTerm = HOST_TERM) => (dates.length === 1 ? day(dates[0]!.date) : plural(dates.length, term.lower, term.plural));

/** The kinds whose dates a run puts right: the feed's page opens with them chosen on its calendar. */
const DATED_KINDS: ReadonlySet<ImportAttentionDto["kind"]> = new Set(["missing", "failed", "late"]);
/** The `?dates=` a feed's page reads once into its calendar's choice (YYYY-MM-DD, comma separated). */
export const DATES_PARAM = "dates";
export const datesOf = (raw: string | null): string[] =>
  (raw ?? "").split(",").filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).slice(0, 62);

/**
 * Where a Needs attention item leads (owner, 30 Nov: the panel only points; the work is done on the feed's page): its
 * feed's page under Monitoring, its missing, failed or late dates chosen on the calendar there (`?dates=`, read once);
 * a stuck run to the feed's Runs log (Release is in the run's menu); a held lock, a scheduler issue: the feed's page (a
 * held day's Release is in its details). A database refusing connections leads to the Connections panel; the worker
 * being down has nowhere to go (null: the item says what to check).
 */
export function attentionHref(a: ImportAttentionDto): string | null {
  if (!a.feed) return a.kind === "refusals" ? `#${CONNECTIONS_ID}` : null;
  const page = monitorFeedHref(a.feed.id);
  if (DATED_KINDS.has(a.kind) && a.dates.length) return `${page}?${new URLSearchParams({ [DATES_PARAM]: a.dates.join(",") })}`;
  return a.kind === "stuck" ? `${page}#logs` : page;
}

/**
 * Where an item sits: Recon category › Recon › Feed, as the viewer may see it. A recon without a category is
 * Uncategorized; more recons reading the feed are counted on the recon ("Nostro daily and 2 more"); no recon the viewer
 * sees = the feed alone. Empty for an item about no feed.
 */
export function pathParts(p: ImportFeedPath): string[] {
  if (!p.feed) return [];
  if (!p.recon) return [p.feed];
  return [p.category ?? "Uncategorized", p.moreRecons ? `${p.recon} and ${plural(p.moreRecons, "more", "more")}` : p.recon, p.feed];
}

/** A feed's last MIS dates in words, for the strip's text alternative: "14 MIS dates: 12 imported, 2 late. 29 Nov: Late." */
export function stripText(strip: ImportMonitorFeedDto["strip"], term: BatchDateTerm = HOST_TERM): string {
  const counts = new Map<DateState, number>();
  let before = 0;
  for (const d of strip) {
    if (d.state) counts.set(d.state, (counts.get(d.state) ?? 0) + 1);
    else before++;
  }
  const parts = DATE_STATES.filter((s) => counts.has(s)).map((s) => `${formatNumber(counts.get(s))} ${dateChip(s).label.toLowerCase()}`);
  if (before) parts.push(`${formatNumber(before)} before its first ${term.lower}`);
  const newest = strip.at(-1);
  const last = newest?.state ? ` ${day(newest.date)}: ${dateChip(newest.state).label}.` : "";
  return `Last ${plural(strip.length, term.lower, term.plural)}: ${parts.join(", ") || "none"}.${last}`;
}

/**
 * A time of day given in minutes after 00:00 (WIB) on the day after the MIS date (the API's medianMinutes): "07:40",
 * or "01:05, a day later" / "01:05, 2 days later" past 24 hours.
 */
export function clockText(minutes: number, term: BatchDateTerm = HOST_TERM): string {
  const m = Math.round(minutes);
  const inDay = ((m % 1440) + 1440) % 1440;
  const hhmm = `${String(Math.floor(inDay / 60)).padStart(2, "0")}:${String(inDay % 60).padStart(2, "0")}`;
  const later = Math.floor(m / 1440);
  // a feed that arrives on the MIS date itself (before 00:00 of the next day) reads as that time, on the MIS date
  if (later < 0) return later === -1 ? `${hhmm} on the ${term.lower}` : `${hhmm}, before the ${term.lower}`;
  return later === 0 ? hhmm : later === 1 ? `${hhmm}, a day later` : `${hhmm}, ${later} days later`;
}

/** Punctuality as the screen says it: the share on time ("90% on time"), its basis and the median arrival. */
export function punctualityText(p: ImportPunctualityDto, term: BatchDateTerm = HOST_TERM): { share: string; basis: string; median: string } | null {
  if (!p.counted || p.share === null) return null;
  return {
    share: `${formatPercent(p.share)} on time`,
    basis: `${formatNumber(p.onTime)} of ${plural(p.counted, term.lower, term.plural)}`,
    median: p.medianMinutes === null ? "No arrival yet" : `Median ${clockText(p.medianMinutes, term)}`,
  };
}

/** When a date is due, from the date and its due instant: "the day after the MIS date", "on the File date", "2 days after the File date". */
export function dueAfter(date: string, due: string, term: BatchDateTerm = HOST_TERM): string {
  const days = Math.round((appDayStart(appDate(Date.parse(due))) - appDayStart(date)) / 86_400_000);
  return days <= 0 ? `on the ${term.lower}` : days === 1 ? `the day after the ${term.lower}` : `${days} days after the ${term.lower}`;
}

// ---- Today's timeline: 06:00 to 17:00 (WIB) of today, the day D-1's data is due.

export const TIMELINE_FROM = 6 * 60;
export const TIMELINE_TO = 17 * 60;
/** A point on the axis: `at` 0…1 from 06:00 to 17:00; `clamp` = the time is before or after the axis (drawn at its end). */
export type TimelineMark = { at: number; clamp: "before" | "after" | null; time: string };
export type TimelineRow = { id: string; name: string; state: DateState; due: TimelineMark; arrival: TimelineMark | null; late: boolean; text: string };

/** Where `iso` falls on today's axis; `base` = 00:00 WIB today. A time on another day shows its date. */
function mark(iso: string, base: number): TimelineMark {
  const ms = Date.parse(iso);
  const m = (ms - base) / 60_000;
  const clamp = m < TIMELINE_FROM ? "before" : m > TIMELINE_TO ? "after" : null;
  const at = Math.min(1, Math.max(0, (m - TIMELINE_FROM) / (TIMELINE_TO - TIMELINE_FROM)));
  return { at, clamp, time: m >= 0 && m < 1440 ? formatTime(ms) : formatDateTime(ms) };
}

/**
 * The timeline's layout: an hour tick each hour, the now line (null outside the axis; `nowAt` held to it), and per feed its due line and
 * arrival mark; `late` = arrived after its due time, or not arrived and past it. `text` = the row in words (the
 * timeline's text alternative).
 */
export function timelineLayout(t: ImportTimelineDto): { hours: { label: string; at: number }[]; now: number | null; nowAt: number; rows: TimelineRow[] } {
  const base = appDayStart(shiftDate(t.date, 1));
  const hours = Array.from({ length: (TIMELINE_TO - TIMELINE_FROM) / 60 + 1 }, (_, i) => {
    const h = TIMELINE_FROM / 60 + i;
    return { label: `${String(h).padStart(2, "0")}:00`, at: (h * 60 - TIMELINE_FROM) / (TIMELINE_TO - TIMELINE_FROM) };
  });
  const nowMark = mark(t.now, base);
  const now = Date.parse(t.now);
  const rows = t.feeds.map((f): TimelineRow => {
    const due = mark(f.due, base);
    const arrival = f.arrivedAt ? mark(f.arrivedAt, base) : null;
    const late = f.arrivedAt ? Date.parse(f.arrivedAt) > Date.parse(f.due) : now > Date.parse(f.due);
    const label = dateChip(f.state).label;
    const text = `${f.name}: due ${due.time}, ${arrival ? `arrived ${arrival.time}` : "not arrived yet"}. ${label}.`;
    return { id: f.id, name: f.name, state: f.state, due, arrival, late, text };
  });
  // `now` = the now line (null off the axis); `nowAt` = now held to the axis, where an overdue stretch ends
  return { hours, now: nowMark.clamp ? null : nowMark.at, nowAt: nowMark.at, rows };
}

// ---- A feed's month calendar.

/** `YYYY-MM` moved by `n` months. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
}

/** The month as weeks of 7 (Monday first), days outside it null. */
export function monthWeeks(days: readonly ImportCalendarDayDto[]): (ImportCalendarDayDto | null)[][] {
  if (!days.length) return [];
  const first = new Date(`${days[0]!.date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  const cells: (ImportCalendarDayDto | null)[] = [...Array.from({ length: (first + 6) % 7 }, () => null), ...days];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

/** A calendar day's second line: its rows and when they arrived, or when it was last looked at. */
export function dayNote(d: Pick<ImportCalendarDayDto, "rows" | "at">): string | null {
  if (d.rows !== null && d.at) return `${plural(d.rows, "row", "rows")}, ${formatTime(Date.parse(d.at))}`;
  if (d.at) return formatTime(Date.parse(d.at));
  return null;
}

/** The previous and next month of a feed's calendar, and why one is off: no later month past D-1's, none before the feed's first MIS date. */
export function monthNav(month: string, date: string, days: readonly ImportCalendarDayDto[], term: BatchDateTerm = HOST_TERM) {
  const latest = date.slice(0, 7);
  const started = days.some((d) => d.state !== null) || month > latest;
  return {
    prev: { month: shiftMonth(month, -1), reason: started ? null : `The feed's first ${term.lower} is later than this month.` },
    next: { month: shiftMonth(month, 1), reason: month >= latest ? `${day(date)} is the newest ${term.lower}.` : null },
  };
}

const monthFmt = new Intl.DateTimeFormat(LOCALE, { month: "long", year: "numeric", timeZone: "UTC" });
/** A month's name: "November 2026". */
export const monthLabel = (month: string) => monthFmt.format(Date.parse(`${month}-01T00:00:00Z`));

// ---- Choosing dates on a feed's calendar (DEC-067).

/**
 * Why a calendar day can't be chosen for a run, or null: a day after yesterday isn't due, one before the feed's first MIS
 * date has nothing to load (both have no state), a day whose batch a stopped run holds is released first, and a day a
 * recon reading the feed signed off waits for a rerun request there (spec 2026-11-30 §8).
 */
export function dayBlock(x: { date: string; state: DateState | null; signedOff?: boolean }, newest: string, lockDate: string | null, term: BatchDateTerm = HOST_TERM): string | null {
  if (x.date === lockDate) return "A run that stopped holds a batch of this date. Release it from the date's details first.";
  if (x.signedOff) return SIGNED_OFF_REASON;
  if (x.state) return null;
  return x.date > newest ? `Not due yet: yesterday is the newest ${term.lower}.` : `Before the feed's first ${term.lower}.`;
}

/**
 * The selection after a press on `date` (each chosen date with its state): a press toggles it; with Shift (`range`)
 * every choosable day from the last pressed (`anchor`) to it is chosen, as a file list does. Days of other months stay.
 */
export function pickDays(selected: ReadonlyMap<string, DateState | null>, days: readonly { date: string; state: DateState | null }[], date: string,
  anchor: string | null, range: boolean, choosable: (x: { date: string; state: DateState | null }) => boolean): Map<string, DateState | null> {
  const next = new Map(selected);
  const at = days.findIndex((x) => x.date === date);
  const from = range && anchor ? days.findIndex((x) => x.date === anchor) : -1;
  if (at < 0) return next;
  if (from < 0) {
    if (next.has(date)) next.delete(date); else if (choosable(days[at]!)) next.set(date, days[at]!.state);
    return next;
  }
  for (let i = Math.min(from, at); i <= Math.max(from, at); i++) if (choosable(days[i]!)) next.set(days[i]!.date, days[i]!.state);
  return next;
}

/** The run a watch follows among a feed's newest runs: the one of its job (the API keeps the job on the run's row). */
export const watchedRun = <R extends { jobId: string | null }>(runs: readonly R[] | undefined, jobId: string): R | undefined =>
  runs?.find((r) => r.jobId === jobId);
