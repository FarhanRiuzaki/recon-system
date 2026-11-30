// The import engine (spec §5): import-host's engine.py, one batch = one feed × one MIS date. Per date: readiness →
// fetch → hash → decide (history) → claim the PROCESSING row → map, validate, dedupe, then in one staging transaction
// either load the date (its first version: insert, as import-host) or revise it (spec 2026-11-30 §8: an IMPORTED or
// RERUN date read again is compared on the dedupe key, only what changed is written, nothing is removed: staging/load.ts
// revise), mark IMPORTED; any failure rolls it back and marks the batch FAILED. A date a recon signed off isn't written
// (signed-off.ts), nor is a revision that changed nothing: the claim closes without a version. A feed's query cards
// (owner 27 Nov) are read in order and load together as that one batch, each card's rows mapped through its own mapping;
// a code found in the rows of two cards fails the date (it would load twice). Every outcome is one import_checks row
// (NOT READY included, which history never records).
// A run (one job) is one import_runs row with a heartbeat, so Monitoring tells a stuck run from an idle one.
import { and, eq, inArray, sql, TransactionRollbackError } from "drizzle-orm";
import type { ImportFeedSpec } from "@starterkit/shared/contracts/imports";
import { CONNECTION_FAILED, HEARTBEAT_STALE_SECONDS, KEY_CLASHES_MAX, SIGNED_OFF_REASON } from "@starterkit/shared/imports";
import { lastRun, parseCron } from "@starterkit/shared/cron";
import type { Tx } from "../../kernel/db";
import { isConnectFailure, isHbaRefusal, refusalTally, sameTarget, sqlstateOf } from "../../kernel/db-retry";
import { importFeedLock } from "../../kernel/locks";
import { log } from "../../kernel/log";
import { ConnectorError } from "../ingest";
import { connectorOf, hostCredential } from "./connections";
import { batchHash } from "./hash";
import { compileAll, type CompiledMapping, mapRow } from "./mapping";
import { codesInTwoCards, STILL_FAILED, twiceReadMessage, validateRow } from "./rules";
import { importChecks, importFeeds, importRuns } from "./schema";
import { pairsOfRows, signedOffDates, signedOffNow, withMisDate } from "./signed-off";
import {
  claim, closeClaim, type Counts, decide, IN_PROGRESS, markFailed, markImported, pendingDates, REVISION, runPlans, SKIP_FAILED, SKIP_IMPORTED, versionsAfterClaim, yesterday,
} from "./staging/history";
import { datePairsOf, existingKeys, hasRows, imageOf, insertRows, keyOf, type Revision, revise } from "./staging/load";
import { STAGING_REFUSED, STAGING_UNREACHABLE, stagingForJobs, stagingTarget } from "./staging/pool";
import { history } from "./staging/history-table";
import { revisionsReady, tableExists, writerLock, writeStamp } from "./staging/table";
import { type CardRead, readDate } from "./source";

export type Outcome = "SUCCESS" | "DRY_RUN" | "SKIPPED" | "NOT_READY" | "FAILED";
export type FeedRow = typeof importFeeds.$inferSelect;
export type RunOpts = { force?: boolean; dryRun?: boolean; trigger: "schedule" | "manual"; userId?: string | null; runId?: string | null };

/** A data-level failure of a date (an unverified code, an invalid row): its message is ours, without a stack. */
class ImportFailure extends Error {}
/** A date not written on purpose (a recon signed it off; a revision found nothing changed): the claim closes, no version. */
class NotWritten extends Error {
  constructor(message: string, readonly kind: "signed_off" | "no_change", readonly counts: (Counts & { revision: Revision | null }) | null = null) { super(message); }
}

/** Why a revision can't run on a table made before revisions (no deleted_at). */
export const PREPARE_FIRST = "The table isn't prepared for revisions: a date read again marks the rows the source no longer has as deleted, "
  + "and the table has no deleted_at column for it yet. Prepare it under Table and mapping (Prepare for revisions), then run the date again.";

