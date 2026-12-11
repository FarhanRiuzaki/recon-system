// Report templates (the report generator, DEC-060; on screen: report designs): any role of the space reads; who may
// edit reports creates designs, renames them, edits, activates and discards drafts, and deletes a design no file was
// made from or retires it. No approval (owner 11 Dec 2026). Reports (DEC-072): who may make files adds a report of a
// design, renames it, asks for its file by dates and deletes it while it has no file. Delivery (stage 3): who may
// deliver reports keeps the space's FTP / SFTP connections, sets a report Manual or Automatic and sends a Final file
// again; any role reads the sends.
import { Elysia } from "elysia";
import { ListQuery } from "@starterkit/shared/contracts/common";
import { ReportDatabaseBody, ReportDatabaseListQuery, ReportDatabaseTestBody, CreateReportBody, CreateReportTemplateBody, GenerateReportBody, RenameReportBody, ReportDeliveryBody, ReportDestinationBody, ReportDestinationListQuery, ReportDestinationTestBody, ReportSendListQuery, SendReportFileBody, RenameReportTemplateBody, ReportDatesQuery, ReportFileListQuery, ReportListQuery, ReportTemplateListQuery, SaveReportVersionBody, TestReportBody, ReportPreviewBody, ReportDraftPreviewBody, ReportFieldsQuery } from "@starterkit/shared/contracts/reports";
import { SPACE_ACTION } from "@starterkit/shared/spaces";
import { body, idParam } from "../../kernel/parse";
import { guard } from "../auth";
import {
  createTemplate, discardDraft, listTemplates, listVersions, newDraft, renameTemplate, retireTemplate, saveDraft, submitVersion, templateDetail, templateFields,
} from "./service";
import { previewReport, requestFile, testFile } from "./make";
import { createDatabase, deleteDatabase, listDatabases, testDatabaseAsTyped, updateDatabase } from "./databases";
import { createDestination, deleteDestination, deliverySummary, listDestinations, listSends, sendAgain, setDelivery, testDestination, updateDestination } from "./delivery";
import { createReport, deleteReport, listReports, renameReport, reportDates, reportDetail } from "./reports";
import { deleteTemplate, downloadReport, downloadSample, fileDetail, fileFacets, filePage, retryFile, sampleState } from "./files";


