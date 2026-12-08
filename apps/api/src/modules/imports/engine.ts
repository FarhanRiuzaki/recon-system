// The import engine (spec §5): import-host's engine.py, one batch = one feed × one MIS date. Per date: readiness →
// fetch → hash → decide (history) → claim the PROCESSING row → map, validate, dedupe, then in one staging transaction
// either load the date (its first version: insert, as import-host) or revise it (spec 2026-11-30 §8: an IMPORTED or
// RERUN date read again is compared on the dedupe key, only what changed is written, nothing is removed: staging/load.ts
// revise), mark IMPORTED; any failure rolls it back and marks the batch FAILED. A revision that changed nothing isn't
// written: the claim closes without a version. A date a recon signed off is read like any other (owner, 2 Dec): the
// lock is the source's, which never stores a signed-off business date's rows (ingest). A feed's query cards
// (owner 27 Nov) are read in order and load together as that one batch, each card's rows mapped through its own mapping;
// a code found in the rows of two cards fails the date (it would load twice). Every outcome is one import_checks row
// (NOT READY included, which history never records).
// A run (one job) is one import_runs row with a heartbeat, so Monitoring tells a stuck run from an idle one.
import { and, eq, inArray, sql, TransactionRollbackError } from "drizzle-orm";
import type { ImportReportTotalsResult } from "@starterkit/shared/contracts/import-report";
import type { ImportCodeRules, ImportDbFeedSpec, ImportFeedSpec, ImportFileFeedSpec, ImportMapping } from "@starterkit/shared/contracts/imports";
import type { ImportZipReadMemberDto } from "@starterkit/shared/contracts/import-zip";
import { FILE_ENGINE_LABEL, packageFileName, SOURCE_MEMBER, ZIP_MEMBERS_KEPT } from "@starterkit/shared/import-files";
import { excludedBy, ruleKinds } from "@starterkit/shared/import-row-rules";
import { CONNECTION_FAILED, FILE_CHANGED, HEARTBEAT_STALE_SECONDS, KEY_CLASHES_MAX, MONITOR_DAYS } from "@starterkit/shared/imports";
import { lastRun, parseCron } from "@starterkit/shared/cron";
import { appDate, shiftDate } from "@starterkit/ui/lib/format";
import type { Tx } from "../../kernel/db";
import { isConnectFailure, isHbaRefusal, refusalTally, sameTarget, sqlstateOf } from "../../kernel/db-retry";
import { importFeedLock } from "../../kernel/locks";
import { log } from "../../kernel/log";
import { ConnectorError } from "../ingest";
import { connectorOf, hostCredential } from "./connections";
import { feedCredential } from "./file-connections";
import { FileServerError, isServerTarget, SERVER_UNREACHABLE, ServerStop, withServer } from "./file-server";
import { type Look, look, lookProblem, readFileRows, remotePath, unreadableMessage } from "./file-source";
import { download, fileMaxBytes, fileMaxRows, type Kept, tooLargeMessage, tooManyRowsMessage } from "./files";
import { reportProblemMessage } from "./report-file";
import { keepPackage, PackageBusyError, readPackage } from "./packages";
import { fileSource } from "./zip";
import { batchHash } from "./hash";
import { compileAll, type CompiledMapping, type FileValues, fileValues, mapRow } from "./mapping";
import { codesInTwoCards, type DateSpan, dateSpans, jakartaAt, latestDateOf, STILL_FAILED, twiceReadMessage, validateRow } from "./rules";
import { importChecks, importFeeds, importRuns } from "./schema";
import {
  type BatchKey, batchKeyOf, claim, closeClaim, type Counts, decide, IN_PROGRESS, markFailed, markImported, pendingDates, type Relook, type Remote, relookCandidates, REVISION, SKIP_FAILED,
  SKIP_IMPORTED, updateRemote, versionsAfterClaim,
} from "./staging/history";
import { existingKeys, hasRows, imageOf, insertRows, keyOf, type Revision, revise } from "./staging/load";
import { STAGING_REFUSED, STAGING_UNREACHABLE, stagingForJobs, stagingTarget } from "./staging/pool";
import { history } from "./staging/history-table";
import { membersReady, revisionsReady, tableExists, writerLock, writeStamp } from "./staging/table";
import { type CardRead, readDate } from "./source";

export type Outcome = "SUCCESS" | "DRY_RUN" | "SKIPPED" | "NOT_READY" | "FAILED";
export type FeedRow = typeof importFeeds.$inferSelect;
/** `stop`: a file feed's run past its longest time (schedule.maxMinutes) closes its server connections and stops. */
export type RunOpts = { force?: boolean; dryRun?: boolean; trigger: "schedule" | "manual"; userId?: string | null; runId?: string | null; stop?: ServerStop };

/** A data-level failure of a date (an unverified code, an invalid row): its message is ours, without a stack. */
class ImportFailure extends Error {}
/** A date not written on purpose (a revision found nothing changed): the claim closes, no version. */
class NotWritten extends Error {
  constructor(message: string, readonly kind: "no_change", readonly counts: Loaded | null = null) { super(message); }
}

/** Why a revision can't run on a table made before revisions (no deleted_at). */
export const PREPARE_FIRST = "The table isn't prepared for revisions: a date read again marks the rows the source no longer has as deleted, "
  + "and the table has no deleted_at column for it yet. Prepare it under Table and mapping (Prepare for revisions), then run the date again.";
/**
 * Columns written with a row but left out of a revision's compare: a row otherwise the same keeps its old source_member
 * (a member renamed, or the first revision after Prepare for zip members, doesn't mark every row updated).
 */
const QUIET = [SOURCE_MEMBER];
/** Why a feed taking every matching member of a zip can't load into a table without source_member (spec 2026-12-01 §6). */
export const PREPARE_MEMBERS_FIRST = "The table isn't prepared for zip members: the feed reads several members into it, and each row says which member it came from "
  + `in ${SOURCE_MEMBER}, a column the table doesn't have yet. Prepare it under Table and mapping (Prepare for zip members), then run the date again.`;

/** Connector failures that mean the source couldn't be reached (Monitoring: Connection failing), not a bad query. */
const UNREACHABLE = new Set(["timeout", "login", "access", "tls", "host", "database"]);
/** A run's longest time in ms instead of its schedule's maxMinutes (tests shorten it; null = the schedule's). */
export const runLimits: { maxMs: number | null } = { maxMs: null };
/** How a date's failed check says its run was stopped at its longest time. */
const STOPPED = "Stopped: the run went past the feed's longest time (Stuck after), so its connection was closed.";
/** Heartbeat of a running run (Monitoring calls a run stuck after HEARTBEAT_STALE_SECONDS without one). */
const HEARTBEAT_MS = 30_000;

