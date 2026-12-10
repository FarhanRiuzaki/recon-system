// Recon categories (DEC-067, docs/superpowers/specs/2026-11-30-recon-categories-and-monitoring-design.md §3–4): the
// global catalog (/v1/recon-categories: any session reads, `recon_category.manage` changes) and a recon's category
// (/v1/spaces/:spaceId/recons/…/category: classification outside the versioned spec, no approval, by whoever may edit
// the recon's configuration; one `recon.category_set` entry per recon changed, none when nothing changes).
//
// Space access is never widened (spec §2.7): a category's `reconCount` counts the recons of the spaces the caller may
// open (viewerSpaces: their own, every space for a Superadmin) under withSpace, so row level security bounds it as well
// as the query's own space filter. Whether a category is used anywhere (a delete must know, the foreign key refuses it)
// comes from the owner's security-definer recon_category_used_by (drizzle/0086, made to count every space whatever the
// owner's row level security in drizzle/0089), which answers (category_id, count) only: the catalog shows it as
// `inUse`, the delete refusal as a number; should a recon still hold the category, the foreign key refuses the delete
// and that is the same 409. Order writes (create, reorder, delete) take the reconCategories lock and keep positions
// 1..n; the catalog holds at most RECON_CATEGORIES_MAX, so a picker's one page of 100 is all of it.
import type { BulkResult, Page } from "@starterkit/shared/contracts/common";
import type {
  BulkReconCategoryBody, CreateReconCategoryBody, ReconCategoryDto, ReconCategoryListQuery, ReconCategoryRef, ReorderReconCategoriesBody, SetReconCategoryBody,
  UpdateReconCategoryBody,
} from "@starterkit/shared/contracts/recon-categories";
import type { ReconDto } from "@starterkit/shared/contracts/recon";
import { BULK_ALL_MAX } from "@starterkit/shared/contracts/users";
import { RECON_CATEGORIES_MAX, UNCATEGORIZED } from "@starterkit/shared/recon";
import { and, asc, eq, exists, ilike, inArray, max, type Column, type SQL, sql } from "drizzle-orm";
import { db, type InTx, type Tx } from "../../kernel/db";
import { ApiError, isForeignKeyViolation, isUniqueViolation, notFound } from "../../kernel/errors";
import { xactLock } from "../../kernel/locks";
import { countN, likeEscape, one, pageQuery, sortSql } from "../../kernel/pagination";
import { isUuid } from "../../kernel/parse";
import { recordActivity } from "../audit";
import type { Ctx } from "../auth";
import { viewerSpaces, withSpace } from "../spaces";
import { reconCategories, reconConfigs, reconSourceUses } from "./schema";
import { categoryIn, categoryRefOf, categoryToSet, configOf, detailDto, reconWhere } from "./service";

type CategoryRow = typeof reconCategories.$inferSelect;

const NOW = sql`now()`;
const DUPLICATE = () => new ApiError("duplicate", "Another recon category already has this name. Use a different one.");
const target = (c: { id: string; name: string }) => ({ type: "recon_category", id: c.id, label: c.name });
/** What the activity log keeps of a category. */
const snapshot = (c: CategoryRow) => ({ name: c.name, description: c.description, position: c.position });

/** `fn` in a transaction that sees the caller's space (ctx.space, set by the space guard). */
const inSpace = <T>(ctx: Ctx, fn: (tx: InTx, spaceId: string) => Promise<T>) =>
  withSpace({ spaceIds: [ctx.space!.id], userId: ctx.user.id }, (tx) => fn(tx, ctx.space!.id));

/** Per category of `ids`: how many recons of any space use it (recon_category_used_by, drizzle/0086: counts only). */
async function usedEverywhere(on: Tx, ids: readonly string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = await on.select({ id: sql<string>`category_id`, n: sql<number>`recons` }).from(sql`recon_category_used_by(${`{${ids.join(",")}}`}::uuid[])`);
  return new Map(rows.map((r) => [r.id, r.n]));
}

/**
 * Per category of `ids`: how many recons use it in the spaces the caller may open, read under withSpace for exactly
 * those spaces (none: no count, no query).
 */
