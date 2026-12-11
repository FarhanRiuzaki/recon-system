// Reports (owner 11 Dec 2026, DEC-072): a design put to use under a name. A person adds one, then asks for its file by
// its dates (make.ts requestFile); the files are its history, so a report is deleted only while it has none. Before
// asking, the screen reads each date's state here: whether the recon ran for it and whether it is signed off.
import type { Page } from "@starterkit/shared/contracts/common";
import type { CreateReportBody, RenameReportBody, ReportDatesDto, ReportDatesQuery, ReportDto, ReportListQuery } from "@starterkit/shared/contracts/reports";
import { parseStoredSpec } from "@starterkit/shared/report-spec";
import { and, count, desc, eq, inArray, max, sql } from "drizzle-orm";
import type { InTx } from "../../kernel/db";
import { ApiError, notFound } from "../../kernel/errors";
import { likeEscape, one, pageQuery, sortSql } from "../../kernel/pagination";
import { recordActivity } from "../audit";
import type { Ctx } from "../auth";
import { reconDays, reconRuns } from "../engine";
import { reconConfigs } from "../recon";
import { users } from "../users";
import { checkRange, datesOf } from "./make";
import { failedByReport } from "./delivery";
import { reportDestinations, reportFiles, reports, reportTemplates, reportVersions } from "./schema";
import { inSpace } from "./service";

type ReportRow = typeof reports.$inferSelect;
const NOW = sql`now()`;
const target = (r: { id: string; name: string }) => ({ type: "report", id: r.id, label: r.name });

async function ownReport(tx: InTx, spaceId: string, id: string, lock = false): Promise<ReportRow> {
  const q = tx.select().from(reports).where(and(eq(reports.spaceId, spaceId), eq(reports.id, id)));
  const [r] = await (lock ? q.for("update") : q);
  if (!r) throw notFound("report");
  return r;
}

/** Rows of `reports` as the API answers them: the design's name, state, format and masking, the recon, the newest file. */
async function reportDtos(tx: InTx, spaceId: string, rows: ReportRow[]): Promise<ReportDto[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id), tIds = [...new Set(rows.map((r) => r.templateId))];
  const ts = await tx.select().from(reportTemplates).where(and(eq(reportTemplates.spaceId, spaceId), inArray(reportTemplates.id, tIds)));
  const vs = await tx.select({ templateId: reportVersions.templateId, status: reportVersions.status, spec: reportVersions.spec }).from(reportVersions)
    .where(and(eq(reportVersions.spaceId, spaceId), inArray(reportVersions.templateId, tIds), inArray(reportVersions.status, ["draft", "active"])));
  const cs = await tx.select({ id: reconConfigs.id, name: reconConfigs.name }).from(reconConfigs).where(and(eq(reconConfigs.spaceId, spaceId), inArray(reconConfigs.id, [...new Set(ts.map((t) => t.configId))])));
  const counts = await tx.select({ r: reportFiles.reportId, n: count(), at: max(reportFiles.createdAt) }).from(reportFiles)
    .where(and(eq(reportFiles.spaceId, spaceId), inArray(reportFiles.reportId, ids))).groupBy(reportFiles.reportId);
  // each report's newest file: the one made at its newest time (two in one instant: either)
  const lasts = counts.length ? await tx.select({ r: reportFiles.reportId, at: reportFiles.createdAt, status: reportFiles.status, by: users.name }).from(reportFiles)
    .leftJoin(users, eq(users.id, reportFiles.askedBy))
    .where(and(eq(reportFiles.spaceId, spaceId), inArray(reportFiles.reportId, ids), inArray(reportFiles.createdAt, counts.map((c) => c.at!)))) : [];
  const dIds = [...new Set(rows.flatMap((r) => (r.destinationId ? [r.destinationId] : [])))];
  const ds = dIds.length ? await tx.select({ id: reportDestinations.id, name: reportDestinations.name }).from(reportDestinations).where(and(eq(reportDestinations.spaceId, spaceId), inArray(reportDestinations.id, dIds))) : [];
  const failed = await failedByReport(tx, spaceId, ids);
  return rows.map((r) => {
    const t = ts.find((x) => x.id === r.templateId)!;
    const mine = vs.filter((v) => v.templateId === t.id);
    const active = mine.find((v) => v.status === "active");
    const spec = parseStoredSpec((active ?? mine[0])!.spec);
    const c = counts.find((x) => x.r === r.id);
    const last = c ? lasts.find((l) => l.r === r.id && l.at.getTime() === c.at!.getTime()) : undefined;
    return {
      id: r.id, name: r.name, templateId: t.id, template: t.name, templateStatus: t.retiredAt ? "retired" as const : active ? "active" as const : "draft" as const,
      configId: t.configId, recon: cs.find((x) => x.id === t.configId)?.name ?? "", format: spec.output.format, masking: spec.output.masking,
      files: c?.n ?? 0, last: last ? { at: last.at.toISOString(), by: last.by ?? "Unknown user", status: last.status as NonNullable<ReportDto["last"]>["status"] } : null,
      delivery: { mode: r.mode as ReportDto["delivery"]["mode"], destinationId: r.destinationId, destination: ds.find((d) => d.id === r.destinationId)?.name ?? null, folder: r.folder },
      sendsFailed: failed.get(r.id) ?? 0,
      createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
    };
  });
}

