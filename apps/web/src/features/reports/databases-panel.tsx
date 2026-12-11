"use client";

// Reports · Connections, the databases (DEC-072 stage 4): where the space's report designs look values up. Everyone on
// the page reads the list; who may connect the space to a database adds, changes and deletes one, and sees its server
// (as does who may see a lookup's server). A database a design reads can't be deleted.
import type { ReportDatabaseDto } from "@starterkit/shared/contracts/reports";
import dynamic from "next/dynamic";
import { useMemo, useState } from "react";
import { ActionMenu, BlockedButton, type Column, ColumnsMenu, DataTable, Notice, Panel, RelativeTime, Toolbar } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, DiskIcon as DatabaseIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import { errorText } from "@/lib/client/api";
import { useTableQuery } from "@/lib/client/use-table-query";
import type { NoFilters } from "@/lib/shared/queries";
import { REPORT_DATABASES } from "@/lib/shared/queries-reports";
import { DB_ENGINE_LABEL } from "./database-model";
import { DATABASE_REASON } from "./report-text";
import { useDatabaseActions } from "./use-reports";

const DatabaseDialog = dynamic(() => import("./database-dialog").then((m) => m.DatabaseDialog), { ssr: false });
const ConfirmActionDialog = dynamic(() => import("@starterkit/ui/ds").then((m) => m.ConfirmActionDialog), { ssr: false });

const columns: Column<ReportDatabaseDto>[] = [
  { key: "name", header: "Name", sortable: true, mobile: "title", className: "min-w-48", cell: (d) => <span className="font-medium text-fg">{d.name}</span> },
  { key: "server", header: "Server", mobile: "meta", cell: (d) => (
    <span className="grid">
      <span>{DB_ENGINE_LABEL[d.engine]}{d.server && <> <span className="font-mono text-mono">{d.server.host}:{d.server.port}/{d.server.database}</span></>}</span>
      {!d.options.tls && <span className="text-caption text-degraded-ink">Not encrypted (TLS off)</span>}
    </span>) },
  { key: "user", header: "User", mobile: "meta", cell: (d) => (d.server ? <span className="font-mono text-mono">{d.server.user}</span> : <span className="text-fg-3">Hidden</span>) },
  { key: "designs", header: "Report designs", align: "right", mobile: "meta", cell: (d) => (d.designs ? <span className="tabular-nums">{d.designs}</span> : <span className="text-fg-3">None</span>) },
  { key: "updatedAt", header: "Changed", sortable: true, mobile: "hidden", className: "md:max-xl:hidden", cell: (d) => <RelativeTime at={Date.parse(d.updatedAt)} /> },
];

export function DatabasesPanel({ spaceId, manage }: { spaceId: string; manage: boolean }) {
  const t = useTableQuery<ReportDatabaseDto, NoFilters>(useMemo(() => REPORT_DATABASES(spaceId), [spaceId]));
  const act = useDatabaseActions(spaceId);
  const [editing, setEditing] = useState<ReportDatabaseDto | "new" | null>(null);
  const [deleting, setDeleting] = useState<ReportDatabaseDto | null>(null);
  return (
    <div className="grid gap-3">
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the databases; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      <Panel flush icon={DatabaseIcon} title="Databases" description="Where report designs look values up. Only SELECT is sent to them." count={t.count}
        actions={manage ? <Button variant="create" size="sm" onClick={() => setEditing("new")}><Icon icon={AddIcon} />Add database</Button>
          : <BlockedButton variant="create" size="sm" reason={DATABASE_REASON}><Icon icon={AddIcon} />Add database</BlockedButton>}
        toolbar={<Toolbar end={<ColumnsMenu columns={columns} hidden={t.hidden} onChange={t.setHidden} />}>{null}</Toolbar>}>
        <DataTable label="Databases" columns={columns} hidden={t.hidden} rows={t.rows} rowKey={(d) => d.id} loading={t.loading}
          sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
          error={t.loadError ? { title: "Couldn't load the databases", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
          empty={{ icon: DatabaseIcon, title: "No databases yet", description: "A database appears here once someone who may connect this space to a database adds one. A report design's lookup then reads it." }}
          rowActions={manage ? (d) => (
            <ActionMenu label={`Actions for ${d.name}`} actions={[
              { id: "edit", label: "Edit database", onSelect: () => setEditing(d) },
              { id: "delete", label: "Delete database", destructive: true, onSelect: () => setDeleting(d) },
            ]} />
          ) : undefined} />
      </Panel>
      {editing && <DatabaseDialog key={editing === "new" ? "new" : editing.id} spaceId={spaceId} saved={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <ConfirmActionDialog open onOpenChange={(o) => { if (!o) setDeleting(null); }} auditFields={false} reasons={[]} destructive title={`Delete ${deleting.name}`}
          description={deleting.designs ? `${deleting.designs === 1 ? "A report design looks" : `${deleting.designs} report designs look`} values up in this database: remove the lookup from ${deleting.designs === 1 ? "it" : "them"} first.` : "No report design looks values up in it."}
          impact={["The database's connection and its stored password are deleted.", "This can't be undone."]} actionLabel="Delete database"
          onConfirm={async () => { await act.remove(deleting.id); toast(`Deleted “${deleting.name}”.`); setDeleting(null); }} />
      )}
    </div>
  );
}
