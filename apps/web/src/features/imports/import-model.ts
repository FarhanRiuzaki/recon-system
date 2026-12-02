// Words and status chips of the Import section (DEC-066), one table per domain: a state's colour and label sit on one
// row (categories.ts statusChips), and every Import screen and legend reads them from here, so a state reads the same
// on Monitoring, its logs, a date's dialog, the feed list and a feed's page.
import type { ImportCheckDto, ImportDbFeedSpec, ImportFeedDto, ImportFileFeedSpec, ImportHistoryDto, ImportRunDto } from "@starterkit/shared/contracts/imports";

/** A host feed (reads the DWH) and a file feed (reads its own FTP / SFTP server), told apart by their spec's kind. */
export type HostFeed = ImportFeedDto & { spec: ImportDbFeedSpec };
export type FileFeed = ImportFeedDto & { spec: ImportFileFeedSpec };
export const isFileFeed = (f: ImportFeedDto): f is FileFeed => f.spec.kind === "file";
import { type AttentionKind, type CheckResult, type DateState, type DbTarget, type HistoryStatus, REFUSAL_ALERT_MIN_ATTEMPTS, REFUSAL_ALERT_SHARE, type RunStatus, type SchedulerState } from "@starterkit/shared/imports";
import { appDayStart, formatDate, formatNumber, formatPercent, plural } from "@starterkit/ui/lib/format";
import type { BatchDateTerm } from "@starterkit/shared/import-files";
import type { Health, StatusTone } from "@starterkit/ui/lib/status";
import { statusChip, statusChips, type StatusChipData } from "@/lib/shared/categories";

/** A feed's MIS date (Monitoring's summary, strips and tables, a feed's calendar, a date's dialog). */
export const dateChip = statusChips<DateState>({
  waiting: ["no_data", "Waiting"],
  not_ready: ["waiting", "Not ready"],
  imported: ["done", "Imported"],
  late: ["late", "Late"],
  missing: ["missing", "Missing"],
  failed: ["failed", "Failed"],
  rerun: ["queued", "Rerun"],
});
export const DATE_DESCRIPTION: Record<DateState, string> = {
  waiting: "Not due yet and nothing loaded so far.",
  not_ready: "Checked, but the source hadn't loaded this date yet. It is checked again at the next run.",
  imported: "Loaded into the staging table before its due time.",
  late: "Loaded, but after its due time.",
  missing: "Past its due time and still not loaded. Check the source and the scheduler.",
  failed: "The load failed. Open the date for the error, fix the cause, then run the date again.",
  rerun: "Set to load again: the next run reads it from the source and replaces its rows.",
};
export const DATE_LEGEND = (Object.keys(DATE_DESCRIPTION) as DateState[]).map((s) => ({ ...dateChip(s), description: DATE_DESCRIPTION[s] }));

/** A feed's scheduler as Monitoring judges it (the recons table, a feed's page). */
export const schedulerChip = statusChips<SchedulerState>({
  ok: ["healthy", "On schedule"],
  missed: ["missing", "Missed"],
  stuck: ["error", "Stuck"],
  lock_left: ["error", "Lock left"],
  connection_failing: ["failed", "Connection failing"],
  last_run_failed: ["failed", "Last run failed"],
  off: ["off", "Off"],
});
export const SCHEDULER_DESCRIPTION: Record<SchedulerState, string> = {
  ok: "Its runs start on time.",
  missed: "A run time passed 10 minutes ago and no run started. Check that the worker is running.",
  stuck: "A run stopped answering, or is taking longer than the feed allows.",
  lock_left: "A batch has been held for over 60 minutes by a run that stopped, so its date can't load. Release it.",
  connection_failing: "The last run couldn't reach the DWH or the staging database. Its message says which and why. The next run that connects clears it.",
  last_run_failed: "The last run failed for another reason. Its message says why. The next run that succeeds clears it.",
  off: "Its scheduler is off: nothing runs on its own. Its dates are still watched from the history.",
};
export const SCHEDULER_LEGEND = (Object.keys(SCHEDULER_DESCRIPTION) as SchedulerState[]).map((s) => ({ ...schedulerChip(s), description: SCHEDULER_DESCRIPTION[s] }));


