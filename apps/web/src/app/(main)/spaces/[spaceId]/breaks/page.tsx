import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import type { Page as Paged } from "@starterkit/shared/contracts/common";
import type { ReconRowDto } from "@starterkit/shared/contracts/recon";
import { BreaksPage } from "@/features/breaks/breaks-page";
import { pickRecon } from "@/features/results/result-model";
import { backendJson, v1Path } from "@/lib/server/backend";
import { guardedTitle, openSpace, requirePagePermission } from "@/lib/server/page-guard";
import { Prefetch, reads, type SearchParams, toSearch } from "@/lib/server/prefetch";
import { getSession } from "@/lib/server/session";
import { reconOptions } from "@/lib/shared/queries-recon";

type Params = Promise<{ spaceId: string }>;

/** Named after the space only for a member (openSpace: through the API; breaks are a member's data). */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const space = await openSpace((await params).spaceId).catch(() => null);
  return guardedTitle(space?.roles.length ? `Breaks · ${space.name}` : "Page not found");
}

/**
 * The space's layout answers "Page not found" for a space the caller can't open; a space.view holder who is no member
 * gets it here. A link without any filter opens on one recon, as Operation result does (owner, 10 Dec): the first by
 * name that has a published version, written into the URL. A link that names filters (the dashboard's, a saved view,
 * All recons with another filter) is opened as it is.
 */
export default async function Page({ params, searchParams }: { params: Params; searchParams: Promise<SearchParams> }) {
  await requirePagePermission(null);
  const { spaceId } = await params;
  const space = await openSpace(spaceId);
  if (!space?.roles.length) notFound();
  const sp = toSearch(await searchParams);
  if (sp.size === 0) {
    const { token } = await getSession();
    const { data } = await backendJson<Paged<ReconRowDto>>(v1Path(reconOptions(spaceId).url)!, { token, req: { headers: await headers() } });
    const configId = pickRecon(data?.items ?? [], null);
    if (configId) redirect(`/spaces/${encodeURIComponent(spaceId)}/breaks?${new URLSearchParams({ recon: configId })}`);
  }
  return <Prefetch reads={[reads.space(spaceId), reads.reconOptions(spaceId), reads.reconCategoryOptions(), reads.breaks(spaceId, sp)]}><BreaksPage spaceId={spaceId} /></Prefetch>;
}
