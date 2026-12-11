// Report databases (DEC-072 stage 4, owner 11 Dec 2026): the databases of a space its report designs look values up
// in. Registered by who may connect the space to a database (`source.connect`); a designer picks one by name and sees
// its server only with `source.connect` or `source.lookup_servers`. The secret (host, port, database, user, password)
// is encrypted with DATA_ENCRYPTION_KEY and never answered nor logged. Nothing but a checked SELECT is ever sent to
// one (lookups.ts): the DWH and every other database stay read-only.
import type { Page } from "@starterkit/shared/contracts/common";
import type { ReportDatabaseBody, ReportDatabaseDto, ReportDatabaseListQuery, ReportDatabaseTestBody } from "@starterkit/shared/contracts/reports";
import type { ConnectionTestDto } from "@starterkit/shared/contracts/sources";
import type { LookupEngine } from "@starterkit/shared/lookups";
import { mayDo } from "@starterkit/shared/spaces";
import { and, eq, inArray, sql } from "drizzle-orm";
import { decryptSecret, encryptSecret } from "../../kernel/crypto";
import type { InTx } from "../../kernel/db";
import { ApiError, isUniqueViolation, notFound } from "../../kernel/errors";
import { likeEscape, one, pageQuery, sortSql } from "../../kernel/pagination";
import { recordActivity } from "../audit";
import type { Ctx } from "../auth";
import type { Secret } from "../ingest";
import { testDatabase } from "../sources";
import { reportDatabases, reportTemplates, reportVersions } from "./schema";
import { inSpace } from "./service";

export type DatabaseRow = typeof reportDatabases.$inferSelect;
type Options = ReportDatabaseDto["options"];
const NOW = sql`now()`;
const target = (d: { id: string; name: string }) => ({ type: "report_database", id: d.id, label: d.name });
export const databaseSecret = (r: Pick<DatabaseRow, "secretEnc">): Secret => JSON.parse(decryptSecret(r.secretEnc)) as Secret;
const SERVER = ["host", "port", "database", "user"] as const;
const serverOf = (s: Secret) => ({ host: s.host, port: s.port, database: s.database, user: s.user });
const seesServers = (ctx: Ctx) => !!ctx.space && (mayDo(ctx.space.can, "connectSource") || mayDo(ctx.space.can, "viewLookupServers"));
/** The versions that still read: a draft being edited and the active one. */
const LIVE = ["draft", "active"];
// the parameter is cast through text: bound straight to jsonb the driver sends it as a JSON string, which contains nothing
const reads = (id: string) => sql`${reportVersions.spec} -> 'lookups' @> (${JSON.stringify([{ database: id }])}::text)::jsonb`;

async function ownDatabase(tx: InTx, spaceId: string, id: string, lock = false): Promise<DatabaseRow> {
  const q = tx.select().from(reportDatabases).where(and(eq(reportDatabases.spaceId, spaceId), eq(reportDatabases.id, id)));
  const [d] = await (lock ? q.for("update") : q);
  if (!d) throw notFound("database");
  return d;
}

/** The designs (by name) whose draft or active version looks up in database `id`. */
async function designsOn(tx: InTx, spaceId: string, id: string): Promise<string[]> {
  const rows = await tx.selectDistinct({ name: reportTemplates.name }).from(reportVersions)
    .innerJoin(reportTemplates, and(eq(reportTemplates.spaceId, reportVersions.spaceId), eq(reportTemplates.id, reportVersions.templateId)))
    .where(and(eq(reportVersions.spaceId, spaceId), inArray(reportVersions.status, LIVE), reads(id))).orderBy(reportTemplates.name);
  return rows.map((r) => r.name);
}

async function dtos(tx: InTx, ctx: Ctx, spaceId: string, rows: DatabaseRow[]): Promise<ReportDatabaseDto[]> {
  const shown = seesServers(ctx);
  const out: ReportDatabaseDto[] = [];
  for (const r of rows) {
    out.push({
      id: r.id, name: r.name, engine: r.engine as LookupEngine, options: r.options as Options,
      ...(shown ? { server: serverOf(databaseSecret(r)) } : {}), designs: (await designsOn(tx, spaceId, r.id)).length, updatedAt: r.updatedAt.toISOString(),
    });
  }
  return out;
}

const SORT = { name: reportDatabases.name, updatedAt: reportDatabases.updatedAt };

/** GET …/reports/databases: the space's report databases by name. */
export function listDatabases(ctx: Ctx, q: ReportDatabaseListQuery): Promise<Page<ReportDatabaseDto>> {
  return inSpace(ctx, async (tx, spaceId) => {
    const like = q.q?.trim() ? `%${likeEscape(q.q.trim())}%` : null;
    const where = and(eq(reportDatabases.spaceId, spaceId), like ? sql`${reportDatabases.name} ilike ${like}` : undefined);
    const page = await pageQuery({
      rows: tx.select().from(reportDatabases).where(where).$dynamic(), count: tx.select(one).from(reportDatabases).where(where).$dynamic(),
      orderBy: sortSql(q.sort, SORT, "name", reportDatabases.id), query: q, map: (r) => r, on: tx,
    });
    return { ...page, items: await dtos(tx, ctx, spaceId, page.items) };
  });
}

