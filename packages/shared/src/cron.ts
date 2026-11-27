// Five-field cron (minute hour day month weekday) in the app time zone: read, put into words, and its occurrences.
// One reader for the screen and the API, so what the screen says a cron means is what runs (pg-boss accepts it too).
import { APP_UTC_OFFSET_SEC, appDayStart, appDate, shiftDate } from "@starterkit/ui/lib/format";

export type Cron = {
  minutes: number[]; hours: number[]; days: number[]; months: number[]; weekdays: number[];
  /** cron's own rule: with both day and weekday restricted, a date matches either. */
  dayAny: boolean; weekdayAny: boolean;
};

const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of the month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "weekday", min: 0, max: 7 },
] as const;

/** The fewest minutes between two runs a feed's cron may have: a run reads the DWH. */
export const CRON_MIN_GAP_MINUTES = 5;

function field(text: string, f: (typeof FIELDS)[number]): number[] | string {
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const m = /^(\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/.exec(part);
    if (!m) return `The ${f.name} "${part}" isn't a number, a range like 6-10, * or a step like */15.`;
    const lo = m[1] === "*" ? f.min : Number(m[2]);
    const hi = m[1] === "*" ? f.max : m[3] !== undefined ? Number(m[3]) : m[4] !== undefined ? f.max : lo;
    const step = m[4] !== undefined ? Number(m[4]) : 1;
    if (lo < f.min || hi > f.max || lo > hi) return `The ${f.name} "${part}" is outside ${f.min}–${f.max === 7 ? 6 : f.max}.`;
    if (step < 1) return `The ${f.name} "${part}" has a step of 0.`;
    for (let v = lo; v <= hi; v += step) out.add(f.max === 7 && v === 7 ? 0 : v);
  }
  return [...out].sort((a, b) => a - b);
}

/** Reads a cron, or says what is wrong with it (a sentence for the screen). */
export function parseCron(text: string): Cron | string {
  const parts = text.trim().split(/\s+/);
  if (parts.length !== 5 || parts[0] === "") return "A cron has five parts: minute hour day month weekday, like 30 6,8 * * *.";
  const sets: number[][] = [];
  for (const [i, f] of FIELDS.entries()) {
    const r = field(parts[i]!, f);
    if (typeof r === "string") return r;
    sets.push(r);
  }
  const [minutes, hours, days, months, weekdays] = sets as [number[], number[], number[], number[], number[]];
  const cron: Cron = { minutes, hours, days, months, weekdays, dayAny: parts[2] === "*", weekdayAny: parts[4] === "*" };
  if (!runsBetween(cron, Date.UTC(2026, 0, 1), Date.UTC(2030, 0, 1), 1).length) return "This cron never runs (no such date).";
  if (minGap(cron) < CRON_MIN_GAP_MINUTES) return `Runs must be at least ${CRON_MIN_GAP_MINUTES} minutes apart; this cron runs more often.`;
  return cron;
}

/** The fewest minutes between two runs on one day (a run reads the DWH, so it may not run every minute). */
function minGap(c: Cron): number {
  const times = c.hours.flatMap((h) => c.minutes.map((m) => h * 60 + m));
  let gap = Infinity;
  for (let i = 1; i < times.length; i++) gap = Math.min(gap, times[i]! - times[i - 1]!);
  return gap;
}

function dateMatches(c: Cron, date: string): boolean {
  const [, mo, d] = date.split("-").map(Number) as [number, number, number];
  if (!c.months.includes(mo)) return false;
  const wd = new Date(`${date}T00:00:00Z`).getUTCDay();
  const day = c.days.includes(d), weekday = c.weekdays.includes(wd);
  if (c.dayAny && c.weekdayAny) return true;
  if (c.dayAny) return weekday;
  if (c.weekdayAny) return day;
  return day || weekday;
}

/** Every occurrence of `c` after `from` and at or before `to` (epoch ms), oldest first; at most `limit`. */
export function runsBetween(c: Cron, from: number, to: number, limit = 10_000): number[] {
  const out: number[] = [];
  for (let date = appDate(from); appDayStart(date) <= to && out.length < limit; date = shiftDate(date, 1)) {
    if (!dateMatches(c, date)) continue;
    const start = appDayStart(date);
    for (const h of c.hours) for (const m of c.minutes) {
      const at = start + (h * 60 + m) * 60_000;
      if (at > from && at <= to && out.length < limit) out.push(at);
    }
  }
  return out;
}