/**
 * A failure as one line for history and the check log: ours as written; staging refusing this host by its pg_hba.conf
 * (still, after the pool's retries) or unreachable on the network as CONNECTION_FAILED and why, never the server's text
 * (it names the host and user); any other database error by its own message (never Drizzle's, which holds the SQL and
 * the values). Only staging is reached through a PostgreSQL error here: the DWH answers ConnectorErrors.
 */
function messageOf(e: unknown): string {
  if (e instanceof ImportFailure) return e.message;
  if (isHbaRefusal(e)) return `${CONNECTION_FAILED} ${STAGING_REFUSED}`;
  if (isConnectFailure(e)) {
    const code = sqlstateOf(e) ?? (e as { code?: unknown }).code ?? (e as { cause?: { code?: unknown } }).cause?.code;
    return `${CONNECTION_FAILED} ${STAGING_UNREACHABLE}${typeof code === "string" ? ` (${code})` : ""}. The next run tries again.`;
  }
  const cause = (e as { cause?: { message?: string } }).cause?.message;
  const err = e as { name?: string; message?: string };
  return `${err.name ?? "Error"}: ${cause ?? err.message ?? "unknown error"}`.slice(0, 1000);
}

type CheckCounts = { rows?: number; inserted?: number; updated?: number; deleted?: number; unchanged?: number };
async function check(on: Tx, feed: FeedRow, date: string, o: RunOpts, result: "not_ready" | "imported" | "skipped" | "failed" | "dry_run",
  more: CheckCounts & {
    historyId?: string | null; message?: string | null; file?: { name: string; size: number; hash: string } | null; totals?: ImportReportTotalsResult | null; reportDate?: string | null;
    members?: ImportZipReadMemberDto[] | null; dates?: DateSpan[] | null;
  } = {}): Promise<void> {
  await on.insert(importChecks).values({
    id: Bun.randomUUIDv7(), feedId: feed.id, runId: o.runId ?? null, fileDate: date, trigger: o.trigger, result,
    rows: more.rows ?? null, inserted: more.inserted ?? null, updated: more.updated ?? null, deleted: more.deleted ?? null, unchanged: more.unchanged ?? null,
    historyId: more.historyId ?? null, message: more.message ?? null, userId: o.userId ?? null,
    fileName: more.file?.name ?? null, fileSize: more.file?.size ?? null, fileHash: more.file?.hash ?? null, totals: more.totals ?? null, reportDate: more.reportDate ?? null,
    // a package's members, the first ZIP_MEMBERS_KEPT and how many in all
    members: more.members ? { list: more.members.slice(0, ZIP_MEMBERS_KEPT), total: more.members.length } : null,
    dates: more.dates ?? null,
  });
}

/** What a load or a revision did, as the check row and its sentence say it. */
/** `restored`: a first load's keys found deleted under another date and brought back into this one (a revision counts them in its own). */
/** `dates`: the date columns' earliest and latest values among the mapped rows (dateSpans: information only). */
/** `leftOut`: a file feed's rows its rows to load kept out, by reason (none: an empty list). */
type Loaded = Counts & { revision: Revision | null; restored: number; dates?: DateSpan[]; leftOut?: { reason: string; rows: number }[] };
function loadedText(c: Loaded, rerun: boolean): string {
  const left = c.leftOut?.length ? `; ${c.leftOut.map((l) => `${l.rows} left out (${l.reason})`).join(", ")}` : "";
  const tail = `${c.duplicateInFile} duplicate in the batch, ${c.alreadyInDb} already in the table${left}${rerun ? "; rerun as asked" : ""}.`;
  const r = c.revision;
  if (!r) return c.restored ? `${c.restored} brought back (marked deleted under another date); ${tail}` : tail;
  const updated = `${r.updated} updated${r.restored ? ` (${r.restored} brought back)` : ""}`;
  return `Revised: ${updated}, ${r.inserted} added, ${r.deleted} marked deleted, ${r.unchanged} the same; ${tail}`;
}

/**
 * One MIS date read and ready to load: its history batch (`key`; `fileName` as history names it), its size and content
 * hash, its rows by card with each card's mapping and the code rules. A host feed's comes from the DWH (one card per
 * query), a file feed's from its server (one card: the file). `file` = the file as the check rows name it; `unreadable`
 * = why its lines don't read as the format (the date fails once claimed, as import-biller's parse error); `done` removes
 * a dry run's download.
 */
type Got = {
  key: BatchKey; fileName: string; fileSize: number; hash: string; total: number; cards: CardRead[];
  mappingOf: (cardId: string) => ImportMapping; codeRules: ImportCodeRules | null; remote: Remote | null;
  file: { name: string; size: number; hash: string } | null; unreadable: string | null; done?: () => Promise<void>;
  /** A report's own totals as compared (spec 2026-12-01 §8), null otherwise. */
  totals?: ImportReportTotalsResult | null;
  /** A report's own date (its header's), information only. */
  reportDate?: string | null;
  /** A package's members read (spec 2026-12-01 §6), each on its card; null for a plain file. */
  members?: ImportZipReadMemberDto[] | null;
  /** A package's rows say their member (source_member): `required` when the feed takes every matching member. */
  memberColumn?: "required" | "optional" | null;
};

/** A run's first look at a file feed's date (the second, readySeconds later, tells a file still being written). */
export type FirstLook = Look;

/** One MIS date of `feed` (engine.py `process_date`). `on` = recon-system's database (checks); staging through its job pool. */
export async function processDate(on: Tx, feed: FeedRow, date: string, o: RunOpts, first?: FirstLook): Promise<Outcome> {
  const spec = feed.spec as ImportFeedSpec;
  const got = spec.kind === "file" ? await readFileDate(on, feed, spec, date, o, first) : await readHostDate(on, feed, spec, date, o);
  if (typeof got === "string") return got;
  try {
    return await loadDate(on, feed, spec, date, o, got);
  } finally {
    await got.done?.().catch(() => {});
  }
}

const tagOf = (feed: FeedRow, date: string, o: RunOpts) => ({ feedId: feed.id, feed: feed.name, date, dryRun: !!o.dryRun });

