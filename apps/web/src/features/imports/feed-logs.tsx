"use client";

import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useSearchParams } from "next/navigation";
import { type ReactNode, useMemo, useState } from "react";
import { ActionMenu, activeElement, type Column, ColumnsMenu, DataTable, focusBack, Notice, Panel, RelativeTime, Segmented, StatusChip, Toolbar } from "@starterkit/ui/ds";
import { appDayStart, formatDate, formatDateTime, formatNumber } from "@starterkit/ui/lib/format";
import { LogIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportCheckDto, ImportHistoryDto, ImportRunDto } from "@starterkit/shared/contracts/imports";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { useTableQuery } from "@/lib/client/use-table-query";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { IMPORT_LOGS, importChecks, importHistory, type ImportLog, importLogOf, importRuns } from "@/lib/shared/queries-imports";
import { feedUrl } from "./feed-api";
import { checkChip, checkRowsText, totalsShort, historyChip, historyRowsText, refusedText, runChip, triggerLabel } from "./import-model";
import { MANAGE_REASON, type ReleaseTarget } from "./monitoring-model";
import { batchDateTerm, type FeedKind } from "@starterkit/shared/import-files";

const day = (d: string | null) => (d ? formatDate(appDayStart(d)) : "–");
const at = (iso: string) => formatDateTime(Date.parse(iso));
const NONE = <span className="text-fg-3">–</span>;

/** The control a dialog opened from a row's ⋯ menu returns focus to: the menu's button (its item is gone by then). */
export const menuOpener = () => document.querySelector<HTMLElement>('[data-slot="action-menu-trigger"][aria-expanded="true"]') ?? activeElement();

/**
 * Confirms a release (Monitoring's Needs attention and a feed's Runs log): what it frees and what happens next, then the
 * API's answer as a toast. A failure (the run answered again meanwhile: 409) stays in the dialog.
 */
export function ReleaseDialog({ target, onClose }: { target: ReleaseTarget; onClose: () => void }) {
  const qc = useQueryClient();
  const [opener] = useState(menuOpener);
  const run = "run" in target ? target.run : null;
  const lockDate = "lockDate" in target ? target.lockDate : null;
  return (
    <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) onClose(); }} auditFields={false} reasons={[]}
      onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(opener, document, { fallbacks: ['section[aria-label="Feed logs"]', 'section[aria-label="Needs attention"]'] }); }}
      title={run ? "Release the stuck run" : `Release the lock of ${day(lockDate)}`}
      description={run
        ? `${target.feedName}: the run started ${run.startedAt ? at(run.startedAt) : "earlier"} stopped answering, or is taking longer than the feed allows.`
        : `${target.feedName}: a batch of ${day(lockDate)} has been held for over 60 minutes by a run that stopped, so the date can't load.`}
      impact={run
        ? ["The run is closed as Crashed.", "The next run takes the dates it had not finished."]
        : [`The held batch of ${day(lockDate)} is released.`, "The next run loads the date again."]}
      actionLabel={run ? "Release run" : "Release lock"}
      onConfirm={async () => {
        const body = run ? { runId: run.id } : { date: lockDate };
        toast((await api<{ message: string }>(feedUrl(target.feedId, "release"), { method: "POST", body: JSON.stringify(body) })).message);
        await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
      }} />
  );
}

const RUN_COLUMNS: Column<ImportRunDto>[] = [
  { key: "startedAt", header: "Started", sortable: true, mobile: "title", cell: (r) => <RelativeTime at={Date.parse(r.startedAt)} /> },
  { key: "status", header: "Status", mobile: "meta", cell: (r) => <StatusChip {...runChip(r.status)} /> },
  { key: "trigger", header: "Started by", mobile: "meta", cell: (r) => triggerLabel(r) },
  { key: "dates", header: "Dates", align: "right", mobile: "hidden", cell: (r) => formatNumber(r.dates) },
  { key: "message", header: "Result", mobile: "meta", className: "min-w-64 whitespace-normal", cell: (r) => <RunResult r={r} /> },
];

