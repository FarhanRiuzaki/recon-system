// A report's history (DEC-072): the space's report files, newest first, a report's with `report`, filtered by Final /
// Not final and status. Never a Test's sample.
import { mayDo } from "@starterkit/shared/spaces";
import { rm, stat } from "node:fs/promises";
import type { FacetsDto, Page } from "@starterkit/shared/contracts/common";
import type { ReportFileDto, ReportFileListQuery } from "@starterkit/shared/contracts/reports";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { config } from "../../kernel/config";
import type { InTx } from "../../kernel/db";
import { ApiError, notFound } from "../../kernel/errors";
import { spaceRoot } from "../../kernel/inbox-root";
import { enqueue, QUEUES } from "../../kernel/jobs";
import { countN, facetOf, one, pageQuery, sortSql } from "../../kernel/pagination";
import { recordActivity } from "../audit";
import type { Ctx } from "../auth";
import { spaces } from "../spaces";
import { fileDtos, fileOnDisk, listedFiles, reportsDirOf } from "./make";
import { reportFiles, reports, reportTemplates, reportVersions } from "./schema";

type FileRow = typeof reportFiles.$inferSelect;
import { inSpace } from "./service";

export function fileWhere(spaceId: string, q: Omit<ReportFileListQuery, "page" | "pageSize">, except?: "final" | "status"): SQL | undefined {
  const pick = <T,>(k: string, v: T | undefined) => (k === except ? undefined : v);
  return and(
    listedFiles(spaceId),
    q.report ? eq(reportFiles.reportId, q.report) : undefined,
    pick("final", q.final?.length === 1 ? eq(reportFiles.final, q.final[0] === "final") : undefined),
    pick("status", q.status?.length ? inArray(reportFiles.status, q.status) : undefined),
  );
}

export function filePage(ctx: Ctx, q: ReportFileListQuery): Promise<Page<ReportFileDto>> {
  return inSpace(ctx, async (tx, spaceId) => {
    const where = fileWhere(spaceId, q);
    const page = await pageQuery({
      rows: tx.select().from(reportFiles).where(where).$dynamic(), count: tx.select(one).from(reportFiles).where(where).$dynamic(),
      orderBy: sortSql(q.sort, { madeAt: reportFiles.createdAt, from: reportFiles.fromDate }, "-madeAt", reportFiles.id), query: q, map: (r) => r, on: tx,
    });
    return { ...page, items: await fileDtos(tx, spaceId, page.items) };
  });
}

/** GET …/reports/files/facets: files per Final / Not final and status, each with the other filter applied. */
export function fileFacets(ctx: Ctx, q: Omit<ReportFileListQuery, "page" | "pageSize">): Promise<FacetsDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const final = sql<string>`case when ${reportFiles.final} then 'final' else 'not_final' end`;
    const [f, s] = await Promise.all([
      tx.select({ v: final, n: countN }).from(reportFiles).where(fileWhere(spaceId, q, "final")).groupBy(final),
      tx.select({ v: reportFiles.status, n: countN }).from(reportFiles).where(fileWhere(spaceId, q, "status")).groupBy(reportFiles.status),
    ]);
    return { final: facetOf(f), status: facetOf(s) };
  });
}

async function ownFile(tx: InTx, spaceId: string, id: string): Promise<FileRow> {
  const [f] = await tx.select().from(reportFiles).where(and(listedFiles(spaceId), eq(reportFiles.id, id)));
  if (!f) throw notFound("report file");
  return f;
}

/** GET …/reports/files/:id. */
export function fileDetail(ctx: Ctx, id: string): Promise<ReportFileDto> {
  return inSpace(ctx, async (tx, spaceId) => (await fileDtos(tx, spaceId, [await ownFile(tx, spaceId, id)]))[0]!);
}

/**
 * GET …/files/:id/download (a masked file) and …/download-full (a file with full customer data, a route of its own so
 * its guard is the narrower role list): the stored bytes as an attachment, an activity entry per download (what file,
 * never its rows).
 */
export async function downloadReport(ctx: Ctx, id: string, full: boolean): Promise<Response> {
  const { f, dir } = await inSpace(ctx, async (tx, spaceId) => {
    const f = await ownFile(tx, spaceId, id);
    if (f.status === "removed") throw new ApiError("invalid_state", `This report was removed after ${config().REPORT_RETENTION_DAYS} days.`);
    if (f.status !== "ready") throw new ApiError("invalid_state", "This report isn't ready yet.");
    if ((f.masking === "full") !== full) throw new ApiError("forbidden", full ? "This report holds masked customer data: download it with Download." : "This report holds full customer data: a space admin, a reviewer or a config checker downloads it.");
    const [s] = await tx.select({ code: spaces.code }).from(spaces).where(eq(spaces.id, spaceId));
    const [t] = await tx.select({ name: reports.name }).from(reports).where(and(eq(reports.spaceId, spaceId), eq(reports.id, f.reportId!)));
    const [v] = await tx.select({ version: reportVersions.version }).from(reportVersions).where(and(eq(reportVersions.spaceId, spaceId), eq(reportVersions.id, f.versionId)));
    const dir = await reportsDirOf(config().INBOX_ROOTS, s!.code, false);
    if (!(await stat(fileOnDisk(dir, f)).catch(() => null))?.isFile()) throw new ApiError("invalid_state", "The report's file is missing on the server. Make it again.");
    await recordActivity(tx, ctx, { action: "report.download", target: { type: "report", id: f.reportId!, label: t?.name ?? "" }, after: { fileId: f.id, version: v?.version ?? null, from: f.fromDate, to: f.toDate, format: f.format, masking: f.masking, sha256: f.sha256 } });
    return { f, dir };
  });
  const p = fileOnDisk(dir, f);
  const type = f.format === "csv" ? "text/csv; charset=utf-8" : f.format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return new Response(Bun.file(p).stream(), { headers: { "Content-Type": type, "Content-Disposition": `attachment; filename="${f.fileName}"`, "Cache-Control": "no-store" } });
}

