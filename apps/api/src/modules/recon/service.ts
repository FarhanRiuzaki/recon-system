// Recon configs: the config, its spec versions with maker-checker (in this module until the generic approvals module,
// Plan 5) and discard, for /v1/spaces/:spaceId/recons*: 404 → rules → change → activity entry, one withSpace
// transaction per request. Row level security (drizzle/0021) bounds every query to the space; the queries also filter
// by space themselves. A change locks the config row first, so changes to one config run one after the other. A side's
// source is one the space may read: its own or shared to it (DEC-042, readableSources in the sources module).
import { isSuperadmin } from "@starterkit/shared/permissions";
import type { FacetsDto, Page } from "@starterkit/shared/contracts/common";
import type { ReconCategoryRef } from "@starterkit/shared/contracts/recon-categories";
import type { ActivityDto } from "@starterkit/shared/contracts/audit";
import type { PreviewDto } from "@starterkit/shared/contracts/workflows";
import type {
  ActionPreviewDto, PreviewActionBody,
  PreviewApprovalBody,
  CreateReconBody, ReconActivityQuery, ReconDto, ReconListQuery, ReconRowDto, ReconSpec, ReconVersionDetailDto, ReconVersionDto, ReconVersionListQuery,
  ReconApprovalSpec, ReconVersionRowDto, ReconWarning, RejectReconVersionBody, UpdateReconVersionBody,
} from "@starterkit/shared/contracts/recon";
import { TRIGGERS } from "@starterkit/shared/workflows";
import { isOneWay, recordFields, type ReconStatus, UNCATEGORIZED } from "@starterkit/shared/recon";
import { buildCatalog } from "@starterkit/shared/conditions";
import type { VersionStatus } from "@starterkit/shared/sources";
import { and, asc, desc, eq, ilike, inArray, isNull, max, min, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { InTx } from "../../kernel/db";
import { ApiError, isUniqueViolation, notFound } from "../../kernel/errors";
import { reconItems, reopenNotRequired } from "../engine";
import { sourceFieldsLock } from "../../kernel/locks";
import { countN, likeEscape, one, pageQuery, sortSql } from "../../kernel/pagination";
import { canStep, matchingHash, specHash } from "../../kernel/versions";
import { recordActivity, targetActivityPage } from "../audit";
import type { Ctx } from "../auth";
import { previewApproval, workflowFacts } from "../approvals";
import { connectorFacts, previewAction } from "../integrations";
import { records } from "../ingest";
import { readableSources } from "../sources";
import { withSpace } from "../spaces";
import { users } from "../users";
import { checkActions, checkApprovals, checkReconSpec, firstItemReads, placeOf, type ReconCheck, reconIssue, type SideSource, usedFields } from "./rules";
import { reconCategories, reconConfigs, reconConfigVersions, reconSourceUses } from "./schema";

type ConfigRow = typeof reconConfigs.$inferSelect;
type VersionRow = typeof reconConfigVersions.$inferSelect;

const NOW = sql`now()`;
const iso = (d: Date | null) => d?.toISOString() ?? null;
const target = (c: ConfigRow) => ({ type: "recon", id: c.id, label: c.name });
const wrongState = (text: string) => new ApiError("invalid_state", text);

/** `fn` in a transaction that sees the caller's space (ctx.space, set by the space guard). */
const inSpace = <T>(ctx: Ctx, fn: (tx: InTx, spaceId: string) => Promise<T>) =>
  withSpace({ spaceIds: [ctx.space!.id], userId: ctx.user.id }, (tx) => fn(tx, ctx.space!.id));

/** A body the contract refused: 400 naming the spot in the builder's words when its reason was written for a person. */
export function refusedRecon(e: unknown): never {
  const why = reconIssue(e);
  throw why ? new ApiError("bad_request", why) : e;
}

/**
 * Records a side's currency column is sampled over for the tolerance warning: the newest this many of the source.
 * ponytail: a currency seen only in older records gets no warning; a per-source currency list from ingest when it matters.
 */
const CURRENCY_SAMPLE = 10_000;

/** The sides' sources as the check reads them; `missing` = the sides whose source this space may not read. */
async function sideSources(tx: InTx, spaceId: string, spec: ReconSpec): Promise<{ sides: [SideSource, SideSource]; missing: number[]; owners: (string | null)[] }> {
  const found = await readableSources(tx, spaceId, [...new Set(spec.sides.map((s) => s.source_id))]);
  const sides = await Promise.all(spec.sides.map(async (side): Promise<SideSource> => {
    const src = found.get(side.source_id);
    if (!src?.spec) return { spec: null, currencies: [], ...(src ? { name: src.name } : {}) };
    if (!src.spec.mapping.currency) return { spec: src.spec, currencies: [], name: src.name };
    const recent = tx.select({ c: records.currency }).from(records)
      .where(and(eq(records.spaceId, src.spaceId), eq(records.sourceId, side.source_id), isNull(records.supersededBy)))
      .orderBy(desc(records.businessDate)).limit(CURRENCY_SAMPLE).as("recent");
    const seen = await tx.selectDistinct({ c: recent.c }).from(recent);
    return { spec: src.spec, currencies: seen.map((r) => r.c).filter((c): c is string => !!c), name: src.name };
  }));
  const missing = spec.sides.flatMap((s, i) => (found.has(s.source_id) ? [] : [i]));
  return { sides: sides as [SideSource, SideSource], missing, owners: spec.sides.map((s) => found.get(s.source_id)?.spaceId ?? null) };
}

/**
 * The spec's check for a save, a submit and an approve: 400 for a side whose source the space can't read and for the
 * first error. `owners` = each side's source's space.
 */
async function checked(tx: InTx, spaceId: string, spec: ReconSpec) {
  const { sides, missing, owners } = await sideSources(tx, spaceId, spec);
  if (missing.length) throw new ApiError("bad_request", `${placeOf(["sides", missing[0]!])}: Pick a source of this space or one shared to it.`);
  const r = checkReconSpec(spec, sides);
  if (r.errors.length) throw new ApiError("bad_request", r.errors[0]!);
  const { problems, warnings } = await approvalProblems(tx, spaceId, spec, sides);
  return {
    ...r, approvals: problems.map((p) => p.text), owners, directionMapped: sides.map((x) => !!x.spec?.mapping.direction) as [boolean, boolean],
    warnings: [...noted(r, r.gates), ...problems, ...noted(r, r.warnings), ...warnings],
  };
}
/** The check's messages as warnings, each with the step (and pass) the check gave it. */
const noted = (r: ReconCheck, texts: readonly string[]): ReconWarning[] =>
  texts.map((text) => ({ step: r.where.get(text)?.step ?? "matching", text, pass: r.where.get(text)?.pass ?? null, change: null }));

/**
 * The approval setup's problems (DEC-052 rev 2) against the sides' record fields and the space's workflows, read FOR
 * SHARE (an archive in flight finishes first). A save keeps them as warnings; submit and approve refuse on the first.
 * `warnings` never refuse (a grouped variant's first-item reads).
 */
async function approvalProblems(tx: InTx, spaceId: string, spec: ReconSpec, sides: readonly [SideSource, SideSource]): Promise<{ problems: ReconWarning[]; warnings: ReconWarning[] }> {
  if (!spec.approvals) return { problems: [], warnings: [] };
  const refs = Object.values(spec.approvals.changes).flatMap((c) => (c ? [...(c.workflow.default ? [c.workflow.default.id] : []), ...c.workflow.rules.map((r) => r.workflow.id)] : []));
  const fields = (s: SideSource) => (s.spec ? recordFields(s.spec) : new Map());
  const catalog = buildCatalog([{ label: sides[0].name ?? "Side A", fields: fields(sides[0]) }, { label: sides[1].name ?? "Side B", fields: fields(sides[1]) }]);
  const ops = Object.values(spec.approvals.changes).flatMap((c) => c?.actions.flatMap((a) => a.variants.map((v) => v.operation.connectorId)) ?? []);
  const connectors = await connectorFacts(tx, ops);
  const workflows = await workflowFacts(tx, spaceId, refs);
  // each change kind checked on its own, so every message carries the change it is about (the Approval step's)
  const per = (check: (a: ReconApprovalSpec) => string[]) => TRIGGERS.flatMap((change) => {
    const one = spec.approvals!.changes[change];
    return one ? check({ ...spec.approvals!, changes: { [change]: one } }).map((text): ReconWarning => ({ step: "approval", text, pass: null, change })) : [];
  });
  return {
    problems: [...per((a) => checkApprovals(a, catalog, workflows, spaceId)), ...per((a) => checkActions(a, catalog, connectors))],
    warnings: per((a) => firstItemReads(a, catalog, connectors)),
  };
}

/** What the check says now about a stored spec, never refusing: a lost source, errors, gates, then warnings. */
async function warningsOf(tx: InTx, spaceId: string, spec: ReconSpec): Promise<ReconWarning[]> {
  const { sides, missing } = await sideSources(tx, spaceId, spec);
  const r = checkReconSpec(spec, sides);
  const { problems, warnings } = await approvalProblems(tx, spaceId, spec, sides);
  const lost = missing.map((i): ReconWarning => ({ step: "sources", text: `${placeOf(["sides", i])}: This space can no longer read this side's source.`, pass: null, change: null }));
  const noSource = new Set(missing.map((i) => placeOf(["sides", i])));
  return [...lost, ...noted(r, r.errors.filter((e) => ![...noSource].some((p) => e.startsWith(`${p}:`)))), ...noted(r, r.gates), ...problems, ...noted(r, r.warnings), ...warnings];
}

const versionDto = (v: VersionRow, warnings: ReconWarning[]): ReconVersionDto => ({
  id: v.id, version: v.version, status: v.status as VersionStatus, spec: v.spec as ReconSpec, specHash: v.specHash, matchingHash: v.matchingHash,
  makerId: v.makerId, contributorIds: v.contributorIds, submitterId: v.submittedBy, submittedAt: iso(v.submittedAt), checkerId: v.checkerId,
  reviewComment: v.reviewComment, publishedAt: iso(v.publishedAt), simulatedHash: v.simulatedHash, warnings,
  createdAt: v.createdAt.toISOString(), updatedAt: v.updatedAt.toISOString(),
});
const withWarnings = async (tx: InTx, spaceId: string, v: VersionRow) => versionDto(v, await warningsOf(tx, spaceId, v.spec as ReconSpec));
const rowDto = (c: ConfigRow, publishedVersion: number | null, draftStatus: string | null, category: ReconCategoryRef | null): ReconRowDto => ({
  id: c.id, spaceId: c.spaceId, code: c.code, name: c.name, status: c.status as ReconStatus, publishedVersion,
  draftStatus: draftStatus === "draft" || draftStatus === "in_review" ? draftStatus : null, category, createdAt: c.createdAt.toISOString(),
});
const ofConfig = (c: ConfigRow) => and(eq(reconConfigVersions.spaceId, c.spaceId), eq(reconConfigVersions.configId, c.id));

/**
 * Category `id` as a recon may take it (null = Uncategorized), key-share locked until `tx` ends so a delete of the
 * category waits for this change; 400 when there is no such category.
 */
export async function categoryToSet(tx: InTx, id: string | null): Promise<ReconCategoryRef | null> {
  if (id === null) return null;
  const [c] = await tx.select({ id: reconCategories.id, name: reconCategories.name }).from(reconCategories).where(eq(reconCategories.id, id)).for("key share");
  if (!c) throw new ApiError("bad_request", "This recon category doesn't exist or was deleted. Pick one from the list.");
  return c;
}

/** Category `id` as a recon row shows it (null: none, or Uncategorized). */
export async function categoryRefOf(tx: InTx, id: string | null): Promise<ReconCategoryRef | null> {
  if (!id) return null;
  const [r] = await tx.select({ id: reconCategories.id, name: reconCategories.name }).from(reconCategories).where(eq(reconCategories.id, id));
  return r ?? null;
}

/** The config with its published version and open draft (draft or in review), each with what its check says now. */
export async function detailDto(tx: InTx, c: ConfigRow): Promise<ReconDto> {
  const vs = await tx.select().from(reconConfigVersions).where(and(ofConfig(c), inArray(reconConfigVersions.status, ["published", "draft", "in_review"])));
  const published = vs.find((v) => v.status === "published");
  const open = vs.find((v) => v.status !== "published");
  return {
    ...rowDto(c, published?.version ?? null, open?.status ?? null, await categoryRefOf(tx, c.categoryId)),
    published: published ? await withWarnings(tx, c.spaceId, published) : null,
    draft: open ? await withWarnings(tx, c.spaceId, open) : null,
  };
}

/** The space's config `id`; 404 when it is not one. `lock` takes its row lock (every change does). */
export async function configOf(tx: InTx, spaceId: string, id: string, lock = false): Promise<ConfigRow> {
  const q = tx.select().from(reconConfigs).where(and(eq(reconConfigs.id, id), eq(reconConfigs.spaceId, spaceId)));
  const [c] = lock ? await q.for("update") : await q;
  if (!c) throw notFound("recon");
  return c;
}
async function versionOf(tx: InTx, c: ConfigRow, versionId: string): Promise<VersionRow> {
  const [v] = await tx.select().from(reconConfigVersions).where(and(ofConfig(c), eq(reconConfigVersions.id, versionId)));
  if (!v) throw notFound("version");
  return v;
}
/** The version's contributors plus the caller, once each, in order (the config row lock serializes writers). */
const withCaller = (ctx: Ctx, v: VersionRow): string[] => (v.contributorIds.includes(ctx.user.id) ? v.contributorIds : [...v.contributorIds, ctx.user.id]);

/** Recons whose category is in `selection`: category ids and/or UNCATEGORIZED ("none"); undefined for none selected. */
export function categoryIn(selection: readonly string[] | undefined) {
  if (!selection?.length) return undefined;
  const ids = selection.filter((v) => v !== UNCATEGORIZED);
  return or(ids.length ? inArray(reconConfigs.categoryId, ids) : undefined, selection.includes(UNCATEGORIZED) ? isNull(reconConfigs.categoryId) : undefined);
}

/** The space's recons the list's search and filters keep (`q` matches the code or the name, `category` any of its values). */
export function reconWhere(spaceId: string, q: { q?: string; category?: string[] }) {
  const like = q.q?.trim() ? `%${likeEscape(q.q.trim())}%` : null;
  return and(eq(reconConfigs.spaceId, spaceId), like ? or(ilike(reconConfigs.code, like), ilike(reconConfigs.name, like)) : undefined, categoryIn(q.category));
}

/**
 * One page of the space's recons, name A–Z unless `sort` says otherwise; `category` sorts by the catalog's order with
 * Uncategorized last either way, and inside a category by name A–Z (then id) whichever way the categories run.
 */
export function reconPage(ctx: Ctx, q: ReconListQuery): Promise<Page<ReconRowDto>> {
  return inSpace(ctx, async (tx, spaceId) => {
    const where = reconWhere(spaceId, q);
    // at most one published version per config (recon_config_versions_published_key)
    const published = and(eq(reconConfigVersions.spaceId, reconConfigs.spaceId), eq(reconConfigVersions.configId, reconConfigs.id), eq(reconConfigVersions.status, "published"));
    // and at most one open (draft or in review: recon_config_versions_open_key)
    const open = alias(reconConfigVersions, "open");
    const isOpen = and(eq(open.spaceId, reconConfigs.spaceId), eq(open.configId, reconConfigs.id), inArray(open.status, ["draft", "in_review"]));
    return pageQuery({
      rows: tx.select({ c: reconConfigs, published: reconConfigVersions.version, draft: open.status, categoryName: reconCategories.name }).from(reconConfigs)
        .leftJoin(reconConfigVersions, published).leftJoin(open, isOpen).leftJoin(reconCategories, eq(reconCategories.id, reconConfigs.categoryId)).where(where).$dynamic(),
      count: tx.select(one).from(reconConfigs).where(where).$dynamic(),
      orderBy: byCategory(sortSql(q.sort, {
        name: sql`lower(${reconConfigs.name})`, createdAt: reconConfigs.createdAt,
        category: sql`(${reconCategories.position} is null), ${reconCategories.position}`,
      }, "name", reconConfigs.id), q.sort),
      query: q,
      map: (r) => rowDto(r.c, r.published, r.draft, r.c.categoryId && r.categoryName !== null ? { id: r.c.categoryId, name: r.categoryName } : null),
      on: tx,
    });
  });
}

/** The `category` sort's keys (`by` from sortSql: the category, then id) with name A–Z between them, in either direction. */
function byCategory(by: SQL[], sort: string | undefined): SQL[] {
  return sort?.replace(/^-/, "") === "category" ? [by[0]!, asc(sql`lower(${reconConfigs.name})`), asc(reconConfigs.id)] : by;
}

/** GET …/recons/facets: the space's recons per category ("none" = Uncategorized), with the search applied. */
export function reconFacets(ctx: Ctx, q: ReconListQuery): Promise<FacetsDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const rows = await tx.select({ v: reconConfigs.categoryId, n: countN }).from(reconConfigs).where(reconWhere(spaceId, { ...q, category: undefined })).groupBy(reconConfigs.categoryId);
    return { category: Object.fromEntries(rows.map((r) => [r.v ?? UNCATEGORIZED, r.n])) };
  });
}