const SORT = { name: reports.name, updatedAt: reports.updatedAt };

/** GET …/reports/items: the space's reports by name (a recon's with `recon`, a design's with `template`). */
export function listReports(ctx: Ctx, q: ReportListQuery): Promise<Page<ReportDto>> {
  return inSpace(ctx, async (tx, spaceId) => {
    const like = q.q?.trim() ? `%${likeEscape(q.q.trim())}%` : null;
    // `delivery=failed`: the reports whose files need someone (a space keeps few of them)
    const attention = q.delivery === "failed" ? [...(await failedByReport(tx, spaceId)).keys()].slice(0, 1000) : null;
    if (attention && !attention.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
    const where = and(eq(reports.spaceId, spaceId), q.template ? eq(reports.templateId, q.template) : undefined,
      q.recon ? eq(reportTemplates.configId, q.recon) : undefined, attention ? inArray(reports.id, attention) : undefined, like ? sql`${reports.name} ilike ${like}` : undefined);
    const join = and(eq(reportTemplates.spaceId, reports.spaceId), eq(reportTemplates.id, reports.templateId));
    const page = await pageQuery({
      rows: tx.select({ r: reports }).from(reports).innerJoin(reportTemplates, join).where(where).$dynamic(),
      count: tx.select(one).from(reports).innerJoin(reportTemplates, join).where(where).$dynamic(),
      orderBy: sortSql(q.sort, SORT, "name", reports.id), query: q, map: (x) => x.r, on: tx,
    });
    return { ...page, items: await reportDtos(tx, spaceId, page.items) };
  });
}

/** POST …/reports/items: a report of a design that isn't retired (it makes files once the design has an active version). */
export function createReport(ctx: Ctx, b: CreateReportBody): Promise<ReportDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    // the design's row is locked: a delete of it at the same moment waits and then finds this report
    const [t] = await tx.select().from(reportTemplates).where(and(eq(reportTemplates.spaceId, spaceId), eq(reportTemplates.id, b.templateId))).for("update");
    if (!t) throw notFound("report design");
    if (t.retiredAt) throw new ApiError("invalid_state", "This report design is retired. Pick another one.");
    const [r] = await tx.insert(reports).values({ id: Bun.randomUUIDv7(), spaceId, templateId: t.id, name: b.name, createdBy: ctx.user.id }).returning() as [ReportRow];
    await recordActivity(tx, ctx, { action: "report.create", target: target(r), after: { name: r.name, templateId: t.id, template: t.name } });
    return (await reportDtos(tx, spaceId, [r]))[0]!;
  });
}

