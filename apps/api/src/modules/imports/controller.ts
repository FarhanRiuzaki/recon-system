// /v1/imports*. Query 400 → guard 401/403 → body 400 → 404 → rules → change → activity (the last ones in service.ts).
import { Elysia } from "elysia";
import { ImportCheckListQuery, ImportConnectionBody, ImportConnectionTestBody, ImportAddColumnBody, ImportDateBody, ImportDedupeBody, ImportFeedBody, ImportPreviewBody, ImportPreviewSpecBody, ImportReleaseBody, ImportRunBody, ImportRunPlanQuery, ImportSchedulerBody, ImportFeedListQuery, ImportFeedPatchBody, ImportFileConnectionBody, ImportFileDetectBody, ImportFileMembersBody, ImportFilePreviewBody, ImportFileTestBody, ImportHistoryListQuery, ImportFeedMonitorQuery, ImportMonitorFeedQuery, ImportMonitorReconQuery, ImportMonitorSectionQuery, ImportRunListQuery } from "@starterkit/shared/contracts/imports";
import { ImportReportSampleQuery } from "@starterkit/shared/contracts/import-report";
import { ApiError, notFound } from "../../kernel/errors";
import { body, idParam } from "../../kernel/parse";
import { guard } from "../auth";
import { release, rerunDate, retryDate, runNow, runPlan, setScheduler } from "./actions";
import { hostConnection, saveHostConnection, testConnection } from "./connections";
import { detectFile, detectReportFile, feedConnection, listMembers, saveFeedConnection, testFileServer } from "./file-connections";
import { checkPage, feedDate, historyPage, runPage } from "./monitor";
import { feedListFacets, feedListPage, feedMonitor, issues, monitoring, reconFacets, reconPage, sections, watchedFeed } from "./monitoring";
import { preview } from "./preview";
import { detectReportUpload } from "./report-sample";
import {
  addFeedColumn, adoptFeedTable, changeFeedDedupe, createFeed, createFeedTable, deleteFeed, feedById, feedPage, prepareFeedMembers, prepareFeedTable, tableDdl, tableStatus, updateFeed,
} from "./service";
import { checkSpec } from "./spec-check";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A path date (YYYY-MM-DD, a real day), else 404 like a path id that is not a UUID. */
function dateParam(d: string): string {
  const t = Date.parse(`${d}T00:00:00Z`);
  if (!ISO_DATE.test(d) || Number.isNaN(t) || !new Date(t).toISOString().startsWith(d)) throw notFound("date");
  return d;
}

/**
 * The routes of /v1/imports* (global: import.view reads, import.manage changes). Monitoring and its badge open with
 * monitoring.view too, held through a role in any space: then only the feeds of one's spaces' recons (monitoring.ts).
 */
