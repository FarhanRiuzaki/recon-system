// Pure rules of the Import section (unit-tested).
import type { ImportFeedPatchBody, ImportFeedSpec, ImportFileFeedSpec } from "@starterkit/shared/contracts/imports";
import { nextRuns, parseCron, runsBetween } from "@starterkit/shared/cron";
import { latestBatchDate } from "@starterkit/shared/import-files";
import { appDate, shiftDate } from "@starterkit/ui/lib/format";
import {
  ATTENTION_KINDS, type AttentionKind, canonicalJson, CONNECTION_FAILED, type CheckResult, DATE_STATES_WORST_FIRST, type DateState, HEARTBEAT_STALE_SECONDS,
  type HistoryStatus, LOCK_STALE_MINUTES, REFUSAL_ALERT_MIN_ATTEMPTS, REFUSAL_ALERT_SHARE, type RunStatus, type SchedulerState, START_GRACE_MINUTES,
} from "@starterkit/shared/imports";

/** The blocker of a feed without a schedule; Run now doesn't need one. */
export const NO_SCHEDULE = "Set when it runs (its cron).";

/**
 * What still keeps a feed's scheduler from going on, as sentences for the screen (spec §4–§6); empty = complete.
 * Monitoring needs none of it: a feed is watched from its history source alone.
 */
export function blockers(spec: ImportFeedSpec, tableState: "missing" | "created" | "adopted", hasHost: boolean): string[] {
  if (spec.kind === "file") return fileBlockers(spec, tableState, hasHost);
  const out: string[] = [];
  if (!hasHost) out.push("Save the host connection (Feeds, Host connection).");
  if (!spec.queries?.length) out.push("Write the query.");
  if (!spec.readinessQuery) out.push("Write the readiness query.");
  if (!spec.table) out.push("Define the target table.");
  else if (tableState === "missing") out.push("Create or adopt the target table.");
  // every card fills the one table: a card without a mapping would leave its rows nowhere
  if (!spec.queries?.length || spec.queries.some((q) => !q.mapping?.length)) out.push("Map the table's columns.");
  if (!spec.schedule) out.push(NO_SCHEDULE);
  return out;
}

/** A file feed's blockers (spec 2026-12-01 §3): its own server (`hasServer`), where its file is, how it is read, its table, mapping and schedule. */
function fileBlockers(spec: ImportFileFeedSpec, tableState: "missing" | "created" | "adopted", hasServer: boolean): string[] {
  const out: string[] = [];
  if (!hasServer) out.push("Save the feed's server (Connection).");
  if (!spec.location) out.push("Set where the file is (Location).");
  if (!spec.read) out.push("Set how the file is read (Read the file).");
  if (!spec.table) out.push("Define the target table.");
  else if (tableState === "missing") out.push("Create or adopt the target table.");
  if (!spec.mapping?.length) out.push("Map the table's columns.");
  if (!spec.schedule) out.push(NO_SCHEDULE);
  return out;
}

type Editable = { name: string; spec: ImportFeedSpec };

/**
 * The fields of `b` that differ from `cur`, as the activity entry's before / after (changed fields only); null when
 * nothing changes. A spec is compared whole, as JSON.
 */
export function feedChanges(cur: Editable, b: ImportFeedPatchBody): { before: Partial<Editable>; after: Partial<Editable> } | null {
  const before: Partial<Editable> = {};
  const after: Partial<Editable> = {};
  if (b.name !== undefined && b.name !== cur.name) { before.name = cur.name; after.name = b.name; }
  if (b.spec !== undefined && canonicalJson(b.spec) !== canonicalJson(cur.spec)) { before.spec = cur.spec; after.spec = b.spec; }
  return Object.keys(after).length ? { before, after } : null;
}

/** A feed's batch prefix in history: a host feed's `<prefix>:<date>` names; null = a file feed's batches, by their date. */
export const prefixOf = (spec: ImportFeedSpec): string | null => (spec.kind === "db_host" ? spec.batchPrefix : null);

