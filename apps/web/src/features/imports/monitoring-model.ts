// Monitoring by exception (DEC-067, spec 2026-11-30 §6), the screen's pure parts: what a Needs attention item offers,
// a feed's path and strip in words, punctuality, today's timeline and a feed's month calendar. No React: the screens
// and their tests read it.
import type { ImportAttentionDto, ImportCalendarDayDto, ImportFeedPath, ImportMonitorFeedDto, ImportPunctualityDto, ImportTimelineDto } from "@starterkit/shared/contracts/imports";
import { DATE_STATES, type DateState } from "@starterkit/shared/imports";
import { appDayStart, formatDate, formatDateTime, formatNumber, formatPercent, formatTime, LOCALE, plural, shiftDate } from "@starterkit/ui/lib/format";
import { dateChip } from "./import-model";

const day = (d: string) => formatDate(appDayStart(d));

/** A feed's page under Monitoring (its calendar, punctuality, logs and recons). */
export const monitorFeedHref = (id: string) => `/imports/monitoring/${encodeURIComponent(id)}`;
/** The feed's Run now form (its Schedule tab), the MIS dates filled in when given. */
export const runNowHref = (id: string, from?: string, to?: string) =>
  `/imports/feeds/${encodeURIComponent(id)}?${new URLSearchParams({ tab: "schedule", ...(from && to ? { from, to } : {}) })}#run-now`;
/** The Connections panel's anchor on Monitoring. */
export const CONNECTIONS_ID = "connections";

/** Why a viewer without import.manage sees an action off. */
export const MANAGE_REASON = {
  run: "Only someone who manages imports starts a run.",
  retry: "Only someone who manages imports retries a date.",
  release: "Only someone who manages imports releases a run or a lock.",
} as const;

/** What a release frees: a run that stopped answering (its id and start), or a date's batch held by a run that stopped. */
export type ReleaseTarget = { feedId: string; feedName: string } & ({ run: { id: string; startedAt: string } } | { lockDate: string });

/** What a Needs attention item's button does. */
export type AttentionDo =
  | { kind: "link"; label: string; href: string }
  | { kind: "retry"; label: string; feedId: string; feedName: string; dates: readonly string[] }
  | { kind: "release"; label: string; target: ReleaseTarget }
  | { kind: "blocked"; label: string; reason: string };

/**
 * The button of a Needs attention item (ATTENTION_ACTIONS): `run` opens the feed's Run now with its dates, `retry`
 * confirms a retry of each failed date, `release` confirms the release of the stuck run or the held lock, `open` opens
 * the feed's page (or the Connections panel for a database); a manager's actions are off for anyone else, with the
 * reason. Null: nothing to open (the worker).
 */
export function attentionAction(a: ImportAttentionDto, manage: boolean): AttentionDo | null {
  const f = a.feed;
  if (a.action === "open" || !f) {
    if (f) return { kind: "link", label: "Open feed", href: monitorFeedHref(f.id) };
    return a.kind === "refusals" ? { kind: "link", label: "Show connections", href: `#${CONNECTIONS_ID}` } : null;
  }
  if (a.action === "run") {
    return manage ? { kind: "link", label: "Run now", href: runNowHref(f.id, a.dates[0], a.dates.at(-1)) } : { kind: "blocked", label: "Run now", reason: MANAGE_REASON.run };
  }
  if (a.action === "retry") {
    const label = a.dates.length > 1 ? "Retry dates" : "Retry date";
    return manage ? { kind: "retry", label, feedId: f.id, feedName: f.name, dates: a.dates } : { kind: "blocked", label, reason: MANAGE_REASON.retry };
  }
  // release: the stuck run by its id, else the held lock by its date; neither known = the feed's page
  const label = a.runId ? "Release run" : "Release lock";
  const target: ReleaseTarget | null = a.runId ? { feedId: f.id, feedName: f.name, run: { id: a.runId, startedAt: a.since ?? "" } }
    : a.dates[0] ? { feedId: f.id, feedName: f.name, lockDate: a.dates[0] } : null;
  if (!target) return { kind: "link", label: "Open feed", href: monitorFeedHref(f.id) };
  return manage ? { kind: "release", label, target } : { kind: "blocked", label, reason: MANAGE_REASON.release };
}

