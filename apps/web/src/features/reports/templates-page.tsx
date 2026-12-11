"use client";

import { mayDo } from "@starterkit/shared/spaces";
import type { ReportTemplateDto } from "@starterkit/shared/contracts/reports";
import Link from "next/link";
import { useMemo } from "react";
import { BlockedButton, ColumnsMenu, DataTable, FilterLayout, FilterSearch, FilterSurface, Panel, Toolbar } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, FileIcon } from "@starterkit/ui/ui/icons";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { PageHeader } from "@/components/shell/page-header";
import { errorText } from "@/lib/client/api";
import { useTableQuery } from "@/lib/client/use-table-query";
import { REPORT_TEMPLATES, type ReportTemplateFilters } from "@/lib/shared/queries-reports";
import { templateColumns } from "./report-columns";
import { NEW_TEMPLATE_REASON } from "./report-text";
import { ReportsTabs } from "./reports-tabs";
import { reportsHref, useSpaceCan, seesConnections } from "./use-reports";

const DEFAULTS: ReportTemplateFilters = { q: "", recon: "" };
const FIELDS = [{ key: "q", label: "Search" }] as const;

/** Reports · Report designs: the space's report designs, one per kind of file a recon gives. */
export function TemplatesPage({ spaceId }: { spaceId: string }) {
  const t = useTableQuery<ReportTemplateDto, ReportTemplateFilters>(useMemo(() => REPORT_TEMPLATES(spaceId), [spaceId]));
  const columns = useMemo(() => templateColumns(spaceId), [spaceId]);
  const held = useSpaceCan(spaceId);
  const can = mayDo(held, "editReports");
  return (
    <div className="grid gap-section">
      <PageHeader title="Reports" description="Report designs: what each report holds and its format."
        actions={can ? <Button variant="create-solid" asChild><Link href={reportsHref(spaceId, "/templates/new")}><Icon icon={AddIcon} />New report design</Link></Button>
          : <BlockedButton variant="create-solid" reason={NEW_TEMPLATE_REASON}><Icon icon={AddIcon} />New report design</BlockedButton>} />
      <ReportsTabs spaceId={spaceId} current="templates" connections={seesConnections(held)} />
      <FilterSurface>
        <FilterLayout busy={t.paging.busy} values={{ q: t.state.q, recon: t.state.recon }} defaults={DEFAULTS} fields={FIELDS} onApply={(values, options) => t.set(values, options)}
          filters={(draft, patch) => <FilterSearch label="Search report designs" value={draft.q} onChange={(q) => patch({ q })} placeholder="Name" />}>
          {({ summary }) => <Panel toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={columns} hidden={t.hidden} onChange={t.setHidden} /></>}>{null}</Toolbar>}
            flush icon={FileIcon} title="All report designs" count={t.count}>
            {summary}
            <DataTable label="Report designs" columns={columns} hidden={t.hidden} rows={t.rows} rowKey={(r) => r.id} loading={t.loading}
              sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
              error={t.loadError ? { title: "Couldn't load report designs", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
              empty={t.state.q ? { icon: FileIcon, title: "No report designs match", description: "Change the search, or clear it to see every report design." }
                : { icon: FileIcon, title: "No report designs yet", description: "Report designs appear here once a config maker creates one from a recon." }} />
          </Panel>}
        </FilterLayout>
      </FilterSurface>
    </div>
  );
}
