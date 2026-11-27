"use client";

import { useQueryClient } from "@tanstack/react-query";
import { type Column, ColumnsMenu, DataTable, Notice, Panel, RelativeTime, StatusChip, Toolbar } from "@starterkit/ui/ds";
import { formatDate, appDayStart, formatNumber } from "@starterkit/ui/lib/format";
import { ActionMenu } from "@starterkit/ui/ds";
import { LogIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportCheckDto, ImportHistoryDto, ImportRunDto } from "@starterkit/shared/contracts/imports";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { useTableQuery } from "@/lib/client/use-table-query";
import { statusChips } from "@/lib/shared/categories";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { importChecks, importHistory, importRuns } from "@/lib/shared/queries-imports";
import { feedUrl } from "./feed-api";

const day = (d: string | null) => (d ? formatDate(appDayStart(d)) : "–");
const runChip = statusChips<ImportRunDto["status"]>({ running: ["running", "Running"], done: ["done", "Done"], failed: ["failed", "Failed"], crashed: ["error", "Crashed"] });
const checkChip = statusChips<ImportCheckDto["result"]>({ not_ready: ["waiting", "Not ready"], imported: ["done", "Imported"], skipped: ["skipped", "Skipped"], failed: ["failed", "Failed"], dry_run: ["nothing", "Dry run"] });
const historyChip = statusChips<ImportHistoryDto["status"]>({ PROCESSING: ["loading", "Loading"], IMPORTED: ["done", "Imported"], FAILED: ["failed", "Failed"], SUPERSEDED: ["superseded", "Replaced"], RERUN: ["queued", "Set to rerun"] });

const RUN_COLUMNS: Column<ImportRunDto>[] = [
  { key: "startedAt", header: "Started", sortable: true, mobile: "title", cell: (r) => <RelativeTime at={Date.parse(r.startedAt)} /> },
  { key: "status", header: "Status", mobile: "meta", cell: (r) => <StatusChip {...runChip(r.status)} /> },
  { key: "trigger", header: "Trigger", mobile: "meta", cell: (r) => (r.trigger === "manual" ? `By ${r.by?.name ?? "someone"}` : "Scheduled") },
  { key: "dates", header: "Dates", mobile: "hidden", cell: (r) => formatNumber(r.dates) },
  { key: "message", header: "Result", mobile: "meta", className: "min-w-64 whitespace-normal", cell: (r) => r.message ?? <span className="text-fg-3">–</span> },
];
const CHECK_COLUMNS: Column<ImportCheckDto>[] = [
  { key: "at", header: "Checked", sortable: true, mobile: "title", cell: (c) => <RelativeTime at={Date.parse(c.at)} /> },
  { key: "date", header: "MIS date", mobile: "meta", cell: (c) => day(c.date) },
  { key: "result", header: "Result", mobile: "meta", cell: (c) => <StatusChip {...checkChip(c.result)} /> },
  { key: "rows", header: "Rows", mobile: "hidden", cell: (c) => (c.rows === null ? "–" : `${formatNumber(c.rows)} read${c.inserted !== null ? `, ${formatNumber(c.inserted)} inserted` : ""}${c.replaced ? `, ${formatNumber(c.replaced)} replaced` : ""}`) },
  { key: "message", header: "Message", mobile: "meta", className: "min-w-64 whitespace-normal", cell: (c) => c.message ?? <span className="text-fg-3">–</span> },
];

