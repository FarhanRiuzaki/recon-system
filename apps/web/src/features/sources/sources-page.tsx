"use client";

import { mayDo } from "@starterkit/shared/spaces";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import Link from "next/link";
import { BlockedButton, ColumnsMenu, DataTable, Notice, Panel, QueryInput, StatTile, StatTiles, StatTileSkeletons, Toolbar } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, CheckIcon, DiskIcon, EditIcon, TimeIcon, WarningIcon } from "@starterkit/ui/ui/icons";
import { Select } from "@starterkit/ui/ui/select";
import { formatNumber } from "@starterkit/ui/lib/format";
import { Reveal } from "@starterkit/ui/motion";
import type { SourceStateFilter } from "@starterkit/shared/sources";
import type { Page } from "@starterkit/shared/contracts/common";
import type { ReconRowDto } from "@starterkit/shared/contracts/recon";
import type { SourceRowDto } from "@starterkit/shared/contracts/sources";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { PageHeader } from "@/components/shell/page-header";
import { api, errorText } from "@/lib/client/api";
import { useReconCategories } from "@/lib/client/use-recon-categories";
import { useTableQuery } from "@/lib/client/use-table-query";
import { menuChoice, menuPick } from "@/lib/shared/menu-choice";
import { reconOptions } from "@/lib/shared/queries-recon";
import { categoryFilterOptions, groupByCategory } from "@/lib/shared/recon-categories";
import { SOURCES, type SourceFilters } from "@/lib/shared/queries";
import { SOURCE_LEGEND } from "@/lib/shared/source-status";
import { sourceColumns } from "./source-columns";
import { NEW_SOURCE_REASON, newSourceHref, useSourceSummary, useSpaceRoles } from "./use-sources";

/** The summary tiles (Figma 02 Sources v1.0.6), in order; each filters the list to its state. */
const TILES: { state: SourceStateFilter; label: string; caption: string; icon: typeof CheckIcon }[] = [
  { state: "healthy", label: "Healthy", caption: "Ingesting on time", icon: CheckIcon },
  { state: "attention", label: "Needs attention", caption: "Degraded or down", icon: WarningIcon },
  { state: "paused", label: "Paused", caption: "Waiting for a new approved version", icon: TimeIcon },
  { state: "draft", label: "Drafts", caption: "Not ingesting yet", icon: EditIcon },
];
/** The card's search (owner, 10 Dec: a list's search and filters sit at the top of its card, the filters as dropdowns). */
const SEARCH = "min-w-0 w-full md:w-72";
const PICKER = "w-full md:w-56";

/**
 * A space's sources (Figma 17:5543 / 31:8132): its own and those shared to it, each with the health the API judged for
 * the business date in progress (page.tsx has checked the viewer holds a role in the space and prefetched the first
 * page). Create source opens the wizard for a source admin; anyone else gets the reason. The card's toolbar holds the
 * search and two dropdowns: the Recon category of the recons that read a source, and one recon by name (its published
 * version's sources).
 */
export function SourcesPage({ spaceId }: { spaceId: string }) {
  const def = useMemo(() => SOURCES(spaceId), [spaceId]);
  const columns = useMemo(() => sourceColumns(spaceId), [spaceId]);
  const t = useTableQuery<SourceRowDto, SourceFilters>(def);
  const summary = useSourceSummary(spaceId).data;
  const admin = mayDo(useSpaceRoles(spaceId), "connectSource");
  const categories = useReconCategories().data?.items;
  const category = useMemo(() => menuChoice(t.state.category, categoryFilterOptions(categories ?? []), "All categories", "categories"), [t.state.category, categories]);
  // the space's recons by name (a space keeps far fewer than 100); only a published recon reads sources
  const ro = reconOptions(spaceId);
  const recons = useQuery({ queryKey: ro.key, queryFn: () => api<Page<ReconRowDto>>(ro.url) }).data?.items;
  // only a published recon reads sources; grouped by Recon category in the catalog's order, as Operation result's picker
  const published = useMemo(() => (recons ?? []).filter((r) => r.publishedVersion !== null), [recons]);
  const reconGroups = useMemo(() => groupByCategory(published, categories ?? []), [published, categories]);
  // a recon the URL names that the list doesn't hold (deleted, or not loaded yet) still reads as picked
  const unknownRecon = !!t.state.recon && !published.some((r) => r.id === t.state.recon);
  const { set } = t;
  const setSearch = useCallback((q: string) => set({ q }), [set]);
  const add = admin
    ? <Button variant="create-solid" asChild><Link href={newSourceHref(spaceId)}><Icon icon={AddIcon} />Create source</Link></Button>
    : <BlockedButton variant="create-solid" reason={NEW_SOURCE_REASON}><Icon icon={AddIcon} />Create source</BlockedButton>;
  return (
    <div className="grid gap-section">
      <PageHeader title="Sources" actions={add}
        description="The sources the recons of this space read." />
      <Reveal loading={!summary} skeleton={<StatTiles><StatTileSkeletons count={4} /></StatTiles>}>
        {summary && (
          <StatTiles>
            {TILES.map((tile) => (
              <StatTile key={tile.state} icon={tile.icon} label={tile.label} value={formatNumber(summary[tile.state])} caption={tile.caption}
                selected={t.state.state === tile.state} onSelect={() => t.set({ state: t.state.state === tile.state ? "" : tile.state })} />
            ))}
          </StatTiles>
        )}
      </Reveal>
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the sources; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      {t.viewNotRemembered && <Notice>This filter selection works at this URL, but is too long to remember in navigation. Save a named view to reopen it.</Notice>}
      <Panel flush icon={DiskIcon} title="All sources" count={t.count} legend={SOURCE_LEGEND}
        toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={columns} hidden={t.hidden} onChange={t.setHidden} /></>}>
          <div className={SEARCH}><QueryInput label="Search sources" placeholder="Name or code" keys={[]} value={t.state.q} onChange={setSearch} /></div>
          {/* owner, 10 Dec: the same select as Operation result's recon picker */}
          <Select aria-label="Recon category" className={PICKER} value={category.value} onChange={(e) => { const next = menuPick(e.target.value); if (next !== null) t.set({ category: next }); }}>
            {category.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
          <Select aria-label="Recon" className={PICKER} value={t.state.recon} onChange={(e) => t.set({ recon: e.target.value })}>
            <option value="">All recons</option>
            {unknownRecon && <option value={t.state.recon}>{recons ? "A recon" : "Loading recons…"}</option>}
            {reconGroups.map((g) => g.label === null
              ? g.items.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)
              : <optgroup key={g.label} label={g.label}>{g.items.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</optgroup>)}
          </Select>
        </Toolbar>}>
        <DataTable label="Sources" rowHeight="identity" columns={columns} hidden={t.hidden} rows={t.rows} rowKey={(s) => s.id} loading={t.loading}
          sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
          error={t.loadError ? { title: "Couldn't load sources", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
          empty={t.state.q || t.state.state || t.state.category || t.state.recon
            ? { icon: DiskIcon, title: "No sources match", description: "Change the search, the state, the recon category or the recon, or clear them to see every source." }
            : { icon: DiskIcon, title: "No sources yet", description: "Sources appear here once a source admin adds one, or another space shares one with this space." }} />
      </Panel>
    </div>
  );
}
