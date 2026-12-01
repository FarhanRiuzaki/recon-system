// A report sample picked on the user's computer (spec 2026-12-01 §7.2, POST /v1/imports/report-sample): the raw bytes
// streamed as the inbox upload and the Sources sample are (the 64 KB body limit doesn't apply to this path, its own
// REPORT_UPLOAD_MAX does, counted while read), read in memory, detected and answered; nothing is written anywhere (the
// sample lives only in the editing session, §10). A file larger than REPORT_UPLOAD_MAX is sent by the browser as its
// first REPORT_UPLOAD_HEAD and last REPORT_UPLOAD_TAIL bytes (`head` = where the tail starts in the body).
import type { ImportReportDetectDto, ImportReportSampleQuery } from "@starterkit/shared/contracts/import-report";
import { REPORT_UPLOAD_MAX } from "@starterkit/shared/import-report";
import { ApiError, tooManyAttempts } from "../../kernel/errors";
import { log } from "../../kernel/log";
import { type Ctx, retryText } from "../auth";
import { detects, reportDetectDto } from "./file-connections";

const MB = 1024 * 1024;
const tooLarge = () => new ApiError("too_large", `A sample is at most ${REPORT_UPLOAD_MAX / MB} MB: send the file's first and last part instead.`);

/** The body read whole, refused past `max` bytes whatever Content-Length said. */
async function bodyBytes(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array> {
  if (!body) return new Uint8Array(0);
  const parts: Uint8Array[] = [];
  let n = 0;
  for await (const chunk of body) {
    n += chunk.length;
    if (n > max) throw tooLarge();
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

/** Detects a report in a picked sample (x-file-name URL-encoded, Content-Length required). */
export async function detectReportUpload(ctx: Ctx, rawName: string | null, length: string | null, q: ImportReportSampleQuery, body: ReadableStream<Uint8Array> | null): Promise<ImportReportDetectDto> {
  const wait = await detects.hit(ctx.user.id);
  if (wait !== null) throw tooManyAttempts(wait, retryText(wait));
  let name: string;
  try { name = decodeURIComponent(rawName ?? "").trim(); } catch { throw new ApiError("bad_request", "Send the file name URL-encoded in x-file-name."); }
  if (!name || name.length > 255) throw new ApiError("bad_request", "Send the file name URL-encoded in x-file-name.");
  if (!length || !/^\d+$/.test(length)) throw new ApiError("bad_request", "Send the sample's length (Content-Length).");
  const declared = Number(length);
  if (declared > REPORT_UPLOAD_MAX) throw tooLarge();
  const size = Number(q.size);
  const head = q.head === undefined ? null : Number(q.head);
  if (head === null ? size !== declared : head < 1 || head >= declared || size < declared) {
    throw new ApiError("bad_request", head === null ? "The sample isn't the whole file: send its head's length too." : "The head's length doesn't fit the sample.");
  }
  let result = "error";
  try {
    const bytes = await bodyBytes(body, REPORT_UPLOAD_MAX);
    if (bytes.length !== declared) throw new ApiError("bad_request", "The sample's bytes don't match its length.");
    const out = head === null
      ? await reportDetectDto({ name, size, path: null, from: "upload" }, bytes, null, true)
      : await reportDetectDto({ name, size, path: null, from: "upload" }, bytes.subarray(0, head), bytes.subarray(head), false);
    result = out.format ? "ok" : "not_report";
    return out;
  } finally {
    log.info({ userId: ctx.user.id, size, sent: declared, result }, "import report sample");
  }
}