export const importsController = () =>
  new Elysia()
    .use(guard)
    /** The grid Monitoring showed before DEC-067 (kept until the web switches): every feed by its last MONITOR_DAYS MIS dates. */
    /** Monitoring by exception (DEC-067): D-1 at a glance, Needs attention, Connections (409 when staging isn't set up). */
    .get("/v1/imports/monitoring", ({ ctx }) => monitoring(ctx), { guard: "monitoring.view" })
    /** The recons the caller may see that read a feed, grouped by Recon category, paged over recons; and their filter counts. */
    .get("/v1/imports/monitoring/recons", ({ ctx, query }) => reconPage(ctx, query), { query: ImportMonitorReconQuery, guard: "monitoring.view" })
    .get("/v1/imports/monitoring/recons/facets", ({ ctx, query }) => reconFacets(ctx, query), { query: ImportMonitorReconQuery, guard: "monitoring.view" })
    // every feed, flat (Monitoring "By feed")
    .get("/v1/imports/monitoring/by-feed", ({ ctx, query }) => feedListPage(ctx, query), { query: ImportMonitorFeedQuery, guard: "monitoring.view" })
    .get("/v1/imports/monitoring/by-feed/facets", ({ ctx, query }) => feedListFacets(ctx, query), { query: ImportMonitorFeedQuery, guard: "monitoring.view" })
    /** The feeds outside those recons: Not in a recon you can see, No source reads it yet. */
    .get("/v1/imports/monitoring/feeds", ({ ctx, query }) => sections(ctx, query), { query: ImportMonitorSectionQuery, guard: "monitoring.view" })
    /** One feed's page: its month calendar, punctuality and recons. */
    .get("/v1/imports/monitoring/feeds/:id", ({ ctx, params, query }) => feedMonitor(ctx, idParam(params.id, "import feed"), query), { query: ImportFeedMonitorQuery, guard: "monitoring.view" })
    /** The Monitoring badge: how many Needs attention items there are. */
    .get("/v1/imports/issues", ({ ctx }) => issues(ctx), { guard: "monitoring.view" })
    /** The host connection every host feed reads the DWH through (never its password). */
    .get("/v1/imports/connections/host", () => hostConnection(), { guard: "import.view" })
    .put("/v1/imports/connections/host", async (c) => saveHostConnection(c.ctx, await body(c, ImportConnectionBody)), { guard: "import.manage" })
    .post("/v1/imports/connections/host/test", ({ ctx }) => testConnection(ctx, null), { guard: "import.manage" })
    .post("/v1/imports/connections/test", async (c) => testConnection(c.ctx, await body(c, ImportConnectionTestBody)), { guard: "import.manage" })
    /** A new file feed's server as typed (spec 2026-12-01 §4): connect and list the location's folder; read the date's file as a sample. */
    .post("/v1/imports/file-connections/test", async (c) => testFileServer(c.ctx, null, await body(c, ImportFileTestBody)), { guard: "import.manage" })
    .post("/v1/imports/file-detect", async (c) => detectFile(c.ctx, null, await body(c, ImportFileDetectBody)), { guard: "import.manage" })
    /** The date's file read as a print report's sample, and how detect proposes to read it (spec 2026-12-01 §7.2; card numbers in full). */
    .post("/v1/imports/file-detect/report", async (c) => detectReportFile(c.ctx, null, await body(c, ImportFileDetectBody)), { guard: "import.manage" })
    /** A zip package's members on the date (spec 2026-12-01 §6): names, sizes, times, which the member pattern picks. */
    .post("/v1/imports/file-members", async (c) => listMembers(c.ctx, null, await body(c, ImportFileMembersBody)), { guard: "import.manage" })
    /** A report sample picked on the computer: the raw bytes (≤ REPORT_UPLOAD_MAX, a big file's head and tail), detected, nothing kept. */
    .post("/v1/imports/report-sample", (c) => {
      const h = c.request.headers;
      return detectReportUpload(c.ctx, h.get("x-file-name"), h.get("content-length"), c.query, c.request.body);
    }, { query: ImportReportSampleQuery, guard: "import.manage" })
    /** One page of feeds, name A–Z unless `sort` says otherwise; `q` matches the name. */
    .get("/v1/imports/feeds", ({ query }) => feedPage(query), { query: ImportFeedListQuery, guard: "import.view" })
    .post("/v1/imports/feeds", async (c) => {
      const b = await body(c, ImportFeedBody);
      checkSpec(b.spec);
      const f = await createFeed(c.ctx, b);
      c.set.status = 201;
      return f;
    }, { guard: "import.manage" })
    .get("/v1/imports/feeds/:id", async ({ params }) => {
      const f = await feedById(idParam(params.id, "import feed"));
      if (!f) throw notFound("import feed");
      return f;
    }, { guard: "import.view" })
    /** A spec as edited (not saved): one of its query cards read on one MIS date, nothing written. */
    .post("/v1/imports/feeds/preview", async (c) => {
      const b = await body(c, ImportPreviewSpecBody);
      checkSpec(b.spec);
      return preview(c.ctx, b.spec, b.date, b.queryId, { typed: b.connection });
    }, { guard: "import.manage" })
    /** The saved feed: one of its query cards read on one MIS date, nothing written. */
    .post("/v1/imports/feeds/:id/preview", async (c) => {
      const b = await body(c, ImportPreviewBody);
      const f = await feedById(idParam(c.params.id, "import feed"));
      if (!f) throw notFound("import feed");
      // a file's rows hold card numbers in full (spec 2026-12-01 §10): they are read through …/file-preview, import.manage
      if (f.spec.kind === "file") throw new ApiError("invalid_state", "A file's rows hold card numbers in full, so only someone who manages imports reads them (the feed's File tab).");
      return preview(c.ctx, f.spec, b.date, b.queryId, { feedId: f.id });
    }, { guard: "import.view" })
    /** A file feed's date read through its saved server (its spec as edited, or saved), nothing written: import.manage. */
    .post("/v1/imports/feeds/:id/file-preview", async (c) => {
      const b = await body(c, ImportFilePreviewBody);
      const f = await feedById(idParam(c.params.id, "import feed"));
      if (!f) throw notFound("import feed");
      if (f.spec.kind !== "file") throw new ApiError("invalid_state", "Only a file feed reads a file: preview a host feed's query instead.");
      if (b.spec) checkSpec(b.spec);
      return preview(c.ctx, b.spec ?? f.spec, b.date, undefined, { feedId: f.id, zipPassword: b.zipPassword, saved: f.spec.kind === "file" ? f.spec.location : undefined });
    }, { guard: "import.manage" })
    /** A file feed's own server (never its secret): read, save (its host key pinned), test, and its date's file read as a sample. */
    .get("/v1/imports/feeds/:id/connection", ({ params }) => feedConnection(idParam(params.id, "import feed")), { guard: "import.view" })
    .put("/v1/imports/feeds/:id/connection", async (c) => {
      const b = await body(c, ImportFileConnectionBody);
      return saveFeedConnection(c.ctx, idParam(c.params.id, "import feed"), b);
    }, { guard: "import.manage" })
    .post("/v1/imports/feeds/:id/connection/test", async (c) => {
      const b = await body(c, ImportFileTestBody);
      return testFileServer(c.ctx, idParam(c.params.id, "import feed"), b);
    }, { guard: "import.manage" })
    .post("/v1/imports/feeds/:id/detect", async (c) => {
      const b = await body(c, ImportFileDetectBody);
      return detectFile(c.ctx, idParam(c.params.id, "import feed"), b);
    }, { guard: "import.manage" })
    .post("/v1/imports/feeds/:id/detect/report", async (c) => {
      const b = await body(c, ImportFileDetectBody);
      return detectReportFile(c.ctx, idParam(c.params.id, "import feed"), b);
    }, { guard: "import.manage" })
    .post("/v1/imports/feeds/:id/members", async (c) => {
      const b = await body(c, ImportFileMembersBody);
      return listMembers(c.ctx, idParam(c.params.id, "import feed"), b);
    }, { guard: "import.manage" })
    /** The target table: the DDL Create would run, Create, Adopt an existing one, add one nullable column. */
    .get("/v1/imports/feeds/:id/table/ddl", ({ params }) => tableDdl(idParam(params.id, "import feed")), { guard: "import.view" })
    .post("/v1/imports/feeds/:id/table", async ({ ctx, params, set }) => {
      const f = await createFeedTable(ctx, idParam(params.id, "import feed"));
      set.status = 201;
      return f;
    }, { guard: "import.manage" })
    .post("/v1/imports/feeds/:id/table/adopt", ({ ctx, params }) => adoptFeedTable(ctx, idParam(params.id, "import feed")), { guard: "import.manage" })
    .post("/v1/imports/feeds/:id/table/columns", async (c) => {
      const b = await body(c, ImportAddColumnBody);
      return addFeedColumn(c.ctx, idParam(c.params.id, "import feed"), b);
    }, { guard: "import.manage" })
    /** Revisions (spec 2026-11-30 §8): whether the table is prepared, Prepare for revisions, Change dedupe key. */
    .get("/v1/imports/feeds/:id/table/status", ({ params }) => tableStatus(idParam(params.id, "import feed")), { guard: "import.view" })
    .post("/v1/imports/feeds/:id/table/revisions", ({ ctx, params }) => prepareFeedTable(ctx, idParam(params.id, "import feed")), { guard: "import.manage" })
    /** A zip package's table (spec 2026-12-01 §6): Prepare for zip members adds source_member. */
    .post("/v1/imports/feeds/:id/table/members", ({ ctx, params }) => prepareFeedMembers(ctx, idParam(params.id, "import feed")), { guard: "import.manage" })
    .put("/v1/imports/feeds/:id/table/dedupe", async (c) => {
      const b = await body(c, ImportDedupeBody);
      return changeFeedDedupe(c.ctx, idParam(c.params.id, "import feed"), b);
    }, { guard: "import.manage" })
    /** The scheduler and the manual actions. */
    .post("/v1/imports/feeds/:id/scheduler", async (c) => {
      const b = await body(c, ImportSchedulerBody);
      return setScheduler(c.ctx, idParam(c.params.id, "import feed"), b.on);
    }, { guard: "import.manage" })
    .get("/v1/imports/feeds/:id/run-plan", ({ params, query }) => runPlan(idParam(params.id, "import feed"), query), { query: ImportRunPlanQuery, guard: "import.manage" })
    .post("/v1/imports/feeds/:id/run", async (c) => {
      const b = await body(c, ImportRunBody);
      const started = await runNow(c.ctx, idParam(c.params.id, "import feed"), b);
      c.set.status = 202;
      return started;
    }, { guard: "import.manage" })
    .post("/v1/imports/feeds/:id/rerun", async (c) => {
      const b = await body(c, ImportDateBody);
      return rerunDate(c.ctx, idParam(c.params.id, "import feed"), b);
    }, { guard: "import.manage" })
    .post("/v1/imports/feeds/:id/retry", async (c) => {
      const b = await body(c, ImportDateBody);
      return retryDate(c.ctx, idParam(c.params.id, "import feed"), b);
    }, { guard: "import.manage" })
    .post("/v1/imports/feeds/:id/release", async (c) => {
      const b = await body(c, ImportReleaseBody);
      return release(c.ctx, idParam(c.params.id, "import feed"), b);
    }, { guard: "import.manage" })
    .get("/v1/imports/feeds/:id/dates/:date", async ({ ctx, params }) => feedDate(await watchedFeed(ctx, idParam(params.id, "import feed")), dateParam(params.date)), { guard: "monitoring.view" })
    .get("/v1/imports/feeds/:id/history", async ({ ctx, params, query }) => historyPage(await watchedFeed(ctx, idParam(params.id, "import feed")), query), { query: ImportHistoryListQuery, guard: "monitoring.view" })
    .get("/v1/imports/feeds/:id/runs", async ({ ctx, params, query }) => runPage(await watchedFeed(ctx, idParam(params.id, "import feed")), query), { query: ImportRunListQuery, guard: "monitoring.view" })
    .get("/v1/imports/feeds/:id/checks", async ({ ctx, params, query }) => checkPage(await watchedFeed(ctx, idParam(params.id, "import feed")), query), { query: ImportCheckListQuery, guard: "monitoring.view" })
    .patch("/v1/imports/feeds/:id", async (c) => {
      const b = await body(c, ImportFeedPatchBody);
      if (b.spec) checkSpec(b.spec);
      return updateFeed(c.ctx, idParam(c.params.id, "import feed"), b);
    }, { guard: "import.manage" })
    .delete("/v1/imports/feeds/:id", async ({ ctx, params }) => {
      await deleteFeed(ctx, idParam(params.id, "import feed"));
      return { ok: true };
    }, { guard: "import.manage" });