/** Whether `next` renames what history is keyed by (refused once the feed has a history row). */
export const renamesHistory = (cur: ImportFeedSpec, next: ImportFeedSpec): boolean =>
  cur.historySource !== next.historySource || cur.kind !== next.kind || (cur.kind === "db_host" && next.kind === "db_host" && cur.batchPrefix !== next.batchPrefix);

// ---- Monitoring (spec §8): every state is read from rows, never guessed.

const MIN = 60_000;

/** HH:MM of `at` in Asia/Jakarta. */
export const hhmm = (at: Date) => new Date(at.getTime() + 7 * 60 * MIN).toISOString().slice(11, 16);

/** `hhmm` on `date` in Asia/Jakarta (no daylight saving), as an instant. */
export const jakartaAt = (date: string, hhmm: string): Date => new Date(`${date}T${hhmm}:00+07:00`);

/**
 * When batch date `date` is due: `due.days` days later (a host feed's MIS date: always the next day; a file feed's File
 * date: its own, default 1) at `due.time` (Asia/Jakarta), plus the grace.
 */
export const dueOf = (date: string, due: { time: string; graceMinutes: number; days?: number }): Date =>
  new Date(jakartaAt(shiftDate(date, due.days ?? 1), due.time).getTime() + due.graceMinutes * MIN);

/**
 * The newest batch date a feed has at `now` (Asia/Jakarta): today for a file feed due on its own File date (due.days 0),
 * else yesterday. The one rule runs (planDates), the scheduler's pending dates and Monitoring (its states, calendar,
 * strip, punctuality and Needs attention) stop at; a date of it is Waiting (or Not ready) until its due time and grace.
 */
export const latestDateOf = (spec: Pick<ImportFeedSpec, "kind" | "due">, now: Date | number): string =>
  latestBatchDate(spec, appDate(typeof now === "number" ? now : now.getTime()));

export type HistoryVersion = {
  status: HistoryStatus; totalRows: number | null; errorMessage: string | null; createdAt: Date; finishedAt: Date | null; updatedAt: Date;
};
export type CheckSeen = { at: Date; result: CheckResult; message: string | null };
export type Cell = { state: DateState; rows: number | null; at: Date | null; message: string | null };

/**
 * One MIS date of a feed from its history versions (every status) and its latest check. Imported or late by the first
 * time the date was imported (an IMPORTED row, or a SUPERSEDED one that was: it has its counts), against the due time.
 */
export function dateState(o: { versions: HistoryVersion[]; lastCheck: CheckSeen | null; due: Date; now: Date }): Cell {
  const live = o.versions.filter((v) => v.status !== "SUPERSEDED");
  const imported = live.find((v) => v.status === "IMPORTED");
  const rerun = live.find((v) => v.status === "RERUN");
  if (rerun) return { state: "rerun", rows: imported?.totalRows ?? null, at: rerun.updatedAt, message: "Set to rerun: the next run loads it again." };
  if (imported) {
    const firsts = o.versions.filter((v) => v.finishedAt && (v.status === "IMPORTED" || (v.status === "SUPERSEDED" && v.totalRows !== null)))
      .map((v) => v.finishedAt!.getTime());
    const first = new Date(Math.min(...firsts, imported.finishedAt?.getTime() ?? imported.updatedAt.getTime()));
    const laterFailed = live.find((v) => v.status === "FAILED" && v.createdAt > imported.createdAt);
    return {
      state: first > o.due ? "late" : "imported", rows: imported.totalRows, at: first,
      message: laterFailed ? `A newer version failed and the imported one stays: ${laterFailed.errorMessage ?? "no message"}` : null,
    };
  }
  const failed = live.find((v) => v.status === "FAILED");
  if (failed) return { state: "failed", rows: null, at: failed.finishedAt ?? failed.updatedAt, message: failed.errorMessage };
  const loading = live.find((v) => v.status === "PROCESSING");
  const pastDue = o.now >= o.due;
  if (loading) return { state: pastDue ? "missing" : "waiting", rows: null, at: loading.createdAt, message: "Being loaded." };
  const notReady = o.lastCheck?.result === "not_ready" ? o.lastCheck : null;
  if (pastDue) return { state: "missing", rows: null, at: notReady?.at ?? null, message: notReady ? "The source wasn't ready at the last check." : null };
  if (notReady) return { state: "not_ready", rows: null, at: notReady.at, message: "The source wasn't ready at the last check." };
  return { state: "waiting", rows: null, at: null, message: null };
}

