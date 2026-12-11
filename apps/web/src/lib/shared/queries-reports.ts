// Reads of the Reports screens (DEC-060, DEC-072): apart from queries.ts so the other routes don't carry them in their
// first load (bundle budget, DEC-040), as queries-recon.ts and queries-imports.ts. Keys start with the module
// (queries.test.ts reads this file too).
import { REPORT_DATABASE_SORTS, REPORT_DESTINATION_SORTS, REPORT_FILE_SORTS, REPORT_SEND_SORTS, REPORT_SORTS, REPORT_TEMPLATE_SORTS } from "@starterkit/shared/paging";
import type { NoFilters, TableDef } from "./queries";
import { multiChoice, oneOf, type TableSpec, text } from "./table-state";

/**
 * The reports module's reads (the report generator, DEC-060, DEC-072): a space's reports (by name; `recon` and
 * `template` narrow them), one report and its history (its files, newest first, Final / Not final and status filters
 * with counts), and the report designs.
 */
export const REPORTS_KEY = ["reports"] as const;
const reportsPath = (spaceId: string) => `/api/spaces/${encodeURIComponent(spaceId)}/reports` as const;
export type ReportFilters = { q: string; recon: string; template: string; delivery: string };
const REPORTS_SPEC: TableSpec<ReportFilters> = { sorts: REPORT_SORTS, defaultSort: "name", search: ["q"], filters: { q: text(200), recon: text(36), template: text(36), delivery: oneOf(["", "failed"], "") } };
export const REPORTS = (spaceId: string): TableDef<ReportFilters> => ({ key: REPORTS_KEY[0], path: `${reportsPath(spaceId)}/items`, spec: REPORTS_SPEC });
export const reportItem = (spaceId: string, id: string) => ({ key: [...REPORTS_KEY, "item", spaceId, id] as const, url: `${reportsPath(spaceId)}/items/${encodeURIComponent(id)}` });
export type ReportFileFilters = { final: string; status: string };
const REPORT_FILES_SPEC: TableSpec<ReportFileFilters> = { sorts: REPORT_FILE_SORTS, defaultSort: "-madeAt", filters: { final: multiChoice(), status: multiChoice() } };
/** One report's history: its id goes to the API with every request, never to the URL. */
export const REPORT_FILES = (spaceId: string, reportId: string): TableDef<ReportFileFilters> => ({
  key: REPORTS_KEY[0], path: `${reportsPath(spaceId)}/files`, spec: REPORT_FILES_SPEC, facets: true, params: (f) => ({ ...f, report: reportId }),
});
/** The space's FTP / SFTP connections reports are sent to (DEC-072 stage 3), by name. */
export type ReportDestinationFilters = { q: string };
const REPORT_DESTINATIONS_SPEC: TableSpec<ReportDestinationFilters> = { sorts: REPORT_DESTINATION_SORTS, defaultSort: "name", search: ["q"], filters: { q: text(200) } };
export const REPORT_DESTINATIONS = (spaceId: string): TableDef<ReportDestinationFilters> => ({ key: REPORTS_KEY[0], path: `${reportsPath(spaceId)}/destinations`, spec: REPORT_DESTINATIONS_SPEC });
/** The space's report databases (DEC-072 stage 4); the second list of the Connections page, so its paging keys carry "d.". */
const REPORT_DATABASES_SPEC: TableSpec<NoFilters> = { sorts: REPORT_DATABASE_SORTS, defaultSort: "name", filters: {}, ns: "d" };
export const REPORT_DATABASES = (spaceId: string): TableDef<NoFilters> => ({ key: REPORTS_KEY[0], path: `${reportsPath(spaceId)}/databases`, spec: REPORT_DATABASES_SPEC });
/** One report's sends, newest first; the second list of the report's page, so its paging keys carry "s.". */
const REPORT_SENDS_SPEC: TableSpec<NoFilters> = { sorts: REPORT_SEND_SORTS, defaultSort: "-at", filters: {}, ns: "s" };
export const REPORT_SENDS = (spaceId: string, reportId: string): TableDef<NoFilters> => ({ key: REPORTS_KEY[0], path: `${reportsPath(spaceId)}/sends`, spec: REPORT_SENDS_SPEC, params: () => ({ report: reportId }) });
export const reportDeliverySummary = (spaceId: string) => ({ key: [...REPORTS_KEY, "delivery", spaceId] as const, url: `${reportsPath(spaceId)}/delivery/summary` });
export type ReportTemplateFilters = { q: string; recon: string };
const REPORT_TEMPLATES_SPEC: TableSpec<ReportTemplateFilters> = { sorts: REPORT_TEMPLATE_SORTS, defaultSort: "name", search: ["q"], filters: { q: text(200), recon: text(36) } };
export const REPORT_TEMPLATES = (spaceId: string): TableDef<ReportTemplateFilters> => ({ key: REPORTS_KEY[0], path: `${reportsPath(spaceId)}/templates`, spec: REPORT_TEMPLATES_SPEC });
export const reportTemplate = (spaceId: string, id: string) => ({ key: [...REPORTS_KEY, "template", spaceId, id] as const, url: `${reportsPath(spaceId)}/templates/${encodeURIComponent(id)}` });
export const reportVersions = (spaceId: string, id: string) => ({ key: [...REPORTS_KEY, "versions", spaceId, id] as const, url: `${reportsPath(spaceId)}/templates/${encodeURIComponent(id)}/versions?pageSize=100` });
