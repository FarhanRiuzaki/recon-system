// Words and status chips of the Import section (DEC-066), one table per domain: a state's colour and label sit on one
// row (categories.ts statusChips), and every Import screen and legend reads them from here, so a state reads the same
// on Monitoring, its logs, a date's dialog, the feed list and a feed's page.
import type { ImportHistoryDto, ImportRunDto } from "@starterkit/shared/contracts/imports";
import type { CheckResult, DateState, HistoryStatus, RunStatus, SchedulerState } from "@starterkit/shared/imports";
import { formatNumber } from "@starterkit/ui/lib/format";
import { statusChip, statusChips, type StatusChipData } from "@/lib/shared/categories";

/** A feed's MIS date (Monitoring's grid, a date's dialog). */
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
  failed: "The load failed. Open the date for the error, fix the cause, then retry it.",
  rerun: "Set to load again: the next run reads it from the source and replaces its rows.",
};
export const DATE_LEGEND = (Object.keys(DATE_DESCRIPTION) as DateState[]).map((s) => ({ ...dateChip(s), description: DATE_DESCRIPTION[s] }));

/** A feed's scheduler as Monitoring judges it (the Schedulers card). */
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

/** Scheduler states that are an issue (Monitoring's badge and its tile count them). */
export const BAD_SCHEDULERS: readonly SchedulerState[] = ["missed", "stuck", "lock_left", "connection_failing", "last_run_failed"];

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
