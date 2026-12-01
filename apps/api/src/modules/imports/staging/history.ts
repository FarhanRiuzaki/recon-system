// import_file_history writes, ported from import-host's src/history.py with its semantics unchanged (DEC-066: both
// engines write the same rows, so history continues and the PROCESSING row is one lock for both).
//
// One row per (source, file_name, content version). Statuses: PROCESSING (at most one per batch: a partial unique index,
// the cross-process lock), IMPORTED (at most one), FAILED, SUPERSEDED, RERUN (set by hand or by Rerun: the next run
// re-reads that date and revises its rows). A PROCESSING row older than LOCK_STALE_MINUTES is a crashed run, reclaimed.
// Since spec 2026-11-30 §8 a version's rows aren't deleted when a newer one loads: the newer one revises them, and they
// all point to it; a run that changed nothing (or was refused) closes its own claim as SUPERSEDED with why, no rows.
import { and, asc, desc, eq, gte, inArray, lte, ne, or, sql } from "drizzle-orm";
import { LOCK_STALE_MINUTES, type RunPlan } from "@starterkit/shared/imports";
import { appDate, shiftDate } from "@starterkit/ui/lib/format";
import type { Tx } from "../../../kernel/db";
import { history } from "./history-table";

export const NEW = "NEW";
export const REVISION = "REVISION";
export const SKIP_IMPORTED = "SKIP_IMPORTED";
export const SKIP_FAILED = "SKIP_FAILED";
export const IN_PROGRESS = "IN_PROGRESS";
export type Decision = {
  action: typeof NEW | typeof REVISION | typeof SKIP_IMPORTED | typeof SKIP_FAILED | typeof IN_PROGRESS;
  /** The matching row for SKIP_* and IN_PROGRESS. */
  historyId: string | null;
  /** Every earlier version of the batch (any status but PROCESSING, newest first): the rows the new version revises are theirs. */
  replaceIds: string[];
  reclaimedIds: string[];
  /** The RERUN rows that forced this run. */
  rerunIds: string[];
};

const stale = () => sql<boolean>`${history().updatedAt} < now() - make_interval(mins => ${LOCK_STALE_MINUTES})`;

/**
 * Which rows of a history source are one MIS date's batch: a host feed's by their file name (`<prefix>:<date>`, as
 * import-host writes it), a file feed's by their file date (`{ fileDate }`): its file keeps its own name, as
 * import-biller writes it, and that name may differ from one version to the next (a `*` in the feed's path).
 */
export type BatchKey = string | { fileDate: string };
const keyed = (key: BatchKey) => (typeof key === "string" ? eq(history().fileName, key) : eq(history().fileDate, key.fileDate));
/** A feed's batch of `date`: `prefix` null = a file feed's (by its date). */
export const batchKeyOf = (prefix: string | null, date: string): BatchKey => (prefix === null ? { fileDate: date } : `${prefix}:${date}`);

/**
 * What to do with a batch, given its history (history.py `decide`). RERUN wins over everything but a live PROCESSING
 * row; `replaceIds` lists every earlier version that may own rows, SUPERSEDED ones too, so a row set to SUPERSEDED by
 * mistake can't leave duplicates or orphans. Read-only unless `reclaimStale`.
 */
export async function decide(on: Tx, source: string, fileName: BatchKey, fileHash: string, reclaimStale: boolean): Promise<Decision> {
  const h = history();
  const rows = await on.select({ id: h.id, status: h.status, hash: h.fileHash, stale: stale() }).from(h)
    .where(and(eq(h.source, source), keyed(fileName), ne(h.status, "SUPERSEDED"))).orderBy(desc(h.createdAt), desc(h.id));
  const earlier = (await on.select({ id: h.id }).from(h).where(and(eq(h.source, source), keyed(fileName), ne(h.status, "PROCESSING")))
    .orderBy(desc(h.createdAt), desc(h.id))).map((r) => r.id);
  const reclaimed: string[] = [];
  for (const r of rows) {
    if (r.status !== "PROCESSING") continue;
    if (!r.stale) return { action: IN_PROGRESS, historyId: r.id, replaceIds: [], reclaimedIds: [], rerunIds: [] };
    reclaimed.push(r.id);
  }
  if (reclaimed.length && reclaimStale) {
    await on.update(h).set({ status: "SUPERSEDED", finishedAt: sql`now()`, updatedAt: sql`now()`, errorMessage: sql`concat_ws(' | ', ${h.errorMessage}, 'stale PROCESSING reclaimed')` })
      .where(inArray(h.id, reclaimed));
  }
  const rerun = rows.filter((r) => r.status === "RERUN").map((r) => r.id);
  if (rerun.length) return { action: REVISION, historyId: null, replaceIds: earlier, reclaimedIds: reclaimed, rerunIds: rerun };
  const finished = rows.filter((r) => r.status === "IMPORTED" || r.status === "FAILED");
  const same = finished.find((r) => r.hash.trim() === fileHash);
  if (same) return { action: same.status === "IMPORTED" ? SKIP_IMPORTED : SKIP_FAILED, historyId: same.id, replaceIds: earlier, reclaimedIds: reclaimed, rerunIds: [] };
  return { action: finished.some((r) => r.status === "IMPORTED") ? REVISION : NEW, historyId: null, replaceIds: earlier, reclaimedIds: reclaimed, rerunIds: [] };
}