/** GET …/recons/:configId. */
export function reconDetail(ctx: Ctx, id: string): Promise<ReconDto> {
  return inSpace(ctx, async (tx, spaceId) => detailDto(tx, await configOf(tx, spaceId, id)));
}

/**
 * The first save (Plan 3 README row): the config with its Recon category (DEC-067) and its draft version 1 with the
 * spec, in one transaction, one `recon.create` entry. 409 `duplicate` for a code the space already has (any case), 400
 * for a category that doesn't exist or a spec its sides refuse; nothing is made either way.
 */
export function createRecon(ctx: Ctx, b: CreateReconBody): Promise<ReconDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const category = (await categoryToSet(tx, b.categoryId))!;
    await checked(tx, spaceId, b.spec);
    let c: ConfigRow;
    try {
      [c] = await tx.insert(reconConfigs).values({ id: Bun.randomUUIDv7(), spaceId, code: b.code, name: b.name, categoryId: category.id }).returning() as [ConfigRow];
    } catch (e) {
      // the only unique key a new id can hit is (space_id, code)
      throw isUniqueViolation(e) ? new ApiError("duplicate", "Another recon in this space already has this code. Use a different one.") : e;
    }
    const hash = specHash(b.spec);
    await tx.insert(reconConfigVersions).values({
      id: Bun.randomUUIDv7(), configId: c.id, spaceId, version: 1, status: "draft", spec: b.spec, specHash: hash, matchingHash: matchingHash(b.spec), makerId: ctx.user.id, contributorIds: [ctx.user.id],
    });
    await recordActivity(tx, ctx, { action: "recon.create", target: target(c), after: { code: c.code, name: c.name, categoryId: category.id, categoryName: category.name, version: 1, specHash: hash } });
    return detailDto(tx, c);
  });
}

