import type { Metadata } from "next";
import { CategoriesPage } from "@/features/recon/categories-page";
import { guardedTitle, requirePagePermission } from "@/lib/server/page-guard";
import { Prefetch, reads, type SearchParams, toSearch } from "@/lib/server/prefetch";

export const generateMetadata = (): Promise<Metadata> => guardedTitle("Recon categories");

/** The global Recon categories catalog (DEC-067), for recon_category.manage. */
export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  await requirePagePermission("recon_category.manage");
  return <Prefetch reads={[reads.reconCategories(toSearch(await searchParams))]}><CategoriesPage /></Prefetch>;
}
