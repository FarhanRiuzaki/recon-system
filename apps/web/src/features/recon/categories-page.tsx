"use client";

import { useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { useState } from "react";
import { ActionMenu, BlockedButton, type Column, ColumnsMenu, DataTable, FilterLayout, FilterSearch, FilterSurface, Notice, Panel, Toolbar, Truncate } from "@starterkit/ui/ds";
import { formatNumber } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, DragHandleIcon, SurfacesIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import type { ReconCategoryDto } from "@starterkit/shared/contracts/recon-categories";
import { RECON_CATEGORIES_MAX } from "@starterkit/shared/recon";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { PageHeader } from "@/components/shell/page-header";
import { api, errorText } from "@/lib/client/api";
import { useTableQuery } from "@/lib/client/use-table-query";
import { RECON_KEY } from "@/lib/shared/queries";
import { RECON_CATEGORIES } from "@/lib/shared/queries-recon";
import { categoryDeleteBlock } from "@/lib/shared/recon-categories";

// Every dialog opens on click only: its own chunk, outside the page's first load (AGENTS.md §9); the imports start on
// the first press or focus in the page (intent), so they are there by the time a dialog opens.
const loadConfirm = () => import("@starterkit/ui/ds");
const ConfirmActionDialog = dynamic(() => loadConfirm().then((m) => m.ConfirmActionDialog), { ssr: false });
const loadCategoryDialog = () => import("./category-dialog");
const CategoryDialog = dynamic(() => loadCategoryDialog().then((m) => m.CategoryDialog), { ssr: false });
const ReorderCategoriesDialog = dynamic(() => import("./reorder-categories-dialog").then((m) => m.ReorderCategoriesDialog), { ssr: false });
const preload = () => { void loadConfirm(); void loadCategoryDialog(); };

const FILTER_DEFAULTS = { q: "" };
const FILTER_FIELDS = [{ key: "q", label: "Search" }] as const;

/** The list's columns: its place in the order, the category, its description and how many of the viewer's recons use it. */
export function categoryColumns(): Column<ReconCategoryDto>[] {
  return [
    { key: "position", header: "Order", sortable: true, mobile: "meta", align: "right", className: "w-20 whitespace-nowrap", cell: (c) => <span className="tabular">{formatNumber(c.position)}</span> },
    { key: "name", header: "Recon category", sortable: true, mobile: "title", hideable: false, className: "min-w-48", cell: (c) => (
      <span className="grid min-w-0 max-w-80 font-medium text-fg"><Truncate title={c.name}>{c.name}</Truncate></span>
    ) },
    { key: "description", header: "Description", mobile: "meta", className: "min-w-64", cell: (c) => c.description
      ? <span className="line-clamp-2 max-w-120 text-body-sm text-fg-2">{c.description}</span>
      : <span className="text-fg-3">—</span> },
    { key: "recons", header: "Recons", mobile: "meta", align: "right", className: "whitespace-nowrap",
      help: "The recons that use this category in the spaces you can open. Recons in other spaces aren't counted here.",
      cell: (c) => <span className="tabular">{formatNumber(c.reconCount)}</span> },
  ];
}

/**
 * Recon categories (/recon-categories, DEC-067): the global catalog one level above the recons, for
 * recon_category.manage (page.tsx guards it and prefetches the first page). Create, edit the name and description
 * (the row's ⋯ menu), reorder (one hand-ordered list in a dialog: the order every list, filter and picker uses) and
 * delete one no recon uses (⋯ menu; otherwise its reason).
 */
export function CategoriesPage() {
  const qc = useQueryClient();
  const t = useTableQuery<ReconCategoryDto, { q: string }>(RECON_CATEGORIES);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ReconCategoryDto | null>(null);
  const [deleting, setDeleting] = useState<ReconCategoryDto | null>(null);
  const [reordering, setReordering] = useState(false);
  const columns = categoryColumns();
  const total = t.total ?? 0;
  // Reorder works on the whole catalog, so a search doesn't hide it (with one, the total counts only the matches)
  const canReorder = t.state.q !== "" || total > 1;
  const full = t.state.q === "" && total >= RECON_CATEGORIES_MAX;

  async function remove(c: ReconCategoryDto) {
    await api(`/api/recon-categories/${encodeURIComponent(c.id)}`, { method: "DELETE" });
    toast(`Deleted ${c.name}.`);
    await qc.invalidateQueries({ queryKey: RECON_KEY });
  }

  return (
    <div className="grid gap-section" onPointerDown={preload} onFocus={preload}>
      <PageHeader title="Recon categories" description="The level above recons, such as Biller. Every space picks from this list; lists, filters and pickers show it in this order."
        actions={<BlockedButton variant="create-solid" onClick={() => setCreating(true)}
          reason={full ? `There can be at most ${RECON_CATEGORIES_MAX} recon categories. Delete one that no recon uses first.` : null}><Icon icon={AddIcon} />Create recon category</BlockedButton>} />
      <FilterSurface>
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the recon categories; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      {t.viewNotRemembered && <Notice>This filter selection works at this URL, but is too long to remember in navigation. Save a named view to reopen it.</Notice>}
      <FilterLayout busy={t.paging.busy} values={{ q: t.state.q }} defaults={FILTER_DEFAULTS} fields={FILTER_FIELDS}
        onApply={(values, options) => t.set(values, options)} filters={(draft, patch) =>
          <FilterSearch label="Search recon categories" value={draft.q} onChange={(q) => patch({ q })} placeholder="Category name" />}>
      {({ summary }) => <Panel toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={columns} hidden={t.hidden} onChange={t.setHidden} /></>}>
          {canReorder && <Button size="sm" variant="secondary" onClick={() => setReordering(true)}><Icon icon={DragHandleIcon} />Reorder recon categories</Button>}
        </Toolbar>}
        flush icon={SurfacesIcon} title="All recon categories" count={t.count}>
        {summary}
        <DataTable label="Recon categories" columns={columns} hidden={t.hidden} rows={t.rows} rowKey={(c) => c.id} loading={t.loading}
          sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
          error={t.loadError ? { title: "Couldn't load recon categories", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
          empty={t.state.q
            ? { icon: SurfacesIcon, title: "No recon categories match", description: "Change the search, or clear it to see every recon category." }
            : { icon: SurfacesIcon, title: "No recon categories yet", description: "Recon categories appear here after you create them. Config makers then pick one for each recon." }}
          rowActions={(c) => {
            const block = categoryDeleteBlock(c);
            return <ActionMenu label={`Actions for ${c.name}`} actions={[
              { id: "edit", label: "Edit recon category", onSelect: () => setEditing(c) },
              { id: "delete", label: "Delete recon category", destructive: true, disabled: !!block, hint: block ?? undefined, onSelect: () => setDeleting(c) },
            ]} />;
          }} />
      </Panel>}
      </FilterLayout>
      </FilterSurface>
      {creating && <CategoryDialog onClose={() => setCreating(false)} />}
      {editing && <CategoryDialog category={editing} onClose={() => setEditing(null)} />}
      {reordering && <ReorderCategoriesDialog onClose={() => setReordering(false)} />}
      {deleting && (
        <ConfirmActionDialog open onOpenChange={(o) => { if (!o) setDeleting(null); }} auditFields={false} reasons={[]} destructive title={`Delete ${deleting.name}`}
          description="No recon in any space uses this category."
          impact={["The category leaves every list, filter and picker; the ones after it move up one place.", "This can't be undone."]} actionLabel="Delete recon category"
          onConfirm={() => remove(deleting)} />
      )}
    </div>
  );
}