async function usedInMySpaces(ctx: Ctx, ids: readonly string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const spaceIds = (await viewerSpaces(ctx)).map((s) => s.id);
  if (!spaceIds.length) return new Map();
  const rows = await withSpace({ spaceIds, userId: ctx.user.id }, (tx) => tx.select({ id: reconConfigs.categoryId, n: countN }).from(reconConfigs)
    .where(and(inArray(reconConfigs.spaceId, spaceIds), inArray(reconConfigs.categoryId, [...ids]))).groupBy(reconConfigs.categoryId));
  return new Map(rows.map((r) => [r.id!, r.n]));
}

/** The answer for `rows`, with each one's recon count as the caller may see it and whether any recon uses it. */
async function withCounts(ctx: Ctx, rows: CategoryRow[]): Promise<ReconCategoryDto[]> {
  const ids = rows.map((r) => r.id);
  const [mine, all] = await Promise.all([usedInMySpaces(ctx, ids), usedEverywhere(db, ids)]);
  return rows.map((r) => ({
    id: r.id, name: r.name, description: r.description, position: r.position, reconCount: mine.get(r.id) ?? 0, inUse: (all.get(r.id) ?? 0) > 0,
    createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
  }));
}

/** GET /v1/recon-categories: one page of the catalog, in its order unless `sort` says otherwise; `q` matches the name. */
export async function categoryPage(ctx: Ctx, q: ReconCategoryListQuery): Promise<Page<ReconCategoryDto>> {
  const where = q.q?.trim() ? ilike(reconCategories.name, `%${likeEscape(q.q.trim())}%`) : undefined;
  const page = await pageQuery({
    rows: db.select().from(reconCategories).where(where).$dynamic(),
    count: db.select(one).from(reconCategories).where(where).$dynamic(),
    orderBy: sortSql(q.sort, { position: reconCategories.position, name: sql`lower(${reconCategories.name})` }, "position", reconCategories.id),
    query: q,
    map: (r) => r,
  });
  return { ...page, items: await withCounts(ctx, page.items) };
}

/**
 * POST /v1/recon-categories: a new category, last in the order; the name is unique ignoring letter case; 400 once the
 * catalog holds RECON_CATEGORIES_MAX (counted under the lock, so two creates can't pass it together).
 */
export async function createCategory(ctx: Ctx, b: CreateReconCategoryBody): Promise<ReconCategoryDto> {
  const row = await db.transaction(async (tx) => {
    await xactLock(tx, "reconCategories");
    const [last] = await tx.select({ n: max(reconCategories.position), count: countN }).from(reconCategories);
    if ((last?.count ?? 0) >= RECON_CATEGORIES_MAX) {
      throw new ApiError("bad_request", `There can be at most ${RECON_CATEGORIES_MAX} recon categories. Delete one that no recon uses, then create this one.`);
    }
    let c: CategoryRow;
    try {
      [c] = await tx.insert(reconCategories).values({ id: Bun.randomUUIDv7(), name: b.name, description: b.description || null, position: (last?.n ?? 0) + 1, updatedBy: ctx.user.id })
        .returning() as [CategoryRow];
    } catch (e) {
      throw isUniqueViolation(e) ? DUPLICATE() : e; // the only unique key a new id can hit is lower(name)
    }
    await recordActivity(tx, ctx, { action: "recon_category.create", target: target(c), after: snapshot(c) });
    return c;
  });
  return (await withCounts(ctx, [row]))[0]!;
}

/** Category `id` locked for this change, or 404. */
async function lockCategory(tx: InTx, id: string): Promise<CategoryRow> {
  const [c] = await tx.select().from(reconCategories).where(eq(reconCategories.id, id)).for("update");
  if (!c) throw notFound("recon category");
  return c;
}

/** Every category in the catalog's order (position, then name ignoring case, then id). */
const inOrder = (tx: InTx) => tx.select().from(reconCategories)
  .orderBy(asc(reconCategories.position), asc(sql`lower(${reconCategories.name})`), asc(reconCategories.id));

/** Positions 1..n in the order of `order` (every category, as inOrder read them): only the rows whose place changes are written. */
async function renumber(tx: InTx, order: readonly CategoryRow[]): Promise<void> {
  for (const [i, c] of order.entries()) {
    if (c.position !== i + 1) await tx.update(reconCategories).set({ position: i + 1 }).where(eq(reconCategories.id, c.id));
  }
}

