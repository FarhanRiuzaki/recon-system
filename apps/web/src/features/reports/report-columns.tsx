import Link from "next/link";
import { BlockedButton, type Column, RelativeTime, StatusChip } from "@starterkit/ui/ds";
import { formatBytes, formatNumber } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { ExportIcon } from "@starterkit/ui/ui/icons";
import type { ReportDto, ReportFileDto, ReportTemplateDto } from "@starterkit/shared/contracts/reports";
import type { ReportFileStatus } from "@starterkit/shared/reports";
import { statusTone } from "@/lib/shared/categories";
import { DATASET_TEXT, datesText, FORMAT_LABEL, finalText, STATUS_LABEL, statusText, TEMPLATE_STATUS_LABEL } from "./report-text";
import { downloadHref, reportsHref } from "./use-reports";

const TONE: Record<ReportFileStatus, Parameters<typeof statusTone>[0]> = { queued: "queued", making: "in_progress", ready: "ready", failed: "failed", removed: "retired" };
/** The History card's legend: each state's words (never colour alone). */
export const FILE_LEGEND = (Object.keys(STATUS_LABEL) as ReportFileStatus[]).map((s) => ({
  health: statusTone(TONE[s]), label: STATUS_LABEL[s],
  description: { queued: "Waiting for the worker.", making: "Being made; the bar shows how far it is.", ready: "Ready to download. Every download is logged.", failed: "The report stopped; its row says why. Make it again.", removed: "Removed after its retention; its record stays." }[s],
}));

export const FULL_REASON = "Downloading full customer data takes the permission to download full customer data.";
export const MAKE_REASON = "Only a space admin, config maker, operator or reviewer makes a report.";

/** `can`: whether the viewer may download full customer data and make a report again (SPACE_ACTION, through mayDo). */
type Can = { full: boolean; generate: boolean; /** Send again, for who may deliver: offered on a Final file that is ready. */ send?: (f: ReportFileDto) => void };

/** A report's history: each file's dates, what it is (design version, format, which file of those dates), status, Final, who made it, size, download. */
export const fileColumns = (spaceId: string, retry: (id: string) => void, can: Can): Column<ReportFileDto>[] => [
  { key: "from", header: "Dates", sortable: true, mobile: "title", className: "min-w-40", cell: (f) => (
    <span className="grid">
      <span className="font-medium tabular-nums text-fg">{datesText(f.from, f.to)}</span>
      <span className="text-caption text-fg-3">Design v{f.version} · {FORMAT_LABEL[f.format]}{f.fileVersion > 1 ? ` · file ${f.fileVersion}` : ""}</span>
    </span>) },
  { key: "status", header: "Status", mobile: "meta", cell: (f) => <StatusChip health={statusTone(TONE[f.status])} label={statusText(f)} /> },
  { key: "final", header: "Final", mobile: "meta", cell: (f) => <span className={f.final ? "text-fg" : "text-degraded-ink"}>{finalText(f.final)}</span> },
  { key: "madeAt", header: "Made", sortable: true, mobile: "meta", cell: (f) => (
    <span className="grid"><RelativeTime at={Date.parse(f.madeAt)} /><span className="text-caption text-fg-3">{f.madeBy.kind === "user" ? f.madeBy.name : "At sign-off"}</span></span>) },
  { key: "size", header: "Size", align: "right", mobile: "hidden", className: "md:max-xl:hidden", cell: (f) => (f.size === null ? <span className="text-fg-3">—</span> : <span className="tabular-nums">{formatBytes(f.size)}{f.rows !== null ? ` · ${formatNumber(f.rows)} rows` : ""}</span>) },
  { key: "get", header: "", hideable: false, mobile: "lead", cell: (f) => (f.status === "ready"
    ? (f.masking === "full" && !can.full
      ? <BlockedButton variant="secondary" size="sm" reason={FULL_REASON}><Icon icon={ExportIcon} />Download</BlockedButton>
      : <span className="inline-flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" asChild><a href={downloadHref(spaceId, f)} download><Icon icon={ExportIcon} />Download</a></Button>
        {can.send && f.final && <Button variant="ghost" size="sm" onClick={() => can.send!(f)}>Send again</Button>}
      </span>)
    : f.status === "failed" ? <span className="grid justify-items-start">
      {can.generate ? <Button variant="secondary" size="sm" onClick={() => retry(f.id)}>Make again</Button> : <BlockedButton variant="secondary" size="sm" reason={MAKE_REASON}>Make again</BlockedButton>}
      <span className="text-caption text-down-ink">{f.error}</span></span> : null) },
];