/** Connector failures that mean the source couldn't be reached (Monitoring: Connection failing), not a bad query. */
const UNREACHABLE = new Set(["timeout", "login", "access", "tls", "host", "database"]);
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
  more: CheckCounts & { historyId?: string | null; message?: string | null } = {}): Promise<void> {
  await on.insert(importChecks).values({
    id: Bun.randomUUIDv7(), feedId: feed.id, runId: o.runId ?? null, fileDate: date, trigger: o.trigger, result,
    rows: more.rows ?? null, inserted: more.inserted ?? null, updated: more.updated ?? null, deleted: more.deleted ?? null, unchanged: more.unchanged ?? null,
    historyId: more.historyId ?? null, message: more.message ?? null, userId: o.userId ?? null,
  });
}

/** What a load or a revision did, as the check row and its sentence say it. */
/** `restored`: a first load's keys found deleted under another date and brought back into this one (a revision counts them in its own). */
type Loaded = Counts & { revision: Revision | null; restored: number };
function loadedText(c: Loaded, rerun: boolean): string {
  const tail = `${c.duplicateInFile} duplicate in the batch, ${c.alreadyInDb} already in the table${rerun ? "; rerun as asked" : ""}.`;
  const r = c.revision;
  if (!r) return c.restored ? `${c.restored} brought back (marked deleted under another date); ${tail}` : tail;
  const updated = `${r.updated} updated${r.restored ? ` (${r.restored} brought back)` : ""}`;
  return `Revised: ${updated}, ${r.inserted} added, ${r.deleted} marked deleted, ${r.unchanged} the same; ${tail}`;
}

/** One MIS date of `feed` (engine.py `process_date`). `on` = recon-system's database (checks); staging through its job pool. */
export async function processDate(on: Tx, feed: FeedRow, date: string, o: RunOpts): Promise<Outcome> {
  const spec = feed.spec as ImportFeedSpec;
  const name = `${spec.batchPrefix}:${date}`;
  const tag = { feedId: feed.id, feed: feed.name, date, dryRun: !!o.dryRun };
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
    log.warn({ ...tag, kind: e instanceof ConnectorError ? e.kind : "error" }, "import read failed");
    await check(on, feed, date, o, "failed", { message });
    return "FAILED";
  }
  if (!read.ready) {
    await check(on, feed, date, o, "not_ready", { message: "The source hasn't loaded this date yet." });
    return "NOT_READY";
  }
  const hash = batchHash(read.cards);
  const total = read.cards.reduce((n, c) => n + c.rows.length, 0);
  const st = stagingForJobs();
  // staging still refusing this host after the pool's retries: a failed check saying so (Monitoring: Connection
  // failing); nothing was written, the refused statement never reached the server
  const refused = async (e: unknown): Promise<Outcome> => {
    if (!isHbaRefusal(e)) throw e;
    log.warn({ ...tag, kind: "access" }, "import staging refused");
    await check(on, feed, date, o, "failed", { rows: total, message: messageOf(e) });
    return "FAILED";
  };
  let d: Awaited<ReturnType<typeof decide>>;
  try {
    d = await decide(st, spec.historySource, name, hash, !o.dryRun);
  } catch (e) {
    return refused(e);
  }
  // forced (a run of chosen dates): an imported date is read again; so is a failed one, which a real run released
  // before it queued (a dry run releases nothing, and a FAILED batch with this content would stop it here)
  if (o.force && (d.action === SKIP_IMPORTED || d.action === SKIP_FAILED)) d = { ...d, action: REVISION, historyId: null };
  if (d.action === IN_PROGRESS) {
    await check(on, feed, date, o, "skipped", { rows: total, historyId: d.historyId, message: "Another run is loading this date." });
    return "SKIPPED";
  }
  if (d.action === SKIP_IMPORTED) {
    await check(on, feed, date, o, "skipped", { rows: total, historyId: d.historyId, message: "The same content is already imported." });
    return "SKIPPED";
  }
  if (d.action === SKIP_FAILED) {
    await check(on, feed, date, o, "failed", { rows: total, historyId: d.historyId, message: "The same content already failed: fix the cause, then retry the date." });
    return "FAILED";
  }
  let historyId: string | null = null;
  if (!o.dryRun) {
    try {
      historyId = await claim(st, { source: spec.historySource, fileName: name, fileDate: date, fileSize: total, fileHash: hash, previousId: d.replaceIds[0] ?? null });
    } catch (e) {
      return refused(e);
    }
    if (!historyId) {
      await check(on, feed, date, o, "skipped", { rows: total, message: "Another run claimed this date just now." });
      return "SKIPPED";
    }
  }
  try {
    // holding the batch now: its versions as they stand, in case another run finished one since decide()
    const versions = historyId ? await versionsAfterClaim(st, spec.historySource, name, historyId) : null;
    const earlier = versions ? versions.map((v) => v.id) : d.replaceIds;
    // a version the date's state hangs on (set to rerun, failed): even an unchanged revision records a new one over it
    const mustRecord = versions ? versions.some((v) => v.status === "RERUN" || v.status === "FAILED") : true;
    const counts = await load(on, st, spec, name, date, read.cards, historyId, earlier, { dryRun: !!o.dryRun, mustRecord });
    const r = counts.revision;
    await check(on, feed, date, o, o.dryRun ? "dry_run" : "imported", {
      rows: counts.totalRows, inserted: counts.insertedRows, historyId,
      ...(r ? { updated: r.updated, deleted: r.deleted, unchanged: r.unchanged } : counts.restored ? { updated: counts.restored } : {}),
      message: loadedText(counts, d.rerunIds.length > 0),
    });
    log.info({ ...tag, historyId, ...counts, revision: undefined, ...(r ? { updated: r.updated, deleted: r.deleted, unchanged: r.unchanged, restored: r.restored } : {}) },
      o.dryRun ? "import dry run" : r ? "import date revised" : "import date loaded");
    return o.dryRun ? "DRY_RUN" : "SUCCESS";
  } catch (e) {
    if (e instanceof NotWritten) {
      if (historyId) await closeClaim(st, historyId, e.message).catch(() => {}); // else reclaimed as stale after 60 minutes
      const r = e.counts?.revision;
      await check(on, feed, date, o, "skipped", { rows: total, historyId, ...(r ? { inserted: 0, updated: 0, deleted: 0, unchanged: r.unchanged } : {}), message: e.message });
      log.info({ ...tag, kind: e.kind }, "import date not written");
      return "SKIPPED";
    }
    const message = messageOf(e);
    if (!(e instanceof ImportFailure)) log.error({ ...tag, historyId, err: { name: (e as Error).name } }, "import date failed");
    if (historyId) await markFailed(st, historyId, message).catch(() => {}); // else reclaimed as stale after 60 minutes
    await check(on, feed, date, o, "failed", { rows: total, historyId, message });
    return "FAILED";
  }
}