/** A run's result: its message, and the connection attempts refused before it connected (kept even when a retry got in). */
function RunResult({ r }: { r: ImportRunDto }) {
  const refused = refusedText(r.refused, r.status === "done" || r.status === "running");
  if (!r.message && !refused) return NONE;
  return (
    <span className="grid gap-0.5">
      {r.message && <span>{r.message}</span>}
      {refused && <span className="text-caption text-degraded-ink">{refused}</span>}
    </span>
  );
}
const checkColumns = (kind: FeedKind): Column<ImportCheckDto>[] => [
  { key: "at", header: "Checked", sortable: true, mobile: "title", cell: (c) => <RelativeTime at={Date.parse(c.at)} /> },
  { key: "date", header: batchDateTerm(kind).label, mobile: "meta", cell: (c) => day(c.date) },
  { key: "result", header: "Result", mobile: "meta", cell: (c) => <StatusChip {...checkChip(c.result)} /> },
  { key: "trigger", header: "Started by", mobile: "hidden", defaultHidden: true, cell: (c) => triggerLabel(c) },
  { key: "rows", header: "Rows", mobile: "hidden", cell: (c) => checkRowsText(c) },
  { key: "totals", header: "Totals", mobile: "hidden", cell: (c) => totalsShort(c.totals) },
  { key: "message", header: "Message", mobile: "meta", className: "min-w-64 whitespace-normal", cell: (c) => c.message ?? NONE },
];
const historyColumns = (kind: FeedKind): Column<ImportHistoryDto>[] => [
  { key: "fileDate", header: batchDateTerm(kind).label, sortable: true, mobile: "title", cell: (h) => day(h.fileDate) },
  { key: "status", header: "Status", mobile: "meta", cell: (h) => <StatusChip {...historyChip(h.status)} /> },
  { key: "createdAt", header: "Batch", sortable: true, mobile: "meta", cell: (h) => <RelativeTime at={Date.parse(h.createdAt)} /> },
  { key: "rows", header: "Rows", mobile: "hidden", cell: (h) => historyRowsText(h) },
  { key: "hash", header: "Hash", mobile: "hidden", defaultHidden: true, cell: (h) => <span className="font-mono text-caption">{h.fileHash.slice(0, 12)}</span> },
  { key: "error", header: "Error", mobile: "meta", className: "min-w-64 whitespace-normal", cell: (h) => h.errorMessage ?? NONE },
];
/** The columns per feed kind, made once (the batch date is a MIS date or a File date). */
const CHECK_COLUMNS: Record<FeedKind, Column<ImportCheckDto>[]> = { db_host: checkColumns("db_host"), file: checkColumns("file") };
const HISTORY_COLUMNS: Record<FeedKind, Column<ImportHistoryDto>[]> = { db_host: historyColumns("db_host"), file: historyColumns("file") };

/** The feed whose logs the card shows. */
export type LogFeed = { id: string; name: string; kind: FeedKind };

/**
 * A feed's logs on its page under Monitoring: its runs (every one, "No date to do" included), its checks and its
 * staging history, one table at a time in one card. The log (a segmented control in the card's toolbar) lives in the
 * URL (`?log=`); a change starts the table on its first page and pushes a history entry (Back undoes it), in place,
 * without a server round trip (as a table's filters), keeping the page's month.
 */
export function FeedLogs({ feed }: { feed: LogFeed }) {
  const pathname = usePathname();
  const sp = useSearchParams();
  const log = importLogOf(sp.get("log"));
  const go = (next: ImportLog) => {
    const q = new URLSearchParams();
    const month = sp.get("month");
    if (month) q.set("month", month);
    if (next !== "runs") q.set("log", next);
    window.history.pushState(null, "", q.size ? `${pathname}?${q}` : pathname);
  };
  const picker = <Segmented label="Log" value={log} onChange={go} options={IMPORT_LOGS} />;
  return (
    <section id="logs" aria-label="Feed logs" className="grid scroll-mt-6">
      {log === "runs" && <RunsLog feed={feed} picker={picker} />}
      {log === "checks" && <ChecksLog feed={feed} picker={picker} />}
      {log === "history" && <HistoryLog feed={feed} picker={picker} />}
    </section>
  );
}