/**
 * PATCH /v1/recon-categories/:id: the name and description sent (the order changes only through PUT …/order). One
 * `recon_category.update` entry with the changed fields only (a rename applies everywhere: recons point at the id).
 */
export async function updateCategory(ctx: Ctx, id: string, b: UpdateReconCategoryBody): Promise<ReconCategoryDto> {
  const row = await db.transaction(async (tx) => {
    const cur = await lockCategory(tx, id);
    const next = { name: b.name ?? cur.name, description: b.description === undefined ? cur.description : b.description || null };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== cur[k]);
    if (!changed.length) return cur;
    let after: CategoryRow;
    try {
      [after] = await tx.update(reconCategories).set({ name: next.name, description: next.description, updatedBy: ctx.user.id, updatedAt: NOW })
        .where(eq(reconCategories.id, id)).returning() as [CategoryRow];
    } catch (e) {
      throw isUniqueViolation(e) ? DUPLICATE() : e;
    }
    await recordActivity(tx, ctx, {
      action: "recon_category.update", target: target(after),
      before: Object.fromEntries(changed.map((k) => [k, cur[k]])), after: Object.fromEntries(changed.map((k) => [k, after[k]])),
    });
    return after;
  });
  return (await withCounts(ctx, [row]))[0]!;
}

/**
 * PUT /v1/recon-categories/order: the whole catalog in the order of `ids`, positions 1..n, in one transaction under the
 * reconCategories lock (create and delete take it too). 409 `invalid_state` when `ids` aren't exactly the categories
 * there are now (one was created or deleted after the caller read them), and nothing changes. One
 * `recon_category.reorder` entry with every name in the order before and after; none when the order is the same.
 */
export async function reorderCategories(ctx: Ctx, b: ReorderReconCategoriesBody): Promise<void> {
  await db.transaction(async (tx) => {
    await xactLock(tx, "reconCategories");
    const cur = await inOrder(tx);
    const byId = new Map(cur.map((c) => [c.id, c]));
    if (b.ids.length !== cur.length || new Set(b.ids).size !== b.ids.length || b.ids.some((id) => !byId.has(id))) {
      throw new ApiError("invalid_state", "The recon categories changed while you were ordering them. Reopen Reorder recon categories and try again.");
    }
    const next = b.ids.map((id) => byId.get(id)!);
    if (next.every((c, i) => c.id === cur[i]!.id && c.position === i + 1)) return;
    await renumber(tx, next);
    await recordActivity(tx, ctx, {
      action: "recon_category.reorder", target: { type: "recon_category", id: "order", label: "Order of recon categories" },
      before: { order: cur.map((c) => c.name) }, after: { order: next.map((c) => c.name) },
    });
  });
}

/** The refusal of a delete that recons still need: how many when the count knows, else that some are out of the caller's sight. */
const inUseRefusal = (n: number | null) => new ApiError("invalid_state", n
  ? `${n === 1 ? "1 recon uses" : `${n.toLocaleString("en-US")} recons use`} this category. Set another category on ${n === 1 ? "it" : "them"} first, then delete it.`
  : "This recon category is used by recons, some in spaces you can't open. Set another category on them first, then delete it.");

/**
 * DELETE /v1/recon-categories/:id: only a category no recon of any space uses (409 `invalid_state` with how many do);
 * the others move up. The row lock comes first: a recon taking the category meanwhile (its foreign key check holds a
 * key-share lock on the row) finishes before the count, or finds the category gone. The count is the owner's
 * (recon_category_used_by); should it miss a recon all the same, the foreign key (on delete restrict, which no row
 * level security hides) refuses the delete, and that is the same 409 without a number.
 */
export async function deleteCategory(ctx: Ctx, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    await xactLock(tx, "reconCategories");
    const c = await lockCategory(tx, id);
    const n = (await usedEverywhere(tx, [id])).get(id) ?? 0;
    if (n) throw inUseRefusal(n);
    try {
      await tx.delete(reconCategories).where(eq(reconCategories.id, id));
    } catch (e) {
      throw isForeignKeyViolation(e) ? inUseRefusal(null) : e;
    }
    await renumber(tx, await inOrder(tx));
    await recordActivity(tx, ctx, { action: "recon_category.delete", target: target(c), before: snapshot(c) });
  });
}