/**
 * Map, validate, dedupe and (unless a dry run) load or revise, in one staging transaction (engine.py `load_batch`).
 * Every card's rows, in card order, each through its own mapping, are the one batch. A date whose versions hold rows
 * (or an IMPORTED or RERUN one) is revised (staging/load.ts revise): its rows must be unique on the dedupe key (two
 * different rows of one key fail the date: the key isn't the transaction's identity for this data; identical rows are
 * one, as a reversal's two rows are) and the table needs deleted_at. Before anything is written, the business dates its
 * rows carry, now and read again, are checked against the recons' sign-offs (`on` = ours). A dry run's transaction is
 * read-only and rolled back; it answers what it would have written.
 */
async function load(on: Tx, st: Tx, spec: ImportFeedSpec, name: string, date: string, cards: CardRead[], historyId: string | null, earlier: string[],
  o: { dryRun: boolean; mustRecord: boolean }): Promise<Loaded> {
  const table = spec.table!;
  const several = cards.length > 1;
  // a code two cards both read would load its rows twice: refused before anything is written
  const column = spec.codeRules?.column ?? "TLBTCD";
  const twice = several ? codesInTwoCards(cards, column) : [];
  if (twice.length) throw new ImportFailure(twiceReadMessage(column, twice));
  const mappings: { card: CardRead; compiled: CompiledMapping }[] = [];
  for (const card of cards) {
    const compiled = compileAll(spec.queries?.find((q) => q.id === card.id)?.mapping ?? []);
    if ("error" in compiled) throw new ImportFailure(`${several ? `Mapping of ${card.name}` : "Mapping"}: ${compiled.column}: ${compiled.error}.`);
    mappings.push({ card, compiled });
  }
  let result: Loaded | undefined;
  let noChange: NotWritten | undefined;
  try {
    await st.transaction(async (tx) => {
      if (o.dryRun) await tx.execute(sql`SET TRANSACTION READ ONLY`);
      const problems = new Map<string, number>();
      const invalid: string[] = [];
      const mapped: Record<string, string | null>[] = [];
      for (const { card, compiled } of mappings) {
        const where = several ? `${card.name}: ` : "";
        for (const raw of card.rows) {
          const m = mapRow(raw, spec.codeRules, compiled);
          if ("unmapped" in m) { problems.set(m.unmapped, (problems.get(m.unmapped) ?? 0) + 1); continue; }
          if ("error" in m) { invalid.push(where + m.error); continue; }
          const errors = validateRow(m.values, table);
          if (errors.length) { invalid.push(where + errors.join("; ")); continue; }
          mapped.push(m.values);
        }
      }
      const total = cards.reduce((n, c) => n + c.rows.length, 0);
      if (problems.size) {
        throw new ImportFailure(`${[...problems.values()].reduce((a, b) => a + b, 0)} of ${total} rows can't be loaded: ${[...problems].map(([r, n]) => `${r} (${n})`).join("; ")}`);
      }
      if (invalid.length) throw new ImportFailure(`Validation failed: ${invalid.length} of ${total} rows invalid. First: ${invalid[0]}`);
      // the table's one writer from here (writerLock): what is compared below can't change before it is written
      if (!o.dryRun) await writerLock(tx, table.name);
      const revision = await hasRows(tx, table, earlier) || await loadedBefore(tx, earlier);
      // in-batch dedupe: identical rows of a key are one (a reversal's two rows); a first load keeps the first row of a
      // key (import-host), a revision refuses two different rows of one key (it couldn't tell which one is the row)
      const seen = new Map<string, string>();
      const unique: Record<string, string | null>[] = [];
      const clashes: string[] = [];
      for (const v of mapped) {
        const k = JSON.stringify(keyOf(table, v));
        const whole = imageOf(table, v);
        const first = seen.get(k);
        if (first === undefined) { seen.set(k, whole); unique.push(v); continue; }
        if (revision && first !== whole && clashes.length < KEY_CLASHES_MAX && !clashes.includes(k)) clashes.push(k);
      }
      if (clashes.length) {
        throw new ImportFailure(`The dedupe key isn't unique in this date's rows, so a revision can't tell which row is which: ${clashes.length === KEY_CLASHES_MAX ? `${KEY_CLASHES_MAX} or more keys` : clashes.length === 1 ? "1 key" : `${clashes.length} keys`} `
          + `hold different rows (${table.dedupe.map((d) => d.column).join(", ")}: ${clashes.slice(0, 3).map((k) => (JSON.parse(k) as (string | null)[]).map((x) => x ?? "NULL").join(" / ")).join("; ")}). `
          + "Change the dedupe key under Table and mapping to columns that tell this data's rows apart, then run the date again.");
      }
      const prepared = await revisionsReady(tx, table.name);
      if (revision && !prepared) throw new ImportFailure(PREPARE_FIRST);
      // a business date a recon signed off isn't changed: the date's rows now and as read again
      const pairs = withMisDate(date, [...(await datePairsOf(tx, table, earlier)).map((p) => ({ column: p.column, date: p.date })), ...pairsOfRows(spec, unique)]);
      const signed = await signedOffDates(on, table.name, new Map([[date, pairs]]));
      if (signed.size) throw new NotWritten(`${SIGNED_OFF_REASON} Nothing was written.`, "signed_off");
      const duplicateInFile = mapped.length - unique.length;
      // every stamp this load writes: the writer's clock now, under the writer lock (not the transaction's start)
      const stamp = o.dryRun ? null : await writeStamp(tx);
      if (revision) {
        const r = await revise(tx, table, unique, earlier, o.dryRun ? null : historyId, stamp);
        const counts: Loaded = { totalRows: total, insertedRows: r.inserted, duplicateInFile, alreadyInDb: r.alreadyInDb, replacedRows: r.updated + r.deleted, revision: r, restored: 0 };
        if (!o.dryRun && !o.mustRecord && r.inserted + r.updated + r.deleted === 0) {
          noChange = new NotWritten("No change: the source gives the same rows as the imported version. Nothing was written.", "no_change", counts);
          tx.rollback();
        }
        result = counts;
      } else if (prepared) {
        // a first load as revise does it (the date holds no row): a key marked deleted under another date is brought
        // back into this one, as a revision would, instead of skipped and left deleted
        const r = await revise(tx, table, unique, earlier, o.dryRun ? null : historyId, stamp);
        result = { totalRows: total, insertedRows: r.inserted, duplicateInFile, alreadyInDb: r.alreadyInDb, replacedRows: 0, revision: null, restored: r.restored };
      } else {
        const existing = await existingKeys(tx, table, unique.map((v) => keyOf(table, v)), earlier);
        const fresh = unique.filter((_, i) => !existing.has(i));
        result = { totalRows: total, insertedRows: o.dryRun ? fresh.length : await insertRows(tx, table, fresh, historyId!, stamp), duplicateInFile, alreadyInDb: existing.size, replacedRows: 0, revision: null, restored: 0 };
      }
      if (o.dryRun) { tx.rollback(); return; }
      await markImported(tx, historyId!, spec.historySource, name, result);
    });
  } catch (e) {
    if (!(e instanceof TransactionRollbackError)) throw e;
    if (noChange) throw noChange;
    if (!o.dryRun) throw e;
  }
  return result!;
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

/** Every date history says still needs work, from the feed's start date to yesterday (engine.py `run_pending`). */
export async function runPending(on: Tx, feed: FeedRow, o: RunOpts, now = Date.now()): Promise<RunSummary> {
  const spec = feed.spec as ImportFeedSpec;
  const st = stagingForJobs();
  if (!spec.table || !(await tableExists(st, spec.table.name))) {
    return { ok: false, outcomes: [], stillFailed: [], message: `The target table ${spec.table?.name ?? "(none)"} doesn't exist in the staging database: create or adopt it.` };
  }
  const p = await pendingDates(st, spec.historySource, spec.startDate, yesterday(now));
  // a date a recon signed off (a RERUN waiting for its rerun request, say) isn't read again on every scheduled run: it is
  // left as it is, judged on the rows it holds now (one aggregate read), until the recon reopens it
  const dates = p.pending.map((x) => x.date);
  const plans = await runPlans(st, spec.historySource, spec.batchPrefix, dates);
  const signed = await signedOffNow(on, st, spec, new Map(dates.map((d) => [d, plans.get(d)!.ids])));
  if (signed.size) log.info({ feedId: feed.id, feed: feed.name, dates: [...signed] }, "import dates signed off left out");
  const outcomes: Outcome[] = [];
  for (const date of dates) if (!signed.has(date)) outcomes.push(await processDate(on, feed, date, o));
  const message = summary(outcomes, p.failed);
  return { ok: true, outcomes, stillFailed: p.failed, message: signed.size ? `${message.slice(0, -1)}; ${[...signed].join(", ")} signed off in a recon, left for a rerun request there.` : message };
}

/** Explicit dates (Run now, a range, a forced reimport). */
export async function runDates(on: Tx, feed: FeedRow, dates: string[], o: RunOpts): Promise<RunSummary> {
  const spec = feed.spec as ImportFeedSpec;
  if (!spec.table || !(await tableExists(stagingForJobs(), spec.table.name))) {
    return { ok: false, outcomes: [], stillFailed: [], message: `The target table ${spec.table?.name ?? "(none)"} doesn't exist in the staging database: create or adopt it.` };
  }
  const outcomes: Outcome[] = [];
  for (const d of dates) outcomes.push(await processDate(on, feed, d, o));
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
  // §6.9): staging's by its URL's host and database, every other one is the DWH's (the run touches no third database)
  const tally = refusalTally();
  let result: RunSummary;
  try {
    const o: RunOpts = { trigger, runId, userId: job.userId ?? null, force: !!job.force, dryRun: !!job.dryRun };
    result = await tally.run(() => (job.dates?.length ? runDates(on, feed, job.dates, o) : runPending(on, feed, o, now)));
  } catch (e) {
    result = { ok: false, outcomes: [], stillFailed: [], message: messageOf(e) };
  } finally {
    clearInterval(beat);
  }
  const st = stagingTarget();
  const refusedStaging = tally.refused((t) => sameTarget(t, st));
  const refusedDwh = tally.refused() - refusedStaging;
  const status = !result.ok || result.outcomes.includes("FAILED") || result.stillFailed.length ? "failed" : "done";
  await on.update(importRuns).set({ status, finishedAt: sql`now()`, heartbeatAt: sql`now()`, dates: result.outcomes.length, message: result.message, refusedStaging, refusedDwh })
    .where(eq(importRuns.id, runId));
  return { status, message: result.message };
}
