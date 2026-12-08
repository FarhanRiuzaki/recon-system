"use client";

import { mayDo } from "@starterkit/shared/spaces";
import { useMemo } from "react";
import Link from "next/link";
import { BlockedButton, ColumnsMenu, DataTable, FilterChecks, FilterLayout, FilterSearch, FilterSurface, Notice, Panel, Toolbar } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, ArrowRightIcon, NetworkIcon } from "@starterkit/ui/ui/icons";
import type { ReconRowDto } from "@starterkit/shared/contracts/recon";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { PageHeader } from "@/components/shell/page-header";
import { errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { useReconCategories } from "@/lib/client/use-recon-categories";
import { useTableQuery } from "@/lib/client/use-table-query";
import { RECONS, type ReconFilters } from "@/lib/shared/queries-recon";
import { categoryFilterOptions, categoryValueLabel, noCategoryReason } from "@/lib/shared/recon-categories";
import { RECON_LEGEND } from "@/lib/shared/recon-status";
import { withCounts } from "@/lib/shared/table-state";
import { type LiveIndex, reconColumns } from "./recon-columns";
import { NEW_RECON_REASON, newReconHref, useSpaceRoles, useToday } from "./use-recons";

const FILTER_DEFAULTS: ReconFilters = { q: "", category: "" };
const filterFields = (categoryName: (value: string) => string) => [
  { key: "q", label: "Search" },
  { key: "category", label: "Category", multiple: true, format: categoryName },
] as const;
/** The Recon categories page (nav.ts), where a manager creates the first category. */
const RECON_CATEGORIES_HREF = "/recon-categories";
/**
 * A space's recons, server-paged (page.tsx has checked the viewer holds a role in the space and prefetched the first
 * page, its filter counts and the Recon categories). Create recon opens the create form for a config maker; anyone
 * else gets the reason, and so does a config maker while no Recon category exists (every recon needs one): a manager
 * of the catalog gets a link to the Recon categories page beside it. Every recon has its category (owner, 8 Dec: no
 * grouping and no bulk Set category): the list shows it in a column and filters by it; a recon's own category
 * changes on its Configuration.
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
  const categoryOptions = useMemo(() => categoryFilterOptions(categories ?? []), [categories]);
  const fields = useMemo(() => filterFields((v) => categoryValueLabel(categories, v)), [categories]);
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
      <FilterSurface>
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the recons; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      {t.viewNotRemembered && <Notice>This filter selection works at this URL, but is too long to remember in navigation. Save a named view to reopen it.</Notice>}
      <FilterLayout busy={t.paging.busy} values={{ q: f.q, category: f.category }} defaults={FILTER_DEFAULTS} fields={fields}
        onApply={(values, options) => t.set(values, options)} filters={(draft, patch) => <>
          <FilterSearch label="Search recons" value={draft.q} onChange={q => patch({ q })} placeholder="Name or code" />
          <FilterChecks label="Category" value={draft.category} options={withCounts(categoryOptions, t.facets?.category)} onChange={(category) => patch({ category })} />
        </>}>
      {({ summary }) => <Panel toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={columns} hidden={t.hidden} onChange={t.setHidden} /></>}>{null}</Toolbar>}
        flush icon={NetworkIcon} title="All recons" count={t.count} legend={RECON_LEGEND}>
        {summary}
        <DataTable label="Recons" rowHeight="identity" columns={columns} hidden={t.hidden} rows={t.rows} rowKey={(r) => r.id} loading={t.loading}
          sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
          error={t.loadError ? { title: "Couldn't load recons", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
          empty={filtered
            ? { icon: NetworkIcon, title: "No recons match", description: "Change the search or filters, or clear them to see every recon." }
            : { icon: NetworkIcon, title: "No recons yet", description: "Recons appear here once a config maker creates one from two of this space's sources." }} />
      </Panel>}
      </FilterLayout>
      </FilterSurface>
    </div>
  );
}
