import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { mayDo, type SpaceCan } from "@starterkit/shared/spaces";
import { ConnectionsPage } from "@/features/reports/connections-page";
import { guardedTitle, openSpace, requirePagePermission } from "@/lib/server/page-guard";
import { Prefetch, reads, type SearchParams, toSearch } from "@/lib/server/prefetch";

type Params = Promise<{ spaceId: string }>;

/** Named only for who may deliver reports or connect the space to a database: the two who set something up here. */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const space = await openSpace((await params).spaceId).catch(() => null);
  return guardedTitle(space && sees(space.can) ? `Report connections · ${space.name}` : "Page not found");
}

const sees = (can: readonly SpaceCan[]) => mayDo(can, "deliverReports") || mayDo(can, "connectSource");

/** The space's FTP / SFTP connections (for who may deliver: the API answers them to no one else) and its report databases, the first pages prefetched. */
export default async function Page({ params, searchParams }: { params: Params; searchParams: Promise<SearchParams> }) {
  await requirePagePermission(null);
  const { spaceId } = await params;
  const space = await openSpace(spaceId);
  if (!space?.roles.length || !sees(space.can)) notFound();
  const sp = toSearch(await searchParams);
  return <Prefetch reads={[reads.space(spaceId), ...(mayDo(space.can, "deliverReports") ? [reads.reportDestinations(spaceId, sp)] : []), reads.reportDatabases(spaceId, sp)]}><ConnectionsPage spaceId={spaceId} /></Prefetch>;
}