/** The logs card: one title for the three logs, the picker and the table's views and columns in its toolbar. */
function LogPanel({ count, description, picker, end, children }: { count?: number | string; description: string; picker: ReactNode; end: ReactNode; children: ReactNode }) {
  return (
    <Panel flush icon={LogIcon} title="Logs" count={count} description={description}
      toolbar={<Toolbar end={<><SavedViewsMenu />{end}</>}>{picker}</Toolbar>}>
      {children}
    </Panel>
  );
}

/** A feed's run log: one row per job, scheduled or started by someone, also when it had no date to do. */
function RunsLog({ feed, picker }: { feed: LogFeed; picker: ReactNode }) {
  const { can } = useAuth();
  const t = useTableQuery<ImportRunDto, { status: string }>(useMemo(() => importRuns(feed.id), [feed.id]));
  const [releasing, setReleasing] = useState<ImportRunDto | null>(null);
  return (
    <LogPanel count={t.count} picker={picker} description={`Every run of ${feed.name}, newest first, also the ones with no date to do.`}
      end={<ColumnsMenu columns={RUN_COLUMNS} hidden={t.hidden} onChange={t.setHidden} />}>
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the runs; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      <DataTable label="Runs" hidden={t.hidden} columns={RUN_COLUMNS} rows={t.rows} rowKey={(r) => r.id} loading={t.loading} sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
        error={t.loadError ? { title: "Couldn't load runs", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
        empty={{ icon: LogIcon, title: "No run yet", description: "A row appears for every run of this feed, scheduled or started by someone, also when it has no date to do." }}
        rowActions={(r) => (r.status === "running"
          ? <ActionMenu label={`Actions for the run of ${at(r.startedAt)}`} actions={[can("import.manage")
            ? { id: "release", label: "Release stuck run", onSelect: () => setReleasing(r) }
            : { id: "release", label: "Release stuck run", disabled: true, hint: MANAGE_REASON.release }]} />
          : null)} />
      {releasing && <ReleaseDialog target={{ feedId: feed.id, feedName: feed.name, run: { id: releasing.id, startedAt: releasing.startedAt } }} onClose={() => setReleasing(null)} />}
    </LogPanel>
  );
}

/** A feed's check log: one row per look at a MIS date, Not ready included. */
function ChecksLog({ feed, picker }: { feed: LogFeed; picker: ReactNode }) {
  const t = useTableQuery<ImportCheckDto, { date: string }>(useMemo(() => importChecks(feed.id), [feed.id]));
  return (
    <LogPanel count={t.count} picker={picker} description={`Every check of a ${batchDateTerm(feed.kind).lower} by a run of ${feed.name}, newest first.`}
      end={<ColumnsMenu columns={CHECK_COLUMNS[feed.kind]} hidden={t.hidden} onChange={t.setHidden} />}>
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the checks; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      <DataTable label="Checks" hidden={t.hidden} columns={CHECK_COLUMNS[feed.kind]} rows={t.rows} rowKey={(c) => c.id} loading={t.loading} sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
        error={t.loadError ? { title: "Couldn't load checks", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
        empty={{ icon: LogIcon, title: "No check yet", description: `A row appears each time a run of this feed looks at a ${batchDateTerm(feed.kind).lower}, Not ready included.` }} />
    </LogPanel>
  );
}

/** A feed's batches in the staging history, whoever wrote them: this app's runs or the previous import job. */
function HistoryLog({ feed, picker }: { feed: LogFeed; picker: ReactNode }) {
  const t = useTableQuery<ImportHistoryDto, { date: string; status: string }>(useMemo(() => importHistory(feed.id), [feed.id]));
  return (
    <LogPanel count={t.count} picker={picker} description={`Every batch of ${feed.name} in the staging history, from this app's runs and from the previous import job.`}
      end={<ColumnsMenu columns={HISTORY_COLUMNS[feed.kind]} hidden={t.hidden} onChange={t.setHidden} />}>
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the history; showing the batches loaded before. {errorText(t.staleError)}</Notice>}
      <DataTable label="History" hidden={t.hidden} columns={HISTORY_COLUMNS[feed.kind]} rows={t.rows} rowKey={(h) => h.id} loading={t.loading} sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
        error={t.loadError ? { title: "Couldn't load the history", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
        empty={{ icon: LogIcon, title: "No batch yet", description: "A batch appears once a run, here or in the previous import job, finds the source ready for a date." }} />
    </LogPanel>
  );
}
