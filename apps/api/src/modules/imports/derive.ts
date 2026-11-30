// A feed's recons, derived (DEC-067 decision 3: Import stores neither recon nor category): the feed's staging table →
// the database sources whose published version reads it (rules.ts readsTable) → the published recons using those
// sources, each with its Recon category. Space access is never widened (decision 7): sources and recons are read only in
// the spaces the caller may open (viewerSpaces: their own, every space for a Superadmin), under withSpace for exactly
// those spaces. Across spaces only one fact leaves the sources module: whether some published source reads a table at
// all (recon_tables_read), which tells "Not in a recon you can see" from "No source reads it yet".
import type { ReconCategoryRef } from "@starterkit/shared/contracts/recon-categories";
import type { Ctx } from "../auth";
import { reconCategoryList, reconsOfSources } from "../recon";
import { publishedDbSources, tablesReadAnywhere } from "../sources";
import { viewerSpaces, withSpace } from "../spaces";
import { readsTable } from "./rules";

/** A recon the caller may see that reads a feed. */
export type FeedRecon = {
  id: string; name: string; space: { id: string; name: string }; category: ReconCategoryRef | null;
  /** The category's place in the catalog; null = Uncategorized (listed last). */
  categoryPosition: number | null;
};
export type Derived = {
  /** Per feed id: the recons the caller may see that read it, by category order (Uncategorized last), then name. */
  reconsOf: Map<string, FeedRecon[]>;
  /** The feed tables some published source of any space reads. */
  readAnywhere: Set<string>;
};

/** Recons in Monitoring's order: by the category's place (Uncategorized last), then name, then id. */
export const byCategoryThenName = (a: FeedRecon, b: FeedRecon): number =>
  (a.categoryPosition ?? Infinity) - (b.categoryPosition ?? Infinity) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The recons of `feeds` (id and lower case table) the caller may see, and which tables any source reads. */
export async function derive(ctx: Ctx, feeds: readonly { id: string; table: string | null }[]): Promise<Derived> {
  const tables = [...new Set(feeds.map((f) => f.table).filter((t): t is string => t !== null))];
  const reconsOf = new Map<string, FeedRecon[]>(feeds.map((f) => [f.id, []]));
  if (!tables.length) return { reconsOf, readAnywhere: new Set() };
  const spaces = await viewerSpaces(ctx);
  const spaceIds = spaces.map((s) => s.id);
  const [readAnywhere, categories, found] = await Promise.all([
    tablesReadAnywhere(tables),
    reconCategoryList(),
    spaceIds.length
      ? withSpace({ spaceIds, userId: ctx.user.id }, async (tx) => {
        const sources = await publishedDbSources(tx, spaceIds);
        // per table, the sources (of the caller's spaces or shared to them) that read it
        const readers = new Map(tables.map((t) => [t, sources.filter((s) => readsTable(s, t)).map((s) => s.id)]));
        const ids = [...new Set([...readers.values()].flat())];
        return { readers, recons: await reconsOfSources(tx, spaceIds, ids) };
      })
      : null,
  ]);
  if (found) {
    const position = new Map(categories.map((c) => [c.id, c.position]));
    const spaceName = new Map(spaces.map((s) => [s.id, s.name]));
    for (const f of feeds) {
      if (!f.table) continue;
      const sourceIds = new Set(found.readers.get(f.table) ?? []);
      const seen = new Map<string, FeedRecon>();
      for (const r of found.recons) {
        if (!sourceIds.has(r.sourceId) || seen.has(r.reconId)) continue;
        seen.set(r.reconId, {
          id: r.reconId, name: r.reconName, space: { id: r.spaceId, name: spaceName.get(r.spaceId) ?? "" }, category: r.category,
          categoryPosition: r.category ? (position.get(r.category.id) ?? null) : null,
        });
      }
      reconsOf.set(f.id, [...seen.values()].sort(byCategoryThenName));
    }
  }
  return { reconsOf, readAnywhere };
}