/** A host feed's date from the DWH: the readiness query, then every query card (NOT READY or a failed read is checked here). */
async function readHostDate(on: Tx, feed: FeedRow, spec: ImportDbFeedSpec, date: string, o: RunOpts): Promise<Got | Outcome> {
  let read: Awaited<ReturnType<typeof readDate>>;
  let dwh = "";
  try {
    if (!spec.queries?.length || !spec.readinessQuery) throw new ImportFailure("Write the query and the readiness query first.");
    const cred = await hostCredential(on);
    dwh = `${cred.options.host}/${cred.options.database}`;
    const c = connectorOf(cred.options, cred.password);
    try {
      read = await readDate(c, spec.readinessQuery, spec.queries, date);
    } finally {
      void c.close().catch(() => {});
    }
  } catch (e) {
    // the DWH by its host and database (never the login), so Monitoring says which database failed and why
    const message = e instanceof ConnectorError ? (UNREACHABLE.has(e.kind) ? `${CONNECTION_FAILED} The DWH (${dwh}): ${e.message}` : e.message) : messageOf(e);
    log.warn({ ...tagOf(feed, date, o), kind: e instanceof ConnectorError ? e.kind : "error" }, "import read failed");
    await check(on, feed, date, o, "failed", { message });
    return "FAILED";
  }
  if (!read.ready) {
    await check(on, feed, date, o, "not_ready", { message: "The source hasn't loaded this date yet." });
    return "NOT_READY";
  }
  const name = `${spec.batchPrefix}:${date}`;
  const total = read.cards.reduce((n, c) => n + c.rows.length, 0);
  return {
    key: name, fileName: name, fileSize: total, hash: batchHash(read.cards), total, cards: read.cards,
    mappingOf: (id) => spec.queries?.find((q) => q.id === id)?.mapping ?? [], codeRules: spec.codeRules ?? null, remote: null, file: null, unreadable: null,
  };
}

/**
 * A file feed's date from its server (spec 2026-12-01 §5): the location looked at (the run's first look, or one now),
 * no file = NOT READY, several = FAILED; ready when its size held over `readySeconds` (else NOT READY: still being
 * written); downloaded (kept, or a dry run's own copy), hashed and read through the format. A server that can't be
 * reached or let in is a failed check starting with CONNECTION_FAILED (Monitoring: Connection failing).
 */
async function readFileDate(on: Tx, feed: FeedRow, spec: ImportFileFeedSpec, date: string, o: RunOpts, first?: FirstLook): Promise<Got | Outcome> {
  const tag = tagOf(feed, date, o);
  const { location, read } = spec;
  if (!location || !read || !spec.table) {
    await check(on, feed, date, o, "failed", { message: "Set where the file is, how it is read and its table first." });
    return "FAILED";
  }
  const cred = await feedCredential(feed.id, on);
  if (!cred) {
    await check(on, feed, date, o, "failed", { message: "Save the feed's server first (Connection)." });
    return "FAILED";
  }
  type Fetched = { problem: { kind: "missing" | "several" | "changing" | "too_large"; message: string } } | { kept: Kept; name: string; path: string; size: number; mtime: Date | null; reused?: boolean };
  let got: Fetched;
  try {
    got = await withServer(cred.server, cred.secret, async (srv): Promise<Fetched> => {
      const l = first ?? await look(srv, location, date);
      const problem = lookProblem(l);
      if (problem) return { problem };
      const f = l.matches[0]!;
      const path = remotePath(l.folder, f.name);
      // over the size limit (stage 1 reads a file whole): not downloaded at all
      if (f.size > fileMaxBytes()) return { problem: { kind: "too_large", message: tooLargeMessage(f.size) } };
      if (location.readySeconds > 0) {
        if (!first) await Bun.sleep(location.readySeconds * 1000);
        const now = await srv.stat(path);
        if (now.size !== f.size) return { problem: { kind: "changing", message: `${f.name} is still being written: its size changed from ${f.size} to ${now.size} bytes between two looks. The next run takes it.` } };
      }
      // a zip package (spec 2026-12-01 §6): one download per date shared with the other feeds naming the same zip
      const kept: Kept & { reused?: boolean } = location.package
        ? await keepPackage(srv, cred.server, { path, name: f.name, size: f.size, mtime: f.modifiedAt }, feed.id, date, !!o.dryRun, o.stop)
        : await download(srv, path, f.name, feed.id, date, !!o.dryRun);
      if (kept.size !== f.size) {
        await kept.drop();
        return { problem: { kind: "changing", message: `${f.name} changed while it was downloaded (${f.size} bytes listed, ${kept.size} read). The next run takes it.` } };
      }
      return { kept, name: f.name, path, size: f.size, mtime: f.modifiedAt, reused: kept.reused };
    }, o.stop);
  } catch (e) {
    const where = `The ${FILE_ENGINE_LABEL[cred.server.engine]} server (${cred.server.host})`;
    // another feed's run downloading the same zip past the wait: this run's failure, not the server's (no Connection failing)
    const message = e instanceof PackageBusyError ? e.message
      : !(e instanceof FileServerError) ? messageOf(e)
      : e.kind === "too_large" ? tooLargeMessage(null)
      : e.kind === "stopped" ? `${STOPPED} The date is taken again by the next run.`
      : SERVER_UNREACHABLE.has(e.kind) ? `${CONNECTION_FAILED} ${where}: ${e.message}` : `${where}: ${e.message}`;
    log.warn({ ...tag, kind: e instanceof FileServerError ? e.kind : "error" }, "import file read failed");
    await check(on, feed, date, o, "failed", { message });
    return "FAILED";
  }
  if ("problem" in got) {
    const notReady = got.problem.kind === "missing" || got.problem.kind === "changing";
    await check(on, feed, date, o, notReady ? "not_ready" : "failed", { message: got.problem.message });
    return notReady ? "NOT_READY" : "FAILED";
  }
  const kept = got.kept;
  if (location.package) {
    // each member read on its own, checked against its own totals; any one failing fails the date (nothing loaded)
    const pkg = location.package;
    const p = await readPackage(fileSource(kept.local), got.name, pkg, read, date, cred.zipPassword, fileMaxRows());
    log.info({ ...tag, members: p.members.length, rows: p.cards.reduce((n, c) => n + c.rows.length, 0), shared: !!got.reused, failed: !!p.unreadable }, "import package read");
    return {
      key: batchKeyOf(null, date), fileName: packageFileName(got.name, p.names.length ? p.names : [pkg.member]), fileSize: kept.size, hash: kept.hash,
      total: p.cards.reduce((n, c) => n + c.rows.length, 0) + p.bad, cards: p.cards, mappingOf: () => spec.mapping ?? [], codeRules: null,
      remote: { path: got.path, size: got.size, mtime: got.mtime, downloadedAt: new Date() },
      file: { name: got.name, size: kept.size, hash: kept.hash }, unreadable: p.unreadable, done: kept.drop,
      totals: p.totals, reportDate: p.reportDate, members: p.members, memberColumn: pkg.take === "all" ? "required" : "optional",
    };
  }
  // streamed from the kept file (both readers read a line at a time); a report is checked against its own totals and
  // its format (spec 2026-12-01 §7.3, §8) here, before anything is claimed or loaded
  // at most IMPORT_FILE_MAX_ROWS rows are held (a report still checks every line); past it the date fails, nothing loaded
  const rows = await readFileRows(Bun.file(kept.local).stream(), read, fileMaxRows());
  const card: CardRead = { id: "file", name: got.name, columns: rows.columns, rows: rows.rows, capped: false };
  if (rows.report) log.info({ ...tag, lines: rows.report.lines, rows: rows.report.rows, unclassified: rows.report.roles.unclassified, totals: rows.report.totals ? `${rows.report.totals.matched}/${rows.report.totals.checked}` : "off", problems: rows.report.problems.length }, "import report read");
  return {
    key: batchKeyOf(null, date), fileName: got.name, fileSize: kept.size, hash: kept.hash, total: rows.rows.length + (rows.bad?.count ?? 0), cards: [card],
    mappingOf: () => spec.mapping ?? [], codeRules: null,
    remote: { path: got.path, size: got.size, mtime: got.mtime, downloadedAt: new Date() },
    file: { name: got.name, size: kept.size, hash: kept.hash }, unreadable: rows.capped ? tooManyRowsMessage() : rows.bad ? unreadableMessage(rows.bad) : rows.report ? reportProblemMessage(rows.report) : null, done: kept.drop,
    totals: rows.report?.totals ?? null, reportDate: rows.report?.reportDate ?? null,
  };
}