/** Items in a sentence: "27 Nov", "27 Nov and 28 Nov", "26 Nov, 27 Nov and 28 Nov". */
export const listText = (items: readonly string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** The API's answer to a retry of a date with no failed batch left (409 invalid_state): retried already, so done. */
export const alreadyRetried = (e: unknown) =>
  typeof e === "object" && e !== null && (e as { code?: unknown }).code === "invalid_state" && /no failed batch/i.test(String((e as { message?: unknown }).message));

/** A retry that stopped at `date` (the dates before it are done). */
export class RetryStopped extends Error {
  constructor(readonly date: string, readonly error: unknown) {
    super(date);
  }
}

/**
 * Retries `dates` one after another through `send`, skipping those in `done` and adding each one that succeeds (or was
 * retried already: alreadyRetried), so confirming again after a failure goes on from the date that failed. Answers the
 * last API message; throws RetryStopped for the first date that fails otherwise.
 */
export async function retryEach(dates: readonly string[], done: Set<string>, send: (date: string) => Promise<string>): Promise<string> {
  let last = "";
  for (const date of dates) {
    if (done.has(date)) continue;
    try {
      last = await send(date);
    } catch (e) {
      if (!alreadyRetried(e)) throw new RetryStopped(date, e);
    }
    done.add(date);
  }
  return last;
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
export function stripText(strip: ImportMonitorFeedDto["strip"]): string {
  const counts = new Map<DateState, number>();
  let before = 0;
  for (const d of strip) {
    if (d.state) counts.set(d.state, (counts.get(d.state) ?? 0) + 1);
    else before++;
  }
  const parts = DATE_STATES.filter((s) => counts.has(s)).map((s) => `${formatNumber(counts.get(s))} ${dateChip(s).label.toLowerCase()}`);
  if (before) parts.push(`${formatNumber(before)} before its first MIS date`);
  const newest = strip.at(-1);
  const last = newest?.state ? ` ${day(newest.date)}: ${dateChip(newest.state).label}.` : "";
  return `Last ${plural(strip.length, "MIS date", "MIS dates")}: ${parts.join(", ") || "none"}.${last}`;
}

/**
 * A time of day given in minutes after 00:00 (WIB) on the day after the MIS date (the API's medianMinutes): "07:40",
 * or "01:05, a day later" / "01:05, 2 days later" past 24 hours.
 */
export function clockText(minutes: number): string {
  const m = Math.round(minutes);
  const inDay = ((m % 1440) + 1440) % 1440;
  const hhmm = `${String(Math.floor(inDay / 60)).padStart(2, "0")}:${String(inDay % 60).padStart(2, "0")}`;
  const later = Math.floor(m / 1440);
  // a feed that arrives on the MIS date itself (before 00:00 of the next day) reads as that time, on the MIS date
  if (later < 0) return later === -1 ? `${hhmm} on the MIS date` : `${hhmm}, before the MIS date`;
  return later === 0 ? hhmm : later === 1 ? `${hhmm}, a day later` : `${hhmm}, ${later} days later`;
}

/** Punctuality as the screen says it: the share on time ("90% on time"), its basis and the median arrival. */
export function punctualityText(p: ImportPunctualityDto): { share: string; basis: string; median: string } | null {
  if (!p.counted || p.share === null) return null;
  return {
    share: `${formatPercent(p.share)} on time`,
    basis: `${formatNumber(p.onTime)} of ${plural(p.counted, "MIS date", "MIS dates")}`,
    median: p.medianMinutes === null ? "No arrival yet" : `Median ${clockText(p.medianMinutes)}`,
  };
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
export function monthNav(month: string, date: string, days: readonly ImportCalendarDayDto[]) {
  const latest = date.slice(0, 7);
  const started = days.some((d) => d.state !== null) || month > latest;
  return {
    prev: { month: shiftMonth(month, -1), reason: started ? null : "The feed's first MIS date is later than this month." },
    next: { month: shiftMonth(month, 1), reason: month >= latest ? `${day(date)} is the newest MIS date.` : null },
  };
}

const monthFmt = new Intl.DateTimeFormat(LOCALE, { month: "long", year: "numeric", timeZone: "UTC" });
/** A month's name: "November 2026". */
export const monthLabel = (month: string) => monthFmt.format(Date.parse(`${month}-01T00:00:00Z`));