/** A feed's own scheduler switch (the feed list, a feed's page): on or off, as the feed is set. */
export type SchedulerSwitch = "on" | "off";
export const schedulerSwitchChip = statusChips<SchedulerSwitch>({ on: ["on", "On"], off: ["off", "Off"] });
export const SCHEDULER_SWITCH_DESCRIPTION: Record<SchedulerSwitch, string> = {
  on: "Runs on its own at its run times.",
  off: "Runs only when someone starts it. Monitoring still shows its dates.",
};
export const SCHEDULER_SWITCH_LEGEND = (["on", "off"] as const).map((s) => ({ ...schedulerSwitchChip(s), description: SCHEDULER_SWITCH_DESCRIPTION[s] }));
export const schedulerSwitch = (on: boolean): SchedulerSwitch => (on ? "on" : "off");

/** One run of a feed (the Runs log, a scheduler's last run). */
export const runChip = statusChips<RunStatus>({
  running: ["running", "Running"],
  done: ["done", "Done"],
  failed: ["failed", "Failed"],
  crashed: ["error", "Crashed"],
});

/** What one check of a MIS date found (the Checks log, a date's dialog). */
export const checkChip = statusChips<CheckResult>({
  not_ready: ["waiting", "Not ready"],
  imported: ["done", "Imported"],
  skipped: ["skipped", "Skipped"],
  failed: ["failed", "Failed"],
  dry_run: ["nothing", "Dry run"],
});

/** A batch in the staging history (the History log, a date's dialog). */
export const historyChip = statusChips<HistoryStatus>({
  PROCESSING: ["loading", "Loading"],
  IMPORTED: ["done", "Imported"],
  FAILED: ["failed", "Failed"],
  SUPERSEDED: ["superseded", "Replaced"],
  RERUN: ["queued", "Set to rerun"],
});

/** Who started a run or a check: "Scheduled", "Started by Rina Wulandari", or "Started by hand" when the person is gone. */
export function triggerLabel(r: Pick<ImportRunDto, "trigger" | "by">): string {
  if (r.trigger === "schedule") return "Scheduled";
  return r.by ? `Started by ${r.by.name}` : "Started by hand";
}

/** A feed's setup: complete (it can run) or not yet (its dates are watched, nothing loads). */
export const setupLabel = (complete: boolean) => (complete ? "Complete" : "Not complete");
export const SETUP_NOTE = "A feed whose setup isn't complete loads nothing; Monitoring still shows its dates from the history.";

/** Rows of a batch or a check: "1,200 read, 1,180 inserted, 20 replaced". */
export function rowsText(read: number | null, inserted: number | null, replaced: number | null): string {
  if (read === null) return "–";
  return `${formatNumber(read)} read${inserted !== null ? `, ${formatNumber(inserted)} inserted` : ""}${replaced ? `, ${formatNumber(replaced)} replaced` : ""}`;
}

/**
 * Rows of a check: a revision (spec 2026-11-30 §8) by what it did ("1,200 read, 3 added, 2 updated, 1 marked deleted,
 * 1,194 the same"), a first load as rowsText.
 */
export function checkRowsText(c: Pick<ImportCheckDto, "rows" | "inserted" | "replaced" | "updated" | "deleted" | "unchanged">): string {
  if (c.rows === null || c.updated === null) return rowsText(c.rows, c.inserted, c.replaced);
  return `${formatNumber(c.rows)} read, ${formatNumber(c.inserted ?? 0)} added, ${formatNumber(c.updated)} updated, ${formatNumber(c.deleted ?? 0)} marked deleted, ${formatNumber(c.unchanged ?? 0)} the same`;
}

/**
 * The dates a check's rows held, beside the batch date (owner, 2 Dec: information only): "File date 2 Dec · transactions
 * 1 Dec", a range "30 Nov – 1 Dec"; several date columns are each named ("date 1 Dec, settled 2 Dec"). Null when the
 * check mapped no rows (or the table has no date column).
 */
export function datesReadText(date: string, dates: ImportCheckDto["dates"], term: BatchDateTerm): string | null {
  if (!dates?.length) return null;
  const day = (d: string) => formatDate(appDayStart(d));
  const span = (s: { from: string; to: string }) => (s.from === s.to ? day(s.from) : `${day(s.from)} – ${day(s.to)}`);
  const read = dates.length === 1 ? `transactions ${span(dates[0]!)}` : dates.map((s) => `${s.column} ${span(s)}`).join(", ");
  return `${term.label} ${day(date)} · ${read}`;
}