/** The shared part of a date (engine.py `process_date` after the read): decide, claim, load or revise, check. */
async function loadDate(on: Tx, feed: FeedRow, spec: ImportFeedSpec, date: string, o: RunOpts, got: Got): Promise<Outcome> {
  const tag = tagOf(feed, date, o);
  const { hash, total, file } = got;
  const totals = got.totals ?? null;
  const reportDate = got.reportDate ?? null;
  const members = got.members ?? null;
  const st = stagingForJobs();
  // staging still refusing this host after the pool's retries: a failed check saying so (Monitoring: Connection
  // failing); nothing was written, the refused statement never reached the server
  const refused = async (e: unknown): Promise<Outcome> => {
    if (!isHbaRefusal(e)) throw e;
    log.warn({ ...tag, kind: "access" }, "import staging refused");
    await check(on, feed, date, o, "failed", { rows: total, file, totals, reportDate, members, message: messageOf(e) });
    return "FAILED";
  };
  let d: Awaited<ReturnType<typeof decide>>;
  try {
    d = await decide(st, spec.historySource, got.key, hash, !o.dryRun);
  } catch (e) {
    return refused(e);
  }
  // forced (a run of chosen dates): an imported date is read again; so is a failed one, which a real run released
  // before it queued (a dry run releases nothing, and a FAILED batch with this content would stop it here)
  if (o.force && (d.action === SKIP_IMPORTED || d.action === SKIP_FAILED)) d = { ...d, action: REVISION, historyId: null };
  if (d.action === IN_PROGRESS) {
    await check(on, feed, date, o, "skipped", { rows: total, file, totals, reportDate, members, historyId: d.historyId, message: "Another run is loading this date." });
    return "SKIPPED";
  }
  if (d.action === SKIP_IMPORTED) {
    // a file downloaded again with the same bytes: its version remembers the server's size and time now (import-biller's update_remote)
    if (got.remote && !o.dryRun && d.historyId) await updateRemote(st, d.historyId, got.remote).catch(() => {});
    await check(on, feed, date, o, "skipped", { rows: total, file, totals, reportDate, members, historyId: d.historyId, message: file ? "The same file is already imported." : "The same content is already imported." });
    return "SKIPPED";
  }
  if (d.action === SKIP_FAILED) {
    await check(on, feed, date, o, "failed", { rows: total, file, totals, reportDate, members, historyId: d.historyId, message: file ? "The same file already failed: fix the cause, then retry the date." : "The same content already failed: fix the cause, then retry the date." });
    return "FAILED";
  }
  let historyId: string | null = null;
  if (!o.dryRun) {
    try {
      // a file feed's batch is its date (its file's name may change): one claim per date, whatever the name
      historyId = await claim(st, { source: spec.historySource, fileName: got.fileName, fileDate: date, fileSize: got.fileSize, fileHash: hash, previousId: d.replaceIds[0] ?? null, remote: got.remote }, typeof got.key !== "string");
    } catch (e) {
      return refused(e);
    }
    if (!historyId) {
      await check(on, feed, date, o, "skipped", { rows: total, file, totals, reportDate, members, message: "Another run claimed this date just now." });
      return "SKIPPED";
    }
  }
  let versions: { id: string; status: string }[] | null = null;
  try {
    if (got.unreadable) throw new ImportFailure(got.unreadable);
    // holding the batch now: its versions as they stand, in case another run finished one since decide()
    versions = historyId ? await versionsAfterClaim(st, spec.historySource, got.key, historyId) : null;
    const earlier = versions ? versions.map((v) => v.id) : d.replaceIds;
    // a version the date's state hangs on (set to rerun, failed): even an unchanged revision records a new one over it
    const mustRecord = versions ? versions.some((v) => v.status === "RERUN" || v.status === "FAILED") : true;
    const counts = await load(st, spec, got, date, historyId, earlier, { dryRun: !!o.dryRun, mustRecord });
    const r = counts.revision;
    await check(on, feed, date, o, o.dryRun ? "dry_run" : "imported", {
      rows: counts.totalRows, inserted: counts.insertedRows, historyId, file, totals, reportDate, members, dates: counts.dates,
      ...(r ? { updated: r.updated, deleted: r.deleted, unchanged: r.unchanged } : counts.restored ? { updated: counts.restored } : {}),
      message: loadedText(counts, d.rerunIds.length > 0),
    });
    log.info({ ...tag, historyId, ...counts, revision: undefined, dates: undefined, ...(r ? { updated: r.updated, deleted: r.deleted, unchanged: r.unchanged, restored: r.restored } : {}) },
      o.dryRun ? "import dry run" : r ? "import date revised" : "import date loaded");
    return o.dryRun ? "DRY_RUN" : "SUCCESS";
  } catch (e) {
    if (e instanceof NotWritten) {
      if (historyId) await closeClaim(st, historyId, e.message).catch(() => {}); // else reclaimed as stale after 60 minutes
      // the file read again gives the rows loaded: the imported version remembers the server's size and time now, so
      // the next look doesn't say again that the file changed (a later-day resend only touched, owner 4 Dec)
      const current = versions?.find((v) => v.status === "IMPORTED")?.id;
      if (got.remote && current) await updateRemote(st, current, got.remote).catch(() => {});
      const r = e.counts?.revision;
      await check(on, feed, date, o, "skipped", { rows: total, file, totals, reportDate, members, historyId, dates: e.counts?.dates, ...(r ? { inserted: 0, updated: 0, deleted: 0, unchanged: r.unchanged } : {}), message: e.message });
      log.info({ ...tag, kind: e.kind }, "import date not written");
      return "SKIPPED";
    }
    const message = messageOf(e);
    if (!(e instanceof ImportFailure)) log.error({ ...tag, historyId, err: { name: (e as Error).name } }, "import date failed");
    if (historyId) await markFailed(st, historyId, message).catch(() => {}); // else reclaimed as stale after 60 minutes
    await check(on, feed, date, o, "failed", { rows: total, file, totals, reportDate, members, historyId, message });
    return "FAILED";
  }
}

