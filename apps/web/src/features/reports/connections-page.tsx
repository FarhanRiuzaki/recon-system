"use client";

import type { ReportDestinationDto } from "@starterkit/shared/contracts/reports";
import { FILE_ENGINE_LABEL } from "@starterkit/shared/import-files";
import { mayDo } from "@starterkit/shared/spaces";
import dynamic from "next/dynamic";
import { useCallback, useMemo, useState } from "react";
import { ActionMenu, type Column, ColumnsMenu, DataTable, Notice, Panel, QueryInput, RelativeTime, Toolbar } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, DiskIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { PageHeader } from "@/components/shell/page-header";
import { errorText } from "@/lib/client/api";
import { useTableQuery } from "@/lib/client/use-table-query";
import { REPORT_DESTINATIONS, type ReportDestinationFilters } from "@/lib/shared/queries-reports";
import { DatabasesPanel } from "./databases-panel";
import { ReportsTabs } from "./reports-tabs";
import { useReportActions, useSpaceCan } from "./use-reports";

const ConnectionDialog = dynamic(() => import("./connection-dialog").then((m) => m.ConnectionDialog), { ssr: false });
const ConfirmActionDialog = dynamic(() => import("@starterkit/ui/ds").then((m) => m.ConfirmActionDialog), { ssr: false });
const SEARCH = "min-w-0 w-full md:w-72";

const columns: Column<ReportDestinationDto>[] = [
  { key: "name", header: "Name", sortable: true, mobile: "title", className: "min-w-48", cell: (d) => <span className="font-medium text-fg">{d.name}</span> },
  { key: "server", header: "Server", mobile: "meta", cell: (d) => (
    <span className="grid">
      <span>{FILE_ENGINE_LABEL[d.engine]} <span className="font-mono text-mono">{d.host}:{d.port}</span></span>
      {d.engine === "ftp" && !d.tls && <span className="text-caption text-degraded-ink">Plain FTP: not encrypted</span>}
    </span>) },
  { key: "user", header: "User", mobile: "meta", cell: (d) => <span className="font-mono text-mono">{d.user}</span> },
  { key: "reports", header: "Reports", align: "right", mobile: "meta", cell: (d) => (d.reports ? <span className="tabular-nums">{d.reports}</span> : <span className="text-fg-3">None</span>) },
  { key: "updatedAt", header: "Changed", sortable: true, mobile: "hidden", className: "md:max-xl:hidden", cell: (d) => <RelativeTime at={Date.parse(d.updatedAt)} /> },
];

/**
 * Reports · Connections: what the space's reports reach outside the app. The FTP / SFTP servers they are sent to
 * (DEC-072 stage 3), for who may deliver reports; the databases their designs look values up in (stage 4), managed by
 * who may connect the space to a database. The page opens for either (page.tsx).
 */
export function ConnectionsPage({ spaceId }: { spaceId: string }) {
  const held = useSpaceCan(spaceId);
  return (
    <div className="grid gap-section">
      <PageHeader title="Reports" description="What this space's reports reach outside the app: the servers they are sent to, and the databases their designs look values up in." />
      <ReportsTabs spaceId={spaceId} current="connections" connections />
      {mayDo(held, "deliverReports") && <Servers spaceId={spaceId} />}
      <DatabasesPanel spaceId={spaceId} manage={mayDo(held, "connectSource")} />
    </div>
  );
}

/** The FTP / SFTP servers reports are sent to. A connection a report sends to can't be deleted. */
function Servers({ spaceId }: { spaceId: string }) {
  const t = useTableQuery<ReportDestinationDto, ReportDestinationFilters>(useMemo(() => REPORT_DESTINATIONS(spaceId), [spaceId]));
  const act = useReportActions(spaceId);
  const [editing, setEditing] = useState<ReportDestinationDto | "new" | null>(null);
  const [deleting, setDeleting] = useState<ReportDestinationDto | null>(null);
  const { set } = t;
  const setSearch = useCallback((q: string) => set({ q }), [set]);
  return (
    <div className="grid gap-3">
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the connections; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      <Panel flush icon={DiskIcon} title="All connections" description="The FTP and SFTP servers reports are sent to. A report set to Automatic sends each date's file when the date is signed off." count={t.count}
        actions={<Button variant="create" size="sm" onClick={() => setEditing("new")}><Icon icon={AddIcon} />Add connection</Button>}
        toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={columns} hidden={t.hidden} onChange={t.setHidden} /></>}>
          <div className={SEARCH}><QueryInput label="Search connections" placeholder="Name" keys={[]} value={t.state.q} onChange={setSearch} /></div>
        </Toolbar>}>
        <DataTable label="Connections" columns={columns} hidden={t.hidden} rows={t.rows} rowKey={(d) => d.id} loading={t.loading}
          sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
          error={t.loadError ? { title: "Couldn't load connections", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
          empty={t.state.q ? { icon: DiskIcon, title: "No connections match", description: "Change the search, or clear it to see every connection." }
            : { icon: DiskIcon, title: "No connections yet", description: "Connections appear here once you add the server a report is sent to." }}
          rowActions={(d) => (
            <ActionMenu label={`Actions for ${d.name}`} actions={[
              { id: "edit", label: "Edit connection", onSelect: () => setEditing(d) },
              { id: "delete", label: "Delete connection", destructive: true, onSelect: () => setDeleting(d) },
            ]} />
          )} />
      </Panel>
      {editing && <ConnectionDialog key={editing === "new" ? "new" : editing.id} spaceId={spaceId} saved={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <ConfirmActionDialog open onOpenChange={(o) => { if (!o) setDeleting(null); }} auditFields={false} reasons={[]} destructive title={`Delete ${deleting.name}`}
          description={deleting.reports ? `${deleting.reports === 1 ? "A report sends" : `${deleting.reports} reports send`} to this connection: give ${deleting.reports === 1 ? "it" : "them"} another connection, or set ${deleting.reports === 1 ? "it" : "them"} to Manual, first.` : "No report sends to it."}
          impact={["The connection and its stored password or key are deleted.", "Sends already made keep its name in their history.", "This can't be undone."]} actionLabel="Delete connection"
          onConfirm={async () => { await act.removeDestination(deleting.id); toast(`Deleted “${deleting.name}”.`); setDeleting(null); }} />
      )}
    </div>
  );
}
