// Preview (spec §4.2): one MIS date of one query card read through the host connection as a run reads it, nothing
// written. The card's rows, their count and hash (the one a run records when the feed has one card), the first
// PREVIEW_ROWS mapped through the card's mapping with their problems, and the rows the code rules keep out. Within the
// interactive deadline; 60 a minute per user; one log line.
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { ImportFilePackage } from "@starterkit/shared/contracts/import-zip";
import type { ImportFeedSpec, ImportFileConnectionTyped, ImportFileFeedSpec, ImportFileLocation, ImportPreviewDto } from "@starterkit/shared/contracts/imports";
import { SOURCE_MEMBER } from "@starterkit/shared/import-files";
import { excludedBy, hasRowRules, ruleKinds } from "@starterkit/shared/import-row-rules";
import { PREVIEW_COUNT_CAP, PREVIEW_ROWS } from "@starterkit/shared/imports";
import { ApiError, tooManyAttempts } from "../../kernel/errors";
import { log } from "../../kernel/log";
import { type Ctx, RateLimiter, retryText } from "../auth";
import { ConnectorError, within } from "../ingest";
import { connectorOf, hostCredential } from "./connections";
import { contentHash } from "./hash";
import { compileAll, type CompiledMapping, type FileValues, fileValues, mapRow, type Raw } from "./mapping";
import { validateRow } from "./rules";
import { readDate } from "./source";
import { deadline, feedCredential, keptName, sameFile, typedServer } from "./file-connections";
import { FileServerError, withServer } from "./file-server";
import { bytesOf, look, lookProblem, readFileRows, remotePath, unreadableMessage } from "./file-source";
import { keptCopy } from "./files";
import { readPackage } from "./packages";
import { withServerZip } from "./package-reads";
import { fileSource, type ZipSource } from "./zip";
import { checkOf } from "./report-file";
import { history } from "./staging/history-table";
import { staging } from "./staging/pool";

/** The preview's deadline, under the web's 10 s wait. */
const PREVIEW_SECONDS = 9;
/** A zip package's preview downloads the date's zip first: under the web's minute for these reads (REPORT_DETECT_DEADLINE_MS). */
const PACKAGE_PREVIEW_SECONDS = 45;
/** A package's preview reads its first few members, each up to its first PREVIEW_FILE_BYTES. */
const PREVIEW_MEMBERS = 5;
const previews = new RateLimiter("import-preview", 60, 60_000);

/**
 * `queryId`: the card to read; the first one when left out. A file feed reads its date's file instead (`feedId`: a saved
 * feed, its server and its kept copy; `typed`: a new feed's server as typed).
 */
