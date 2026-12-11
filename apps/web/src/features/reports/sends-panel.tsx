"use client";

// A report's sends (DEC-072 stage 3): each send of a file to a server, newest first, with its tries, where it went
// and, when it failed, why in one sentence. A send that waits for its next try says when. Polled while one is on its way.
import { useMemo } from "react";
import type { ReportSendDto } from "@starterkit/shared/contracts/reports";
import { type Column, ColumnsMenu, DataTable, Notice, Panel, RelativeTime, StatusChip, Toolbar } from "@starterkit/ui/ds";
import { formatDateTime } from "@starterkit/ui/lib/format";
import { DiskIcon } from "@starterkit/ui/ui/icons";
import { errorText } from "@/lib/client/api";
import { useTableQuery } from "@/lib/client/use-table-query";
import { statusTone } from "@/lib/shared/categories";
import { type NoFilters } from "@/lib/shared/queries";
import { REPORT_SENDS } from "@/lib/shared/queries-reports";
import { datesText, SEND_STATUS_LABEL } from "./report-text";

const TONE = { queued: "queued", sending: "in_progress", sent: "ready", failed: "failed" } as const;
export const SEND_LEGEND = (Object.keys(SEND_STATUS_LABEL) as (keyof typeof SEND_STATUS_LABEL)[]).map((s) => ({
  health: statusTone(TONE[s]), label: SEND_STATUS_LABEL[s],
  description: { queued: "Waiting for the worker, or for its next try after the server didn't answer.", sending: "On its way to the server now.", sent: "The server has the whole file.", failed: "Given up; its row says why. Fix the cause, then use Send again on the file." }[s],
}));

const columns: Column<ReportSendDto>[] = [
  { key: "file", header: "File", mobile: "title", className: "min-w-44", cell: (s) => (
    <span className="grid"><span className="font-medium tabular-nums text-fg">{datesText(s.from, s.to)}</span><span className="text-caption text-fg-3">{s.fileName}</span></span>) },
  { key: "to", header: "Sent to", mobile: "meta", cell: (s) => (
    <span className="grid"><span>{s.destination}</span><span className="font-mono text-caption text-fg-3 break-all">{s.path}</span></span>) },
  { key: "status", header: "Status", mobile: "meta", cell: (s) => (
    <span className="grid justify-items-start gap-1">
      <StatusChip health={statusTone(TONE[s.status])} label={s.status === "queued" && s.nextTryAt ? "Waiting to try again" : SEND_STATUS_LABEL[s.status]} />
      {s.error && <span className={s.status === "failed" ? "text-caption text-down-ink" : "text-caption text-fg-3"}>{s.error}{s.status === "queued" && s.nextTryAt ? ` Next try ${formatDateTime(Date.parse(s.nextTryAt))}.` : ""}</span>}
    </span>) },
  { key: "tries", header: "Tries", align: "right", mobile: "hidden", cell: (s) => <span className="tabular-nums">{s.attempts}</span> },
  { key: "at", header: "Asked", sortable: true, mobile: "meta", cell: (s) => (
    <span className="grid"><RelativeTime at={Date.parse(s.at)} /><span className="text-caption text-fg-3">{s.by.kind === "user" ? s.by.name : "At sign-off"}</span></span>) },
  { key: "sentAt", header: "Sent", mobile: "hidden", className: "md:max-xl:hidden", cell: (s) => (s.sentAt ? <RelativeTime at={Date.parse(s.sentAt)} /> : <span className="text-fg-3">—</span>) },
];
const pollWhileGoing = (rows: readonly ReportSendDto[]) => (rows.some((s) => s.status === "queued" || s.status === "sending") ? 5000 : false);

export function SendsPanel({ spaceId, reportId, enabled }: { spaceId: string; reportId: string; enabled: boolean }) {
  const t = useTableQuery<ReportSendDto, NoFilters>(useMemo(() => REPORT_SENDS(spaceId, reportId), [spaceId, reportId]), enabled, pollWhileGoing);
  return (
    <div className="grid gap-3">
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the sends; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      <Panel flush icon={DiskIcon} title="Sends" count={t.count} legend={SEND_LEGEND} toolbar={<Toolbar end={<ColumnsMenu columns={columns} hidden={t.hidden} onChange={t.setHidden} />}>{null}</Toolbar>}>
        <DataTable label="Sends" columns={columns} hidden={t.hidden} rows={t.rows} rowKey={(s) => s.id} loading={t.loading}
          sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
          error={t.loadError ? { title: "Couldn't load the sends", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
          empty={{ icon: DiskIcon, title: "Nothing sent yet", description: "A send appears here when a date of an Automatic report is signed off, or when someone sends a file again." }} />
      </Panel>
    </div>
  );
}