/** A check's totals compared, short (the check log): "40 of 40 match", "Doesn't match", or – when the file has no totals check. */
export function totalsShort(t: ImportCheckDto["totals"]): string {
  if (!t) return "–";
  if (t.mismatch) return "Doesn't match";
  if (!t.checked) return "Not compared";
  return t.scope === "file" ? "Matches" : `${formatNumber(t.matched)} of ${formatNumber(t.checked)} match`;
}

/** Rows of a staging batch; a batch still loading has only the rows read (its size). */
export const historyRowsText = (h: Pick<ImportHistoryDto, "totalRows" | "insertedRows" | "replacedRows" | "fileSize">) =>
  (h.totalRows === null ? rowsText(h.fileSize, null, null) : rowsText(h.totalRows, h.insertedRows ?? 0, h.replacedRows ?? 0));

/** Why a viewer without import.manage sees "Create feed" off (the feed list, Monitoring's empty state). */
export const NEW_FEED_REASON = "Only someone who manages imports creates feeds.";

export const feedHref = (id: string) => `/imports/feeds/${encodeURIComponent(id)}`;

/** The code rules at a glance (a panel header, the wizard's review): every code verified, or how many still fail their date. */
export function rulesChip(rules: readonly { verified: boolean }[]): StatusChipData | null {
  if (!rules.length) return null;
  const open = rules.filter((r) => !r.verified).length;
  return open ? statusChip("check", `${open} of ${rules.length} not verified`) : statusChip("ready", "All verified");
}

// ---- Monitoring by exception (DEC-067): Needs attention, the connections, the colour of a state on a strip or a bar.

/** What a Needs attention item is about (the list is worst first, in ATTENTION_KINDS order). */
export const attentionChip = statusChips<AttentionKind>({
  worker_down: ["down", "Worker down"],
  missing: ["missing", "Missing"],
  failed: ["failed", "Failed"],
  stuck: ["error", "Stuck"],
  lock_left: ["error", "Lock left"],
  connection_failing: ["failed", "Connection failing"],
  last_run_failed: ["failed", "Last run failed"],
  missed: ["missing", "Missed run"],
  file_changed: ["late", "File changed"],
  late: ["late", "Late"],
  refusals: ["refused", "Refuses connections"],
});
export const ATTENTION_DESCRIPTION: Record<AttentionKind, string> = {
  worker_down: "The import worker hasn't checked in for over 3 minutes, so no scheduled run can start. Check that the worker is running.",
  missing: "Dates past their due time and still not loaded. Run the feed for them, or check the source.",
  failed: "Dates whose load failed. Fix the cause in the message, then retry them: the next run loads them again.",
  stuck: "A run stopped answering, or is taking longer than the feed allows. Release it so the next run can start.",
  lock_left: "A batch has been held for over 60 minutes by a run that stopped, so its date can't load. Release the lock.",
  connection_failing: SCHEDULER_DESCRIPTION.connection_failing,
  last_run_failed: SCHEDULER_DESCRIPTION.last_run_failed,
  missed: SCHEDULER_DESCRIPTION.missed,
  file_changed: "A file feed's file changed on the server after the day its date was loaded, so the new version wasn't taken on its own. Run the date to load it.",
  late: "Yesterday's date loaded, but after its due time.",
  refusals: `A database refused at least ${formatPercent(REFUSAL_ALERT_SHARE)} of the last hour's connection attempts (with ${REFUSAL_ALERT_MIN_ATTEMPTS} or more attempts). Retries hide it from the runs; tell the database administrator.`,
};
export const ATTENTION_LEGEND = (Object.keys(ATTENTION_DESCRIPTION) as AttentionKind[]).map((k) => ({ ...attentionChip(k), description: ATTENTION_DESCRIPTION[k] }));
/** The word before an item's "since" time, by kind ("Past due 3 h ago"); null = the item has no time. */
export const ATTENTION_SINCE: Record<AttentionKind, string | null> = {
  worker_down: null, missing: "Past due", failed: "Failed", stuck: "Started", lock_left: "Held", connection_failing: "First failed",
  last_run_failed: "First failed", missed: "Missed", file_changed: "Seen", late: "Due", refusals: "Last refused",
};