/** POST …/versions: a new draft (version = last + 1) holding the published spec. 409 `duplicate` while a draft or a version in review exists. */
export function createDraft(ctx: Ctx, id: string): Promise<ReconVersionDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const c = await configOf(tx, spaceId, id, true);
    const live = await tx.select().from(reconConfigVersions).where(and(ofConfig(c), inArray(reconConfigVersions.status, ["draft", "in_review", "published"])));
    const from = live.find((v) => v.status === "published");
    if (!from || live.some((v) => v.status !== "published")) throw new ApiError("duplicate", "This recon already has a draft or a version in review. Finish that one first.");
    const [last] = await tx.select({ n: max(reconConfigVersions.version) }).from(reconConfigVersions).where(ofConfig(c));
    const [v] = await tx.insert(reconConfigVersions).values({
      id: Bun.randomUUIDv7(), configId: c.id, spaceId, version: (last?.n ?? 0) + 1, status: "draft", spec: from.spec, specHash: from.specHash, matchingHash: from.matchingHash,
      makerId: ctx.user.id, contributorIds: [ctx.user.id],
    }).returning() as [VersionRow];
    await recordActivity(tx, ctx, { action: "recon.version_create", target: target(c), after: { version: v.version, from: from.version } });
    return withWarnings(tx, spaceId, v);
  });
}

