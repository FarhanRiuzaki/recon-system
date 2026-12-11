"use client";

// A report (DEC-072): what it makes (its design, recon, format, customer data) and its history, every file made for
// it, newest first. Download asks the dates; Rename is at hand; ⋯ holds Delete while no file was made for it (after
// that its history is the record, so it stays).
import { mayDo } from "@starterkit/shared/spaces";
import type { ReportFileDto } from "@starterkit/shared/contracts/reports";
import { REPORT_MODE_LABEL } from "@starterkit/shared/reports";
import { useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { BRAND } from "@starterkit/shared/brand";
import { BlockedButton, ColumnsMenu, DataTable, Facts, Failure, FilterChecks, FilterLayout, FilterSurface, Notice, Panel, Toolbar } from "@starterkit/ui/ds";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { ExportIcon, FileIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import { DetailNotFound } from "@/components/detail-not-found";
import { LoadingShape } from "@/components/route-skeleton";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { PageHeader } from "@/components/shell/page-header";
import { errorText, isNotFound } from "@/lib/client/api";
import { useTableQuery } from "@/lib/client/use-table-query";
import { REPORT_FILES, type ReportFileFilters, reportItem } from "@/lib/shared/queries-reports";
import { withCounts } from "@/lib/shared/table-state";
import { DeliveryPanel } from "./delivery-panel";
import { FILE_LEGEND, fileColumns, MAKE_REASON } from "./report-columns";
import { FORMAT_LABEL, STATUS_LABEL, TEMPLATE_STATUS_LABEL } from "./report-text";
import { SendsPanel } from "./sends-panel";
import { REPORT_SHAPE } from "./shapes";
import { reportsHref, useReport, useReportActions, useSpaceCan } from "./use-reports";

const DownloadDialog = dynamic(() => import("./download-dialog").then((m) => m.DownloadDialog), { ssr: false });
const SendDialog = dynamic(() => import("./send-dialog").then((m) => m.SendDialog), { ssr: false });
const RenameDialog = dynamic(() => import("./rename-dialog").then((m) => m.RenameDialog), { ssr: false });
const FILTER_DEFAULTS: ReportFileFilters = { final: "", status: "" };
const FIELDS = [{ key: "final", label: "Final" }, { key: "status", label: "Status" }] as const;
/** While a file is queued or being made, the history asks again every 3 s. */
const pollWhileMaking = (rows: readonly ReportFileDto[]) => (rows.some((f) => f.status === "queued" || f.status === "making") ? 3000 : false);

export function ReportPage({ spaceId, reportId }: { spaceId: string; reportId: string }) {
  const router = useRouter();
  const qc = useQueryClient();
  // set once this page deleted the report: stop fetching it (no 404 flash), drop it from the cache when the page goes away
  const [deleted, setDeleted] = useState(false);
  const report = useReport(spaceId, reportId, !deleted);
  const t = useTableQuery<ReportFileDto, ReportFileFilters>(useMemo(() => REPORT_FILES(spaceId, reportId), [spaceId, reportId]), !deleted, pollWhileMaking);
  const act = useReportActions(spaceId);
  const held = useSpaceCan(spaceId);
  const can = mayDo(held, "generateReports"), full = mayDo(held, "downloadFullReports"), deliver = mayDo(held, "deliverReports");
  const { retry } = act;
  const [sending, setSending] = useState<ReportFileDto | null>(null);
  const columns = useMemo(() => fileColumns(spaceId, (id) => void retry(id).then(() => toast("Making the report again.")).catch((e) => toast.error(errorText(e))), { full, generate: can, send: deliver ? setSending : undefined }), [spaceId, retry, full, can, deliver]);
  const [downloading, setDownloading] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const skeleton = useDelayedFlag(!report.data && !report.error);
  useEffect(() => () => { if (deleted) qc.removeQueries({ queryKey: reportItem(spaceId, reportId).key }); }, [deleted, qc, spaceId, reportId]);

  const list = { href: reportsHref(spaceId), label: "Reports" };
  if (report.error && isNotFound(report.error)) return <DetailNotFound title="Report not found" noun="report" list={list} />;
  if (report.error && !report.data) return (
    <div className="grid gap-section"><PageHeader title="Report" trail={[list]} />
      <Panel><Failure title="Couldn't load this report" error={report.error} source={BRAND.name} onRetry={() => void report.refetch()} /></Panel></div>
  );
  const r = report.data;
  if (!r || skeleton) return <LoadingShape sections={REPORT_SHAPE} shown={skeleton} />;
  const filtered = !!(t.state.final || t.state.status);
  return (
    <div className="grid gap-section">
      <PageHeader title={r.name} trail={[list]} description={`${r.recon} · ${FORMAT_LABEL[r.format]}`}
        actions={can ? <Button onClick={() => setDownloading(true)}><Icon icon={ExportIcon} />Download</Button>
          : <BlockedButton reason={MAKE_REASON}><Icon icon={ExportIcon} />Download</BlockedButton>}
        more={can ? [
          { label: "Rename", onSelect: () => setRenaming(true) },
          ...(r.files === 0 ? [{ label: "Delete report", destructive: true as const, confirm: {
            title: "Delete this report?", description: "No file was made for it yet, so nothing else refers to it.", impact: ["The report is deleted. Its report design stays.", "This can't be undone."],
            actionLabel: "Delete report", onConfirm: async () => {
              await act.remove(r.id);
              // leave first and stop this page's queries, so it never refetches itself into "doesn't exist"
              setDeleted(true);
              router.push(list.href);
              toast(`Deleted “${r.name}”.`);
              await act.refreshOthers(r.id);
            },
          } }] : []),
        ] : undefined} />
      {r.sendsFailed > 0 && (
        <Notice tone="warn" live>
          {r.sendsFailed === 1 ? "A file of this report couldn't be made at sign-off or sent." : `${r.sendsFailed} files of this report couldn't be made at sign-off or sent.`}
          {" "}History and Sends below say which and why. {deliver ? "Fix the cause, then use Make again or Send again on the file." : "Tell someone who may deliver reports."}
        </Notice>
      )}
      <div className="grid gap-section xl:grid-cols-2">
      <Panel title="What it makes">
        <Facts items={[
          ["Report design", <span key="d" className="inline-flex flex-wrap items-baseline gap-x-2">
            <Link className="text-primary hover:underline" href={reportsHref(spaceId, `/templates/${encodeURIComponent(r.templateId)}`)}>{r.template}</Link>
            {r.templateStatus !== "active" && <span className="text-degraded-ink">{TEMPLATE_STATUS_LABEL[r.templateStatus]}: {r.templateStatus === "retired" ? "it makes no more files" : "activate its draft before the first file"}</span>}
          </span>],
          ["Recon", r.recon],
          ["File format", FORMAT_LABEL[r.format]],
          ["Customer data", r.masking === "full" ? "Full (not masked)" : "Masked (last 4 kept)"],
          ["Dates", r.delivery.mode === "automatic" ? "Each date at its sign-off; or picked at a download" : "Picked at each download"],
          ["Delivery", REPORT_MODE_LABEL[r.delivery.mode]],
        ]} />
      </Panel>
      <DeliveryPanel spaceId={spaceId} report={r} deliver={deliver} />
      </div>
      <FilterSurface>
        {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the history; showing the files loaded before. {errorText(t.staleError)}</Notice>}
        <FilterLayout busy={t.paging.busy} values={{ final: t.state.final, status: t.state.status }} defaults={FILTER_DEFAULTS} fields={FIELDS}
          onApply={(values, options) => t.set(values, options)} filters={(draft, patch) => <>
            <FilterChecks label="Final" value={draft.final} options={withCounts([{ value: "final", label: "Final" }, { value: "not_final", label: "Not final" }], t.facets?.final)} onChange={(final) => patch({ final })} />
            <FilterChecks label="Status" value={draft.status} options={withCounts((Object.keys(STATUS_LABEL) as (keyof typeof STATUS_LABEL)[]).map((s) => ({ value: s, label: STATUS_LABEL[s] })), t.facets?.status)} onChange={(status) => patch({ status })} />
          </>}>
          {({ summary }) => <Panel toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={columns} hidden={t.hidden} onChange={t.setHidden} /></>}>{null}</Toolbar>}
            flush icon={FileIcon} title="History" count={t.count} legend={FILE_LEGEND}>
            {summary}
            <DataTable label="History" columns={columns} hidden={t.hidden} rows={t.rows} rowKey={(f) => f.id} loading={t.loading}
              sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
              error={t.loadError ? { title: "Couldn't load the history", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
              empty={filtered ? { icon: FileIcon, title: "No files match", description: "Change the filters, or clear them to see every file." }
                : { icon: FileIcon, title: "No file made yet", description: "A file appears here each time someone downloads this report for a date." }} />
          </Panel>}
        </FilterLayout>
      </FilterSurface>
      <SendsPanel spaceId={spaceId} reportId={reportId} enabled={!deleted} />
      {sending && <SendDialog spaceId={spaceId} report={r} file={sending} onClose={() => setSending(null)} />}
      {downloading && <DownloadDialog spaceId={spaceId} report={r} full={full} onClose={() => setDownloading(false)} />}
      {renaming && <RenameDialog noun="report" name={r.name} rename={(name) => act.rename(r.id, name)} onClose={() => setRenaming(false)} />}
    </div>
  );
}