export type Pending = { pending: { date: string; reason: "MISSING" | "RERUN" | "PROCESSING" }[]; failed: string[] };

/**
 * The dates in [start, end] a scheduled run must process, from history alone (history.py `pending_dates`): MISSING (no
 * current row: never run, not ready yet, or released), RERUN, PROCESSING (decide() tells live from stale). IMPORTED dates
 * are not read again; FAILED ones (and a newer FAILED over an IMPORTED) wait for a person.
 */
export async function pendingDates(on: Tx, source: string, start: string, end: string): Promise<Pending> {
  const h = history();
  const rows = await on.select({ date: h.fileDate, status: h.status }).from(h)
    .where(and(eq(h.source, source), gte(h.fileDate, start), lte(h.fileDate, end), ne(h.status, "SUPERSEDED")));
  const out: Pending = { pending: [], failed: [] };
  for (let d = start; d <= end; d = shiftDate(d, 1)) {
    const s = new Set(rows.filter((r) => r.date === d).map((r) => r.status));
    if (s.has("RERUN")) out.pending.push({ date: d, reason: "RERUN" });
    else if (s.has("PROCESSING")) out.pending.push({ date: d, reason: "PROCESSING" });
    else if (s.has("IMPORTED")) { if (s.has("FAILED")) out.failed.push(d); }
    else if (s.has("FAILED")) out.failed.push(d);
    else out.pending.push({ date: d, reason: "MISSING" });
  }
  return out;
}

/** Yesterday in Asia/Jakarta (the newest MIS date a scheduled run takes). */
export const yesterday = (now = Date.now()): string => shiftDate(appDate(now), -1);

/** Where a file feed's file came from (import-biller's FTP sidecar): its path on the server, size and time there, when it was downloaded. */
export type Remote = { path: string; size: number; mtime: Date | null; downloadedAt: Date };

/** Inserts the PROCESSING row; its id, or null when another run holds the batch (the partial unique index). */
export async function claim(on: Tx, b: { source: string; fileName: string; fileDate: string; fileSize: number; fileHash: string; previousId: string | null; remote?: Remote | null }, byDate = false): Promise<string | null> {
  if (byDate) return claimDate(on, b);
  return insertClaim(on, b);
}

/**
 * A file feed's claim (its file's name may change between versions): in one transaction, under a lock on the source
 * and date, refused while any PROCESSING row holds the date under whatever name, a live one or not (decide() reclaimed a
 * stale one); then the row, which still meets import-biller's per-name lock (the partial unique index).
 */