/**
 * Saves a draft's whole spec; the caller becomes its maker and a contributor. A spec its sides refuse is 400; the same
 * spec again is the version as it is, no entry. The answer carries the warnings (carry over, tolerance).
 */
export function updateVersion(ctx: Ctx, id: string, versionId: string, b: UpdateReconVersionBody): Promise<ReconVersionDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const c = await configOf(tx, spaceId, id, true);
    const v = await versionOf(tx, c, versionId);
    if (!canStep("edit", v.status as VersionStatus)) throw wrongState("Only a draft can be edited. Make a new draft from the published version.");
    // a side's source is set when the recon is made: its runs, items and results are of that source (the builder locks it too)
    const moved = (v.spec as ReconSpec).sides.findIndex((s, i) => s.source_id !== b.spec.sides[i]!.source_id);
    if (moved >= 0) throw new ApiError("bad_request", `${placeOf(["sides", moved])}: Fixed once the recon exists: its results are tied to this source.`);
    const { warnings } = await checked(tx, spaceId, b.spec);
    const hash = specHash(b.spec);
    if (hash === v.specHash) return versionDto(v, warnings);
    const [row] = await tx.update(reconConfigVersions).set({ spec: b.spec, specHash: hash, matchingHash: matchingHash(b.spec), makerId: ctx.user.id, contributorIds: withCaller(ctx, v), updatedAt: NOW })
      .where(eq(reconConfigVersions.id, v.id)).returning() as [VersionRow];
    await recordActivity(tx, ctx, { action: "recon.version_update", target: target(c), before: { version: v.version, specHash: v.specHash }, after: { version: v.version, specHash: hash } });
    return versionDto(row, warnings);
  });
}