/** A feed's run log: one row per job, scheduled or started by hand, also when it had no date to do. */
export function RunsTable({ feedId }: { feedId: string }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const runs = useTableQuery<ImportRunDto, { status: string }>(importRuns(feedId));
  async function release(r: ImportRunDto) {
    try {
      const res = await api<{ message: string }>(feedUrl(feedId, "release"), { method: "POST", body: JSON.stringify({ runId: r.id }) });
      toast(res.message);
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    } catch (e) {
      toast.error(errorText(e));
    }
  }
  return (
    <Panel flush icon={LogIcon} title="Runs" count={runs.count} toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={RUN_COLUMNS} hidden={runs.hidden} onChange={runs.setHidden} /></>}>{null}</Toolbar>}>
      {runs.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the runs. {errorText(runs.staleError)}</Notice>}
      <DataTable label="Runs" columns={RUN_COLUMNS} hidden={runs.hidden} rows={runs.rows} rowKey={(r) => r.id} loading={runs.loading} sort={runs.sort} onSortChange={runs.onSortChange} paging={runs.paging}
        error={runs.loadError ? { title: "Couldn't load runs", cause: errorText(runs.loadError), onRetry: () => void runs.query.refetch() } : null}
        empty={{ icon: LogIcon, title: "No run yet", description: "A row appears for every run of this feed, scheduled or started by hand, also when it has no date to do." }}
        rowActions={(r) => (can("import.manage") && r.status === "running"
          ? <ActionMenu label={`Actions for the run of ${r.startedAt}`} actions={[{ id: "release", label: "Release stuck run", onSelect: () => void release(r) }]} />
          : null)} />
    </Panel>
  );
}

/** A feed's check log: one row per look at a MIS date, Not ready included. */
export function ChecksTable({ feedId }: { feedId: string }) {
  const checks = useTableQuery<ImportCheckDto, { date: string }>(importChecks(feedId));
  return (
    <Panel flush icon={LogIcon} title="Checks" count={checks.count} toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={CHECK_COLUMNS} hidden={checks.hidden} onChange={checks.setHidden} /></>}>{null}</Toolbar>}>
      <DataTable label="Checks" columns={CHECK_COLUMNS} hidden={checks.hidden} rows={checks.rows} rowKey={(c) => c.id} loading={checks.loading} sort={checks.sort} onSortChange={checks.onSortChange} paging={checks.paging}
        error={checks.loadError ? { title: "Couldn't load checks", cause: errorText(checks.loadError), onRetry: () => void checks.query.refetch() } : null}
        empty={{ icon: LogIcon, title: "No check yet", description: "A row appears each time a run of this app looks at a MIS date, Not ready included." }} />
    </Panel>
  );
}

const HISTORY_COLUMNS: Column<ImportHistoryDto>[] = [
  { key: "fileDate", header: "MIS date", sortable: true, mobile: "title", cell: (h) => day(h.fileDate) },
  { key: "status", header: "Status", mobile: "meta", cell: (h) => <StatusChip {...historyChip(h.status)} /> },
  { key: "createdAt", header: "Batch", sortable: true, mobile: "meta", cell: (h) => <RelativeTime at={Date.parse(h.createdAt)} /> },
  { key: "rows", header: "Rows", mobile: "hidden", cell: (h) => (h.totalRows === null ? `${formatNumber(h.fileSize)} read` : `${formatNumber(h.totalRows)} read, ${formatNumber(h.insertedRows ?? 0)} inserted, ${formatNumber(h.replacedRows ?? 0)} replaced`) },
  { key: "hash", header: "Hash", mobile: "hidden", defaultHidden: true, cell: (h) => <span className="font-mono text-caption">{h.fileHash.slice(0, 12)}</span> },
  { key: "error", header: "Error", mobile: "meta", className: "min-w-64 whitespace-normal", cell: (h) => h.errorMessage ?? <span className="text-fg-3">–</span> },
];

/** A feed's batches in import_file_history (staging), whoever wrote them: this app or import-host. */
export function HistoryTable({ feedId, historySource }: { feedId: string; historySource: string }) {
  const t = useTableQuery<ImportHistoryDto, { date: string; status: string }>(importHistory(feedId));
  return (
    <Panel flush icon={LogIcon} title="History" count={t.count} description={`Batches of ${historySource} in the staging database, this app's and import-host's.`}
      toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={HISTORY_COLUMNS} hidden={t.hidden} onChange={t.setHidden} /></>}>{null}</Toolbar>}>
      <DataTable label="History" columns={HISTORY_COLUMNS} hidden={t.hidden} rows={t.rows} rowKey={(h) => h.id} loading={t.loading} sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
        error={t.loadError ? { title: "Couldn't load the history", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
        empty={{ icon: LogIcon, title: "No batch yet", description: "Batches appear once a run, here or in import-host, finds the source ready for a date." }} />
    </Panel>
  );
}
