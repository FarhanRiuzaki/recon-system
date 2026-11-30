// Recon categories as the screens show them (DEC-067): the filter's options with Uncategorized, a picker grouped by
// category, why a category can't be deleted and why Create recon waits for the first category. Pure: the recon,
// sources and Operation result screens and the Recon categories page all read it.
import { UNCATEGORIZED } from "@starterkit/shared/recon";
import { formatNumber } from "@starterkit/ui/lib/format";

/** A category as the catalog lists it (enough of ReconCategoryDto for these helpers). */
export type CategoryOption = { id: string; name: string };

/** What a recon without a category shows, and the filter's option for it ("none"). */
export const UNCATEGORIZED_LABEL = "Uncategorized";

/** The Category filter's options: each category in the catalog's order, then Uncategorized. */
export const categoryFilterOptions = (categories: readonly CategoryOption[]) =>
  [...categories.map((c) => ({ value: c.id, label: c.name })), { value: UNCATEGORIZED, label: UNCATEGORIZED_LABEL }];

/** A filter value's name for the active-filter chip: the category's, Uncategorized, or "A recon category" (one deleted meanwhile, or not loaded yet). */
export const categoryValueLabel = (categories: readonly CategoryOption[] | undefined, value: string) =>
  value === UNCATEGORIZED ? UNCATEGORIZED_LABEL : categories?.find((c) => c.id === value)?.name ?? "A recon category";

/**
 * Recons in groups by their category, the groups in the catalog's order and Uncategorized last; each group keeps the
 * order the recons came in. `label` null = a single group with no heading: no recon has a category (nothing to group by).
 */
export function groupByCategory<R extends { category: CategoryOption | null }>(recons: readonly R[], categories: readonly CategoryOption[]): { label: string | null; items: R[] }[] {
  if (!recons.some((r) => r.category)) return recons.length ? [{ label: null, items: [...recons] }] : [];
  const order = new Map(categories.map((c, i) => [c.id, i]));
  const groups = new Map<string, { label: string; rank: number; items: R[] }>();
  for (const r of recons) {
    const key = r.category?.id ?? UNCATEGORIZED;
    const g = groups.get(key) ?? { label: r.category?.name ?? UNCATEGORIZED_LABEL, rank: r.category ? order.get(r.category.id) ?? categories.length : categories.length + 1, items: [] };
    g.items.push(r);
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label)).map(({ label, items }) => ({ label, items }));
}

/** Whether `to` (every category's id, in a new order) differs from the catalog's order `from`: Save order has something to save. */
export const orderChanged = (from: readonly string[], to: readonly string[]) => from.length !== to.length || to.some((id, i) => id !== from[i]);

/**
 * Why Create recon waits, or null: every recon needs a Recon category and the catalog has none yet (`count` undefined =
 * not loaded: no reason). A manager creates it on the Recon categories page; anyone else is told who does.
 */
export function noCategoryReason(count: number | undefined, manage: boolean): string | null {
  if (count !== 0) return null;
  return manage ? "Create a recon category first: every recon needs one."
    : "Every recon needs a recon category, and none exists yet. Someone who manages recon categories, such as a Superadmin, creates them.";
}

/** Why a category can't be deleted, or null: a recon of any space uses it (`reconCount` = those in the viewer's spaces). */
export function categoryDeleteBlock(c: { inUse: boolean; reconCount: number }): string | null {
  if (!c.inUse) return null;
  if (c.reconCount > 0) return `${c.reconCount === 1 ? "1 recon uses" : `${formatNumber(c.reconCount)} recons use`} this category. Set another category on ${c.reconCount === 1 ? "it" : "them"} first.`;
  return "Recons in spaces you can't open use this category. Their config makers set another category first.";
}