/**
 * Sends a draft to review: it has a pass, its check has no error and no gate (carry over), and its last simulation ran
 * on the spec as it is now (simulated_hash = spec_hash, written by the simulation, Plan 3 Task 3). The caller becomes
 * a contributor and its submitter.
 */
export function submitVersion(ctx: Ctx, id: string, versionId: string): Promise<ReconVersionDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const c = await configOf(tx, spaceId, id, true);
    const v = await versionOf(tx, c, versionId);
    if (!canStep("submit", v.status as VersionStatus)) throw wrongState("Only a draft can be submitted.");
    const spec = v.spec as ReconSpec;
    if (!spec.passes.length) throw new ApiError("bad_request", "Add at least one pass, then submit.");
    const { gates, approvals, warnings } = await checked(tx, spaceId, spec);
    if (gates[0]) throw new ApiError("bad_request", gates[0]);
    if (approvals[0]) throw new ApiError("bad_request", approvals[0]);
    if (v.simulatedHash === null) throw new ApiError("bad_request", "Run a simulation on this draft first.");
    if (v.simulatedHash !== v.matchingHash) throw new ApiError("bad_request", "The draft changed after the last simulation. Run it again.");
    const [row] = await tx.update(reconConfigVersions).set({ status: "in_review", contributorIds: withCaller(ctx, v), submittedBy: ctx.user.id, submittedAt: NOW, updatedAt: NOW })
      .where(eq(reconConfigVersions.id, v.id)).returning() as [VersionRow];
    await recordActivity(tx, ctx, { action: "recon.version_submit", target: target(c), after: { version: v.version, specHash: v.specHash } });
    return versionDto(row, warnings);
  });
}

/**
 * For the engine (POST …/versions/:versionId/simulate, Plan 3 Task 3): draft `versionId` of the space's config
 * `configId`, its config row locked, the caller added to its contributors (a simulation readies the version for submit,
 * so whoever ran it may not approve it). 404 for a config or version not there, 409 for a version that is not a draft.
 */
export async function draftToSimulate(tx: InTx, ctx: Ctx, configId: string, versionId: string): Promise<{ config: ConfigRow; version: VersionRow }> {
  const c = await configOf(tx, ctx.space!.id, configId, true);
  const v = await versionOf(tx, c, versionId);
  if (v.status !== "draft") throw wrongState("Only a draft can be simulated. Make a new draft from the published version.");
  if (!v.contributorIds.includes(ctx.user.id)) await tx.update(reconConfigVersions).set({ contributorIds: withCaller(ctx, v) }).where(eq(reconConfigVersions.id, v.id));
  return { config: c, version: v };
}

/**
 * For the engine: a simulation of version `versionId` with matching hash `hash` (the spec without its approval setup)
 * succeeded; the draft may be submitted while its matching part stays that one (submitVersion compares). A version edited since, or no longer a draft, is left as it is.
 */
export async function markSimulated(tx: InTx, spaceId: string, versionId: string, hash: string): Promise<void> {
  await tx.update(reconConfigVersions).set({ simulatedHash: hash })
    .where(and(eq(reconConfigVersions.spaceId, spaceId), eq(reconConfigVersions.id, versionId), eq(reconConfigVersions.status, "draft"), eq(reconConfigVersions.matchingHash, hash)));
}

/**
 * 409 `self_approval` when the caller created, edited or submitted the version (spec §11: maker ≠ checker by user id);
 * a Superadmin may decide their own (owner rule, 22 Nov: isSuperadmin), still in the activity log as such.
 */
