// A report sample picked on the user's computer (spec 2026-12-01 §7.2, POST /v1/imports/report-sample): the raw bytes
// streamed as the inbox upload and the Sources sample are (the 64 KB body limit doesn't apply to this path, its own
// REPORT_UPLOAD_MAX does, counted while read), read in memory, detected and answered; nothing is written anywhere (the
// sample lives only in the editing session, §10). A file larger than REPORT_UPLOAD_MAX is sent by the browser as its
// first REPORT_UPLOAD_HEAD and last REPORT_UPLOAD_TAIL bytes (`head` = where the tail starts in the body).
import type { ImportReportDetectDto, ImportReportSampleQuery } from "@starterkit/shared/contracts/import-report";
import { REPORT_SAMPLE_BYTES, REPORT_UPLOAD_MAX } from "@starterkit/shared/import-report";
import { ApiError, tooManyAttempts } from "../../kernel/errors";
import { log } from "../../kernel/log";
import { type Ctx, retryText } from "../auth";
import { detects, reportDetectDto, withMemberNote } from "./file-connections";
import { pickMembers, zipDto, zipLimits } from "./packages";
import { memberSample, memberToRead, zipBadRequest } from "./package-reads";
import { bytesSource, readZipDirectory } from "./zip";

/** A zip's first bytes (a local file header, or an empty zip's end record). */
const isZip = (b: Uint8Array) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && ((b[2] === 3 && b[3] === 4) || (b[2] === 5 && b[3] === 6));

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
    if (isZip(bytes)) {
      // a zip (spec 2026-12-01 §6): its directory needs the whole file; the member asked for (else the first the pattern
      // picks, else the first readable one) is the sample. Its password isn't sent from the computer: an encrypted member
      // is read from the server, where the feed's password is used.
      if (head !== null) throw new ApiError("bad_request", `A zip sample is read whole: pick a zip of at most ${REPORT_UPLOAD_MAX / MB} MB, or read the sample from the server.`);
      try {
        const src = bytesSource(bytes);
        const members = await readZipDirectory(src, zipLimits());
        const pick = q.pattern ? pickMembers(members, { member: q.pattern, take: "all" }, "2000-01-01", name) : null;
        const m = memberToRead(members, pick?.picked ?? [], q.member);
        if (m.encryption !== "none") throw new ApiError("bad_request", `The member ${m.name} is password-protected: read the sample from the server instead, where the feed's zip password is used.`);
        const s = await memberSample(src, m, null, REPORT_SAMPLE_BYTES);
        const zip = zipDto({ name, path: null, size, from: "upload" }, members, pick, m.name);
        const out = withMemberNote(await reportDetectDto({ name: m.name, size: m.size, path: null, from: "upload" }, s.head, null, s.complete), { complete: s.complete, zip });
        result = out.format ? "ok" : "not_report";
        return out;
      } catch (e) {
        return zipBadRequest(e);
      }
    }
    const out = head === null
      ? await reportDetectDto({ name, size, path: null, from: "upload" }, bytes, null, true)
      : await reportDetectDto({ name, size, path: null, from: "upload" }, bytes.subarray(0, head), bytes.subarray(head), false);
    result = out.format ? "ok" : "not_report";
    return out;
  } finally {
    log.info({ userId: ctx.user.id, size, sent: declared, result }, "import report sample");
  }
}