/**
 * Map, validate, dedupe and (unless a dry run) load or revise, in one staging transaction (engine.py `load_batch`).
 * Every card's rows, in card order, each through its own mapping, are the one batch. A date whose versions hold rows
 * (or an IMPORTED or RERUN one) is revised (staging/load.ts revise): its rows must be unique on the dedupe key (two
 * different rows of one key fail the date: the key isn't the transaction's identity for this data; identical rows are
 * one, as a reversal's two rows are) and the table needs deleted_at. A dry run's transaction is read-only and rolled
 * back; it answers what it would have written.
 */
async function load(st: Tx, spec: ImportFeedSpec, got: Got, date: string, historyId: string | null, earlier: string[],
  o: { dryRun: boolean; mustRecord: boolean }): Promise<Loaded> {
  const table = spec.table!;
  const cards = got.cards;
  const several = cards.length > 1;
  // a code two cards both read would load its rows twice: refused before anything is written
  const column = got.codeRules?.column ?? "TLBTCD";
  // a file feed's cards are a package's members, each read as its own file: no code rules to split them
  const twice = several && spec.kind === "db_host" ? codesInTwoCards(cards, column) : [];
  if (twice.length) throw new ImportFailure(twiceReadMessage(column, twice));
  const mappings: { card: CardRead; compiled: CompiledMapping; file: FileValues | null }[] = [];
  for (const card of cards) {
    const compiled = compileAll(got.mappingOf(card.id), spec.kind);
    if ("error" in compiled) throw new ImportFailure(`${several && spec.kind === "db_host" ? `Mapping of ${card.name}` : "Mapping"}: ${compiled.column}: ${compiled.error}.`);
    // a file feed's rows read their file's values (file.*): a package's each with its own member and report date
    const file = spec.kind === "file" && got.file
      ? fileValues({ date, name: got.file.name, member: got.members ? card.name : null, reportDate: got.members ? card.reportDate : got.reportDate })
      : null;
    mappings.push({ card, compiled, file });
  }
  let result: Loaded | undefined;
  let noChange: NotWritten | undefined;
  let dates: DateSpan[] = [];
  try {
    await st.transaction(async (tx) => {
      if (o.dryRun) await tx.execute(sql`SET TRANSACTION READ ONLY`);
      const problems = new Map<string, number>();
      // a file feed's rows to load: a row they keep out isn't loaded, counted by reason, before validation and the dedupe key
      const rowRules = spec.kind === "file" ? { keepOnly: spec.keepOnly, leaveOut: spec.leaveOut } : undefined;
      const kinds = ruleKinds(table.columns);
      const leftOut = new Map<string, number>();
      const invalid: string[] = [];
      const mapped: Record<string, string | null>[] = [];
      /** Each mapped row's member (a package's card), by index. */
      const memberOf: string[] = [];
      // a package's rows say which member they came from (spec 2026-12-01 §6): source_member, a system column the
      // table gets when it is created for a zip, or through Prepare for zip members; written as one more column
      const withMember = got.memberColumn ? await membersReady(tx, table.name) : false;
      if (got.memberColumn === "required" && !withMember) throw new ImportFailure(PREPARE_MEMBERS_FIRST);
      const target = withMember ? { ...table, columns: [...table.columns, { name: SOURCE_MEMBER, type: "varchar" as const, required: false }] } : table;
      for (const { card, compiled, file } of mappings) {
        const where = several ? `${card.name}: ` : "";
        for (const raw of card.rows) {
          const m = mapRow(raw, got.codeRules, compiled, file);
          if ("unmapped" in m) { problems.set(m.unmapped, (problems.get(m.unmapped) ?? 0) + 1); continue; }
          if ("error" in m) { invalid.push(where + m.error); continue; }
          const out = excludedBy(m.values, rowRules, kinds);
          if (out) { leftOut.set(out, (leftOut.get(out) ?? 0) + 1); continue; }
          const errors = validateRow(m.values, table);
          if (errors.length) { invalid.push(where + errors.join("; ")); continue; }
          mapped.push(withMember ? { ...m.values, [SOURCE_MEMBER]: card.name } : m.values);
          memberOf.push(card.name);
        }
      }
      const total = cards.reduce((n, c) => n + c.rows.length, 0);
      if (problems.size) {
        throw new ImportFailure(`${[...problems.values()].reduce((a, b) => a + b, 0)} of ${total} rows can't be loaded: ${[...problems].map(([r, n]) => `${r} (${n})`).join("; ")}`);
      }
      if (invalid.length) throw new ImportFailure(`Validation failed: ${invalid.length} of ${total} rows invalid. First: ${invalid[0]}`);
      // the dates the rows hold, for the date's details (a File date's file may hold the day before)
      dates = dateSpans(table, mapped);
      // the table's one writer from here (writerLock): what is compared below can't change before it is written
      if (!o.dryRun) await writerLock(tx, table.name);
      const revision = await hasRows(tx, table, earlier) || await loadedBefore(tx, earlier);
      // in-batch dedupe: identical rows of a key are one (a reversal's two rows); a first load keeps the first row of a
      // key (import-host), a revision refuses two different rows of one key (it couldn't tell which one is the row)
      // a package's members (spec 2026-12-01 §6): one key holding different rows in two members fails a first load too
      // (keeping one would drop the other's row silently); identical rows in two members are one row. The key is read
      // with source_member when the table has it (the dedupe key may name it: each member's own rows).
      const across = several && spec.kind === "file";
      const keyed = withMember ? target : table;
      const seen = new Map<string, { whole: string; member: string }>();
      const unique: Record<string, string | null>[] = [];
      const clashes: string[] = [];
      const acrossMembers: { key: string; members: [string, string] }[] = [];
      mapped.forEach((v, i) => {
        const k = JSON.stringify(keyOf(keyed, v));
        // the row's image without source_member: the same row in two members is one row
        const whole = imageOf(table, v);
        const member = memberOf[i]!;
        const first = seen.get(k);
        if (first === undefined) { seen.set(k, { whole, member }); unique.push(v); return; }
        if (first.whole === whole) return;
        if (across && first.member !== member) { if (acrossMembers.length < KEY_CLASHES_MAX && !acrossMembers.some((c) => c.key === k)) acrossMembers.push({ key: k, members: [first.member, member] }); return; }
        if (revision && clashes.length < KEY_CLASHES_MAX && !clashes.includes(k)) clashes.push(k);
      });
      const keyText = (k: string) => (JSON.parse(k) as (string | null)[]).map((x) => x ?? "NULL").join(" / ");
      const countText = (n: number) => (n === KEY_CLASHES_MAX ? `${KEY_CLASHES_MAX} or more keys` : n === 1 ? "1 key" : `${n} keys`);
      const keyColumns = keyed.dedupe.map((d) => d.column).join(", ");
      const memberHint = across && !keyed.dedupe.some((d) => d.column === SOURCE_MEMBER)
        ? ` If each member holds its own rows, add ${SOURCE_MEMBER} to the dedupe key under Table and mapping (Change dedupe key).` : "";
      if (acrossMembers.length) {
        throw new ImportFailure(`The dedupe key isn't unique across the zip's members, so loading the date would keep one row of a key and drop the other: ${countText(acrossMembers.length)} `
          + `hold different rows in two members (${keyColumns}: ${acrossMembers.slice(0, 3).map((c) => `${keyText(c.key)} in ${c.members[0]} and ${c.members[1]}`).join("; ")}). Nothing was loaded.${memberHint || " Change the dedupe key under Table and mapping to columns that tell the rows apart."} Then run the date again.`);
      }
      if (clashes.length) {
        throw new ImportFailure(`The dedupe key isn't unique in this date's rows, so a revision can't tell which row is which: ${countText(clashes.length)} `
          + `hold different rows (${keyColumns}: ${clashes.slice(0, 3).map(keyText).join("; ")}). `
          + `Change the dedupe key under Table and mapping to columns that tell this data's rows apart, then run the date again.${memberHint}`);
      }
      const prepared = await revisionsReady(tx, table.name);
      if (revision && !prepared) throw new ImportFailure(PREPARE_FIRST);
      const duplicateInFile = mapped.length - unique.length;
      const left = [...leftOut].map(([reason, rows]) => ({ reason, rows }));
      // every stamp this load writes: the writer's clock now, under the writer lock (not the transaction's start)
      const stamp = o.dryRun ? null : await writeStamp(tx);
      if (revision) {
        const r = await revise(tx, target, unique, earlier, o.dryRun ? null : historyId, stamp, QUIET);
        const counts: Loaded = { totalRows: total, insertedRows: r.inserted, duplicateInFile, alreadyInDb: r.alreadyInDb, replacedRows: r.updated + r.deleted, revision: r, restored: 0, dates, leftOut: left };
        if (!o.dryRun && !o.mustRecord && r.inserted + r.updated + r.deleted === 0) {
          noChange = new NotWritten("No change: the source gives the same rows as the imported version. Nothing was written.", "no_change", counts);
          tx.rollback();
        }
        result = counts;
      } else if (prepared) {
        // a first load as revise does it (the date holds no row): a key marked deleted under another date is brought
        // back into this one, as a revision would, instead of skipped and left deleted
        const r = await revise(tx, target, unique, earlier, o.dryRun ? null : historyId, stamp, QUIET);
        result = { totalRows: total, insertedRows: r.inserted, duplicateInFile, alreadyInDb: r.alreadyInDb, replacedRows: 0, revision: null, restored: r.restored, leftOut: left };
      } else {
        const existing = await existingKeys(tx, target, unique.map((v) => keyOf(keyed, v)), earlier);
        const fresh = unique.filter((_, i) => !existing.has(i));
        result = { totalRows: total, insertedRows: o.dryRun ? fresh.length : await insertRows(tx, target, fresh, historyId!, stamp), duplicateInFile, alreadyInDb: existing.size, replacedRows: 0, revision: null, restored: 0, leftOut: left };
      }
      if (o.dryRun) { tx.rollback(); return; }
      await markImported(tx, historyId!, spec.historySource, got.key, result);
    });
  } catch (e) {
    if (!(e instanceof TransactionRollbackError)) throw e;
    if (noChange) throw noChange;
    if (!o.dryRun) throw e;
  }
  return { ...result!, dates };
}