function notAContributor(ctx: Ctx, v: VersionRow): void {
  if (isSuperadmin(ctx.user.roles)) return;
  if (v.makerId === ctx.user.id || v.contributorIds.includes(ctx.user.id)) throw new ApiError("self_approval");
}

/**
 * Publishes a version in review (its check again: a source may have changed since the submit); the published one
 * before it retires. The fields it reads from each side's source are written to recon_source_uses (A4) under each
 * source's fields lock, in id order, so a source version checked at the same time sees them.
 */
export function approveVersion(ctx: Ctx, id: string, versionId: string): Promise<ReconVersionDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const c = await configOf(tx, spaceId, id, true);
    const v = await versionOf(tx, c, versionId);
    notAContributor(ctx, v);
    if (!canStep("approve", v.status as VersionStatus)) throw wrongState("Only a version in review can be approved.");
    const spec = v.spec as ReconSpec;
    for (const sourceId of [...new Set(spec.sides.map((s) => s.source_id))].sort()) await sourceFieldsLock(tx, sourceId);
    const { approvals, warnings, owners, directionMapped } = await checked(tx, spaceId, spec);
    if (approvals[0]) throw new ApiError("bad_request", approvals[0]);
    const [retired] = await tx.update(reconConfigVersions).set({ status: "retired", updatedAt: NOW })
      .where(and(ofConfig(c), eq(reconConfigVersions.status, "published"))).returning({ version: reconConfigVersions.version });
    const [row] = await tx.update(reconConfigVersions).set({ status: "published", checkerId: ctx.user.id, publishedAt: NOW, reviewComment: null, updatedAt: NOW })
      .where(eq(reconConfigVersions.id, v.id)).returning() as [VersionRow];
    await tx.delete(reconSourceUses).where(and(eq(reconSourceUses.spaceId, spaceId), eq(reconSourceUses.configId, c.id)));
    const uses = new Map<string, typeof reconSourceUses.$inferInsert>();
    // the deadline sourceHealth judges a date's file or snapshot by on the next morning: a config that runs a date at
    // least a day later needs it by the start of its run window; one that runs the same date (offset 0) needs it during
    // the date itself, which a check of yesterday's file can't express: no deadline from it. No grace (DEC-064: none)
    const health = {
      graceMinutes: null,
      deadline: spec.schedule.business_date_offset >= 1 ? spec.schedule.from : null,
    };
    usedFields(spec, directionMapped).forEach((fields, i) => {
      const sourceId = spec.sides[i]!.source_id;
      for (const field of fields) uses.set(`${sourceId} ${field}`, { spaceId, configId: c.id, sourceSpaceId: owners[i]!, sourceId, field, configName: c.name, ...health });
    });
    if (uses.size) await tx.insert(reconSourceUses).values([...uses.values()]);
    // no longer one-way (DEC-055): side B's not-required items are open again, for the next close or sweep to classify
    const reopened = isOneWay(spec) ? 0 : await reopenNotRequired(tx, spaceId, c.id);
    await recordActivity(tx, ctx, { action: "recon.version_approve", target: target(c), after: { version: v.version, specHash: v.specHash, retired: retired?.version ?? null, ...(reopened ? { reopened } : {}) } });
    return versionDto(row, warnings);
  });
}

/** Sends a version in review back to draft with the checker's comment; `checkerId` = who sent it back. */
export function rejectVersion(ctx: Ctx, id: string, versionId: string, b: RejectReconVersionBody): Promise<ReconVersionDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const c = await configOf(tx, spaceId, id, true);
    const v = await versionOf(tx, c, versionId);
    notAContributor(ctx, v);
    if (!canStep("reject", v.status as VersionStatus)) throw wrongState("Only a version in review can be rejected.");
    const [row] = await tx.update(reconConfigVersions).set({ status: "draft", reviewComment: b.comment, checkerId: ctx.user.id, updatedAt: NOW })
      .where(eq(reconConfigVersions.id, v.id)).returning() as [VersionRow];
    await recordActivity(tx, ctx, { action: "recon.version_reject", target: target(c), after: { version: v.version, comment: b.comment } });
    return withWarnings(tx, spaceId, row);
  });
}

/**
 * DELETE …/recons/:configId ("Delete draft recon", README row Plan 3): a recon nobody ever submitted (no version in
 * review, published, retired or sent back), with its draft (cascade); `recon.discard` in the same transaction.
 * Anything else is 409 invalid_state: a recon with a history stays.
 */
export function discardRecon(ctx: Ctx, id: string): Promise<void> {
  return inSpace(ctx, async (tx, spaceId) => {
    const c = await configOf(tx, spaceId, id, true);
    const vs = await tx.select({ status: reconConfigVersions.status, submittedAt: reconConfigVersions.submittedAt }).from(reconConfigVersions).where(ofConfig(c));
    if (vs.some((v) => v.status !== "draft" || v.submittedAt !== null)) {
      throw wrongState("Only a recon that was never submitted for approval can be deleted. Its history stays.");
    }
    await tx.delete(reconConfigs).where(and(eq(reconConfigs.spaceId, spaceId), eq(reconConfigs.id, id)));
    await recordActivity(tx, ctx, { action: "recon.discard", target: target(c), before: { code: c.code, name: c.name } });
  });
}