/** One recon's category set: no entry when it already has it. `from` = its category now. */
async function setOne(tx: InTx, ctx: Ctx, c: typeof reconConfigs.$inferSelect, from: ReconCategoryRef | null, to: ReconCategoryRef | null): Promise<void> {
  if ((from?.id ?? null) === (to?.id ?? null)) return;
  await tx.update(reconConfigs).set({ categoryId: to?.id ?? null }).where(and(eq(reconConfigs.spaceId, c.spaceId), eq(reconConfigs.id, c.id)));
  await recordActivity(tx, ctx, {
    action: "recon.category_set", target: { type: "recon", id: c.id, label: c.name },
    before: { categoryId: from?.id ?? null, categoryName: from?.name ?? null }, after: { categoryId: to?.id ?? null, categoryName: to?.name ?? null },
  });
}

/** PUT /v1/spaces/:spaceId/recons/:configId/category: applies at once (no version, no approval); answers the recon. */
export function setReconCategory(ctx: Ctx, configId: string, b: SetReconCategoryBody): Promise<ReconDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const c = await configOf(tx, spaceId, configId, true);
    const to = await categoryToSet(tx, b.categoryId);
    await setOne(tx, ctx, c, await categoryRefOf(tx, c.categoryId), to);
    return detailDto(tx, await configOf(tx, spaceId, configId));
  });
}

/**
 * POST /v1/spaces/:spaceId/recons/category (Set category): `ids`, or every recon the list's `filter` matches (at most
 * BULK_ALL_MAX, else 400 and nothing changes), locked in id order; an id that is not a recon of the space is skipped
 * `not_found`; one that already has the category is done without an entry.
 */
export function bulkSetReconCategory(ctx: Ctx, b: BulkReconCategoryBody): Promise<BulkResult> {
  return inSpace(ctx, async (tx, spaceId) => {
    const to = await categoryToSet(tx, b.categoryId);
    let ids: string[];
    if (b.filter) {
      const found = await tx.select({ id: reconConfigs.id }).from(reconConfigs).where(reconWhere(spaceId, b.filter))
        .orderBy(asc(sql`lower(${reconConfigs.name})`), asc(reconConfigs.id)).limit(BULK_ALL_MAX + 1);
      if (found.length > BULK_ALL_MAX) throw new ApiError("bad_request", `More than ${BULK_ALL_MAX.toLocaleString("en-US")} recons match. Narrow the search or filters.`);
      ids = found.map((r) => r.id);
    } else ids = [...new Set(b.ids)];
    const valid = ids.filter(isUuid);
    const rows = valid.length ? await tx.select().from(reconConfigs).where(and(eq(reconConfigs.spaceId, spaceId), inArray(reconConfigs.id, valid)))
      .orderBy(asc(reconConfigs.id)).for("update") : [];
    const found = new Map(rows.map((r) => [r.id, r]));
    const held = await categoryRefs(tx, rows.map((r) => r.categoryId));
    const out: BulkResult = { done: [], skipped: [] };
    for (const id of ids) {
      const c = found.get(id);
      if (!c) { out.skipped.push({ id, code: "not_found" }); continue; }
      await setOne(tx, ctx, c, c.categoryId ? held.get(c.categoryId) ?? null : null, to);
      out.done.push(id);
    }
    return out;
  });
}

/** The categories of `ids` (nulls skipped), by id: one query. */
async function categoryRefs(tx: InTx, ids: (string | null)[]): Promise<Map<string, ReconCategoryRef>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (!wanted.length) return new Map();
  const rows = await tx.select({ id: reconCategories.id, name: reconCategories.name }).from(reconCategories).where(inArray(reconCategories.id, wanted));
  return new Map(rows.map((r) => [r.id, r]));
}

/** For other modules: the catalog in its order (id, name, position), e.g. to order groups by category. Bounded: categories are few. */
export async function reconCategoryList(on: Tx = db): Promise<{ id: string; name: string; position: number }[]> {
  return on.select({ id: reconCategories.id, name: reconCategories.name, position: reconCategories.position }).from(reconCategories)
    .orderBy(asc(reconCategories.position), asc(reconCategories.id));
}

/** A recon that reads a source, with its category (reconsOfSources). */
export type ReconOfSource = { reconId: string; reconName: string; spaceId: string; sourceId: string; category: ReconCategoryRef | null };