/** GET …/reports/items/:id. */
export function reportDetail(ctx: Ctx, id: string): Promise<ReportDto> {
  return inSpace(ctx, async (tx, spaceId) => (await reportDtos(tx, spaceId, [await ownReport(tx, spaceId, id)]))[0]!);
}

/** PATCH …/reports/items/:id: its name (files made before keep their own names). */
export function renameReport(ctx: Ctx, id: string, b: RenameReportBody): Promise<ReportDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const r = await ownReport(tx, spaceId, id);
    if (b.name === r.name) return (await reportDtos(tx, spaceId, [r]))[0]!;
    const [row] = await tx.update(reports).set({ name: b.name, updatedAt: NOW }).where(eq(reports.id, r.id)).returning() as [ReportRow];
    await recordActivity(tx, ctx, { action: "report.rename", target: target(row), before: { name: r.name }, after: { name: b.name } });
    return (await reportDtos(tx, spaceId, [row]))[0]!;
  });
}

/** DELETE …/reports/items/:id: while no file was ever made for it (its history is the record of what was made). */
export function deleteReport(ctx: Ctx, id: string): Promise<{ ok: true }> {
  return inSpace(ctx, async (tx, spaceId) => {
    const r = await ownReport(tx, spaceId, id, true);
    const [f] = await tx.select(one).from(reportFiles).where(and(eq(reportFiles.spaceId, spaceId), eq(reportFiles.reportId, r.id))).limit(1);
    if (f) throw new ApiError("invalid_state", "Files were made for this report, so it stays as their record.");
    await tx.delete(reports).where(eq(reports.id, r.id));
    await recordActivity(tx, ctx, { action: "report.delete", target: target(r), before: { name: r.name, templateId: r.templateId } });
    return { ok: true as const };
  });
}

/**
 * GET …/reports/items/:id/dates?from=&to=: each date of the range (≤ 92 days), whether a real run of the report's
 * recon that succeeded covers it, and whether it is signed off. The Download dialog warns from it; it refuses nothing.
 */
export function reportDates(ctx: Ctx, id: string, q: ReportDatesQuery): Promise<ReportDatesDto> {
  checkRange(q.from, q.to);
  return inSpace(ctx, async (tx, spaceId) => {
    const r = await ownReport(tx, spaceId, id);
    const [t] = await tx.select({ configId: reportTemplates.configId }).from(reportTemplates).where(and(eq(reportTemplates.spaceId, spaceId), eq(reportTemplates.id, r.templateId)));
    const runs = await tx.select({ from: sql<string>`${reconRuns.dateFrom}::text`, to: sql<string>`${reconRuns.dateTo}::text` }).from(reconRuns)
      .where(and(eq(reconRuns.spaceId, spaceId), eq(reconRuns.configId, t!.configId), eq(reconRuns.status, "succeeded"), sql`${reconRuns.mode} <> 'simulation'`,
        sql`${reconRuns.dateFrom} <= ${q.to}::date`, sql`${reconRuns.dateTo} >= ${q.from}::date`))
      .groupBy(reconRuns.dateFrom, reconRuns.dateTo).orderBy(desc(reconRuns.dateTo)).limit(1000);
    const signed = new Set((await tx.select({ d: sql<string>`${reconDays.businessDate}::text` }).from(reconDays)
      .where(and(eq(reconDays.spaceId, spaceId), eq(reconDays.configId, t!.configId), sql`${reconDays.businessDate} between ${q.from}::date and ${q.to}::date`, sql`${reconDays.signedAt} is not null`))).map((x) => x.d));
    return { dates: datesOf(q.from, q.to).map((date) => ({ date, ran: runs.some((x) => x.from <= date && date <= x.to), final: signed.has(date) })) };
  });
}