async function claimDate(on: Tx, b: Parameters<typeof insertClaim>[1]): Promise<string | null> {
  return on.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`recon-imports-claim:${b.source}:${b.fileDate}`}, 0))`);
    const h = history();
    const [held] = await tx.select({ id: h.id }).from(h).where(and(eq(h.source, b.source), eq(h.fileDate, b.fileDate), eq(h.status, "PROCESSING"))).limit(1);
    if (held) return null;
    return insertClaim(tx, b);
  });
}

async function insertClaim(on: Tx, b: { source: string; fileName: string; fileDate: string; fileSize: number; fileHash: string; previousId: string | null; remote?: Remote | null }): Promise<string | null> {
  const h = history();
  const r0 = b.remote ?? null;
  const [r] = await on.insert(h).values({
    id: Bun.randomUUIDv7(), source: b.source, fileName: b.fileName, fileDate: b.fileDate, fileSize: b.fileSize, fileHash: b.fileHash, status: "PROCESSING", previousId: b.previousId,
    ...(r0 ? { remotePath: r0.path, remoteSize: r0.size, remoteMtime: r0.mtime, downloadedAt: r0.downloadedAt } : {}),
  }).onConflictDoNothing({ target: [h.source, h.fileName], where: sql`status = 'PROCESSING'` }).returning({ id: h.id });
  return r?.id ?? null;
}

/**
 * The batch's earlier versions a load revises, newest first, with their statuses (decide()'s `replaceIds`), read again
 * once this run holds the batch (`claimed`): another run may have finished a version between decide() and the claim.
 */
export async function versionsAfterClaim(on: Tx, source: string, fileName: BatchKey, claimed: string): Promise<{ id: string; status: string }[]> {
  const h = history();
  return on.select({ id: h.id, status: h.status }).from(h).where(and(eq(h.source, source), keyed(fileName), ne(h.status, "PROCESSING"), ne(h.id, claimed)))
    .orderBy(desc(h.createdAt), desc(h.id));
}

/** The earlier versions' ids, newest first (versionsAfterClaim). */
export const replaceIdsAfterClaim = async (on: Tx, source: string, fileName: BatchKey, claimed: string): Promise<string[]> =>
  (await versionsAfterClaim(on, source, fileName, claimed)).map((r) => r.id);

/**
 * What a version recorded in import_file_history (import-host's columns): rows read, inserted, duplicates in the batch,
 * keys already in the table, and `replacedRows` = rows of the earlier versions it changed (a revision: updated + marked
 * deleted; the revision's full split is in our import_checks row).
 */
export type Counts = { totalRows: number; insertedRows: number; duplicateInFile: number; alreadyInDb: number; replacedRows: number };

/** In the data transaction: older versions (IMPORTED, FAILED, RERUN) become SUPERSEDED, this one IMPORTED with its counts. */
export async function markImported(on: Tx, id: string, source: string, fileName: BatchKey, c: Counts): Promise<void> {
  const h = history();
  await on.update(h).set({ status: "SUPERSEDED", updatedAt: sql`now()` })
    .where(and(eq(h.source, source), keyed(fileName), ne(h.id, id), inArray(h.status, ["IMPORTED", "FAILED", "RERUN"])));
  await on.update(h).set({
    status: "IMPORTED", totalRows: c.totalRows, insertedRows: c.insertedRows, duplicateInFile: c.duplicateInFile, alreadyInDb: c.alreadyInDb, replacedRows: c.replacedRows,
    finishedAt: sql`now()`, updatedAt: sql`now()`,
  }).where(eq(h.id, id));
}

/**
 * Closes this run's own claim without a version (a revision that changed nothing, a date a recon signed off): SUPERSEDED
 * with why, no counts, so the date's state stays what its current versions say.
 */
export async function closeClaim(on: Tx, id: string, why: string): Promise<void> {
  const h = history();
  await on.update(h).set({ status: "SUPERSEDED", errorMessage: why.slice(0, 4000), finishedAt: sql`now()`, updatedAt: sql`now()` }).where(and(eq(h.id, id), eq(h.status, "PROCESSING")));
}

export async function markFailed(on: Tx, id: string, message: string): Promise<void> {
  const h = history();
  await on.update(h).set({ status: "FAILED", errorMessage: message.slice(0, 4000), finishedAt: sql`now()`, updatedAt: sql`now()` }).where(eq(h.id, id));
}

/** Retry: the batch's FAILED rows become SUPERSEDED ("released by retry"), so identical content is processed again. */
export async function releaseFailed(on: Tx, source: string, fileName: BatchKey): Promise<string[]> {
  const h = history();
  return (await on.update(h).set({ status: "SUPERSEDED", updatedAt: sql`now()`, errorMessage: sql`concat_ws(' | ', ${h.errorMessage}, 'released by retry at ' || now()::text)` })
    .where(and(eq(h.source, source), keyed(fileName), eq(h.status, "FAILED"))).returning({ id: h.id })).map((r) => r.id);
}

/**
 * What a run of `dates` does with each, from history (RUN_PLANS; `signed_off` is the recons' to say): a live or stale
 * PROCESSING row = `held`, a FAILED one = `retry` (read again; also over an older IMPORTED), IMPORTED or RERUN =
 * `revise`, nothing current = `load`. `loaded` = an IMPORTED or RERUN version is current (its rows are revised, so the
 * table must be prepared for revisions). One read of the batches' current rows (SUPERSEDED ones aren't current).
 */
export async function runPlans(on: Tx, source: string, prefix: string | null, dates: readonly string[]): Promise<Map<string, { plan: Exclude<RunPlan, "signed_off">; loaded: boolean; ids: string[] }>> {
  const h = history();
  // prefix null: a file feed's batches, by their file date
  const rows = dates.length ? await on.select({ id: h.id, fileName: h.fileName, fileDate: h.fileDate, status: h.status }).from(h)
    .where(and(eq(h.source, source), prefix === null ? inArray(h.fileDate, [...dates]) : inArray(h.fileName, dates.map((d) => `${prefix}:${d}`)), ne(h.status, "SUPERSEDED"))) : [];
  return new Map(dates.map((d) => {
    const mine = rows.filter((r) => (prefix === null ? r.fileDate === d : r.fileName === `${prefix}:${d}`));
    const s = new Set(mine.map((r) => r.status));
    const loaded = s.has("IMPORTED") || s.has("RERUN");
    return [d, { plan: s.has("PROCESSING") ? "held" : s.has("FAILED") ? "retry" : loaded ? "revise" : "load", loaded, ids: mine.filter((r) => r.status !== "PROCESSING").map((r) => r.id) }];
  }));
}

/**
 * A file downloaded again with the same bytes (import-biller's update_remote): the version remembers the server's
 * size and time now, so the next look doesn't take the same file again.
 */
export async function updateRemote(on: Tx, id: string, r: Remote): Promise<void> {
  const h = history();
  await on.update(h).set({ remotePath: r.path, remoteSize: r.size, remoteMtime: r.mtime, downloadedAt: r.downloadedAt, updatedAt: sql`now()` }).where(eq(h.id, id));
}

/** A file feed's date to look at again: its current version's status, what the server had then, when that version came. */
export type Relook = { date: string; status: "IMPORTED" | "FAILED"; remoteSize: number | null; remoteMtime: Date | null; base: Date };

/**
 * A file feed's dates whose file may have been sent again (import-biller's downloader): every IMPORTED version whose file
 * came (its server time, else its row's creation) at or after `since`, and the current FAILED version of each of
 * `failed`; the newest version of each date. The size known is the server's, else the file's.
 */
export async function relookCandidates(on: Tx, source: string, failed: readonly string[], since: Date): Promise<Relook[]> {
  const h = history();
  const rows = await on.select({ date: h.fileDate, status: h.status, remoteSize: h.remoteSize, fileSize: h.fileSize, remoteMtime: h.remoteMtime, createdAt: h.createdAt }).from(h)
    .where(and(eq(h.source, source), or(
      and(eq(h.status, "IMPORTED"), gte(sql`coalesce(${h.remoteMtime}, ${h.createdAt})`, since)),
      failed.length ? and(eq(h.status, "FAILED"), inArray(h.fileDate, [...failed])) : undefined,
    ))).orderBy(desc(h.createdAt), desc(h.id));
  const out = new Map<string, Relook>();
  for (const r of rows) {
    if (!r.date || out.has(r.date)) continue;
    out.set(r.date, { date: r.date, status: r.status as Relook["status"], remoteSize: r.remoteSize ?? r.fileSize, remoteMtime: r.remoteMtime, base: r.remoteMtime ?? r.createdAt });
  }
  return [...out.values()];
}

/** Rerun: the batch's IMPORTED and FAILED rows become RERUN (the hand-written UPDATE of import-host's README). */
export async function setRerun(on: Tx, source: string, fileName: BatchKey): Promise<string[]> {
  const h = history();
  return (await on.update(h).set({ status: "RERUN", updatedAt: sql`now()` })
    .where(and(eq(h.source, source), keyed(fileName), inArray(h.status, ["IMPORTED", "FAILED"]))).returning({ id: h.id })).map((r) => r.id);
}

/** Release: a PROCESSING row of `source` older than LOCK_STALE_MINUTES becomes SUPERSEDED, naming who released it. */
export async function releaseLock(on: Tx, source: string, fileName: BatchKey, by: string): Promise<string[]> {
  const h = history();
  return (await on.update(h).set({ status: "SUPERSEDED", finishedAt: sql`now()`, updatedAt: sql`now()`, errorMessage: sql`concat_ws(' | ', ${h.errorMessage}, ${`released by ${by}`}::text)` })
    .where(and(eq(h.source, source), keyed(fileName), eq(h.status, "PROCESSING"), stale())).returning({ id: h.id })).map((r) => r.id);
}

/** The rows of a batch, oldest first (tests and the date detail). */
export async function batchRows(on: Tx, source: string, fileName: string) {
  const h = history();
  return on.select().from(h).where(and(eq(h.source, source), eq(h.fileName, fileName))).orderBy(asc(h.createdAt), asc(h.id));
}