/** Every occurrence of the crons (Asia/Jakarta) after `from` and at or before `to`, oldest first, each once. */
export function slotsBetween(crons: readonly string[], from: Date, to: Date): Date[] {
  const all = new Set<number>();
  for (const text of crons) {
    const c = parseCron(text);
    if (typeof c !== "string") for (const at of runsBetween(c, from.getTime(), to.getTime())) all.add(at);
  }
  return [...all].sort((a, b) => a - b).map((at) => new Date(at));
}

export type RunSeen = { status: RunStatus; scheduledFor: Date | null; startedAt: Date; heartbeatAt: Date; id?: string };
export type LockSeen = { fileDate: string | null; updatedAt: Date };
/**
 * A run that ended (done, failed, crashed) and, when it failed a date, its latest failed check: the check's message
 * and the history row it failed (a failed check with one is a date history keeps FAILED: Monitoring's Failed date).
 */
export type RunEnded = {
  status: Exclude<RunStatus, "running">; message: string | null; startedAt: Date; finishedAt: Date | null;
  failedCheck: { message: string | null; historyId: string | null } | null;
};

/** How a run's summary lists the dates history still keeps FAILED ("…; still failed: 2026-11-04."). */
export const STILL_FAILED = "still failed:";

/**
 * Why an ended run counts against its scheduler (spec 2026-11-30 §6.7), or null: a run that couldn't reach the DWH or
 * the staging database (its message, or its failed check's, starts with CONNECTION_FAILED and names which and why) is
 * `connection_failing`; any other failure is `last_run_failed` with its message, except a run whose only failures are
 * dates history keeps FAILED (a failed check on a history row, or "still failed" alone): those are Failed dates already.
 */
export function runFailure(r: RunEnded): { state: "connection_failing" | "last_run_failed"; message: string } | null {
  if (r.status === "done") return null;
  if (r.message?.startsWith(CONNECTION_FAILED)) return { state: "connection_failing", message: r.message };
  const check = r.failedCheck;
  if (check?.message?.startsWith(CONNECTION_FAILED)) return { state: "connection_failing", message: check.message };
  if (r.status === "failed" && check?.historyId) return null;
  if (r.status === "failed" && !check && r.message?.includes(STILL_FAILED)) return null;
  return { state: "last_run_failed", message: `The last run failed: ${check?.message ?? r.message ?? "no message"}` };
}

/**
 * A feed's scheduler, the first that applies: a lock left in history (a PROCESSING row past LOCK_STALE_MINUTES, also
 * import-host's), a stuck run (heartbeat older than HEARTBEAT_STALE_SECONDS or longer than `maxMinutes`), off, a missed
 * run time (no run scheduled for it START_GRACE_MINUTES later, within the last day and since the scheduler last
 * changed), the latest ended run failing (`runFailure`: connection failing, else last run failed; the next run that
 * succeeds clears it), else ok. Without any ended run, the source unreachable at the last check is connection failing.
 * `ended`: the runs that ended, newest first (the latest one at least); `since` = when the bad state began (for a failing
 * run, the start of the first of the failed runs in a row among `ended`).
 */
