"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ActionMenu, BlockedButton, type Column, ColumnsMenu, DataTable, FilterLayout, FilterSearch, FilterSurface, Notice, Panel, RelativeTime, StatusChip, Toolbar, Truncate } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, UploadIcon } from "@starterkit/ui/ui/icons";
import { describeCrons } from "@starterkit/shared/cron";
import type { ImportFeedRowDto } from "@starterkit/shared/contracts/imports";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { PageHeader } from "@/components/shell/page-header";
import { errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { useTableQuery } from "@/lib/client/use-table-query";
import { IMPORT_FEEDS, type ImportFeedFilters, type ImportLog } from "@/lib/shared/queries-imports";
import { feedHref, NEW_FEED_REASON, SCHEDULER_SWITCH_LEGEND, schedulerSwitch, schedulerSwitchChip, SETUP_NOTE, setupLabel } from "./import-model";
import { IssuesNotice } from "./issues-notice";
import { monitorFeedHref } from "./monitoring-model";

const LINK = "font-medium text-fg hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const FILTER_DEFAULTS: ImportFeedFilters = { q: "" };
const FILTER_FIELDS = [{ key: "q", label: "Search" }] as const;
const NOT_SET = <span className="text-fg-3">Not set</span>;
/** A feed's log on its page under Monitoring, scrolled to the logs (runs are the page's default log). */
const logHref = (id: string, log: ImportLog) => `${monitorFeedHref(id)}${log === "runs" ? "" : `?${new URLSearchParams({ log })}`}#logs`;

/** A feed's run times in words, its crons together as one sentence; crons that don't read (an older spec) show as they are. */
function Schedule({ crons }: { crons: readonly string[] }) {
  if (!crons.length) return NOT_SET;
  const d = describeCrons(crons);
  return d.ok ? <span>{d.text}</span> : <span className="font-mono text-body-sm text-fg-3">{crons.join("; ")}</span>;
}

const COLUMNS: Column<ImportFeedRowDto>[] = [
  { key: "name", header: "Feed", sortable: true, mobile: "title", className: "min-w-48", cell: (f) => (
    <span className="grid min-w-0 max-w-96">
      <Truncate title={f.name}><Link href={feedHref(f.id)} className={LINK}>{f.name}</Link></Truncate>
      <span className="truncate font-mono text-caption text-fg-3">{f.historySource}</span>
    </span>
  ) },
  { key: "kind", header: "Reads", mobile: "meta", cell: (f) => (f.kind === "file" ? "A file (FTP or SFTP)" : "The DWH") },
  { key: "table", header: "Target table", mobile: "meta", cell: (f) => (f.table ? <span className="font-mono text-body-sm">{f.table}</span> : NOT_SET) },
  { key: "scheduler", header: "Scheduler", hideable: false, mobile: "meta", cell: (f) => <StatusChip {...schedulerSwitchChip(schedulerSwitch(f.schedulerOn))} /> },
  { key: "crons", header: "Schedule", mobile: "meta", className: "min-w-56 whitespace-normal", cell: (f) => <Schedule crons={f.crons} /> },
  { key: "setup", header: "Setup", mobile: "meta", help: SETUP_NOTE, cell: (f) => (f.complete ? setupLabel(true) : <span className="text-fg-3">{setupLabel(false)}</span>) },
  { key: "updatedAt", header: "Updated", sortable: true, mobile: "hidden", cell: (f) => <RelativeTime at={Date.parse(f.updatedAt)} /> },
];

export function FeedsPage() {
  const { can } = useAuth();
  const router = useRouter();
  const t = useTableQuery<ImportFeedRowDto, ImportFeedFilters>(IMPORT_FEEDS);
  const filtered = t.state.q !== "";
  const create = can("import.manage")
    ? <Button variant="create-solid" asChild><Link href="/imports/feeds/new"><Icon icon={AddIcon} />Create feed</Link></Button>
    : <BlockedButton variant="create-solid" reason={NEW_FEED_REASON}><Icon icon={AddIcon} />Create feed</BlockedButton>;
  return (
    <div className="grid gap-section">
      <PageHeader title="Feeds" description="Every import feed: the staging table it loads, its history source and whether it runs on its own." actions={create} />
      <IssuesNotice />
      <FilterSurface>
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the feeds; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      <FilterLayout<ImportFeedFilters> busy={t.paging.busy} values={{ q: t.state.q }} defaults={FILTER_DEFAULTS} fields={FILTER_FIELDS}
        onApply={(values, options) => t.set(values, options)} filters={(draft, patch) => <FilterSearch label="Search feeds" value={draft.q} onChange={(q) => patch({ q })} placeholder="Feed name" />}>
      {({ summary }) => <Panel toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={COLUMNS} hidden={t.hidden} onChange={t.setHidden} /></>}>{null}</Toolbar>}
        flush icon={UploadIcon} title="All feeds" count={t.count} legend={SCHEDULER_SWITCH_LEGEND}>
        {summary}
        <DataTable label="Feeds" hidden={t.hidden} rowHeight="identity" columns={COLUMNS} rows={t.rows} rowKey={(f) => f.id} loading={t.loading}
          sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
          error={t.loadError ? { title: "Couldn't load feeds", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
          empty={filtered
            ? { icon: UploadIcon, title: "No feeds match", description: "Change the search, or clear it to see every feed." }
            : { icon: UploadIcon, title: "No feeds yet", description: "Feeds appear here once one is created." }}
          rowActions={(f) => <ActionMenu label={`Actions for ${f.name}`} actions={[
            { id: "runs", label: "Show runs in Monitoring", onSelect: () => router.push(logHref(f.id, "runs")) },
            { id: "history", label: "Show history in Monitoring", onSelect: () => router.push(logHref(f.id, "history")) },
          ]} />} />
      </Panel>}
      </FilterLayout>
      </FilterSurface>
    </div>
  );
}