const nameTaken = () => new ApiError("duplicate", "A database of this space has that name already.");
const typedSecret = (b: ReportDatabaseTestBody): Secret => ({ host: b.host, port: b.port, database: b.database, user: b.user, password: b.password ?? "" });
const sameServer = (engine: string, a: Secret, b: ReportDatabaseTestBody) => engine === b.engine && SERVER.every((k) => a[k] === b[k]);
const typeAgain = () => new ApiError("bad_request", "Type the password again: the saved one goes only to the server, database and user it was saved for.");
const tlsOff = (b: ReportDatabaseTestBody) => (b.options.tls ? {} : { tlsOff: true });

/** POST …/reports/databases: a new database; its password is needed. The entry never carries the secret. */
export function createDatabase(ctx: Ctx, b: ReportDatabaseBody): Promise<ReportDatabaseDto> {
  if (!b.password) throw new ApiError("bad_request", "Enter the password.");
  return inSpace(ctx, async (tx, spaceId) => {
    const [row] = await tx.insert(reportDatabases).values({ id: Bun.randomUUIDv7(), spaceId, name: b.name, engine: b.engine, options: b.options, secretEnc: encryptSecret(JSON.stringify(typedSecret(b))), updatedBy: ctx.user.id })
      .returning() as [DatabaseRow];
    await recordActivity(tx, ctx, { action: "report.database.create", target: target(row), after: { name: b.name, engine: b.engine, ...serverOf(typedSecret(b)), options: b.options, ...tlsOff(b) } });
    return (await dtos(tx, ctx, spaceId, [row]))[0]!;
  }).catch((e) => { throw isUniqueViolation(e) ? nameTaken() : e; });
}

/**
 * PATCH …/reports/databases/:id: its name and settings. A password left out keeps the stored one, but only for the
 * same engine, server, database and user. One entry with what changed (`password: true` when replaced).
 */
export function updateDatabase(ctx: Ctx, id: string, b: ReportDatabaseBody): Promise<ReportDatabaseDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const cur = await ownDatabase(tx, spaceId, id, true);
    const stored = databaseSecret(cur);
    if (!b.password && !sameServer(cur.engine, stored, b)) throw typeAgain();
    const next: Secret = { ...typedSecret(b), password: b.password || stored.password };
    const was = { name: cur.name, engine: cur.engine, ...serverOf(stored), options: cur.options as Options };
    const now = { name: b.name, engine: b.engine, ...serverOf(next), options: b.options };
    const changed = (Object.keys(now) as (keyof typeof now)[]).filter((k) => JSON.stringify(was[k]) !== JSON.stringify(now[k]));
    if (!changed.length && !b.password) return (await dtos(tx, ctx, spaceId, [cur]))[0]!;
    const [row] = await tx.update(reportDatabases).set({ name: b.name, engine: b.engine, options: b.options, secretEnc: encryptSecret(JSON.stringify(next)), updatedAt: NOW, updatedBy: ctx.user.id })
      .where(eq(reportDatabases.id, cur.id)).returning() as [DatabaseRow];
    const pick = (o: Record<string, unknown>) => Object.fromEntries(changed.map((k) => [k, o[k]]));
    await recordActivity(tx, ctx, { action: "report.database.update", target: target(row), before: pick(was), after: { ...pick(now), ...(b.password ? { password: true } : {}) } });
    return (await dtos(tx, ctx, spaceId, [row]))[0]!;
  }).catch((e) => { throw isUniqueViolation(e) ? nameTaken() : e; });
}

/** DELETE …/reports/databases/:id: while no design's draft or active version looks up in it. */
export function deleteDatabase(ctx: Ctx, id: string): Promise<{ ok: true }> {
  return inSpace(ctx, async (tx, spaceId) => {
    const d = await ownDatabase(tx, spaceId, id, true);
    const used = await designsOn(tx, spaceId, d.id);
    if (used.length) throw new ApiError("invalid_state", `${used.length === 1 ? `The report design “${used[0]}” looks` : `${used.length} report designs look`} values up in this database. Remove the lookup from ${used.length === 1 ? "it" : "them"} first.`);
    await tx.delete(reportDatabases).where(eq(reportDatabases.id, d.id));
    await recordActivity(tx, ctx, { action: "report.database.delete", target: target(d), before: { name: d.name, engine: d.engine, ...serverOf(databaseSecret(d)) } });
    return { ok: true as const };
  });
}

/**
 * POST …/reports/databases/test: connects as typed and runs SELECT 1, as a source connection's test (its sentences,
 * its log line, its 20 a minute per user); the password left out is that of `id`, for the same settings only.
 */
export async function testDatabaseAsTyped(ctx: Ctx, b: ReportDatabaseTestBody): Promise<ConnectionTestDto> {
  const secret = typedSecret(b);
  if (!secret.password) {
    if (!b.id) throw new ApiError("bad_request", "Enter the password.");
    const cur = await inSpace(ctx, (tx, spaceId) => ownDatabase(tx, spaceId, b.id!));
    const stored = databaseSecret(cur);
    if (!sameServer(cur.engine, stored, b)) throw typeAgain();
    secret.password = stored.password;
  }
  return testDatabase(ctx, { engine: b.engine, secret, options: b.options });
}

/** The databases `ids` of the space (a design's lookups), by id. */
export async function databasesById(tx: InTx, spaceId: string, ids: string[]): Promise<Map<string, DatabaseRow>> {
  if (!ids.length) return new Map();
  const rows = await tx.select().from(reportDatabases).where(and(eq(reportDatabases.spaceId, spaceId), inArray(reportDatabases.id, ids)));
  return new Map(rows.map((r) => [r.id, r]));
}