/** POST …/files/:id/retry: a failed file queued again (same row, same version). */
export function retryFile(ctx: Ctx, id: string): Promise<ReportFileDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const f = await ownFile(tx, spaceId, id);
    if (f.status !== "failed") throw new ApiError("invalid_state", "Only a report that failed can be made again.");
    const [row] = await tx.update(reportFiles).set({ status: "queued", progress: 0, error: null, updatedAt: sql`now()` }).where(eq(reportFiles.id, f.id)).returning() as [FileRow];
    await enqueue(QUEUES.reportsMake, { spaceId, fileId: f.id }, { key: `${f.id}:${Date.now()}`, tx });
    const [t] = await tx.select({ name: reports.name }).from(reports).where(and(eq(reports.spaceId, spaceId), eq(reports.id, f.reportId!)));
    await recordActivity(tx, ctx, { action: "report.make", target: { type: "report", id: f.reportId!, label: t?.name ?? "" }, after: { fileId: f.id, version: null, from: f.fromDate, to: f.toDate, format: f.format, masking: f.masking, retry: true } });
    return (await fileDtos(tx, spaceId, [row]))[0]!;
  });
}

/** GET …/reports/samples/:id: a Test's sample file, for its maker only (404 for anyone else). */
export async function downloadSample(ctx: Ctx, id: string): Promise<Response> {
  const { f, dir } = await inSpace(ctx, async (tx, spaceId) => {
    const [f] = await tx.select().from(reportFiles).where(and(eq(reportFiles.spaceId, spaceId), eq(reportFiles.id, id), eq(reportFiles.sample, true), eq(reportFiles.askedBy, ctx.user.id)));
    if (!f) throw notFound("sample");
    // a sample with full customer data: its maker held the permission when it was made, and must still
    if (f.masking === "full" && !mayDo(ctx.space!.can, "downloadFullReports")) throw new ApiError("forbidden", "This sample holds full customer data: downloading it takes the permission to download full customer data.");
    if (f.status !== "ready") throw new ApiError("invalid_state", f.status === "failed" ? f.error ?? "The sample failed." : "The sample isn't ready yet.");
    const [s] = await tx.select({ code: spaces.code }).from(spaces).where(eq(spaces.id, spaceId));
    return { f, dir: await reportsDirOf(config().INBOX_ROOTS, s!.code, true) };
  });
  return new Response(Bun.file(fileOnDisk(dir, f)).stream(), { headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="sample-${f.fileName}"`, "Cache-Control": "no-store" } });
}

/** GET …/reports/samples/:id/state: a Test's sample as it is made (its maker only), so the Test shows the link once ready. */
export function sampleState(ctx: Ctx, id: string): Promise<{ status: string; error: string | null }> {
  return inSpace(ctx, async (tx, spaceId) => {
    const [f] = await tx.select({ status: reportFiles.status, error: reportFiles.error }).from(reportFiles)
      .where(and(eq(reportFiles.spaceId, spaceId), eq(reportFiles.id, id), eq(reportFiles.sample, true), eq(reportFiles.askedBy, ctx.user.id)));
    if (!f) throw notFound("sample");
    return f;
  });
}

/**
 * DELETE …/templates/:id: the design and its versions, while no report uses it (a report keeps its design: that one is
 * retired instead). Its row is locked first, as createReport locks it, so a report added at the same moment either is
 * there to refuse this or finds no design. A Test's samples go with it, their files too.
 */
export async function deleteTemplate(ctx: Ctx, id: string): Promise<{ ok: true }> {
  const gone = await inSpace(ctx, async (tx, spaceId) => {
    const [t] = await tx.select().from(reportTemplates).where(and(eq(reportTemplates.spaceId, spaceId), eq(reportTemplates.id, id))).for("update");
    if (!t) throw notFound("report design");
    const [used] = await tx.select(one).from(reports).where(and(eq(reports.spaceId, spaceId), eq(reports.templateId, t.id))).limit(1);
    if (used) throw new ApiError("invalid_state", "A report uses this report design. Retire it instead, or delete the report first.");
    const files = await tx.select({ id: reportFiles.id, format: reportFiles.format }).from(reportFiles).where(and(eq(reportFiles.spaceId, spaceId), eq(reportFiles.templateId, t.id)));
    const [s] = await tx.select({ code: spaces.code }).from(spaces).where(eq(spaces.id, spaceId));
    await tx.delete(reportTemplates).where(eq(reportTemplates.id, t.id));
    await recordActivity(tx, ctx, { action: "report.template.delete", target: { type: "report", id: t.id, label: t.name }, before: { name: t.name, configId: t.configId } });
    return { samples: files, space: s?.code ?? "" };
  });
  // after the commit: the samples' files (the janitor's sweep only knows files that still have a row)
  if (gone.samples.length && spaceRoot(config().INBOX_ROOTS, gone.space)) {
    const dir = await reportsDirOf(config().INBOX_ROOTS, gone.space, true).catch(() => null);
    if (dir) await Promise.all(gone.samples.map((f) => rm(fileOnDisk(dir, f), { force: true }).catch(() => undefined)));
  }
  return { ok: true as const };
}
