// Recon categories (DEC-067, docs/superpowers/specs/2026-11-30-recon-categories-and-monitoring-design.md §3–4): the
// global catalog (GET any session; changes `recon_category.manage`) and a recon's category (the recon's own routes,
// outside the versioned spec, no approval).
import { z } from "zod";
import { RECON_CATEGORY_SORTS } from "../paging";
import { RECON_CATEGORIES_MAX, RECON_CATEGORY_DESCRIPTION_MAX, RECON_CATEGORY_NAME_MAX, UNCATEGORIZED } from "../recon";
import { ListQuery, sortParam } from "./common";
import { filterSelection } from "./filter-selection";

export { RECON_CATEGORIES_MAX, RECON_CATEGORY_SORTS, UNCATEGORIZED };

/** A recon's category as lists show it; null on the recon = Uncategorized. */
export const ReconCategoryRef = z.object({ id: z.string(), name: z.string() });
export type ReconCategoryRef = z.infer<typeof ReconCategoryRef>;

/**
 * A row of GET /api/recon-categories. `reconCount` = the recons that use it in the spaces the caller may open (every
 * space for a Superadmin; none for a session without a space role), so no other space's recons are counted; `inUse` =
 * some recon of any space uses it (a count of every space leaves the API only as this flag), so it can't be deleted.
 */
export const ReconCategoryDto = z.object({
  id: z.string(),
  name: z.string(),
  /** null when it has none. */
  description: z.string().nullable(),
  /** 1-based place in the catalog's order. */
  position: z.number().int(),
  reconCount: z.number().int(),
  inUse: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ReconCategoryDto = z.infer<typeof ReconCategoryDto>;

/** GET /api/recon-categories: `q` matches the name; the catalog's order (`position`) unless `sort` says otherwise. */
export const ReconCategoryListQuery = ListQuery.extend({ sort: sortParam(RECON_CATEGORY_SORTS) });
export type ReconCategoryListQuery = z.infer<typeof ReconCategoryListQuery>;

const name = z.string().trim().min(1).max(RECON_CATEGORY_NAME_MAX);
/** An empty description (after trimming) is stored as none. */
const description = z.string().trim().max(RECON_CATEGORY_DESCRIPTION_MAX);

/** POST /api/recon-categories: a new category, last in the order; at most RECON_CATEGORIES_MAX in the catalog. */
export const CreateReconCategoryBody = z.strictObject({ name, description: description.default("") });
export type CreateReconCategoryBody = z.infer<typeof CreateReconCategoryBody>;

/**
 * PATCH /api/recon-categories/{id}: only the fields sent change (the order changes only through PUT …/order). Nothing
 * to change → 200 with the category, no activity entry.
 */
export const UpdateReconCategoryBody = z.strictObject({ name: name.optional(), description: description.optional() });
export type UpdateReconCategoryBody = z.infer<typeof UpdateReconCategoryBody>;

/**
 * PUT /api/recon-categories/order: every category's id, in the new order (first = position 1). Saved in one change
 * only when `ids` are exactly the catalog's categories now; otherwise 409 `invalid_state` (someone created or deleted
 * one meanwhile) and nothing changes.
 */
export const ReorderReconCategoriesBody = z.strictObject({ ids: z.array(z.uuid()).min(1).max(RECON_CATEGORIES_MAX) });
export type ReorderReconCategoriesBody = z.infer<typeof ReorderReconCategoriesBody>;

/** A category to set on a recon: a category's id, or null = Uncategorized. */
const categoryId = z.uuid().nullable();

/** PUT /api/spaces/{spaceId}/recons/{configId}/category. */
export const SetReconCategoryBody = z.strictObject({ categoryId });
export type SetReconCategoryBody = z.infer<typeof SetReconCategoryBody>;

/** The recon category filter: category ids and UNCATEGORIZED ("none"), any of them. */
export const categorySelection = () => filterSelection(z.union([z.literal(UNCATEGORIZED), z.uuid()]));

/** The recon list's search and filters (ReconListQuery without paging or sort): which recons a bulk change with `filter` takes. */
export const BulkReconFilter = z.strictObject({ q: z.string().max(200).optional(), category: categorySelection().optional() });
export type BulkReconFilter = z.infer<typeof BulkReconFilter>;

/**
 * POST /api/spaces/{spaceId}/recons/category (Set category): `ids` (rows picked on a page, at most 100) or `filter`
 * (every recon the list matches, at most BULK_ALL_MAX), never both. Answers BulkResult.
 */
export const BulkReconCategoryBody = z.strictObject({
  ids: z.array(z.string().min(1).max(64)).min(1).max(100).optional(),
  filter: BulkReconFilter.optional(),
  categoryId,
}).refine((b) => (b.ids === undefined) !== (b.filter === undefined), { message: "Send ids or filter, not both." });
export type BulkReconCategoryBody = z.infer<typeof BulkReconCategoryBody>;
