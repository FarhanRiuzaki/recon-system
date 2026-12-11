import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ReportPage } from "@/features/reports/report-page";
import { guardedTitle, openSpace, requirePagePermission } from "@/lib/server/page-guard";
import { Prefetch, reads, type SearchParams, toSearch } from "@/lib/server/prefetch";

type Params = Promise<{ spaceId: string; reportId: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const space = await openSpace((await params).spaceId).catch(() => null);
  return guardedTitle(space?.roles.length ? `Report · ${space.name}` : "Page not found");
}

/** One report and the first page of its history, prefetched. */
export default async function Page({ params, searchParams }: { params: Params; searchParams: Promise<SearchParams> }) {
  await requirePagePermission(null);
  const { spaceId, reportId } = await params;
  const space = await openSpace(spaceId);
  if (!space?.roles.length) notFound();
  const sp = toSearch(await searchParams);
  return <Prefetch reads={[reads.space(spaceId), reads.reportItem(spaceId, reportId), reads.reportFiles(spaceId, reportId, sp), reads.reportSends(spaceId, reportId, sp)]}><ReportPage spaceId={spaceId} reportId={reportId} /></Prefetch>;
}
