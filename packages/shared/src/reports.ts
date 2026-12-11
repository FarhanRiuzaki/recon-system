// The report generator's vocabulary and limits, zod-free (client code imports it as values, AGENTS.md §9).
import { formatDay } from "./report-format";

/** v1 report kinds: read only to convert a v1 stored spec (report-spec.ts fromV1). */
export const REPORT_KINDS = ["transactions", "grouped", "daily_summary"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export const REPORT_FORMATS = ["csv", "xlsx", "txt", "pdf"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];
/** What a template reads (spec v2 "Template, data and ownership"): the recon's results, its items, or one row per date and currency. */
export const REPORT_DATASETS = ["results", "items", "recap"] as const;
export type ReportDataset = (typeof REPORT_DATASETS)[number];
/** The date patterns a column may use (spec v2, exactly these). */
export const DATE_PATTERNS = ["dd/MM/yyyy", "yyyy-MM-dd", "yyyyMMdd", "ddMMyyyy", "dd MMM yyyy", "dd-MM-yyyy", "MM/dd/yyyy"] as const;
export type DatePattern = (typeof DATE_PATTERNS)[number];
export const FILTER_OPS = ["is", "is_not", "any_of", "contains", "empty", "not_empty", "gt", "lt"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
/** The recap dataset's fields (one row per business date and currency). */
export const RECAP_FIELDS = ["date", "currency", "results", "matched", "breaks", "match_rate", "count_a", "amount_a", "count_b", "amount_b", "amount_unmatch_a", "amount_unmatch_b"] as const;
export const REPORT_FILE_STATUSES = ["queued", "making", "ready", "failed", "removed"] as const;
export type ReportFileStatus = (typeof REPORT_FILE_STATUSES)[number];
/** A design's version: a draft is edited, sent it is active at once (no approval, owner 11 Dec), the next one supersedes it. */
export const REPORT_VERSION_STATUSES = ["draft", "active", "superseded"] as const;
export type ReportVersionStatus = (typeof REPORT_VERSION_STATUSES)[number];
export const REPORT_TOTALS = ["count", "sum", "min", "max"] as const;

/** A file covers at most this many calendar days. */
export const REPORT_RANGE_MAX_DAYS = 92;
/** A PDF holds at most this many rows; more go to CSV or Excel. */
export const PDF_ROWS_MAX = 5000;
/** Excel's own limit of rows per sheet. */
export const XLSX_ROWS_MAX = 1048576;
export const REPORT_COLUMNS_MAX = 60;
export const REPORT_HEADER_LINES_MAX = 20;
export const REPORT_GROUPS_MAX = 3;
export const REPORT_NAME_MAX = 120;

/** How a report's files come to be: asked for by a person, or made and sent when a date is signed off (DEC-072). */
export const REPORT_MODES = ["manual", "automatic"] as const;
export type ReportMode = (typeof REPORT_MODES)[number];
export const REPORT_MODE_LABEL: Record<ReportMode, string> = { manual: "Manual", automatic: "Automatic" };
/** A send of a file to a server: waiting (also between tries), going, there, or given up. */
export const REPORT_SEND_STATUSES = ["queued", "sending", "sent", "failed"] as const;
export type ReportSendStatus = (typeof REPORT_SEND_STATUSES)[number];
/** After the first try a send that met a passing failure is tried again after these minutes, then given up. */
export const REPORT_SEND_RETRY_MINUTES = [1, 5, 15] as const;
export const REPORT_FOLDER_MAX = 255;
/**
 * A folder on the server a report's files go to: empty = the sign-in's home folder; else a path of plain names (no `..`,
 * no backslash, no control character), with or without a leading slash. The problem in words, or null.
 */
export function folderProblem(folder: string): string | null {
  if (folder === "" || folder === "/") return null;
  if (folder.length > REPORT_FOLDER_MAX) return `A folder is at most ${REPORT_FOLDER_MAX} characters.`;
  if (/[\\\u0000-\u001f\u007f]/.test(folder)) return "A folder holds no backslash or control character.";
  const parts = folder.replace(/^\//, "").replace(/\/$/, "").split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return "Write the folder as names with a slash between them, like outgoing/reports.";
  return null;
}
/** The path a file goes to on the server: the folder (trailing slash dropped) and the file's name. */
export const remotePathOf = (folder: string, fileName: string): string => (folder === "" ? fileName : `${folder.replace(/\/$/, "")}/${fileName}`);

/**
 * A file's name from its template's pattern: `{recon}`, `{template}`, `{from}`, `{to}` and `{date}` (the one date, or
 * `from_to`); any other brace stays as its word. A date token may name its format, `{date:yyyyMMdd}` (`yyyy`, `MMM`,
 * `MM`, `dd`; owner, 11 Dec), else it is `yyyy-MM-dd`. Only letters, digits, `.`, `_` and `-` remain (no folder, no
 * space), so a name never holds a path or a column value.
 */
export function fileNameOf(pattern: string, t: { recon: string; template: string; from: string; to: string }): string {
  const filled = pattern.replace(/\{([a-z]+)(?::([^{}]{1,20}))?\}/g, (_, k: string, as?: string) => {
    const day = (d: string) => (as ? formatDay(d, as) : d);
    const tokens: Record<string, string> = { recon: t.recon, template: t.template, from: day(t.from), to: day(t.to), date: t.from === t.to ? day(t.from) : `${day(t.from)}_${day(t.to)}` };
    return tokens[k] ?? k;
  });
  return filled.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 150) || "report";
}

// ---- Lookups of a report design (DEC-072 stage 4): values another database holds, joined to each row by a key.
/** A design asks at most this many other tables. */
export const REPORT_LOOKUPS_MAX = 3;
/** How long a lookup may take in the designer's preview (it runs inside the API's request); a file waits the lookup's own timeout. */
export const REPORT_LOOKUP_PREVIEW_SECONDS = 5;
/** A lookup's column as a field of the data: `lookup:<name>.<column>`. */
export const lookupRef = (name: string, column: string) => `lookup:${name}.${column}`;
const LOOKUP_REF = /^lookup:([a-z][a-z0-9_]{0,31})\.([a-z][a-z0-9_]{0,62})$/;
export function lookupRefOf(ref: string): { name: string; column: string } | null {
  const m = LOOKUP_REF.exec(ref);
  return m ? { name: m[1]!, column: m[2]! } : null;
}
