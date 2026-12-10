"use client";

import { mayDo } from "@starterkit/shared/spaces";
import { useCallback, useMemo } from "react";
import Link from "next/link";
import { BlockedButton, ColumnsMenu, DataTable, Notice, Panel, QueryInput, Toolbar } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, ArrowRightIcon, NetworkIcon } from "@starterkit/ui/ui/icons";
import { Select } from "@starterkit/ui/ui/select";
import type { ReconRowDto } from "@starterkit/shared/contracts/recon";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { PageHeader } from "@/components/shell/page-header";
import { errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { useReconCategories } from "@/lib/client/use-recon-categories";
import { useTableQuery } from "@/lib/client/use-table-query";
import { RECONS, type ReconFilters } from "@/lib/shared/queries-recon";
import { menuChoice, menuPick } from "@/lib/shared/menu-choice";
import { categoryFilterOptions, noCategoryReason } from "@/lib/shared/recon-categories";
import { RECON_LEGEND } from "@/lib/shared/recon-status";
import { type LiveIndex, reconColumns } from "./recon-columns";
import { NEW_RECON_REASON, newReconHref, useSpaceRoles, useToday } from "./use-recons";

/** The card's search (owner, 10 Dec: a list's search and filters sit at the top of its card, the filters as dropdowns). */
const SEARCH = "min-w-0 w-full md:w-72";
/** The Recon categories page (nav.ts), where a manager creates the first category. */
const RECON_CATEGORIES_HREF = "/recon-categories";
/**
 * A space's recons, server-paged (page.tsx has checked the viewer holds a role in the space and prefetched the first
 * page, its filter counts and the Recon categories). Create recon opens the create form for a config maker; anyone
 * else gets the reason, and so does a config maker while no Recon category exists (every recon needs one): a manager
 * of the catalog gets a link to the Recon categories page beside it. Every recon has its category (owner, 8 Dec: no
 * grouping and no bulk Set category): the list shows it in a column and filters by it from the Category dropdown in
 * the card's toolbar, beside the search; a recon's own category changes on its Configuration.
 */
export function ReconsPage({ spaceId }: { spaceId: string }) {
  const def = useMemo(() => RECONS(spaceId), [spaceId]);
  // the live columns read Today (the recons' current days and their sources), joined by id
  const today = useToday(spaceId).data;
  const live = useMemo((): LiveIndex | null => today ? { recons: new Map(today.recons.map((r) => [r.id, r])), sources: new Map(today.sources.map((s) => [s.id, s])) } : null, [today]);
  const t = useTableQuery<ReconRowDto, ReconFilters>(def);
  const f = t.state;
  const maker = mayDo(useSpaceRoles(spaceId), "editRecon");
  const manage = useAuth().can("recon_category.manage");
  const categories = useReconCategories().data?.items;
  const category = useMemo(() => menuChoice(f.category, categoryFilterOptions(categories ?? []), "All categories", "categories"), [f.category, categories]);
  const { set } = t;
  const setSearch = useCallback((q: string) => set({ q }), [set]);
  const columns = reconColumns(spaceId, live);
  const filtered = f.q !== "" || f.category !== "";

  const noCategory = maker ? noCategoryReason(categories?.length, manage) : null;
  const add = !maker ? <BlockedButton variant="create-solid" reason={NEW_RECON_REASON}><Icon icon={AddIcon} />Create recon</BlockedButton>
    : noCategory ? <>
      {manage && <Button variant="link" asChild><Link href={RECON_CATEGORIES_HREF}>Open recon categories<Icon icon={ArrowRightIcon} /></Link></Button>}
      <BlockedButton variant="create-solid" reason={noCategory}><Icon icon={AddIcon} />Create recon</BlockedButton>
    </>
    : <Button variant="create-solid" asChild><Link href={newReconHref(spaceId)}><Icon icon={AddIcon} />Create recon</Link></Button>;
  return (
    <div className="grid gap-section">
      <PageHeader title="Recons" actions={add}
        description="The recons of this space, each matching the records of two sources." />
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the recons; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      {t.viewNotRemembered && <Notice>This filter selection works at this URL, but is too long to remember in navigation. Save a named view to reopen it.</Notice>}
      <Panel flush icon={NetworkIcon} title="All recons" count={t.count} legend={RECON_LEGEND}
        toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={columns} hidden={t.hidden} onChange={t.setHidden} /></>}>
          <div className={SEARCH}><QueryInput label="Search recons" placeholder="Name or code" keys={[]} value={f.q} onChange={setSearch} /></div>
          {/* owner, 10 Dec: the same select as Operation result's recon picker */}
          <Select aria-label="Category" className="w-full md:w-56" value={category.value} onChange={(e) => { const next = menuPick(e.target.value); if (next !== null) t.set({ category: next }); }}>
            {category.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        </Toolbar>}>
        <DataTable label="Recons" rowHeight="identity" columns={columns} hidden={t.hidden} rows={t.rows} rowKey={(r) => r.id} loading={t.loading}
          sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
          error={t.loadError ? { title: "Couldn't load recons", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
          empty={filtered
            ? { icon: NetworkIcon, title: "No recons match", description: "Change the search or the category, or clear them to see every recon." }
            : { icon: NetworkIcon, title: "No recons yet", description: "Recons appear here once a config maker creates one from two of this space's sources." }} />
      </Panel>
    </div>
  );
}