export function schedulerState(o: {
  on: boolean; changedAt: Date | null; crons: readonly string[]; maxMinutes: number;
  runs: RunSeen[]; locks: LockSeen[]; lastCheck: CheckSeen | null; now: Date; ended?: RunEnded[];
}): { state: SchedulerState; message: string | null; nextRun: Date | null; lockDate?: string | null; since: Date | null; runId?: string | null } {
  const now = o.now.getTime();
  const next = o.crons.map((t) => parseCron(t)).flatMap((c) => (typeof c === "string" ? [] : nextRuns(c, now, 1)));
  const nextRun = o.on && next.length ? new Date(Math.min(...next)) : null;
  const lock = o.locks.find((l) => now - l.updatedAt.getTime() > LOCK_STALE_MINUTES * MIN);
  if (lock) return { state: "lock_left", message: `The batch of ${lock.fileDate ?? "a date"} is still held by a run that stopped.`, nextRun, lockDate: lock.fileDate, since: lock.updatedAt };
  const stuck = o.runs.find((r) => r.status === "running"
    && (now - r.heartbeatAt.getTime() > HEARTBEAT_STALE_SECONDS * 1000 || now - r.startedAt.getTime() > o.maxMinutes * MIN));
  if (stuck) return { state: "stuck", message: "A run stopped answering, or is taking longer than the feed allows.", nextRun, since: stuck.startedAt, runId: stuck.id ?? null };
  if (!o.on) return { state: "off", message: null, nextRun, since: null };
  const since = Math.max(o.changedAt?.getTime() ?? 0, now - 24 * 60 * MIN);
  // a slot is covered by a run that stands for it, or by any run alive at it (a run longer than the gap to the next
  // slot absorbs that one: runs of a feed never overlap)
  const covered = (s: Date) => o.runs.some((r) => r.scheduledFor?.getTime() === s.getTime()
    || (r.startedAt.getTime() <= s.getTime() + START_GRACE_MINUTES * MIN && r.heartbeatAt.getTime() >= s.getTime()));
  const missed = slotsBetween(o.crons, new Date(since), new Date(now - START_GRACE_MINUTES * MIN)).filter((s) => !covered(s)).at(-1);
  if (missed) return { state: "missed", message: `The ${hhmm(missed)} run didn't start.`, nextRun, since: missed };
  const ended = o.ended ?? [];
  if (ended.length) {
    const f = runFailure(ended[0]!);
    if (!f) return { state: "ok", message: null, nextRun, since: null };
    let first = ended[0]!;
    for (const r of ended.slice(1)) {
      if (runFailure(r)?.state !== f.state) break;
      first = r;
    }
    return { state: f.state, message: f.message, nextRun, since: first.startedAt };
  }
  if (o.lastCheck?.result === "failed" && o.lastCheck.message?.startsWith(CONNECTION_FAILED)) {
    return { state: "connection_failing", message: o.lastCheck.message, nextRun, since: o.lastCheck.at };
  }
  return { state: "ok", message: null, nextRun, since: null };
}

// ---- Monitoring by exception (DEC-067, spec 2026-11-30 §6).

/** One identifier as SQL may spell it: quotes, brackets and surrounding spaces dropped, lower case. */
const bare = (s: string) => s.trim().replace(/^["[\s]+|["\]\s]+$/g, "").toLowerCase();

/**
 * Whether a database source's input reads staging table `table` (lower case): its `table` names it, in any schema, quoted
 * or bracketed, any case (`stg_kai_host`, `public.stg_kai_host`, `"imports"."STG_KAI_HOST"`); or its `query` selects
 * FROM or JOINs it, the same way (a snapshot source's SELECT, a watermark source's query). Comments and string literals
 * aren't parsed: a table named only in them would count. The same rule as recon_tables_read (drizzle/0088).
 */
export function readsTable(input: { table: string | null; query: string | null }, table: string): boolean {
  if (!/^[a-z0-9_]+$/.test(table)) return false;
  if (input.table !== null && bare(input.table.replace(/^.*\./, "")) === table) return true;
  return input.query !== null && new RegExp(String.raw`\b(from|join)\s+(\S+\.)?["[]?${table}["\]]?(\s|$|;|\)|,)`, "i").test(input.query);
}

/** When a MIS date first arrived (its first import, also of a version replaced since); null when it never did. */
export function arrivalOf(versions: readonly HistoryVersion[]): Date | null {
  const at = versions.filter((v) => (v.status === "IMPORTED" || ((v.status === "SUPERSEDED" || v.status === "RERUN") && v.totalRows !== null)))
    .map((v) => (v.finishedAt ?? v.updatedAt).getTime());
  return at.length ? new Date(Math.min(...at)) : null;
}

