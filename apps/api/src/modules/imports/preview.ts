// Preview (spec §4.2): one MIS date of one query card read through the host connection as a run reads it, nothing
// written. The card's rows, their count and hash (the one a run records when the feed has one card), the first
// PREVIEW_ROWS mapped through the card's mapping with their problems, and the rows the code rules keep out. Within the
// interactive deadline; 60 a minute per user; one log line.
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { ImportFeedSpec, ImportFileConnectionTyped, ImportFileFeedSpec, ImportPreviewDto } from "@starterkit/shared/contracts/imports";
import { PREVIEW_COUNT_CAP, PREVIEW_ROWS } from "@starterkit/shared/imports";
import { ApiError, tooManyAttempts } from "../../kernel/errors";
import { log } from "../../kernel/log";
import { type Ctx, RateLimiter, retryText } from "../auth";
import { ConnectorError, within } from "../ingest";
import { connectorOf, hostCredential } from "./connections";
import { contentHash } from "./hash";
import { compileAll, mapRow } from "./mapping";
import { validateRow } from "./rules";
import { readDate } from "./source";
import { deadline, feedCredential, typedServer } from "./file-connections";
import { FileServerError, withServer } from "./file-server";
import { bytesOf, look, lookProblem, readFileRows, remotePath, unreadableMessage } from "./file-source";
import { keptCopy } from "./files";
import { checkOf } from "./report-file";
import { history } from "./staging/history-table";
import { staging } from "./staging/pool";

/** The preview's deadline, under the web's 10 s wait. */
const PREVIEW_SECONDS = 9;
const previews = new RateLimiter("import-preview", 60, 60_000);

/**
 * `queryId`: the card to read; the first one when left out. A file feed reads its date's file instead (`feedId`: a saved
 * feed, its server and its kept copy; `typed`: a new feed's server as typed).
 */
export async function preview(ctx: Ctx, spec: ImportFeedSpec, date: string, queryId?: string, file: { feedId?: string; typed?: ImportFileConnectionTyped } = {}): Promise<ImportPreviewDto> {
  const wait = await previews.hit(ctx.user.id);
  if (wait !== null) throw tooManyAttempts(wait, retryText(wait));
  if (spec.kind === "file") return previewFile(ctx, spec, date, file);
  if (!spec.queries?.length || !spec.readinessQuery) throw new ApiError("bad_request", "Write the query and the readiness query to preview a date.");
  const card = queryId === undefined ? spec.queries[0]! : spec.queries.find((q) => q.id === queryId);
  if (!card) throw new ApiError("bad_request", `The feed has no query ${queryId}. Save the query first, or preview another one.`);
  const cred = await hostCredential();
  let result = "error";
  try {
    const dated = await within(connectorOf(cred.options, cred.password), PREVIEW_SECONDS, (c) => readDate(c, spec.readinessQuery!, [card], date, PREVIEW_COUNT_CAP));
    if (!dated.ready) {
      result = "not_ready";
      return { ready: false, columns: [], rows: [], total: 0, capped: false, hash: null, mapped: [], unmapped: [] };
    }
    result = "ok";
    const read = dated.cards[0]!;
    const compiled = card.mapping?.length ? compileAll(card.mapping) : null;
    if (compiled && "error" in compiled) throw new ApiError("bad_request", `Mapping: ${compiled.column}: ${compiled.error}.`);
    const unmapped = new Map<string, number>();
    const mapped: ImportPreviewDto["mapped"] = [];
    read.rows.forEach((raw, i) => {
      if (!compiled) return;
      const m = mapRow(raw, spec.codeRules, compiled);
      if ("unmapped" in m) unmapped.set(m.unmapped, (unmapped.get(m.unmapped) ?? 0) + 1);
      if (i >= PREVIEW_ROWS) return;
      if ("values" in m) mapped.push({ values: m.values, errors: spec.table ? validateRow(m.values, spec.table) : [] });
      else mapped.push({ values: null, errors: ["unmapped" in m ? m.unmapped : m.error] });
    });
    return {
      ready: true, columns: read.columns, rows: read.rows.slice(0, PREVIEW_ROWS), total: read.rows.length, capped: read.capped,
      hash: read.capped ? null : contentHash(read.columns, read.rows), mapped, unmapped: [...unmapped].map(([reason, rows]) => ({ reason, rows })),
    };
  } catch (e) {
    if (e instanceof ConnectorError) {
      result = e.kind;
      throw new ApiError("bad_request", e.message);
    }
    throw e;
  } finally {
    log.info({ userId: ctx.user.id, date, queryId: card.id, result }, "import preview");
  }
}