/**
 * Discards draft `versionId` of a recon with a published version (owner, 22 Nov: Cancel while editing): the published
 * version keeps running. Under the config's lock; only an open draft (not in review), never a recon's only version (a
 * recon never approved is deleted whole: discardRecon). `recon.version_discard` in the caller's transaction (the engine
 * deletes the draft's simulations in it first). Answers the version number.
 */
export async function discardDraft(tx: InTx, ctx: Ctx, configId: string, versionId: string): Promise<number> {
  const spaceId = ctx.space!.id;
  const c = await configOf(tx, spaceId, configId, true);
  const vs = await tx.select().from(reconConfigVersions).where(ofConfig(c));
  const v = vs.find((x) => x.id === versionId);
  if (!v) throw notFound("version");
  if (v.status !== "draft") throw wrongState(v.status === "in_review" ? "This version is waiting for a config checker. It can be discarded once they send it back." : "Only a draft can be discarded.");
  if (!vs.some((x) => x.status === "published")) throw wrongState("This recon has no approved version to go back to. Delete the draft recon instead.");
  await tx.delete(reconConfigVersions).where(and(ofConfig(c), eq(reconConfigVersions.id, versionId)));
  await recordActivity(tx, ctx, { action: "recon.version_discard", target: target(c), before: { version: v.version } });
  return v.version;
}

/** The names of `ids` (one query); a deleted user has none. */
async function namesOf(tx: InTx, ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (!wanted.length) return new Map();
  return new Map((await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, wanted))).map((u) => [u.id, u.name]));
}
const person = (names: Map<string, string>, id: string | null) => (id ? { id, name: names.get(id) ?? null } : null);

/** GET …/versions: one page of the config's versions, newest first unless `sort` says otherwise. */
export function versionPage(ctx: Ctx, id: string, q: ReconVersionListQuery): Promise<Page<ReconVersionRowDto>> {
  return inSpace(ctx, async (tx, spaceId) => {
    const c = await configOf(tx, spaceId, id);
    const page = await pageQuery({
      rows: tx.select().from(reconConfigVersions).where(ofConfig(c)).$dynamic(),
      count: tx.select(one).from(reconConfigVersions).where(ofConfig(c)).$dynamic(),
      orderBy: sortSql(q.sort, { version: reconConfigVersions.version, updatedAt: reconConfigVersions.updatedAt }, "-version", reconConfigVersions.id),
      query: q,
      map: (r) => r,
      on: tx,
    });
    const names = await namesOf(tx, page.items.flatMap((v) => [v.makerId, v.submittedBy, v.checkerId]));
    return {
      ...page,
      items: page.items.map((v): ReconVersionRowDto => ({
        id: v.id, version: v.version, status: v.status as VersionStatus, maker: person(names, v.makerId), submitter: person(names, v.submittedBy),
        checker: person(names, v.checkerId), reviewComment: v.reviewComment, submittedAt: iso(v.submittedAt), publishedAt: iso(v.publishedAt),
        createdAt: v.createdAt.toISOString(), updatedAt: v.updatedAt.toISOString(),
      })),
    };
  });
}

/** GET …/versions/:versionId: the version with the names of everyone it names. */
/** POST …/versions/{versionId}/actions/preview: what an action of this version would send for a real break. */
export function previewVersionAction(ctx: Ctx, id: string, versionId: string, b: PreviewActionBody): Promise<ActionPreviewDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const c = await configOf(tx, spaceId, id);
    const v = await versionOf(tx, c, versionId);
    // only a break of this recon (final review I2)
    const [x] = await tx.select({ id: reconItems.id }).from(reconItems).where(and(eq(reconItems.spaceId, spaceId), eq(reconItems.configId, c.id), eq(reconItems.id, b.itemId))).limit(1);
    if (!x) throw notFound("unmatch item");
    // the action being edited, in place of the saved one (or after the saved ones, a new action)
    const saved = (v.spec as ReconSpec).approvals;
    const stored = saved ?? ({ accounts: [], lookups: [], changes: {} } as unknown as NonNullable<typeof saved>);
    const base = b.accounts ? { ...stored, accounts: b.accounts } : stored;
    const approvals = b.draft
      ? { ...base, changes: { ...base.changes, [b.change]: { workflow: { default: null, rules: [] }, ...base.changes[b.change], actions: Object.assign([...(base.changes[b.change]?.actions ?? [])], { [b.action]: b.draft }) } } } as typeof saved
      : b.accounts ? base : saved;
    return previewAction(tx, ctx, approvals, c.code, b.change, b.action, b.itemId) as Promise<ActionPreviewDto>;
  });
}

/** POST …/versions/{versionId}/approvals/preview: who would approve a change of this version on typed values. */
export function previewVersionApproval(ctx: Ctx, id: string, versionId: string, b: PreviewApprovalBody): Promise<PreviewDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const c = await configOf(tx, spaceId, id);
    const v = await versionOf(tx, c, versionId);
    return previewApproval(tx, spaceId, c.id, (v.spec as ReconSpec).approvals, b.change, b.values);
  });
}