/** The next `count` occurrences after `from`, looked for within a year (and a day). */
export function nextRuns(c: Cron, from: number, count: number): number[] {
  return runsBetween(c, from, from + 367 * 86_400_000, count);
}

/** The latest occurrence at or before `at`, within the day before it; null when none. */
export function lastRun(c: Cron, at: number): number | null {
  return runsBetween(c, at - 86_400_000 - 1, at).at(-1) ?? null;
}

const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
/** Consecutive runs of numbers as "a to b" (3 or more), else listed. */
function ranges(xs: number[], name: (n: number) => string): string {
  const out: string[] = [];
  for (let i = 0; i < xs.length;) {
    let j = i;
    while (j + 1 < xs.length && xs[j + 1] === xs[j]! + 1) j++;
    if (j - i >= 2) out.push(`${name(xs[i]!)} to ${name(xs[j]!)}`);
    else for (let k = i; k <= j; k++) out.push(name(xs[k]!));
    i = j + 1;
  }
  return and(out);
}
const step = (xs: readonly number[]) => (xs.length > 1 && xs.every((x, i) => i === 0 || x - xs[i - 1]! === xs[1]! - xs[0]!) ? xs[1]! - xs[0]! : null);

/** When in the day: listed times, a step between two times, or each hour at a minute. */
const minutesOf = (c: Cron) => c.hours.flatMap((h) => c.minutes.map((m) => h * 60 + m));
/** When in the day, for the minutes of the day `all` (sorted, each once). */
function timesText(all: readonly number[]): string {
  if (all.length <= 6) return `at ${and(all.map(hhmm))}`;
  const s = step(all);
  if (s) return `every ${s % 60 === 0 ? `${s / 60} hour${s === 60 ? "" : "s"}` : `${s} minutes`} from ${hhmm(all[0]!)} to ${hhmm(all.at(-1)!)}`;
  if (all.every((t) => t % 60 === all[0]! % 60) && step(all) === null) return `${all.length} times a day at minute ${all[0]! % 60}, from ${hhmm(all[0]!)} to ${hhmm(all.at(-1)!)}`;
  return `${all.length} times a day, from ${hhmm(all[0]!)} to ${hhmm(all.at(-1)!)}`;
}

/** Which days: every day, some weekdays, some days of the month, some months. */
function daysText(c: Cron): string {
  const weekdays = c.weekdays.length === 7 ? null : ranges(c.weekdays, (n) => WEEKDAYS[n]!);
  const days = c.days.length === 31 ? null : `on day ${ranges(c.days, String)} of the month`;
  const dayPart = c.dayAny && c.weekdayAny ? "every day"
    : c.dayAny ? (weekdays ?? "every day")
    : c.weekdayAny ? (days ?? "every day")
    : `${days ?? "every day"} or on ${weekdays ?? "any weekday"}`;
  return c.months.length === 12 ? dayPart : `${dayPart}, in ${ranges(c.months, (n) => MONTHS[n - 1]!)}`;
}

/** A cron in words ("Every day at 06:30 and 08:30"), or what is wrong with it. */
export function describeCron(text: string): { ok: true; text: string } | { ok: false; text: string } {
  const c = parseCron(text);
  if (typeof c === "string") return { ok: false, text: c };
  const days = daysText(c);
  return { ok: true, text: `${days.charAt(0).toUpperCase()}${days.slice(1)}, ${timesText(minutesOf(c))}` };
}

/**
 * Several crons in words, as the scheduler runs them together: crons on the same days are one sentence with their
 * times merged ("*\/30 6-8 * * *" and "0 9 * * *" → "Every day, every 30 minutes from 06:00 to 09:00"); other days
 * follow after a semicolon. The first cron that doesn't read is said instead.
 */
export function describeCrons(texts: readonly string[]): { ok: true; text: string } | { ok: false; text: string } {
  const groups = new Map<string, Set<number>>();
  for (const t of texts) {
    const c = parseCron(t);
    if (typeof c === "string") return { ok: false, text: c };
    const days = daysText(c);
    const set = groups.get(days) ?? new Set<number>();
    for (const m of minutesOf(c)) set.add(m);
    groups.set(days, set);
  }
  const text = [...groups].map(([days, set]) => `${days}, ${timesText([...set].sort((a, b) => a - b))}`).join("; ");
  return { ok: true, text: text.charAt(0).toUpperCase() + text.slice(1) };
}

/** "HH:MM" of an epoch ms in the app time zone. */
export const cronClock = (ms: number) => new Date(ms + APP_UTC_OFFSET_SEC * 1000).toISOString().slice(11, 16);