/** A database an import connects to, as the screen names it. */
export const DB_LABEL: Record<DbTarget, string> = { staging: "Staging database", dwh: "DWH", file: "File servers (FTP and SFTP)" };
/** One database's connections over the last week, as the Connections panel judges them. */
export type ConnectionHealth = "often" | "some" | "none" | "idle";
export const connectionChip = statusChips<ConnectionHealth>({
  often: ["refused", "Refuses often"],
  some: ["warning", "Some refused"],
  none: ["healthy", "No refusals"],
  idle: ["no_data", "No attempts yet"],
});
export const CONNECTION_DESCRIPTION: Record<ConnectionHealth, string> = {
  often: `At least ${formatPercent(REFUSAL_ALERT_SHARE)} of the last hour's attempts were refused, with ${REFUSAL_ALERT_MIN_ATTEMPTS} or more attempts. It is also in Needs attention.`,
  some: "Some attempts in the last 24 hours were refused, fewer than the alert's share. Retries got past them.",
  none: "No attempt was refused in the last 24 hours.",
  idle: "No run or pull asked for a connection in the last 7 days.",
};
export const CONNECTION_LEGEND = (Object.keys(CONNECTION_DESCRIPTION) as ConnectionHealth[]).map((k) => ({ ...connectionChip(k), description: CONNECTION_DESCRIPTION[k] }));
export const connectionHealth = (c: { often: boolean; day: { refused: number }; week: { attempts: number } }): ConnectionHealth =>
  (c.often ? "often" : c.day.refused > 0 ? "some" : c.week.attempts > 0 ? "none" : "idle");
/** Why the counts exist and who they are for (the Connections panel's description and footnote). */
export const CONNECTIONS_NOTE = "A refused connection is tried again, up to 3 times, so a one-off refusal doesn't fail a run. These counts keep every refusal, also the ones a retry got past, for the database administrator.";
export const CONNECTIONS_FLOOR = "Attempts count each connection a run or a source pull asked for. A pooled connection serves several, so the share refused is a floor of the real rate.";

/**
 * A run's refused connection attempts (spec §6.9, kept even when a retry got in), staging and DWH named apart: "Connected
 * after 2 refused attempts at the staging database." for a run that went on, the bare count for one that failed or
 * crashed (it may never have connected); null when none was refused.
 */
export function refusedText(r: { staging: number; dwh: number; file?: number }, connected: boolean): string | null {
  const parts = [
    r.staging ? `${plural(r.staging, "refused attempt", "refused attempts")} at the staging database` : null, r.dwh ? `${plural(r.dwh, "refused attempt", "refused attempts")} at the DWH` : null,
    r.file ? `${plural(r.file, "refused or dropped attempt", "refused or dropped attempts")} at the file server` : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  const text = parts.join(" and ");
  return connected ? `Connected after ${text}.` : `${text[0]!.toUpperCase()}${text.slice(1)}.`;
}

const MARK: Record<Health, string> = {
  healthy: "var(--healthy-mark)", degraded: "var(--degraded-mark)", down: "var(--down-mark)", stopped: "var(--stopped-mark)", progress: "var(--progress-mark)", unknown: "var(--stopped-mark)",
};
/**
 * A MIS date's tick on a feed's strip (spec §6.3 "thin ticks"), so a state never reads by colour alone: solid = loaded
 * (Imported full, Late three quarters, Rerun half), hollow = not loaded (Missing full, Failed three quarters, Not ready
 * half, Waiting a quarter); a date before the feed's first MIS date is a hairline. Each pair of a height and a fill is
 * one state's (import-model.test.ts).
 */
export const STRIP_TICK: Record<DateState, { height: "full" | "three" | "half" | "quarter"; fill: "solid" | "hollow" }> = {
  imported: { height: "full", fill: "solid" },
  late: { height: "three", fill: "solid" },
  rerun: { height: "half", fill: "solid" },
  missing: { height: "full", fill: "hollow" },
  failed: { height: "three", fill: "hollow" },
  not_ready: { height: "half", fill: "hollow" },
  waiting: { height: "quarter", fill: "hollow" },
};
/** How to read a strip, in words (the strip key's caption). */
export const STRIP_NOTE = "Oldest on the left, the newest date on the right (yesterday, or today for a file feed due on its own File date). A solid tick loaded, a hollow one didn't; its height and colour say which state.";

/** The colour a chip's tone draws on a strip tick or a bar segment: its status mark (unknown draws the stopped mark, ≥ 3:1 on card, as StatusChip). */
export const markColor = (tone: StatusTone): string => MARK[tone as Health];