export function versionDetail(ctx: Ctx, id: string, versionId: string): Promise<ReconVersionDetailDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const v = await versionOf(tx, await configOf(tx, spaceId, id), versionId);
    const ids = [...new Set([v.makerId, ...v.contributorIds, v.submittedBy, v.checkerId].filter((x): x is string => !!x))];
    const names = await namesOf(tx, ids);
    return { ...(await withWarnings(tx, spaceId, v)), people: ids.map((x) => person(names, x)!) };
  });
}

/** GET …/activity: the recon's own trail, newest first, for any member of its space (read through the audit module). */
export async function reconActivity(ctx: Ctx, id: string, q: ReconActivityQuery): Promise<Page<ActivityDto>> {
  const c = await inSpace(ctx, (tx, spaceId) => configOf(tx, spaceId, id));
  return targetActivityPage({ type: "recon", id: c.id }, q);
}

/**
 * For the sources module (Plan 3 A4): which published recons read each of `fields` from source `sourceId`, by name,
 * in any space the caller's transaction sees through the source owner's read policy (drizzle/0021). Field → names A–Z.
 */
export async function reconsUsingFields(tx: InTx, sourceId: string, fields: string[]): Promise<Map<string, string[]>> {
  if (!fields.length) return new Map();
  const rows = await tx.select({ field: reconSourceUses.field, name: reconSourceUses.configName }).from(reconSourceUses)
    .where(and(eq(reconSourceUses.sourceId, sourceId), inArray(reconSourceUses.field, fields)));
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.field, [...(out.get(r.field) ?? []), r.name].sort());
  return out;
}

/**
 * For the sources module (the source's Configuration tab): the published recons that read source `sourceId`, each with
 * the fields it reads, A–Z by name; only those `tx` can read (the owner space sees every space's, by drizzle/0021).
 */
export async function reconsUsingSource(tx: InTx, sourceId: string): Promise<{ id: string; spaceId: string; name: string; fields: string[] }[]> {
  const rows = await tx.select({ id: reconSourceUses.configId, spaceId: reconSourceUses.spaceId, name: reconSourceUses.configName, field: reconSourceUses.field })
    .from(reconSourceUses).where(eq(reconSourceUses.sourceId, sourceId));
  const by = new Map<string, { id: string; spaceId: string; name: string; fields: string[] }>();
  for (const r of rows) {
    const x = by.get(r.id) ?? { id: r.id, spaceId: r.spaceId, name: r.name, fields: [] };
    x.fields.push(r.field);
    by.set(r.id, x);
  }
  return [...by.values()].map((x) => ({ ...x, fields: [...new Set(x.fields)].sort() })).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The names of the recons of `spaceId` with a version that reads source `sourceId` (draft, in review, published or
 * retired): a source a recon reads, or once read, isn't deleted (Delete source, owner 7 Dec), since the recon's spec and
 * its results point at the source and its records.
 */
export async function reconsReadingSource(tx: InTx, spaceId: string, sourceId: string): Promise<string[]> {
  const rows = await tx.selectDistinct({ name: reconConfigs.name }).from(reconConfigVersions)
    .innerJoin(reconConfigs, and(eq(reconConfigs.spaceId, reconConfigVersions.spaceId), eq(reconConfigs.id, reconConfigVersions.configId)))
    .where(and(eq(reconConfigVersions.spaceId, spaceId), sql`${reconConfigVersions.spec} -> 'sides' @> ${JSON.stringify([{ source_id: sourceId }])}::text::jsonb`));
  return rows.map((r) => r.name).sort((a, b) => a.localeCompare(b));
}

/** How many published recons read each of `sourceIds` (those `tx` can read), by source id. */
export async function reconsUsingSources(tx: InTx, sourceIds: string[]): Promise<Map<string, number>> {
  if (!sourceIds.length) return new Map();
  const rows = await tx.selectDistinct({ id: reconSourceUses.sourceId, config: reconSourceUses.configId }).from(reconSourceUses).where(inArray(reconSourceUses.sourceId, sourceIds));
  const out = new Map<string, number>();
  for (const r of rows) out.set(r.id, (out.get(r.id) ?? 0) + 1);
  return out;
}

/**
 * The health inputs the published recons that read sources `sourceIds` set (Plan 2 carry-over): per source the
 * smallest grace and the earliest daily deadline (HH:MM) among them, the strictest. Only the configs `tx` can read
 * (its space's own, and every config of a source the space owns).
 */
export async function reconHealthInputs(tx: InTx, sourceIds: string[]): Promise<Map<string, { graceMinutes: number | null; deadline: string | null }>> {
  if (!sourceIds.length) return new Map();
  const rows = await tx.select({ id: reconSourceUses.sourceId, grace: min(reconSourceUses.graceMinutes), deadline: min(reconSourceUses.deadline) }).from(reconSourceUses)
    .where(inArray(reconSourceUses.sourceId, sourceIds)).groupBy(reconSourceUses.sourceId);
  return new Map(rows.map((r) => [r.id, { graceMinutes: r.grace, deadline: r.deadline }]));
}