/**
 * For other modules (Import Monitoring, DEC-067): the recons of spaces `spaceIds` whose published version reads any of
 * `sourceIds`, one row per (recon, source), with the recon's current name and category; by recon name, then source.
 * Run it in `tx` = withSpace for (at most) those spaces: row level security and the query's own space filter both bound
 * it. A recon counts once its first version is published (recon_source_uses is written by a publish and holds the
 * published version's fields only, one row per field, so rows are deduplicated here); a draft that was never approved
 * reads nothing yet.
 */
export async function reconsOfSources(tx: InTx, spaceIds: readonly string[], sourceIds: readonly string[]): Promise<ReconOfSource[]> {
  if (!spaceIds.length || !sourceIds.length) return [];
  const rows = await tx.selectDistinct({
    reconId: reconConfigs.id, reconName: reconConfigs.name, spaceId: reconConfigs.spaceId, sourceId: reconSourceUses.sourceId,
    categoryId: reconCategories.id, categoryName: reconCategories.name, sortName: sql<string>`lower(${reconConfigs.name})`,
  }).from(reconSourceUses)
    .innerJoin(reconConfigs, and(eq(reconConfigs.spaceId, reconSourceUses.spaceId), eq(reconConfigs.id, reconSourceUses.configId)))
    .leftJoin(reconCategories, eq(reconCategories.id, reconConfigs.categoryId))
    .where(and(inArray(reconSourceUses.spaceId, [...spaceIds]), inArray(reconSourceUses.sourceId, [...sourceIds])))
    .orderBy(sql`lower(${reconConfigs.name})`, asc(reconConfigs.id), asc(reconSourceUses.sourceId));
  return rows.map((r) => ({
    reconId: r.reconId, reconName: r.reconName, spaceId: r.spaceId, sourceId: r.sourceId,
    category: r.categoryId ? { id: r.categoryId, name: r.categoryName! } : null,
  }));
}

/**
 * For the sources list: a condition on `sourceId` (the sources table's id column) that keeps the sources a published
 * recon of space `spaceId` reads whose category is in `selection` (ids and/or "none" = Uncategorized); undefined for
 * none selected.
 */
export function sourceCategoryFilter(tx: InTx, spaceId: string, sourceId: Column, selection: readonly string[] | undefined): SQL | undefined {
  if (!selection?.length) return undefined;
  return exists(tx.select(one).from(reconSourceUses)
    .innerJoin(reconConfigs, and(eq(reconConfigs.spaceId, reconSourceUses.spaceId), eq(reconConfigs.id, reconSourceUses.configId)))
    .where(and(eq(reconSourceUses.spaceId, spaceId), eq(reconSourceUses.sourceId, sourceId), categoryIn(selection))));
}

/**
 * For the sources list: a condition on `sourceId` that keeps the sources the published version of recon `reconId` of
 * space `spaceId` reads (owner, 10 Dec: the list's Recon filter); undefined for none picked.
 */
export function sourceReconFilter(tx: InTx, spaceId: string, sourceId: Column, reconId: string | undefined): SQL | undefined {
  if (!reconId) return undefined;
  return exists(tx.select(one).from(reconSourceUses)
    .where(and(eq(reconSourceUses.spaceId, spaceId), eq(reconSourceUses.sourceId, sourceId), eq(reconSourceUses.configId, reconId))));
}

/**
 * For the sources list's facets: per category of the published recons of space `spaceId` that read `sourceIds` (and
 * "none" for an Uncategorized recon), how many of those sources they read.
 */
export async function sourceCategoryCounts(tx: InTx, spaceId: string, sourceIds: readonly string[]): Promise<Record<string, number>> {
  if (!sourceIds.length) return {};
  const pairs = await tx.selectDistinct({ source: reconSourceUses.sourceId, category: reconConfigs.categoryId }).from(reconSourceUses)
    .innerJoin(reconConfigs, and(eq(reconConfigs.spaceId, reconSourceUses.spaceId), eq(reconConfigs.id, reconSourceUses.configId)))
    .where(and(eq(reconSourceUses.spaceId, spaceId), inArray(reconSourceUses.sourceId, [...sourceIds])));
  const out: Record<string, number> = {};
  for (const p of pairs) { const k = p.category ?? UNCATEGORIZED; out[k] = (out[k] ?? 0) + 1; }
  return out;
}