/** Whether one of `ids` is IMPORTED or RERUN (a date loaded before, maybe of no row: it is revised, not loaded). */
async function loadedBefore(on: Tx, ids: string[]): Promise<boolean> {
  if (!ids.length) return false;
  const h = history();
  const [r] = await on.select({ id: h.id }).from(h).where(and(inArray(h.id, ids), inArray(h.status, ["IMPORTED", "RERUN"]))).limit(1);
  return !!r;
}

/** A run's result: each date's outcome, the dates history keeps FAILED, and one line for the run log; `ok` false = it couldn't start. */
export type RunSummary = { ok: boolean; outcomes: Outcome[]; stillFailed: string[]; message: string };

/**
 * A file feed's first look at its dates (spec 2026-12-01 §5), in one session: each date's location listed; with
 * `readySeconds`, one wait for them all before each date takes its second look (so a backlog waits once, not per date).
 * `relook`: dates import-biller would download again: an IMPORTED version whose file changed on the server on the day it
 * was uploaded (its REVISION rule; a later change is left alone), or a FAILED one whose file changed since (its
 * CHANGED_AFTER_FAILURE). Answers the looks and the relook dates taken; a server that can't be reached answers no look
 * (each date then tries on its own and records why).
 */
async function firstLooks(on: Tx, feed: FeedRow, spec: ImportFileFeedSpec, dates: readonly string[], relook: readonly Relook[], o: RunOpts): Promise<{ looks: Map<string, Look>; taken: string[] }> {
  const looks = new Map<string, Look>();
  const location = spec.location;
  const cred = location ? await feedCredential(feed.id) : null;
  if (!location || !cred || (!dates.length && !relook.length)) return { looks, taken: [] };
  const taken: string[] = [];
  const late: { date: string; name: string; size: number; was: number | null }[] = [];
  try {
    await withServer(cred.server, cred.secret, async (srv) => {
      for (const d of dates) looks.set(d, await look(srv, location, d));
      for (const c of relook) {
        const l = await look(srv, location, c.date);
        const f = l.matches.length === 1 ? l.matches[0]! : null;
        if (!f) continue;
        const changed = f.size !== c.remoteSize || (!!f.modifiedAt && !!c.remoteMtime && f.modifiedAt.getTime() !== c.remoteMtime.getTime());
        const sameDay = c.status === "FAILED" || appDate((f.modifiedAt ?? new Date()).getTime()) === appDate(c.base.getTime());
        if (!changed) continue;
        // a change on a later day is left as loaded (import-biller's rule), but said: a check and a Needs attention item
        if (!sameDay) { late.push({ date: c.date, name: f.name, size: f.size, was: c.remoteSize }); continue; }
        looks.set(c.date, l);
        taken.push(c.date);
      }
    }, o.stop);
  } catch (e) {
    log.warn({ feedId: feed.id, feed: feed.name, kind: e instanceof FileServerError ? e.kind : "error" }, "import file first look failed");
    return { looks: new Map(), taken: [] };
  }
  for (const x of late) {
    const [last] = await on.select({ message: importChecks.message }).from(importChecks).where(and(eq(importChecks.feedId, feed.id), eq(importChecks.fileDate, x.date)))
      .orderBy(sql`${importChecks.at} desc`).limit(1);
    if (last?.message?.startsWith(FILE_CHANGED)) continue; // said once, until the date is run
    log.info({ feedId: feed.id, feed: feed.name, date: x.date }, "import file changed after its day: left as imported");
    await check(on, feed, x.date, o, "skipped", {
      message: `${FILE_CHANGED} ${x.name} is ${x.size} bytes now${x.was !== null ? ` (${x.was} when it was loaded)` : ""}, sent after the day it was loaded, so it wasn't taken on its own. Run the date to load the new version.`,
    });
  }
  if (location.readySeconds > 0 && [...looks.values()].some((l) => l.matches.length === 1)) await Bun.sleep(location.readySeconds * 1000);
  return { looks, taken };
}

