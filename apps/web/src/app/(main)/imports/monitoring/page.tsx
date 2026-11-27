import type { Metadata } from "next";
import { MonitoringPage } from "@/features/imports/monitoring-page";
import { guardedTitle, requirePagePermission } from "@/lib/server/page-guard";
import { importMonitorReads, Prefetch, type SearchParams, toSearch } from "@/lib/server/prefetch";

export const generateMetadata = (): Promise<Metadata> => guardedTitle("Monitoring");

export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  await requirePagePermission("import.view");
  return <Prefetch reads={await importMonitorReads(toSearch(await searchParams))}><MonitoringPage /></Prefetch>;
}