export async function preview(ctx: Ctx, spec: ImportFeedSpec, date: string, queryId?: string, file: PreviewFrom = {}): Promise<ImportPreviewDto> {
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
    const compiled = card.mapping?.length ? compileAll(card.mapping, "db_host") : null;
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
/** Where a file preview reads: a saved feed (`saved` = its saved location, so its kept copy is read only for the same file), or a server as typed. */
type PreviewFrom = { feedId?: string; typed?: ImportFileConnectionTyped; zipPassword?: string; saved?: ImportFileLocation };

async function previewFile(ctx: Ctx, spec: ImportFileFeedSpec, date: string, o: PreviewFrom): Promise<ImportPreviewDto> {
  if (!spec.location || !spec.read) throw new ApiError("bad_request", "Set where the file is and how it is read to preview a date.");
  if (spec.location.package) return previewPackage(ctx, spec, date, o);
  const { location, read } = spec;
  let result = "error";
  try {
    let got: { bytes: Uint8Array; complete: boolean; path: string; name: string; size: number; kept: boolean } | { note: string } | null = null;
    if (o.feedId && !o.typed) {
      const h = history();
      const [v] = await staging().select({ name: h.fileName, hash: h.fileHash, size: h.fileSize, path: h.remotePath }).from(h)
        .where(and(eq(h.source, spec.historySource), eq(h.fileDate, date), eq(h.status, "IMPORTED"))).limit(1);
      const local = v ? await keptCopy(o.feedId, date, v.hash.trim(), v.name) : null;
      if (v && local) {
        const f = Bun.file(local);
        const bytes = new Uint8Array(await f.slice(0, PREVIEW_FILE_BYTES + 1).arrayBuffer());
        got = { bytes: bytes.subarray(0, PREVIEW_FILE_BYTES), complete: bytes.length <= PREVIEW_FILE_BYTES, path: v.path ?? v.name, name: v.name, size: f.size, kept: true };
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
        return { ...head, path, name: f.name, size: f.size, kept: false };
      }, stop));
    }
    if ("note" in got) { result = "no_file"; return notRead(got.note); }
    result = "ok";
    const rows = await readFileRows(bytesOf(got.bytes), read, got.complete ? Infinity : PREVIEW_COUNT_CAP, !got.complete);
    const compiled = spec.mapping?.length ? compileAll(spec.mapping, "file") : null;
    if (compiled && "error" in compiled) throw new ApiError("bad_request", `Mapping: ${compiled.column}: ${compiled.error}.`);
    // the file's values as a run reads them (file.*)
    const file = fileValues({ date, name: got.name, reportDate: rows.report?.reportDate });
    const { mapped, leftOut } = compiled ? mapFileRows(spec, compiled, rows.rows.map((raw) => ({ raw, file })), false) : { mapped: [], leftOut: [] };
    const capped = !got.complete || rows.capped;
    return {
      ready: true, columns: read.columns, rows: rows.rows.slice(0, PREVIEW_ROWS), total: rows.rows.length, capped,
      hash: capped ? null : createHash("sha256").update(got.bytes).digest("hex"), mapped, leftOut,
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

/**
 * A package feed's date as a run would read it (spec 2026-12-01 §6), nothing written: the zip (a saved feed's kept copy
 * of the imported version, else the server's, read in a temporary folder), the members its pattern picks, each read on
 * its own; every row (a member's name in source_member when the feed takes several), the first PREVIEW_ROWS mapped,
 * what each member gave, and why the date wouldn't load. The password: one typed for this read, else the stored one of
 * the feed's own server (a server typed with fresh credentials only gets the one typed with it).
 */
async function previewPackage(ctx: Ctx, spec: ImportFileFeedSpec, date: string, o: PreviewFrom): Promise<ImportPreviewDto> {
  const location = spec.location!, read = spec.read!, pkg = location.package!;
  let result = "error";
  const readOf = async (src: ZipSource, name: string, password: string | null) =>
    readPackage(src, name, pkg, read, date, password, PREVIEW_COUNT_CAP, { preview: { members: PREVIEW_MEMBERS, bytes: PREVIEW_FILE_BYTES } });
  try {
    type Got = { p: Awaited<ReturnType<typeof readOf>>; path: string; name: string; size: number; hash: string; kept: boolean } | { note: string };
    let got: Got | null = null;
    const saved = o.feedId ? await feedCredential(o.feedId) : null;
    // the kept zip of the date's imported version, when the edited location still names the same file
    if (o.feedId && !o.typed && sameFile(o.saved, location)) {
      const h = history();
      const [v] = await staging().select({ name: h.fileName, hash: h.fileHash, path: h.remotePath }).from(h)
        .where(and(eq(h.source, spec.historySource), eq(h.fileDate, date), eq(h.status, "IMPORTED"))).limit(1);
      const name = v ? keptName(spec, v.name, v.path) : null;
      const local = v && name ? await keptCopy(o.feedId, date, v.hash.trim(), name) : null;
      if (v && name && local) got = { p: await readOf(fileSource(local), name, o.zipPassword ?? saved?.zipPassword ?? null), path: v.path ?? name, name, size: Bun.file(local).size, hash: v.hash.trim(), kept: true };
    }
    if (!got) {
      const server = o.typed ? typedServer(o.typed) : saved;
      if (!server) throw new ApiError("invalid_state", "Save the feed's server first.");
      const password = o.zipPassword ?? server.zipPassword;
      got = await deadline(PACKAGE_PREVIEW_SECONDS, (stop) => withServer(server.server, server.secret, async (srv): Promise<Got> => {
        const l = await look(srv, location, date);
        const problem = lookProblem(l);
        if (problem) return { note: problem.message };
        const f = l.matches[0]!;
        const path = remotePath(l.folder, f.name);
        return withServerZip(srv, path, async (src, hash) => ({ p: await readOf(src, f.name, password), path, name: f.name, size: f.size, hash: await hash(), kept: false }));
      }, stop));
    }
    if ("note" in got) { result = "no_file"; return notRead(got.note); }
    result = got.p.unreadable ? "unreadable" : "ok";
    return packageDto(spec, pkg, date, got);
  } catch (e) {
    if (e instanceof FileServerError) { result = e.kind; throw new ApiError("bad_request", e.message); }
    throw e;
  } finally {
    log.info({ userId: ctx.user.id, feedId: o.feedId ?? null, date, result }, "import package preview");
  }
}

/**
 * A file's rows mapped as a run maps them: the first PREVIEW_ROWS the table would get (a row left out isn't one) with
 * each one's problems, and, over every row read, those the feed's rows to load keep out, by reason. `tag`: a
 * package taking every member, whose rows say their member (source_member).
 */
function mapFileRows(spec: ImportFileFeedSpec, compiled: CompiledMapping, rows: readonly { raw: Raw; file: FileValues; member?: string }[], tag: boolean) {
  const rules = hasRowRules(spec) ? { keepOnly: spec.keepOnly, leaveOut: spec.leaveOut } : undefined;
  const kinds = ruleKinds(spec.table?.columns ?? []);
  const mapped: ImportPreviewDto["mapped"] = [];
  const left = new Map<string, number>();
  // without rules only the rows shown are mapped; with them every row, to count what they keep out
  for (const { raw, file, member } of rules ? rows : rows.slice(0, PREVIEW_ROWS)) {
    const m = mapRow(raw, null, compiled, file);
    if ("values" in m) {
      const out = excludedBy(m.values, rules, kinds);
      if (out) { left.set(out, (left.get(out) ?? 0) + 1); continue; }
      if (mapped.length < PREVIEW_ROWS) mapped.push({ values: tag && member !== undefined ? { ...m.values, [SOURCE_MEMBER]: member } : m.values, errors: spec.table ? validateRow(m.values, spec.table) : [] });
    } else if (mapped.length < PREVIEW_ROWS) mapped.push({ values: null, errors: ["unmapped" in m ? m.unmapped : m.error] });
  }
  return { mapped, leftOut: [...left].map(([reason, rows]) => ({ reason, rows })) };
}

function packageDto(spec: ImportFileFeedSpec, pkg: ImportFilePackage, date: string, g: { p: Awaited<ReturnType<typeof readPackage>>; path: string; name: string; size: number; hash: string; kept: boolean }): ImportPreviewDto {
  const tag = pkg.take === "all";
  // the mapping reads a row as a run does (no source_member: the run writes it beside the mapped columns), with its
  // member's file values (file.*: the zip's name, the member's, the member's report date)
  const read = g.p.cards.flatMap((c) => c.rows.map((raw) => ({ member: c.name, raw, file: fileValues({ date, name: g.name, member: c.name, reportDate: c.reportDate }) })));
  const rows = read.map((x) => (tag ? { [SOURCE_MEMBER]: x.member, ...x.raw } : x.raw));
  const compiled = spec.mapping?.length ? compileAll(spec.mapping, "file") : null;
  if (compiled && "error" in compiled) throw new ApiError("bad_request", `Mapping: ${compiled.column}: ${compiled.error}.`);
  const { mapped, leftOut } = compiled ? mapFileRows(spec, compiled, read, tag) : { mapped: [], leftOut: [] };
  return {
    ready: true, columns: tag ? [SOURCE_MEMBER, ...spec.read!.columns] : spec.read!.columns, rows: rows.slice(0, PREVIEW_ROWS), total: rows.length, capped: g.p.capped,
    hash: g.hash, mapped, leftOut, unmapped: g.p.unreadable ? [{ reason: g.p.unreadable, rows: g.p.bad }] : [],
    file: { path: g.path, size: g.size, kept: g.kept }, note: null, report: null, members: g.p.members, membersTotal: g.p.members.length + g.p.more,
  };
}