/**
 * Every date history says still needs work, from the feed's start date to its latest date (engine.py `run_pending`):
 * yesterday, or today for a file feed due on its own File date (latestDateOf; its file not there yet = not ready).
 */
export async function runPending(on: Tx, feed: FeedRow, o: RunOpts, now = Date.now()): Promise<RunSummary> {
  const spec = feed.spec as ImportFeedSpec;
  const st = stagingForJobs();
  if (!spec.table || !(await tableExists(st, spec.table.name))) {
    return { ok: false, outcomes: [], stillFailed: [], message: `The target table ${spec.table?.name ?? "(none)"} doesn't exist in the staging database: create or adopt it.` };
  }
  const p = await pendingDates(st, spec.historySource, spec.startDate, latestDateOf(spec, now));
  // a file feed also looks again at a date whose file may have been sent again (firstLooks): since yesterday (WIB)
  // (an imported date of the last MONITOR_DAYS: one changed the same day is revised, one changed later is said)
  const relook = spec.kind === "file" ? await relookCandidates(st, spec.historySource, p.failed, jakartaAt(shiftDate(appDate(now), -MONITOR_DAYS), "00:00")) : [];
  const dates = p.pending.map((x) => x.date);
  let todo = [...dates];
  let looks: Map<string, Look> | undefined;
  if (spec.kind === "file") {
    const f = await firstLooks(on, feed, spec, todo, relook, o);
    looks = f.looks;
    todo = [...new Set([...todo, ...f.taken])].sort();
  }
  const outcomes: Outcome[] = [];
  const done = new Set<string>();
  for (const date of todo) {
    if (o.stop?.stopped) break;
    const r = await processDate(on, feed, date, o, looks?.get(date));
    outcomes.push(r);
    if (r === "SUCCESS") done.add(date);
  }
  const stillFailed = p.failed.filter((d) => !done.has(d));
  return { ok: true, outcomes, stillFailed, message: summary(outcomes, stillFailed) };
}

/** Explicit dates (Run now, a range, a forced reimport); a file feed's looked at first, together (firstLooks). */
export async function runDates(on: Tx, feed: FeedRow, dates: string[], o: RunOpts): Promise<RunSummary> {
  const spec = feed.spec as ImportFeedSpec;
  if (!spec.table || !(await tableExists(stagingForJobs(), spec.table.name))) {
    return { ok: false, outcomes: [], stillFailed: [], message: `The target table ${spec.table?.name ?? "(none)"} doesn't exist in the staging database: create or adopt it.` };
  }
  const looks = spec.kind === "file" ? (await firstLooks(on, feed, spec, dates, [], o)).looks : undefined;
  const outcomes: Outcome[] = [];
  for (const d of dates) {
    if (o.stop?.stopped) break;
    outcomes.push(await processDate(on, feed, d, o, looks?.get(d)));
  }
  return { ok: true, outcomes, stillFailed: [], message: summary(outcomes, []) };
}

const WORD: Record<Outcome, string> = { SUCCESS: "imported", DRY_RUN: "dry run", SKIPPED: "skipped", NOT_READY: "not ready", FAILED: "failed" };
function summary(outcomes: Outcome[], stillFailed: string[]): string {
  const counts = (Object.keys(WORD) as Outcome[]).map((k) => [WORD[k], outcomes.filter((x) => x === k).length] as const).filter(([, n]) => n > 0);
  const parts = [outcomes.length ? `${outcomes.length} date${outcomes.length === 1 ? "" : "s"}: ${counts.map(([w, n]) => `${n} ${w}`).join(", ")}` : "No date to do"];
  if (stillFailed.length) parts.push(`${STILL_FAILED} ${stillFailed.join(", ")}`);
  return `${parts.join("; ")}.`;
}

