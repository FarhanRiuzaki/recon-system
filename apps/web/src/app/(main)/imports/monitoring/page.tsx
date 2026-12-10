import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { MonitoringPage } from "@/features/imports/monitoring-page";
import { guardedTitle, requirePagePermission } from "@/lib/server/page-guard";
import { importMonitoringReads, Prefetch, type SearchParams, toSearch } from "@/lib/server/prefetch";
import { legacyFeedLogHref } from "@/lib/shared/queries-imports";

export const generateMetadata = (): Promise<Metadata> => guardedTitle("Monitoring");

export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  await requirePagePermission("monitoring.view");
  const sp = toSearch(await searchParams);
  // an older link or remembered view of a feed's logs (?feed=<id>&log=…) opens that feed's page, on the same log
  const legacy = legacyFeedLogHref(sp);
  if (legacy) redirect(legacy);
  return <Prefetch reads={importMonitoringReads(sp)}><MonitoringPage /></Prefetch>;
}