export const reportsController = () =>
  new Elysia()
    .use(guard)
    .get("/v1/spaces/:spaceId/reports/templates", ({ ctx, query }) => listTemplates(ctx, query), { query: ReportTemplateListQuery, guard: { space: SPACE_ACTION.viewReports } })
    .post("/v1/spaces/:spaceId/reports/templates", async (c) => {
      const t = await createTemplate(c.ctx, await body(c, CreateReportTemplateBody));
      c.set.status = 201;
      return t;
    }, { guard: { space: SPACE_ACTION.editReports } })
    .get("/v1/spaces/:spaceId/reports/templates/:templateId", ({ ctx, params }) => templateDetail(ctx, idParam(params.templateId, "report design")), { guard: { space: SPACE_ACTION.viewReports } })
    .patch("/v1/spaces/:spaceId/reports/templates/:templateId", async (c) => {
      const b = await body(c, RenameReportTemplateBody);
      return renameTemplate(c.ctx, idParam(c.params.templateId, "report design"), b);
    }, { guard: { space: SPACE_ACTION.editReports } })
    .delete("/v1/spaces/:spaceId/reports/templates/:templateId", ({ ctx, params }) => deleteTemplate(ctx, idParam(params.templateId, "report design")), { guard: { space: SPACE_ACTION.editReports } })
    .get("/v1/spaces/:spaceId/reports/templates/:templateId/versions", ({ ctx, params, query }) => listVersions(ctx, idParam(params.templateId, "report design"), query), { query: ListQuery, guard: { space: SPACE_ACTION.viewReports } })
    .post("/v1/spaces/:spaceId/reports/templates/:templateId/versions", async (c) => {
      const v = await newDraft(c.ctx, idParam(c.params.templateId, "report design"));
      c.set.status = 201;
      return v;
    }, { guard: { space: SPACE_ACTION.editReports } })
    .patch("/v1/spaces/:spaceId/reports/templates/:templateId/versions/:versionId", async (c) => {
      const b = await body(c, SaveReportVersionBody);
      return saveDraft(c.ctx, idParam(c.params.templateId, "report design"), idParam(c.params.versionId, "report version"), b);
    }, { guard: { space: SPACE_ACTION.editReports } })
    .delete("/v1/spaces/:spaceId/reports/templates/:templateId/versions/:versionId", ({ ctx, params }) =>
      discardDraft(ctx, idParam(params.templateId, "report design"), idParam(params.versionId, "report version")), { guard: { space: SPACE_ACTION.editReports } })
    .post("/v1/spaces/:spaceId/reports/templates/:templateId/versions/:versionId/submit", ({ ctx, params }) =>
      submitVersion(ctx, idParam(params.templateId, "report design"), idParam(params.versionId, "report version")), { guard: { space: SPACE_ACTION.editReports } })
    .post("/v1/spaces/:spaceId/reports/templates/:templateId/versions/:versionId/test", async (c) => {
      const b = await body(c, TestReportBody);
      return testFile(c.ctx, idParam(c.params.templateId, "report design"), idParam(c.params.versionId, "report version"), b);
    }, { guard: { space: SPACE_ACTION.editReports } })
    /** The fields a design can use, per dataset (the designer's Data pane). */
    .get("/v1/spaces/:spaceId/reports/templates/:templateId/fields", ({ ctx, params, query }) => templateFields(ctx, idParam(params.templateId, "report design"), query.dataset), { query: ReportFieldsQuery, guard: { space: SPACE_ACTION.viewReports } })
    /** The stored design on one date's first rows, masked (reads only). */
    .post("/v1/spaces/:spaceId/reports/templates/:templateId/versions/:versionId/preview", async (c) => {
      const b = await body(c, ReportPreviewBody);
      return previewReport(c.ctx, idParam(c.params.templateId, "report design"), idParam(c.params.versionId, "report version"), b);
    }, { guard: { space: SPACE_ACTION.viewReports } })
    /** A draft's unsaved design on one date's first rows, masked (reads only): the designer's live preview. */
    .post("/v1/spaces/:spaceId/reports/templates/:templateId/versions/:versionId/preview-draft", async (c) => {
      const b = await body(c, ReportDraftPreviewBody);
      return previewReport(c.ctx, idParam(c.params.templateId, "report design"), idParam(c.params.versionId, "report version"), b);
    }, { guard: { space: SPACE_ACTION.editReports } })
    /** The space's reports: who may make a report's file also adds, renames and deletes reports. */
    .get("/v1/spaces/:spaceId/reports/items", ({ ctx, query }) => listReports(ctx, query), { query: ReportListQuery, guard: { space: SPACE_ACTION.viewReports } })
    .post("/v1/spaces/:spaceId/reports/items", async (c) => {
      const r = await createReport(c.ctx, await body(c, CreateReportBody));
      c.set.status = 201;
      return r;
    }, { guard: { space: SPACE_ACTION.generateReports } })
    .get("/v1/spaces/:spaceId/reports/items/:reportId", ({ ctx, params }) => reportDetail(ctx, idParam(params.reportId, "report")), { guard: { space: SPACE_ACTION.viewReports } })
    .patch("/v1/spaces/:spaceId/reports/items/:reportId", async (c) => {
      const b = await body(c, RenameReportBody);
      return renameReport(c.ctx, idParam(c.params.reportId, "report"), b);
    }, { guard: { space: SPACE_ACTION.generateReports } })
    .delete("/v1/spaces/:spaceId/reports/items/:reportId", ({ ctx, params }) => deleteReport(ctx, idParam(params.reportId, "report")), { guard: { space: SPACE_ACTION.generateReports } })
    /** Each date of a range: whether the recon ran for it, whether it is signed off (the Download dialog's warning). */
    .get("/v1/spaces/:spaceId/reports/items/:reportId/dates", ({ ctx, params, query }) => reportDates(ctx, idParam(params.reportId, "report"), query), { query: ReportDatesQuery, guard: { space: SPACE_ACTION.viewReports } })
    /** A report's history: the space's report files (never a Test's sample), newest first. */
    .get("/v1/spaces/:spaceId/reports/files", ({ ctx, query }) => filePage(ctx, query), { query: ReportFileListQuery, guard: { space: SPACE_ACTION.viewReports } })
    .get("/v1/spaces/:spaceId/reports/files/facets", ({ ctx, query }) => fileFacets(ctx, query), { query: ReportFileListQuery, guard: { space: SPACE_ACTION.viewReports } })
    .get("/v1/spaces/:spaceId/reports/files/:fileId", ({ ctx, params }) => fileDetail(ctx, idParam(params.fileId, "report file")), { guard: { space: SPACE_ACTION.viewReports } })
    /** A masked file's bytes; one with full customer data goes through download-full and its narrower roles. */
    .get("/v1/spaces/:spaceId/reports/files/:fileId/download", ({ ctx, params }) => downloadReport(ctx, idParam(params.fileId, "report file"), false), { guard: { space: SPACE_ACTION.viewReports } })
    .get("/v1/spaces/:spaceId/reports/files/:fileId/download-full", ({ ctx, params }) => downloadReport(ctx, idParam(params.fileId, "report file"), true), { guard: { space: SPACE_ACTION.downloadFullReports } })
    .post("/v1/spaces/:spaceId/reports/files/:fileId/retry", ({ ctx, params }) => retryFile(ctx, idParam(params.fileId, "report file")), { guard: { space: SPACE_ACTION.generateReports } })
    .get("/v1/spaces/:spaceId/reports/samples/:fileId/state", ({ ctx, params }) => sampleState(ctx, idParam(params.fileId, "sample")), { guard: { space: SPACE_ACTION.editReports } })
    .get("/v1/spaces/:spaceId/reports/samples/:fileId", ({ ctx, params }) => downloadSample(ctx, idParam(params.fileId, "sample")), { guard: { space: SPACE_ACTION.editReports } })
    .post("/v1/spaces/:spaceId/reports/files", async (c) => {
      const f = await requestFile(c.ctx, await body(c, GenerateReportBody));
      c.set.status = 202;
      return f;
    }, { guard: { space: SPACE_ACTION.generateReports } })
    /** Delivery: the space's connections (their settings only for who may deliver), a report's mode, the sends. */
    .get("/v1/spaces/:spaceId/reports/destinations", ({ ctx, query }) => listDestinations(ctx, query), { query: ReportDestinationListQuery, guard: { space: SPACE_ACTION.deliverReports } })
    .post("/v1/spaces/:spaceId/reports/destinations", async (c) => {
      const d = await createDestination(c.ctx, await body(c, ReportDestinationBody));
      c.set.status = 201;
      return d;
    }, { guard: { space: SPACE_ACTION.deliverReports } })
    .post("/v1/spaces/:spaceId/reports/destinations/test", async (c) => testDestination(c.ctx, await body(c, ReportDestinationTestBody)), { guard: { space: SPACE_ACTION.deliverReports } })
    .patch("/v1/spaces/:spaceId/reports/destinations/:destinationId", async (c) => {
      const b = await body(c, ReportDestinationBody);
      return updateDestination(c.ctx, idParam(c.params.destinationId, "connection"), b);
    }, { guard: { space: SPACE_ACTION.deliverReports } })
    .delete("/v1/spaces/:spaceId/reports/destinations/:destinationId", ({ ctx, params }) => deleteDestination(ctx, idParam(params.destinationId, "connection")), { guard: { space: SPACE_ACTION.deliverReports } })
    /** Report databases (DEC-072 stage 4): where a design's lookups read. A designer lists them by name; who may connect the space to a database manages them. */
    .get("/v1/spaces/:spaceId/reports/databases", ({ ctx, query }) => listDatabases(ctx, query), { query: ReportDatabaseListQuery, guard: { space: SPACE_ACTION.viewReports } })
    .post("/v1/spaces/:spaceId/reports/databases", async (c) => {
      const d = await createDatabase(c.ctx, await body(c, ReportDatabaseBody));
      c.set.status = 201;
      return d;
    }, { guard: { space: SPACE_ACTION.connectSource } })
    .post("/v1/spaces/:spaceId/reports/databases/test", async (c) => testDatabaseAsTyped(c.ctx, await body(c, ReportDatabaseTestBody)), { guard: { space: SPACE_ACTION.connectSource } })
    .patch("/v1/spaces/:spaceId/reports/databases/:databaseId", async (c) => {
      const b = await body(c, ReportDatabaseBody);
      return updateDatabase(c.ctx, idParam(c.params.databaseId, "database"), b);
    }, { guard: { space: SPACE_ACTION.connectSource } })
    .delete("/v1/spaces/:spaceId/reports/databases/:databaseId", ({ ctx, params }) => deleteDatabase(ctx, idParam(params.databaseId, "database")), { guard: { space: SPACE_ACTION.connectSource } })
    .put("/v1/spaces/:spaceId/reports/items/:reportId/delivery", async (c) => {
      const b = await body(c, ReportDeliveryBody);
      return setDelivery(c.ctx, idParam(c.params.reportId, "report"), b);
    }, { guard: { space: SPACE_ACTION.deliverReports } })
    .get("/v1/spaces/:spaceId/reports/sends", ({ ctx, query }) => listSends(ctx, query), { query: ReportSendListQuery, guard: { space: SPACE_ACTION.viewReports } })
    .get("/v1/spaces/:spaceId/reports/delivery/summary", ({ ctx }) => deliverySummary(ctx), { guard: { space: SPACE_ACTION.viewReports } })
    .post("/v1/spaces/:spaceId/reports/files/:fileId/send", async (c) => {
      const b = await body(c, SendReportFileBody);
      const s = await sendAgain(c.ctx, idParam(c.params.fileId, "report file"), b);
      c.set.status = 202;
      return s;
    }, { guard: { space: SPACE_ACTION.deliverReports } })
    .post("/v1/spaces/:spaceId/reports/templates/:templateId/retire", ({ ctx, params }) => retireTemplate(ctx, idParam(params.templateId, "report design")), { guard: { space: SPACE_ACTION.editReports } });
