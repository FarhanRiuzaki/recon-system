// The largest request body, in the web (BFF) and the API alike (AGENTS §3: 64 KB). A source version's spec is the one
// body that grows with its data: 500 columns with long names and their stored names come to about 140 KB (owner,
// 21 Nov: tables of 200+ columns), so saving a version and previewing it take up to SPEC_BODY_MAX; a connector's draft
// (operations with their field trees) too; nothing else does.

export const BODY_MAX = 64 * 1024;
export const SPEC_BODY_MAX = 512 * 1024;

/** PATCH …/sources/{id}/versions/{id} (the draft's spec) and POST …/versions/{id}/preview, as /v1 paths. */
const SPEC_PATH = /^\/v1\/spaces\/[0-9a-f-]{36}\/sources\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}(?:\/preview)?$/i;

/** PATCH …/integrations/connectors/{id}/draft: a connector's operations with their field trees (DEC-053). */
const CONNECTOR_PATH = /^\/v1\/integrations\/connectors\/[0-9a-f-]{36}\/draft$/i;

/** The body limit of the /v1 path `path` (its query left out). */
export const bodyMaxFor = (path: string): number => { const p = path.split("?")[0]!; return SPEC_PATH.test(p) || CONNECTOR_PATH.test(p) ? SPEC_BODY_MAX : BODY_MAX; };

/** POST …/inbox/folders/{folder}/files: an inbox upload, streamed (its limit is INBOX_UPLOAD_MAX_MB, checked by the API). */
const INBOX_UPLOAD_PATH = /^\/v1\/spaces\/[0-9a-fA-F-]{36}\/inbox\/folders\/[a-z0-9][a-z0-9_-]{0,63}\/files$/;

/** Whether the /v1 path `path` (its query left out) is an inbox upload. */
export const isInboxUpload = (path: string): boolean => INBOX_UPLOAD_PATH.test(path.split("?")[0]!);

/** GET …/inbox/folders/{folder}/files/download: a file's bytes, as long as the file is. */
const INBOX_DOWNLOAD_PATH = /^\/v1\/spaces\/[0-9a-fA-F-]{36}\/inbox\/folders\/[a-z0-9][a-z0-9_-]{0,63}\/files\/download$/;

/**
 * The BFF's deadline for a call that moves a whole file (an inbox upload or download): 5 minutes, where every other call
 * keeps its 10 s (null); the deadline also covers streaming the answer's body.
 */
export const inboxDeadlineMs = (method: string, path: string): number | null => {
  const p = path.split("?")[0]!;
  // an Import report detect reads up to 8 MB from a file server and detects in a thread; a zip package's detect, members
  // and preview download the date's zip first: a minute, their API deadlines under it
  if (method === "POST" && (REPORT_DETECT_PATH.test(p) || FILE_READ_PATH.test(p))) return REPORT_DETECT_DEADLINE_MS;
  // a source version's preview runs the lookups on "Test on the sample": a lookup query may take up to a minute
  if (method === "POST" && SOURCE_PREVIEW_PATH.test(p)) return LOOKUP_TEST_DEADLINE_MS;
  // Change dedupe key checks every row and builds the unique index over them: 48 s on 4.3M rows (owner, 7 Dec)
  if (method === "PUT" && DEDUPE_KEY_PATH.test(p)) return DEDUPE_KEY_DEADLINE_MS;
  // Delete source removes its records, raw rows and pulls with it in one transaction (owner, 7 Dec)
  if (method === "DELETE" && SOURCE_DELETE_PATH.test(p)) return SOURCE_DELETE_DEADLINE_MS;
  return (method === "POST" && (INBOX_UPLOAD_PATH.test(p) || SOURCE_DETECT_PATH.test(p) || REPORT_SAMPLE_PATH.test(p))) || (method === "GET" && INBOX_DOWNLOAD_PATH.test(p)) ? 300_000 : null;
};

/** PUT …/imports/feeds/{id}/table/dedupe: the web's wait; the API's two statements (clash check, index) stay under it. */
const DEDUPE_KEY_PATH = /^\/v1\/imports\/feeds\/[0-9a-fA-F-]{36}\/table\/dedupe$/;
export const DEDUPE_KEY_DEADLINE_MS = 240_000;

/** DELETE …/sources/{id}: the web's wait; the API deletes the source with all its data in one statement under it. */
const SOURCE_DELETE_PATH = /^\/v1\/spaces\/[0-9a-fA-F-]{36}\/sources\/[0-9a-fA-F-]{36}$/;
export const SOURCE_DELETE_DEADLINE_MS = 240_000;

/** POST …/sources/detect: a picked sample file (raw, ≤ 20 MB, checked by the API) or a small JSON body; streamed. */
const SOURCE_DETECT_PATH = /^\/v1\/spaces\/[0-9a-fA-F-]{36}\/sources\/detect$/;
export const isSourceDetect = (path: string): boolean => SOURCE_DETECT_PATH.test(path.split("?")[0]!);

/** POST /v1/imports/report-sample: an Import report sample picked on the computer (raw, ≤ REPORT_UPLOAD_MAX, checked by the API); streamed. */
const REPORT_SAMPLE_PATH = /^\/v1\/imports\/report-sample$/;
export const isReportSample = (path: string): boolean => REPORT_SAMPLE_PATH.test(path.split("?")[0]!);

/** POST …/imports/file-detect/report and …/imports/feeds/{id}/detect/report: the web's wait (the API's own read and detect stay under it). */
const REPORT_DETECT_PATH = /^\/v1\/imports\/(?:file-detect\/report|feeds\/[0-9a-fA-F-]{36}\/detect\/report)$/;
export const REPORT_DETECT_DEADLINE_MS = 60_000;
/** The Import file reads that may download a date's zip (spec 2026-12-01 §6): detect, members, preview; the same minute. */
const FILE_READ_PATH = /^\/v1\/imports\/(?:file-detect|file-members|feeds\/preview|feeds\/[0-9a-fA-F-]{36}\/(?:detect|members|file-preview))$/;

/**
 * POST …/sources/{id}/versions/{id}/preview: "Test on the sample" waits up to LOOKUP_TEST_SECONDS (60 s,
 * packages/shared/src/lookups.ts) for each lookup query; the web waits the same minute as the report detect routes,
 * the API's own deadline for the whole test just under it (58 s, LOOKUP_TEST_DEADLINE_SECONDS in
 * apps/api/src/modules/sources/rules.ts), so the API always answers first. The live preview runs no lookup and keeps
 * the API's 8 s.
 */
const SOURCE_PREVIEW_PATH = /^\/v1\/spaces\/[0-9a-fA-F-]{36}\/sources\/[0-9a-fA-F-]{36}\/versions\/[0-9a-fA-F-]{36}\/preview$/;
export const LOOKUP_TEST_DEADLINE_MS = REPORT_DETECT_DEADLINE_MS;
