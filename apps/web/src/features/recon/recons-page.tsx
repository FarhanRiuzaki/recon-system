"use client";

import { selectionValues } from "@starterkit/shared/filter-selection";
import { mayDo } from "@starterkit/shared/spaces";
import { useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { useMemo, useState } from "react";
import Link from "next/link";
import { BlockedButton, type ColumnChoice, ColumnsMenu, DataTable, FilterChecks, FilterLayout, FilterSearch, FilterSurface, Notice, Panel, Toolbar } from "@starterkit/ui/ds";
import { cn } from "@starterkit/ui/lib/cn";
import { formatNumber } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, ArrowRightIcon, CheckIcon, SurfacesIcon, NetworkIcon } from "@starterkit/ui/ui/icons";
import type { ReconRowDto } from "@starterkit/shared/contracts/recon";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { PageHeader } from "@/components/shell/page-header";
import { errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { useReconCategories } from "@/lib/client/use-recon-categories";
import { useTableQuery } from "@/lib/client/use-table-query";
import { BULK_ALL_MAX } from "@/lib/shared/bulk";
import { RECON_KEY } from "@/lib/shared/queries";
import { RECONS, type ReconFilters } from "@/lib/shared/queries-recon";
import { categoryFilterOptions, categoryValueLabel, noCategoryReason } from "@/lib/shared/recon-categories";
import { RECON_LEGEND } from "@/lib/shared/recon-status";
import { withCounts } from "@/lib/shared/table-state";
import { byCategoryColumns, keepCategoryChoice, type LiveIndex, reconColumns } from "./recon-columns";
import type { SetCategoryScope } from "./set-category-dialog";
import { NEW_RECON_REASON, newReconHref, useSpaceRoles, useToday } from "./use-recons";

// Set category's dialog opens on click only: its own chunk, out of the route's first load (AGENTS.md §9)
const SetCategoryDialog = dynamic(() => import("./set-category-dialog").then((m) => m.SetCategoryDialog), { ssr: false });

const FILTER_DEFAULTS: ReconFilters = { q: "", category: "" };
const filterFields = (categoryName: (value: string) => string) => [
  { key: "q", label: "Search" },
  { key: "category", label: "Category", multiple: true, format: categoryName },
] as const;
/** The Recon categories page (nav.ts), where a manager creates the first category. */
const RECON_CATEGORIES_HREF = "/recon-categories";
/** The list in the catalog's order of categories, Uncategorized last (the API's `category` sort): the view by category. */
export const BY_CATEGORY = "category";

/** The bulk action's scope from the list's state: the ticked rows, or every match ("Select all N recons"). */
export function setCategoryScope(state: ReconFilters, ids: readonly string[], everyMatch: boolean, total: number): SetCategoryScope {
  return everyMatch
    ? { ids: [], count: total, filter: { ...(state.q ? { q: state.q } : {}), ...(state.category ? { category: selectionValues(state.category) } : {}) } }
    : { ids: [...ids], count: ids.length };
}

/**
 * A space's recons, server-paged (page.tsx has checked the viewer holds a role in the space and prefetched the first
 * page, its filter counts and the Recon categories). Create recon opens the create form for a config maker; anyone
 * else gets the reason, and so does a config maker while no Recon category exists (every recon needs one): a manager
 * of the catalog gets a link to the Recon categories page beside it. A config maker ticks recons (or every match) for Set category (DEC-067). "By category" puts
 * the list in the catalog's order of categories: the view grouped by category (DataTable has no row groups; the
 * sort is in the URL, so a saved view keeps it).
 */
export function ReconsPage({ spaceId }: { spaceId: string }) {
  const def = useMemo(() => RECONS(spaceId), [spaceId]);
  const qc = useQueryClient();
  // the live columns read Today (the recons' current days and their sources), joined by id
  const today = useToday(spaceId).data;
  const live = useMemo((): LiveIndex | null => today ? { recons: new Map(today.recons.map((r) => [r.id, r])), sources: new Map(today.sources.map((s) => [s.id, s])) } : null, [today]);
  const t = useTableQuery<ReconRowDto, ReconFilters>(def);
  const f = t.state;
  const maker = mayDo(useSpaceRoles(spaceId), "editRecon");
  const manage = useAuth().can("recon_category.manage");
  const categories = useReconCategories().data?.items;
  const categoryOptions = useMemo(() => categoryFilterOptions(categories ?? []), [categories]);
  const fields = useMemo(() => filterFields((v) => categoryValueLabel(categories, v)), [categories]);
  // selection belongs to the rows on screen: another page, size, sort or filter starts empty
  const shown = `${f.page}|${f.pageSize}|${f.sort}|${t.filterQuery}`;
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [everyMatch, setEveryMatch] = useState(false);
  const [selectedOn, setSelectedOn] = useState(shown);
  if (selectedOn !== shown) { setSelectedOn(shown); setSelected(new Set()); setEveryMatch(false); }
  const [pending, setPending] = useState<SetCategoryScope | null>(null);
  const rows = t.rows;
  const total = t.total ?? 0;
  const toggle = (id: string) => { setEveryMatch(false); setSelected((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; }); };
  const allOn = selected.size > 0 && rows.every((r) => selected.has(r.id));
  const toggleAll = () => { setEveryMatch(false); setSelected(allOn ? new Set() : new Set(rows.map((r) => r.id))); };
  const columns = reconColumns(spaceId, live, maker ? { has: (id) => selected.has(id), toggle, all: { checked: allOn, count: rows.length, toggle: toggleAll } } : undefined);
  const filtered = f.q !== "" || f.category !== "";
  const byCategory = f.sort === BY_CATEGORY;
  // Category is hidden until chosen (the default columns stay as they were); By category shows it
  const shownColumns = byCategoryColumns(columns, byCategory);
  const chooseColumns = (next: ColumnChoice | null) => t.setHidden(byCategory ? keepCategoryChoice(next, t.hidden) : next);
  const clear = () => { setSelected(new Set()); setEveryMatch(false); };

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
      <FilterSurface>
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the recons; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      {t.viewNotRemembered && <Notice>This filter selection works at this URL, but is too long to remember in navigation. Save a named view to reopen it.</Notice>}
      <FilterLayout busy={t.paging.busy} values={{ q: f.q, category: f.category }} defaults={FILTER_DEFAULTS} fields={fields}
        onApply={(values, options) => t.set(values, options)} filters={(draft, patch) => <>
          <FilterSearch label="Search recons" value={draft.q} onChange={q => patch({ q })} placeholder="Name or code" />
          <FilterChecks label="Category" value={draft.category} options={withCounts(categoryOptions, t.facets?.category)} onChange={(category) => patch({ category })} />
        </>}>
      {({ summary }) => <Panel toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={shownColumns} hidden={t.hidden} onChange={chooseColumns} /></>}>
          <Button size="sm" variant="secondary" aria-pressed={byCategory} className={cn(byCategory && "bg-tray")}
            onClick={() => t.set({ sort: byCategory ? def.spec.defaultSort : BY_CATEGORY })}>{byCategory ? <Icon icon={CheckIcon} /> : <Icon icon={SurfacesIcon} />}By category</Button>
        </Toolbar>}
        flush icon={NetworkIcon} title={byCategory ? "All recons by category" : "All recons"} count={t.count} legend={RECON_LEGEND}
        description={maker ? "Select recons to set their category" : undefined}>
        {summary}
        {maker && rows.length > 0 && (
          // on a phone, with recons selected, the bar sticks under the top bar; from 768 px it shows only with a selection
          <div role="region" aria-label="Bulk actions" className={cn("flex min-h-12 flex-wrap items-center gap-2 border-b border-line bg-card px-3 py-2",
            selected.size > 0 ? "max-md:sticky max-md:top-(--topbar-h) max-md:z-20" : "md:hidden")}>
            <label className="flex items-center gap-2 text-body-sm text-fg-2">
              <input type="checkbox" className="size-4 cursor-pointer accent-primary" checked={allOn} onChange={toggleAll} />
              {everyMatch ? `All ${formatNumber(total)} selected` : selected.size > 0 ? `${selected.size} selected` : `Select all ${rows.length} on this page`}
            </label>
            {allOn && total > rows.length && (everyMatch
              ? <Button size="sm" variant="link" className="mx-1" onClick={() => setEveryMatch(false)}>Select this page only</Button>
              : total <= BULK_ALL_MAX
                ? <Button size="sm" variant="link" className="mx-1" onClick={() => setEveryMatch(true)}>Select all {formatNumber(total)} recons</Button>
                : <span className="text-caption text-fg-3">Up to {formatNumber(BULK_ALL_MAX)} recons at a time. Narrow the search or filters to select them all.</span>)}
            {selected.size > 0 && <>
              <Button size="sm" variant="secondary" onClick={() => setPending(setCategoryScope(f, [...selected], everyMatch, total))}><Icon icon={SurfacesIcon} />Set category</Button>
              <Button size="sm" variant="ghost" onClick={clear}>Clear selection</Button>
            </>}
          </div>
        )}
        <DataTable label="Recons" rowHeight="identity" columns={shownColumns} hidden={t.hidden} rows={rows} rowKey={(r) => r.id} loading={t.loading}
          isSelected={(r) => selected.has(r.id)} sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
          error={t.loadError ? { title: "Couldn't load recons", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
          empty={filtered
            ? { icon: NetworkIcon, title: "No recons match", description: "Change the search or filters, or clear them to see every recon." }
            : { icon: NetworkIcon, title: "No recons yet", description: "Recons appear here once a config maker creates one from two of this space's sources." }} />
      </Panel>}
      </FilterLayout>
      </FilterSurface>
      {pending && (
        <SetCategoryDialog spaceId={spaceId} scope={pending} onClose={() => setPending(null)}
          onDone={async () => { clear(); await qc.invalidateQueries({ queryKey: RECON_KEY }); }} />
      )}
    </div>
  );
}