/** A file preview reads at most this many bytes (beyond, its rows stop there and no hash is given). */
const PREVIEW_FILE_BYTES = 16 * 1024 * 1024;
const notRead = (note: string): ImportPreviewDto => ({ ready: false, columns: [], rows: [], total: 0, capped: false, hash: null, mapped: [], unmapped: [], file: null, note });

/**
 * A file feed's date as a run would read it, nothing written (spec 2026-12-01 §11): a saved feed's kept copy of the
 * date's imported version when there is one (no server needed), else the file on its server (no wait for readiness); its
 * rows through the format, the first PREVIEW_ROWS mapped with their problems, the lines the format can't read grouped.
 */
async function previewFile(ctx: Ctx, spec: ImportFileFeedSpec, date: string, o: { feedId?: string; typed?: ImportFileConnectionTyped }): Promise<ImportPreviewDto> {
  if (!spec.location || !spec.read) throw new ApiError("bad_request", "Set where the file is and how it is read to preview a date.");
  const { location, read } = spec;
  let result = "error";
  try {
    let got: { bytes: Uint8Array; complete: boolean; path: string; size: number; kept: boolean } | { note: string } | null = null;
    if (o.feedId && !o.typed) {
      const h = history();
      const [v] = await staging().select({ name: h.fileName, hash: h.fileHash, size: h.fileSize, path: h.remotePath }).from(h)
        .where(and(eq(h.source, spec.historySource), eq(h.fileDate, date), eq(h.status, "IMPORTED"))).limit(1);
      const local = v ? await keptCopy(o.feedId, date, v.hash.trim(), v.name) : null;
      if (v && local) {
        const f = Bun.file(local);
        const bytes = new Uint8Array(await f.slice(0, PREVIEW_FILE_BYTES + 1).arrayBuffer());
        got = { bytes: bytes.subarray(0, PREVIEW_FILE_BYTES), complete: bytes.length <= PREVIEW_FILE_BYTES, path: v.path ?? v.name, size: f.size, kept: true };
      }
    }
    if (!got) {
      const server = o.typed ? typedServer(o.typed) : o.feedId ? await feedCredential(o.feedId) : null;
      if (!server) throw new ApiError("invalid_state", "Save the feed's server first.");
      got = await deadline(PREVIEW_SECONDS, (stop) => withServer(server.server, server.secret, async (srv) => {
        const l = await look(srv, location, date);
        const problem = lookProblem(l);
        if (problem) return { note: problem.message };
        const f = l.matches[0]!;
        const path = remotePath(l.folder, f.name);
        const head = await srv.head(path, PREVIEW_FILE_BYTES);
        return { ...head, path, size: f.size, kept: false };
      }, stop));
    }
    if ("note" in got) { result = "no_file"; return notRead(got.note); }
    result = "ok";
    const rows = await readFileRows(bytesOf(got.bytes), read, got.complete ? Infinity : PREVIEW_COUNT_CAP, !got.complete);
    const compiled = spec.mapping?.length ? compileAll(spec.mapping) : null;
    if (compiled && "error" in compiled) throw new ApiError("bad_request", `Mapping: ${compiled.column}: ${compiled.error}.`);
    const mapped: ImportPreviewDto["mapped"] = [];
    if (compiled) {
      for (const raw of rows.rows.slice(0, PREVIEW_ROWS)) {
        const m = mapRow(raw, null, compiled);
        mapped.push("values" in m ? { values: m.values, errors: spec.table ? validateRow(m.values, spec.table) : [] } : { values: null, errors: ["unmapped" in m ? m.unmapped : m.error] });
      }
    }
    const capped = !got.complete || rows.capped;
    return {
      ready: true, columns: read.columns, rows: rows.rows.slice(0, PREVIEW_ROWS), total: rows.rows.length, capped,
      hash: capped ? null : createHash("sha256").update(got.bytes).digest("hex"), mapped,
      unmapped: rows.bad ? [{ reason: unreadableMessage(rows.bad), rows: rows.bad.count }] : [],
      file: { path: got.path, size: got.size, kept: got.kept }, note: null, report: rows.report ? checkOf(rows.report) : null,
    };
  } catch (e) {
    if (e instanceof FileServerError) { result = e.kind; throw new ApiError("bad_request", e.message); }
    throw e;
  } finally {
    log.info({ userId: ctx.user.id, feedId: o.feedId ?? null, date, result }, "import file preview");
  }
}
