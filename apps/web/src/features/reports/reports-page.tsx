"use client";

import { mayDo } from "@starterkit/shared/spaces";
import type { ReportDto } from "@starterkit/shared/contracts/reports";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { BlockedButton, ColumnsMenu, DataTable, Notice, Panel, QueryInput, Toolbar } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, FileIcon } from "@starterkit/ui/ui/icons";
import { Select } from "@starterkit/ui/ui/select";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { PageHeader } from "@/components/shell/page-header";
import { errorText } from "@/lib/client/api";
import { useTableQuery } from "@/lib/client/use-table-query";
import { REPORTS, type ReportFilters } from "@/lib/shared/queries-reports";
import { reportColumns } from "./report-columns";
import { ADD_REPORT_REASON, deliveryAlert } from "./report-text";
import { ReportsTabs } from "./reports-tabs";
import { reportsHref, seesConnections, useDeliverySummary, useReconOptions, useSpaceCan, useTemplateOptions } from "./use-reports";

const AddReportDialog = dynamic(() => import("./add-report-dialog").then((m) => m.AddReportDialog), { ssr: false });
const DownloadDialog = dynamic(() => import("./download-dialog").then((m) => m.DownloadDialog), { ssr: false });
/** The card's search and its two dropdowns (DEC-070: a short list's search and filters sit at the top of its card). */
const SEARCH = "min-w-0 w-full md:w-72";
const PICKER = "w-full md:w-56";

/**
 * Reports · Reports (DEC-072): the reports people added, each a report design put to use under a name. Download asks
 * the dates and makes the file; a report's own page keeps every file made for it.
 */
export function ReportsPage({ spaceId }: { spaceId: string }) {
  const router = useRouter();
  const t = useTableQuery<ReportDto, ReportFilters>(useMemo(() => REPORTS(spaceId), [spaceId]));
  const held = useSpaceCan(spaceId);
  const can = mayDo(held, "generateReports"), full = mayDo(held, "downloadFullReports");
  const summary = useDeliverySummary(spaceId);
  const alert = summary ? deliveryAlert(summary.failed, summary.reports) : null;
  const [adding, setAdding] = useState(false);
  const [downloading, setDownloading] = useState<ReportDto | null>(null);
  const columns = useMemo(() => reportColumns(spaceId, setDownloading, { full, generate: can }), [spaceId, full, can]);
  const recons = useReconOptions(spaceId), designs = useTemplateOptions(spaceId);
  // a recon or design the URL names that the options don't hold (deleted, or not loaded yet) still reads as picked
  const unknownRecon = !!t.state.recon && !recons?.some((r) => r.id === t.state.recon);
  const unknownDesign = !!t.state.template && !designs?.some((d) => d.id === t.state.template);
  const { set } = t;
  const setSearch = useCallback((q: string) => set({ q }), [set]);
  const filtered = !!(t.state.q || t.state.recon || t.state.template || t.state.delivery);
  return (
    <div className="grid gap-section">
      <PageHeader title="Reports" description="Each report makes its file from a report design. Pick the dates when you download it; every download is logged."
        actions={can ? <Button variant="create-solid" onClick={() => setAdding(true)}><Icon icon={AddIcon} />Add report</Button>
          : <BlockedButton variant="create-solid" reason={ADD_REPORT_REASON}><Icon icon={AddIcon} />Add report</BlockedButton>} />
      <ReportsTabs spaceId={spaceId} current="files" connections={seesConnections(held)} />
      {alert && (
        <Notice tone="warn" live>
          {alert}{" "}
          {t.state.delivery === "failed"
            ? <button type="button" className="cursor-pointer text-primary hover:underline" onClick={() => t.set({ delivery: "" })}>Show every report</button>
            : <button type="button" className="cursor-pointer text-primary hover:underline" onClick={() => t.set({ delivery: "failed" })}>Show those reports</button>}
        </Notice>
      )}
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the reports; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      <Panel flush icon={FileIcon} title={t.state.delivery === "failed" ? "Reports with a file not sent" : "All reports"} count={t.count}
        toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={columns} hidden={t.hidden} onChange={t.setHidden} /></>}>
          <div className={SEARCH}><QueryInput label="Search reports" placeholder="Name" keys={[]} value={t.state.q} onChange={setSearch} /></div>
          <Select aria-label="Recon" className={PICKER} value={t.state.recon} onChange={(e) => t.set({ recon: e.target.value })}>
            <option value="">All recons</option>
            {unknownRecon && <option value={t.state.recon}>{recons ? "A recon" : "Loading recons…"}</option>}
            {(recons ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
          <Select aria-label="Report design" className={PICKER} value={t.state.template} onChange={(e) => t.set({ template: e.target.value })}>
            <option value="">All report designs</option>
            {unknownDesign && <option value={t.state.template}>{designs ? "A report design" : "Loading report designs…"}</option>}
            {(designs ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </Toolbar>}>
        <DataTable label="Reports" columns={columns} hidden={t.hidden} rows={t.rows} rowKey={(r) => r.id} loading={t.loading}
          sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
          error={t.loadError ? { title: "Couldn't load reports", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
          empty={filtered ? { icon: FileIcon, title: "No reports match", description: "Change the search or the filters, or clear them to see every report." }
            : { icon: FileIcon, title: "No reports yet", description: "Reports appear here once someone adds one from an active report design." }} />
      </Panel>
      {adding && <AddReportDialog spaceId={spaceId} template={t.state.template || undefined} onClose={() => setAdding(false)}
        onAdded={(r) => { setAdding(false); router.push(reportsHref(spaceId, `/${encodeURIComponent(r.id)}`)); }} />}
      {downloading && <DownloadDialog spaceId={spaceId} report={downloading} full={full} onClose={() => setDownloading(null)} />}
    </div>
  );
}
