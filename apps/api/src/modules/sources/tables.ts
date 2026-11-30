// What database sources read, for Import Monitoring (DEC-067, spec 2026-11-30 §6): a feed's recons are derived from its
// staging table → the sources whose published version reads it → the recons using those sources. Two reads, both
// bounded by space access: the published database sources of the caller's spaces (their own and shared to them, under
// withSpace for those spaces), and, across every space, only whether some published source reads a table name
// (recon_tables_read, drizzle/0088: the names only).
import { and, eq, exists, inArray, or, sql } from "drizzle-orm";
import type { SourceSpec } from "@starterkit/shared/contracts/sources";
import { db, type InTx, type Tx } from "../../kernel/db";
import { one } from "../../kernel/pagination";
import { sources, sourceShares, sourceVersions } from "./schema";

/** A published database source as Import Monitoring matches it: where its input reads from (a table, or a SELECT). */
export type DbSourceInput = { id: string; spaceId: string; name: string; table: string | null; query: string | null };

/**
 * The database sources (db_watermark, db_snapshot) of `spaceIds`, their own and those shared to them, with the input of
 * their published version (a source without one reads nothing yet and is absent); by name. Run it in `tx` = withSpace
 * for (at most) those spaces: row level security and the query's own space filter both bound it.
 */
export async function publishedDbSources(tx: InTx, spaceIds: readonly string[]): Promise<DbSourceInput[]> {
  if (!spaceIds.length) return [];
  const ids = [...spaceIds];
  const shared = exists(tx.select(one).from(sourceShares).where(and(
    eq(sourceShares.spaceId, sources.spaceId), eq(sourceShares.sourceId, sources.id), inArray(sourceShares.toSpaceId, ids))));
  const rows = await tx.select({ id: sources.id, spaceId: sources.spaceId, name: sources.name, spec: sourceVersions.spec }).from(sources)
    .innerJoin(sourceVersions, and(eq(sourceVersions.spaceId, sources.spaceId), eq(sourceVersions.sourceId, sources.id), eq(sourceVersions.status, "published")))
    .where(and(inArray(sources.kind, ["db_watermark", "db_snapshot"]), or(inArray(sources.spaceId, ids), shared)))
    .orderBy(sql`lower(${sources.name})`, sources.id);
  return rows.map((r) => {
    const input = (r.spec as SourceSpec | null)?.input as { table?: string; query?: string } | undefined;
    return { id: r.id, spaceId: r.spaceId, name: r.name, table: input?.table ?? null, query: input?.query ?? null };
  });
}

/**
 * Which of `tables` (lower case staging table names) a published database source of any space reads; nothing else
 * about those sources leaves the owner's function (recon_tables_read, drizzle/0088).
 */
export async function tablesReadAnywhere(tables: readonly string[], on: Tx = db): Promise<Set<string>> {
  // plain lower case names only (a staging table's), so the array literal below can't be broken by a quote or a comma
  tables = tables.filter((t) => /^[a-z0-9_]+$/.test(t));
  if (!tables.length) return new Set();
  const rows = await on.select({ name: sql<string>`table_name` }).from(sql`recon_tables_read(${`{${tables.join(",")}}`}::text[])`);
  return new Set(rows.map((r) => r.name));
}