/** A space's reports: name (opens it and its history), the design and recon it reads, its format, its newest file, Download. */
export const reportColumns = (spaceId: string, download: (r: ReportDto) => void, can: Can): Column<ReportDto>[] => [
  { key: "name", header: "Name", sortable: true, mobile: "title", className: "min-w-48", cell: (r) => <Link href={reportsHref(spaceId, `/${encodeURIComponent(r.id)}`)} className="font-medium text-fg hover:underline">{r.name}</Link> },
  { key: "design", header: "Report design", mobile: "meta", cell: (r) => (
    <span className="grid">
      <Link href={reportsHref(spaceId, `/templates/${encodeURIComponent(r.templateId)}`)} className="text-fg hover:underline">{r.template}</Link>
      {r.templateStatus !== "active" && <span className="text-caption text-degraded-ink">{r.templateStatus === "retired" ? "Retired: makes no more files" : "No active version yet"}</span>}
    </span>) },
  { key: "recon", header: "Recon", mobile: "meta", cell: (r) => r.recon },
  { key: "kind", header: "File", mobile: "hidden", className: "md:max-xl:hidden", cell: (r) => `${FORMAT_LABEL[r.format]} · ${r.masking === "full" ? "full data" : "masked"}` },
  { key: "delivery", header: "Delivery", mobile: "meta", cell: (r) => (
    <span className="grid">
      <span>{r.delivery.mode === "automatic" ? `Automatic · ${r.delivery.destination ?? ""}` : "Manual"}</span>
      {r.sendsFailed > 0 && <span className="text-caption text-down-ink">{r.sendsFailed === 1 ? "1 file not sent" : `${r.sendsFailed} files not sent`}</span>}
    </span>) },
  { key: "updatedAt", header: "Last made", sortable: true, mobile: "hidden", cell: (r) => (r.last
    ? <span className="grid"><RelativeTime at={Date.parse(r.last.at)} /><span className="text-caption text-fg-3">{r.last.by} · {STATUS_LABEL[r.last.status]}</span></span>
    : <span className="text-fg-3">Never</span>) },
  { key: "get", header: "", hideable: false, mobile: "lead", cell: (r) => (can.generate
    ? <Button variant="secondary" size="sm" onClick={() => download(r)}><Icon icon={ExportIcon} />Download</Button>
    : <BlockedButton variant="secondary" size="sm" reason={MAKE_REASON}><Icon icon={ExportIcon} />Download</BlockedButton>) },
];

/** A space's report designs: name (opens it), recon, holds, format, status, last file. */
export const templateColumns = (spaceId: string): Column<ReportTemplateDto>[] => [
  { key: "name", header: "Name", sortable: true, mobile: "title", className: "min-w-48", cell: (t) => <Link href={reportsHref(spaceId, `/templates/${encodeURIComponent(t.id)}`)} className="font-medium text-fg hover:underline">{t.name}</Link> },
  { key: "recon", header: "Recon", mobile: "meta", cell: (t) => t.recon.name },
  { key: "kind", header: "Holds", mobile: "meta", cell: (t) => `${DATASET_TEXT[t.dataset]} · ${FORMAT_LABEL[t.format]}` },
  { key: "status", header: "Status", mobile: "meta", cell: (t) => <StatusChip health={statusTone(t.status)} label={`${TEMPLATE_STATUS_LABEL[t.status]}${t.activeVersion ? ` · v${t.activeVersion}` : ""}`} /> },
  { key: "updatedAt", header: "Last file", mobile: "hidden", className: "md:max-xl:hidden", cell: (t) => (t.lastFileAt ? <RelativeTime at={Date.parse(t.lastFileAt)} /> : <span className="text-fg-3">None yet</span>) },
];