export type Punctuality = { counted: number; onTime: number; share: number | null; medianMinutes: number | null };

/**
 * Punctuality over MIS dates (spec §6.5): `counted` = dates that arrived or are past due; `onTime` = arrived by the due
 * time; `medianMinutes` = the median arrival in minutes after 00:00 Asia/Jakarta on D + 1 (the mean of the two middle
 * ones, rounded, for an even count).
 */
export function punctuality(dates: readonly { date: string; arrival: Date | null; due: Date }[], now: Date): Punctuality {
  const judged = dates.filter((d) => d.arrival !== null || now >= d.due);
  const onTime = judged.filter((d) => d.arrival !== null && d.arrival <= d.due).length;
  const minutes = judged.filter((d) => d.arrival !== null)
    .map((d) => Math.round((d.arrival!.getTime() - jakartaAt(shiftDate(d.date, 1), "00:00").getTime()) / MIN)).sort((a, b) => a - b);
  const mid = minutes.length >> 1;
  const median = !minutes.length ? null : minutes.length % 2 ? minutes[mid]! : Math.round((minutes[mid - 1]! + minutes[mid]!) / 2);
  return { counted: judged.length, onTime, share: judged.length ? onTime / judged.length : null, medianMinutes: median };
}

/** The worst of some date states (DATE_STATES_WORST_FIRST); null when none. */
export function worstState(states: readonly (DateState | null)[]): DateState | null {
  const present = states.filter((s): s is DateState => s !== null);
  return present.length ? DATE_STATES_WORST_FIRST.find((s) => present.includes(s))! : null;
}

/** 0 = worst (DATE_STATES_WORST_FIRST order); a missing state ranks last. */
export const stateRank = (s: DateState | null): number => (s === null ? DATE_STATES_WORST_FIRST.length : DATE_STATES_WORST_FIRST.indexOf(s));

/** A database refuses connections often: over the window, ≥ REFUSAL_ALERT_SHARE refused of ≥ REFUSAL_ALERT_MIN_ATTEMPTS attempts. */
export const refusedOften = (w: { attempts: number; refused: number }): boolean =>
  w.attempts >= REFUSAL_ALERT_MIN_ATTEMPTS && w.refused / w.attempts >= REFUSAL_ALERT_SHARE;

/** Needs attention's order: worst kind first (ATTENTION_KINDS), then the oldest `since` (unknown last), then the feed's name. */
export function attentionOrder(a: { kind: AttentionKind; since: string | null; feedName: string | null }, b: typeof a): number {
  const k = ATTENTION_KINDS.indexOf(a.kind) - ATTENTION_KINDS.indexOf(b.kind);
  if (k) return k;
  if (a.since !== b.since) return a.since === null ? 1 : b.since === null ? -1 : a.since < b.since ? -1 : 1;
  return (a.feedName ?? "").toLowerCase().localeCompare((b.feedName ?? "").toLowerCase());
}

// ---- Query cards (owner 27 Nov): a code belongs to one card, or its rows load twice.

/** Every code (`column`'s trimmed value) the rows of two or more cards hold, with those cards' names, in card order. */
export function codesInTwoCards(cards: readonly { name: string; columns: readonly string[]; rows: readonly Record<string, string | null>[] }[], column: string): { code: string; cards: string[] }[] {
  const seen = new Map<string, string[]>();
  for (const card of cards) {
    // the column as the card's query spells it (a DWH's case may differ from the code rules')
    const col = card.columns.find((c) => c.toUpperCase() === column.toUpperCase());
    if (col === undefined) continue;
    for (const code of new Set(card.rows.map((r) => (r[col] ?? "").trim()))) {
      const by = seen.get(code) ?? [];
      if (!by.includes(card.name)) by.push(card.name);
      seen.set(code, by);
    }
  }
  return [...seen].filter(([, by]) => by.length > 1).map(([code, by]) => ({ code, cards: by }));
}