/** What a job of queue imports.run carries. */
/** `scheduled`: sent by the feed's cron; `time`: sent by a schedule of before crons (HH:MM), read as scheduled. */
export type RunJob = { feedId: string; scheduled?: true; time?: string; dates?: string[]; force?: boolean; dryRun?: boolean; userId?: string | null };

/**
 * The slot a scheduled job stands for: the latest occurrence of the feed's crons at or before `now` (a catch-up job
 * comes late, so it stands for the latest missed one); null when no cron had one in the last day.
 */
export function slotOf(crons: readonly string[], now = Date.now()): Date | null {
  const last = crons.map((c) => parseCron(c)).flatMap((c) => (typeof c === "string" ? [] : [lastRun(c, now)])).filter((x): x is number => x !== null);
  return last.length ? new Date(Math.max(...last)) : null;
}

/** How a job waits for the run of its feed under way (tests shorten it). */
export type RunJobOpts = { jobId?: string | null; waitPollMs?: number; waitMaxMs?: number };
const WAIT_POLL_MS = 5_000;

/**
 * One job: a run row (heartbeat every 30 s), then the pending dates (scheduled) or the dates asked (manual). Runs of a
 * feed never work at once: under the feed's lock, a job starts only when no run of the feed is live (a running row
 * whose heartbeat is fresh), closing first a running row whose heartbeat went stale (a worker that died) as crashed.
 * While one is live, a scheduled job records itself as skipped (the next run takes its dates) and a manual one waits
 * for it, up to the feed's longest run plus 5 minutes, then records that it gave up. `jobId` = the pg-boss job, kept
 * on the run row so the screen that asked for it follows exactly this run. A scheduled job of a feed whose scheduler
 * went off meanwhile does nothing.
 */
export async function runJob(on: Tx, job: RunJob, now = Date.now(), opts: RunJobOpts = {}): Promise<{ status: "done" | "failed"; message: string } | null> {
  const [feed] = await on.select().from(importFeeds).where(eq(importFeeds.id, job.feedId));
  const scheduled = !!(job.scheduled || job.time);
  if (!feed || (scheduled && !feed.schedulerOn)) return null;
  const spec = feed.spec as ImportFeedSpec;
  const runId = Bun.randomUUIDv7();
  const trigger = scheduled ? "schedule" : "manual";
  const row = { id: runId, feedId: feed.id, trigger, scheduledFor: scheduled ? slotOf(spec.schedule?.crons ?? [], now) : null, userId: job.userId ?? null, jobId: opts.jobId ?? null };
  const start = () => on.transaction(async (tx) => {
    await importFeedLock(tx, feed.id);
    const [live] = await tx.select({ id: importRuns.id }).from(importRuns)
      .where(and(eq(importRuns.feedId, feed.id), eq(importRuns.status, "running"), sql`${importRuns.heartbeatAt} > now() - make_interval(secs => ${HEARTBEAT_STALE_SECONDS})`)).limit(1);
    if (live) return false;
    await tx.update(importRuns).set({ status: "crashed", finishedAt: sql`now()`, message: "The worker stopped during this run." })
      .where(and(eq(importRuns.feedId, feed.id), eq(importRuns.status, "running")));
    await tx.insert(importRuns).values(row);
    return true;
  });
  let started = await start();
  if (!started && !scheduled) {
    const until = Date.now() + (opts.waitMaxMs ?? ((spec.schedule?.maxMinutes ?? 30) + 5) * 60_000);
    while (!started && Date.now() < until) {
      await Bun.sleep(opts.waitPollMs ?? WAIT_POLL_MS);
      started = await start();
    }
  }
  if (!started) {
    const status = scheduled ? "done" : "failed";
    const message = scheduled ? "Skipped: a run of this feed was under way. The next run takes its dates."
      : "A run of this feed was still under way, so this one didn't start. Run the dates again once it ends.";
    await on.insert(importRuns).values({ ...row, status, finishedAt: sql`now()`, heartbeatAt: sql`now()`, message });
    return { status, message };
  }
  const beat = setInterval(() => { void on.update(importRuns).set({ heartbeatAt: sql`now()` }).where(eq(importRuns.id, runId)).catch(() => {}); }, HEARTBEAT_MS);
  // every connection attempt refused while this run works (also ones a retry got past), by database (spec 2026-11-30
  // §6.9): staging's by its URL's host and database, a file feed's server by its own, every other one is the DWH's
  const tally = refusalTally();
  // a file feed's run is stopped at its longest time (a server that stalls can't hold the feed's runs forever): its
  // connections are closed, the date under way fails saying so, the rest wait for the next run
  const maxMinutes = spec.schedule?.maxMinutes ?? 30;
  const stop = spec.kind === "file" ? new ServerStop() : undefined;
  const limit = stop ? setTimeout(() => stop.stop(), runLimits.maxMs ?? maxMinutes * 60_000) : undefined;
  let result: RunSummary;
  try {
    const o: RunOpts = { trigger, runId, userId: job.userId ?? null, force: !!job.force, dryRun: !!job.dryRun, stop };
    result = await tally.run(() => (job.dates?.length ? runDates(on, feed, job.dates, o) : runPending(on, feed, o, now)));
  } catch (e) {
    result = { ok: false, outcomes: [], stillFailed: [], message: messageOf(e) };
  } finally {
    clearInterval(beat);
    clearTimeout(limit);
  }
  if (stop?.stopped) result = { ...result, ok: false, message: `Stopped after ${maxMinutes} minutes, the feed's longest run (Stuck after), with ${result.outcomes.length} ${result.outcomes.length === 1 ? "date" : "dates"} done: ${result.message} The next run takes the rest.` };
  const st = stagingTarget();
  const refusedStaging = tally.refused((t) => sameTarget(t, st));
  // a file feed's server (spec 2026-12-01 §4) by its target's form; every other one is the DWH's
  const refusedFile = tally.refused((t) => isServerTarget(t) && !sameTarget(t, st));
  const refusedDwh = tally.refused() - refusedStaging - refusedFile;
  const status = !result.ok || result.outcomes.includes("FAILED") || result.stillFailed.length ? "failed" : "done";
  await on.update(importRuns).set({ status, finishedAt: sql`now()`, heartbeatAt: sql`now()`, dates: result.outcomes.length, message: result.message, refusedStaging, refusedDwh, refusedFile })
    .where(eq(importRuns.id, runId));
  return { status, message: result.message };
}
