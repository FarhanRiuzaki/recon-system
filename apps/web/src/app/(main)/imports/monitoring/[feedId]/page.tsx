import type { Metadata } from "next";
import { FeedMonitorPage } from "@/features/imports/feed-monitor-page";
import { guardedTitle, requirePagePermission } from "@/lib/server/page-guard";
import { importFeedMonitorReads, Prefetch, type SearchParams, toSearch } from "@/lib/server/prefetch";

export const generateMetadata = (): Promise<Metadata> => guardedTitle("Feed");

/** One feed watched: its month calendar and its logs at the URL's month and log, read on the server first. */
export default async function Page({ params, searchParams }: { params: Promise<{ feedId: string }>; searchParams: Promise<SearchParams> }) {
  await requirePagePermission("monitoring.view");
  const { feedId } = await params;
  return <Prefetch reads={importFeedMonitorReads(feedId, toSearch(await searchParams))}><FeedMonitorPage id={feedId} /></Prefetch>;
}