/** The sentence a date fails with when two cards read one code. */
export function twiceReadMessage(column: string, twice: readonly { code: string; cards: string[] }[]): string {
  const shown = twice.slice(0, 5).map((t) => `${column} ${t.code || "(empty)"} (${t.cards.join(", ")})`).join("; ");
  return `A code read by two queries would load twice, so nothing was loaded: ${shown}${twice.length > 5 ? `; ${twice.length - 5} more` : ""}. Keep each code in one query.`;
}

// ---- Validation of a mapped row against its target table (spec §4.5): any invalid row fails the date.

type TableDef = NonNullable<ImportFeedSpec["table"]>;
const REAL_DATE = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(Date.parse(`${v}T00:00:00Z`)).toISOString().startsWith(v);
const INT_RANGE = { integer: [-2147483648n, 2147483647n], bigint: [-9223372036854775808n, 9223372036854775807n] } as const;

/** A `date` column's earliest and latest value among a batch's rows (ImportCheckDto `dates`). */
export type DateSpan = { column: string; from: string; to: string };

/**
 * The dates mapped rows hold (information only, owner 2 Dec: a File date's file may hold the day before): each `date`
 * column of `table`, in table order, with its earliest and latest value; a column without a value is left out. One pass,
 * no query: the rows are in memory once mapped and validated (YYYY-MM-DD, so text order is date order).
 */
export function dateSpans(table: TableDef, rows: readonly Record<string, string | null>[]): DateSpan[] {
  const out: DateSpan[] = [];
  for (const c of table.columns) {
    if (c.type !== "date") continue;
    let from: string | null = null;
    let to: string | null = null;
    for (const r of rows) {
      const v = r[c.name];
      if (!v || !REAL_DATE(v)) continue;
      if (from === null || v < from) from = v;
      if (to === null || v > to) to = v;
    }
    if (from !== null && to !== null) out.push({ column: c.name, from, to });
  }
  return out;
}

/** What is wrong with `values` for `table`, one sentence per problem; empty = valid. */
export function validateRow(values: Record<string, string | null>, table: TableDef): string[] {
  const errors: string[] = [];
  for (const c of table.columns) {
    const v = values[c.name] ?? null;
    if (v === null) {
      if (c.required) errors.push(`${c.name} is required`);
      continue;
    }
    if (c.allowed && !c.allowed.includes(v)) errors.push(`${c.name} must be ${c.allowed.join(" or ")}, got ${JSON.stringify(v)}`);
    switch (c.type) {
      case "date": if (!REAL_DATE(v)) errors.push(`${c.name} must be a date (YYYY-MM-DD), got ${JSON.stringify(v)}`); break;
      case "time": if (!/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(v)) errors.push(`${c.name} must be a time (HH:MM:SS), got ${JSON.stringify(v)}`); break;
      case "timestamptz": if (Number.isNaN(Date.parse(v))) errors.push(`${c.name} must be a date and time, got ${JSON.stringify(v)}`); break;
      case "integer": case "bigint": {
        const [lo, hi] = INT_RANGE[c.type];
        if (!/^-?\d+$/.test(v) || BigInt(v) < lo || BigInt(v) > hi) errors.push(`${c.name} must be a whole number (${c.type}), got ${JSON.stringify(v)}`);
        break;
      }
      case "numeric": {
        const m = /^-?(\d+)(?:\.(\d+))?$/.exec(v);
        const p = c.precision ?? 38, s = c.scale ?? 0;
        if (!m) errors.push(`${c.name} must be a number, got ${JSON.stringify(v)}`);
        else if ((m[2] ?? "").replace(/0+$/, "").length > s || m[1]!.replace(/^0+(?=\d)/, "").length > p - s) errors.push(`${c.name} doesn't fit numeric(${p},${s}): ${v}`);
        break;
      }
      case "char": case "varchar":
        if (c.length !== undefined && [...v].length > c.length) errors.push(`${c.name} is longer than ${c.length} characters`);
        break;
    }
  }
  return errors;
}
