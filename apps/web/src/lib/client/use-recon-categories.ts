import { useQuery } from "@tanstack/react-query";
import type { Page } from "@starterkit/shared/contracts/common";
import type { ReconCategoryDto } from "@starterkit/shared/contracts/recon-categories";
import { api } from "@/lib/client/api";
import { reconCategoryOptions } from "@/lib/shared/queries";

/**
 * The Recon categories catalog in its order (GET /api/recon-categories, one page of 100: all of it, since the API keeps
 * at most RECON_CATEGORIES_MAX; any session reads it): the category pickers and filters of the recon, sources and
 * Operation result screens. Pages that show them prefetch it; `enabled`
 * false = not read until needed (a picker that opens on Change category).
 */
export function useReconCategories(enabled = true) {
  return useQuery({ queryKey: reconCategoryOptions.key, queryFn: () => api<Page<ReconCategoryDto>>(reconCategoryOptions.url), enabled });
}
