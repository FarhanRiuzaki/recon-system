// The ingest pipeline (spec §7 steps 3a–4, §8, §9): files from the inbox, watermark pulls and snapshots per business
// date, each row typed and mapped (map.ts) into raw_rows + records, or quarantined with its reasons. Run by the job
// handlers (handlers below, registered in src/worker.ts) on the worker's pool, as the app role, under withSpace scoped
// to the job's space: a job never reads or writes another space, and a source is found only in its own space.
//
// Idempotence (spike S2): each step is one transaction that writes its effect and its marker together. A pull page
// writes its rows and the watermark; a file writes all its rows and its source_files row at once (so a file that turns
// out broken leaves nothing); a snapshot writes its rows page by page under a `loading` snapshot, and one last
// transaction makes it active and supersedes the one before, so a date never has no active snapshot. A step of one
// source waits for the step before it (sourceLock). Dedup (spec §8): raw_rows and records once per (row_hash,
// business_date, snapshot), so a page or file sent again adds nothing; equal rows inside one file or snapshot are
// numbered (Origin.seen), so two equal transactions stay two.
//
// A source whose columns no longer fit its spec (a field gone, a type changed since the first pull of the version, a
// header of another width or with other names, a watermark that may be NULL) is paused with the reason and writes nothing until a new
// version is approved. A connection that fails leaves the source active with last_error; the next run tries again.
// A source of an archived space is not run at all (load answers null).
import type { Page } from "@starterkit/shared/contracts/common";
import type {
  IngestListQuery, QuarantineRowDto, RecordListQuery, RollbackPullDto, RunSourceBody, RunSourceDto, SourceDto, SourceFileDto, SourcePullDto, SourceRecordDto, SourceSnapshotDto, SourceSpec,
} from "@starterkit/shared/contracts/sources";
import { type DbEngine, nextReadAt, type SourceKind, type SourceStatus } from "@starterkit/shared/sources";
import { type AnyColumn, and, count, desc, eq, exists, gt, gte, inArray, isNull, lte, max, or, sql } from "drizzle-orm";
import { loadWorkerConfig } from "../../kernel/config";
import { decryptSecret } from "../../kernel/crypto";
import { type DbTarget, refusalTally } from "../../kernel/db-retry";
import type { InTx, Tx } from "../../kernel/db";
import { ApiError, notFound } from "../../kernel/errors";
import { enqueue, type JobHandler, type QueueName, QUEUES, scheduleEvery, unschedule } from "../../kernel/jobs";
import { sourceLock } from "../../kernel/locks";
import { likeEscape, one, pageQuery } from "../../kernel/pagination";
import { ensureMonthPartitions } from "../../kernel/partitions";
import { recordActivity } from "../audit";
import type { Ctx } from "../auth";
import { calendars, lookupConnections, pauseSource, sourceConnections, sources, sourceShares, sourceVersions } from "../sources";
import { isSpaceArchived, withSpace } from "../spaces";
import { type Column, type Connector, ConnectorError, connectorFor, type From, lookbackOf, type Row, type Secret } from "./connectors";
import { familyOf, isTimeType } from "./connectors/dialect";
import { type Added, insertBatch, insertTombstones, makePartitions, MissingPartition, rawHashOf, recordsOfKeys, supersede } from "./copy";
import { completeFiles, InboxError, inboxFile, sha256Of } from "./inbox";
import { type Calendar, deletedRow, fileDateOf, makeCalendar, type MapContext, naturalKeyOf, toRecord } from "./map";
import { type Looked, type LookupConnection, lookupRunner, type LookupRunner } from "./lookup";
import { type LookupEngine, lookupWaitingText } from "@starterkit/shared/lookups";
import { shiftDate } from "@starterkit/ui/lib/format";
import { readRows } from "./read";
import { dispatchSources } from "./schedule";
import { DEFAULT_TIMEZONE } from "./coerce";
import { sourceHealth } from "./health";
import { type Baseline, completedDates, pullRollback, type StartedFrom, startedFromOf, storedRows, deliveryDue, type DeliveryTally, deliveryTally, completeThroughOf, type DueRule, dueRule, stricter, cursorIds, healthDeadline, type Drift, type DriftColumn, driftOf, endOfDay, idText, nextRunOf, previousBusinessDay, todayIn } from "./rules";
import { quarantineRows, rawRows, records, sourceCursors, sourceDayCounts, sourceDeliveries, sourceFiles, sourcePulls, sourceSnapshots } from "./schema";

/** A job's source: the space it belongs to and its id. */
export type Scope = { spaceId: string; sourceId: string };
/** A complete file of the inbox, as the scan found it. */
export type InboxFile = { name: string; size: number; modifiedAt: number; sha256: string };
type StoredConnection = { engine: string; options: unknown; secretEnc: string };

const NOW = sql`now()`;
const EMPTY_SNAPSHOT = "The pull returned no rows; the active snapshot was kept.";
const QUARANTINED_SNAPSHOT = "Every row of the pull was quarantined; the active snapshot was kept.";
const SIGNED_OFF_SNAPSHOT = (d: string) => `Business date ${d} was signed off in a recon while this snapshot loaded, so it is final: the active snapshot was kept.`;
/** Rows a snapshot page holds (a snapshot query has no chunk setting of its own). */
const SNAPSHOT_CHUNK = 5000;
/** Lines of a file written per batch. */
const FILE_BATCH = 1000;
/** A watermark and file inbox source runs every minute (pg-boss's finest cron); a recon's own interval reads what is there. */

/**
 * Seams of later plans and tests. onRecordChanged: records of a mutable source just replaced (the engine reverses
 * their matches at its next intake, REC-FUT-15; a no-op here). dayClosed: whether a source's business date is frozen:
 * any config reading it, in any space, signed it off (REC-FUT-16, DEC-064, recon_source_day_closed), so it is never pulled again
 * outside a rerun (Plan 5). connect: the connector of a stored connection, with the
 * worker's statement timeout.
 */
export const ingestHooks = {
  onRecordChanged: async (_tx: InTx, _recordIds: string[]): Promise<void> => {},
  /** The business dates of a source, from `since` on (null: all), any recon reading it signed off (recon_source_closed_days, REC-FUT-16 at the source). */
  closedDays: async (tx: InTx, source: Scope, since: string | null): Promise<Set<string>> => {
    const rows = (await tx.execute(sql`select recon_source_closed_days(${source.spaceId}::uuid, ${source.sourceId}::uuid, ${since}::date)::text as d`)) as unknown as { d: string }[];
    return new Set(rows.map((r) => r.d));
  },
  dayClosed: async (tx: InTx, source: Scope, businessDate: string): Promise<boolean> => {
    const [r] = (await tx.execute(sql`select recon_source_day_closed(${source.spaceId}::uuid, ${source.sourceId}::uuid, ${businessDate}::date) as closed`)) as unknown as { closed: boolean }[];
    return r?.closed === true;
  },
  connect: (c: StoredConnection): Connector => {
    const o = c.options as { tls: boolean; connectTimeoutSeconds: number };
    return connectorFor(c.engine as DbEngine, JSON.parse(decryptSecret(c.secretEnc)) as Secret, {
      tls: o.tls, connectTimeoutSeconds: o.connectTimeoutSeconds, statementTimeoutMs: loadWorkerConfig(process.env).JOB_STATEMENT_TIMEOUT_MS,
    });
  },
  /**
   * The connector of a lookup connection (spec 2026-12-01 §5) for one lookup: its statements stop after
   * `statementTimeoutMs`, the lookup's own timeout (`timeoutSeconds`, 60 s when left out) and a little more (lookup.ts).
   * The lookups run outside every transaction on the worker's pool (a page's before its write, a file's before its
   * transaction), so neither JOB_STATEMENT_TIMEOUT_MS nor idle-in-transaction bounds them.
   */
  lookupConnect: (c: StoredConnection, statementTimeoutMs: number): Connector => {
    const o = c.options as { tls: boolean; connectTimeoutSeconds: number };
    return connectorFor(c.engine as DbEngine, JSON.parse(decryptSecret(c.secretEnc)) as Secret, {
      tls: o.tls, connectTimeoutSeconds: o.connectTimeoutSeconds, statementTimeoutMs,
    });
  },
};

const inScope = <T>(s: Scope, on: Tx, fn: (tx: InTx) => Promise<T>) => withSpace({ spaceIds: [s.spaceId], userId: null }, fn, on);

/** A record that counts now: the latest of its natural key, and from an active snapshot when it came in one. */
export const currentRecord = (tx: Tx) => and(isNull(records.supersededBy), or(isNull(records.snapshotId), exists(tx.select(one).from(sourceSnapshots)
  .where(and(eq(sourceSnapshots.spaceId, records.spaceId), eq(sourceSnapshots.id, records.snapshotId), eq(sourceSnapshots.status, "active"))))));

type Loaded = {
  status: string; versionId: string; spec: SourceSpec; calendar: Calendar;
  cursor: typeof sourceCursors.$inferSelect | undefined; conn: StoredConnection | undefined;
  /** The lookup connections the spec names, by id (none without lookups). */
  lookupConns: Map<string, StoredConnection>;
};

/**
 * Source `s` in its own space with its published version, calendar, cursor and connection; null when it has no
 * published version or its space is archived (an archived space keeps its data and ingests nothing more).
 */
async function load(tx: InTx, s: Scope): Promise<Loaded | null> {
  if (await isSpaceArchived(tx, s.spaceId)) return null;
  const [src] = await tx.select({ status: sources.status }).from(sources).where(and(eq(sources.spaceId, s.spaceId), eq(sources.id, s.sourceId)));
  if (!src) return null;
  const [v] = await tx.select({ id: sourceVersions.id, spec: sourceVersions.spec }).from(sourceVersions)
    .where(and(eq(sourceVersions.spaceId, s.spaceId), eq(sourceVersions.sourceId, s.sourceId), eq(sourceVersions.status, "published")));
  if (!v?.spec) return null;
  const spec = v.spec as SourceSpec;
  const [cal] = await tx.select({ weekend: calendars.weekend, holidays: calendars.holidays }).from(calendars).where(eq(calendars.code, spec.calendar));
  if (!cal) return null;
  const [cursor] = await tx.select().from(sourceCursors).where(and(eq(sourceCursors.spaceId, s.spaceId), eq(sourceCursors.sourceId, s.sourceId)));
  const [conn] = await tx.select({ engine: sourceConnections.engine, options: sourceConnections.options, secretEnc: sourceConnections.secretEnc })
    .from(sourceConnections).where(and(eq(sourceConnections.spaceId, s.spaceId), eq(sourceConnections.sourceId, s.sourceId)));
  const named = [...new Set((spec.lookups ?? []).map((x) => x.connection))];
  const lookupConns = new Map(named.length ? (await tx.select({ id: lookupConnections.id, engine: lookupConnections.engine, options: lookupConnections.options, secretEnc: lookupConnections.secretEnc })
    .from(lookupConnections).where(and(eq(lookupConnections.spaceId, s.spaceId), eq(lookupConnections.sourceId, s.sourceId), inArray(lookupConnections.id, named))))
    .map(({ id, ...c }) => [id, c] as const) : []);
  return { status: src.status, versionId: v.id, spec, calendar: makeCalendar(cal), cursor, conn, lookupConns };
}

/**
 * The lookups of `l`'s version for one run, over the worker's lookup connectors; null for a version without lookups. A
 * required lookup that finds none of a batch's keys fails the run (its table empty or reloading: lookup.ts guard).
 */
function runnerOf(l: Loaded): LookupRunner | null {
  if (!l.spec.lookups?.length) return null;
  return lookupRunner(l.spec, new Map([...l.lookupConns].map(([id, c]): [string, LookupConnection] => [id, {
    engine: c.engine as LookupEngine, connectSeconds: (c.options as { connectTimeoutSeconds: number }).connectTimeoutSeconds, connect: (ms) => ingestHooks.lookupConnect(c, ms),
  }])), { guard: true });
}

/** The lookups for `lines` (a pull's page, a snapshot's, a file's batch), in line order; undefined without lookups. */
async function lookupLines(r: LookupRunner | null, lines: Line[], ctx: MapContext, cached = false): Promise<Looked[] | undefined> {
  return r ? r.run(lines.map((x) => (x.ok ? x.raw : null)), ctx, { cached }) : undefined;
}

/** Writes the cursor; `completeThrough` only moves forward; clearing `lastError` clears the drift that came with it. */
async function setCursor(tx: InTx, s: Scope, set: Partial<typeof sourceCursors.$inferInsert>, completeThrough?: Date | null): Promise<void> {
  if (set.lastError === null) set = { ...set, drift: null };
  const ct = completeThrough ? { completeThrough: sql`greatest(${sourceCursors.completeThrough}, ${completeThrough.toISOString()}::timestamptz)` } : {};
  await tx.insert(sourceCursors).values({ ...s, ...set, ...(completeThrough ? { completeThrough } : {}) })
    .onConflictDoUpdate({ target: [sourceCursors.spaceId, sourceCursors.sourceId], set: { ...set, ...ct, updatedAt: NOW } });
}

/**
 * Business dates `dates` of `s` became complete now; the first completion of a date wins (source_deliveries). A date
 * that hasn't ended (Asia/Jakarta) is never kept: more of its data may still come (today's snapshot, a file of today).
 * Each keeps when it was due by the rule in force now (`due_at`, rules.ts deliveryDue), so a later rule change never
 * turns it on time or late.
 */
async function delivered(tx: InTx, s: Scope, l: Loaded, dates: string[], now = new Date()): Promise<void> {
  const ended = dates.filter((d) => endOfDay(d) <= now);
  if (!ended.length) return;
  const rule = dueRule(l.spec.health, (await reconDueRules(tx, [{ spaceId: s.spaceId, id: s.sourceId }])).get(s.sourceId));
  await tx.insert(sourceDeliveries).values(ended.map((businessDate) => ({ ...s, businessDate, dueAt: deliveryDue(l.spec.input.kind, l.calendar, businessDate, rule) })))
    .onConflictDoNothing();
}

/** Pauses the source with `reason` as its last error and, when its columns changed, `drift` per column. */
async function pause(tx: InTx, s: Scope, reason: string, drift: DriftColumn[] | null = null): Promise<void> {
  await pauseSource(tx, s.spaceId, s.sourceId);
  await setCursor(tx, s, { lastError: reason, drift });
}

type Line = { line: number; ok: true; raw: Row } | { line: number; ok: false; cells: string[]; reasons: Record<string, string> };
type Origin = {
  origin: "file" | "pull" | "snapshot"; originId: string; snapshotId: string | null;
  /** The file's name (its date for the mapping), or the snapshot's business date (every row must be of it). */
  fileName?: string; businessDate?: string;
  /** A line as quarantined text. */
  text: (cells: string[]) => string;
  /**
   * A file or snapshot (owner, 21 Nov: rows with no unique column): how often each row hash came so far, so the 2nd
   * equal row is stored as its own record (hash of hash + "#2") instead of dropped as already stored. A pull has none:
   * its lookback reads rows again on purpose, and the watermark's id columns tell its rows apart.
   */
  seen?: Map<string, number>;
  /** The source's signed-off dates as read in transaction `tx` from `since` on (holdSignedOff): a file's batches share one read. */
  closed?: { tx: InTx; since: string | null; days: Set<string> };
};
/**
 * Lines read; mapped OK (a deleted row included); records added; quarantined (lines stored in quarantine now); lines
 * quarantined before and read again (a pull's look back: stored once, quarantine_rows_pull_key); rows deleted at the
 * source that voided a record.
 */
type Counts = { total: number; ok: number; added: number; quarantined: number; again: number; deleted: number; lookupSkipped: number };
const newCounts = (): Counts => ({ total: 0, ok: 0, added: 0, quarantined: 0, again: 0, deleted: 0, lookupSkipped: 0 });

type CountKind = "records" | "quarantined";
/** Business date → how many, from a list of dates (each `sign`). */
function byDate(dates: Iterable<string>, sign = 1, into = new Map<string, number>()): Map<string, number> {
  for (const d of dates) into.set(d, (into.get(d) ?? 0) + sign);
  return into;
}
/** Adds `by` (business date → n) to the `kind` day counters of `s` (schema.ts sourceDayCounts); `set` replaces them. */
async function tally(tx: InTx, s: Scope, kind: CountKind, by: Map<string, number>, set = false): Promise<void> {
  const rows = [...by].filter(([, n]) => set || n !== 0).map(([businessDate, n]) => ({ ...s, businessDate, kind, n }));
  if (!rows.length) return;
  const c = sourceDayCounts;
  await tx.insert(c).values(rows).onConflictDoUpdate({ target: [c.spaceId, c.sourceId, c.businessDate, c.kind], set: { n: set ? sql`excluded.n` : sql`${c.n} + excluded.n` } });
}

const sha256Hex = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

/** How a key's last line of a batch ends: voiding its record (the line's raw row, and why), or not (`deleted` null). */
type Ends = { deleted: Omit<typeof rawRows.$inferInsert, "businessDate"> | null; why?: "deleted" | "left" | "lookup" };

/**
 * Maps `lines` and writes them (rows, records, quarantine) in `tx`; mutable sources supersede what changed.
 *
 * Rows deleted at the source (a mutable source's `deleted_when` date or time column has a value, map.ts deletedRow):
 * no record, and only their key is read. The last line of a key in the batch says how the key ends: deleted, its
 * current record is voided by the row's raw row (the tombstone, `superseded_by` = its id, dated as the record it
 * voids), so the record stops counting and the engine closes or reverses what holds it (REC-FUT-15); a key with no
 * current record stores nothing (a row deleted before it was ever read, or read again by the look back). Batches are
 * written in line order, so across the batches of a file or a pull the last line of a key decides too. The tombstone's
 * hash carries the record it voids, so the same deleted row voids again after the key came back. Read again without
 * the value, a row whose record was stored before (same hash: a file sent again, a source without an updated_at) is
 * stored once more under a hash that carries what voided it (restoreVoided), so the engine reads it as new.
 */
async function writeLines(tx: InTx, s: Scope, l: Loaded, o: Origin, lines: Line[], counts: Counts, looked?: Looked[]): Promise<void> {
  const raw: (typeof rawRows.$inferInsert)[] = [], recs: (typeof records.$inferInsert)[] = [], quarantine: (typeof quarantineRows.$inferInsert)[] = [];
  const names = l.spec.fields.map((f) => f.name);
  const qDate = o.businessDate ?? (o.fileName ? fileDateOf(o.fileName) : null);
  const base = { spaceId: s.spaceId, sourceId: s.sourceId, origin: o.origin, originId: o.originId };
  const nth = new Map<string, number>(); // this batch's counts, kept in o.seen once its rows are written
  const deletedBy = l.spec.mutable && !o.snapshotId ? l.spec.deleted_when?.field : undefined;
  // a row of a mutable source read again that no longer passes its conditions or a required lookup voids its key's
  // record (owner, 2 Dec), as a row deleted at the source does; a key with no record stores nothing (skipped as before)
  const voiding = !!l.spec.mutable && !o.snapshotId && (!!deletedBy || !!l.spec.keep?.length || !!l.spec.lookups?.some((x) => x.required));
  // natural key → how its last line in this batch ends: voided (with that line's raw row, its date the voided record's,
  // and why: deleted at the source, left out by the conditions, or no match in a required lookup) or not
  const ends = new Map<string, Ends>();
  const ctx: MapContext = { calendar: l.calendar, fileName: o.fileName, arrivedDate: o.businessDate };
  /** The row `x` as its key's tombstone, when the source voids by conditions and its key can be read; else false. */
  const voids = (x: Extract<Line, { ok: true }>, why: "left" | "lookup"): boolean => {
    if (!voiding) return false;
    const k = naturalKeyOf(x.raw, l.spec, ctx);
    if (!k?.ok) return false;
    ends.set(k.natural_key, { deleted: { id: Bun.randomUUIDv7(), ...base, snapshotId: null, lineNo: x.line, payload: x.raw, rowHash: k.row_hash, voidReason: "conditions" }, why });
    return true;
  };
  const from: Extract<Line, { ok: true }>[] = []; // the line of each of `recs`
  let deletedLines = 0, skippedLines = 0;
  for (const [i, x] of lines.entries()) {
    // deleted at the source: only the key is read, never the mapping or the conditions
    const del = x.ok && deletedBy ? deletedRow(x.raw, l.spec, { calendar: l.calendar, fileName: o.fileName, arrivedDate: o.businessDate }) : null;
    if (del?.ok) {
      ends.set(del.natural_key, { deleted: { id: Bun.randomUUIDv7(), ...base, snapshotId: null, lineNo: x.line, payload: x.ok ? x.raw : {}, rowHash: del.row_hash }, why: "deleted" });
      deletedLines++;
      continue;
    }
    if (del && !del.ok && x.ok) {
      const text = o.text(names.map((n) => x.raw[n] ?? ""));
      quarantine.push({ id: Bun.randomUUIDv7(), ...base, lineNo: x.line, raw: text, rawHash: rawHashOf(text), reasons: del.reasons, businessDate: qDate });
      continue;
    }
    // the lookups (spec 2026-12-01 §4): a required one without a match skips the row (counted), a key that can't be
    // sent quarantines it; else the row carries its values to the conditions, the mapping and its raw row
    const lk = x.ok ? looked?.[i] : undefined;
    if (lk?.kind === "skipped" && x.ok) { skippedLines++; voids(x, "lookup"); continue; }
    if (lk?.kind === "quarantine" && x.ok) {
      const text = o.text(names.map((n) => x.raw[n] ?? ""));
      quarantine.push({ id: Bun.randomUUIDv7(), ...base, lineNo: x.line, raw: text, rawHash: rawHashOf(text), reasons: lk.reasons, businessDate: qDate });
      continue;
    }
    const values = lk?.kind === "values" ? lk.values : undefined;
    let reasons = x.ok ? null : x.reasons;
    const r = x.ok ? toRecord(x.raw, l.spec, { ...ctx, lookup: values }) : null;
    // left out by the source's conditions: counted in the total only (total − ok − quarantined), never stored
    if (r && !r.ok && r.left) { if (x.ok) voids(x, "left"); continue; }
    if (r && !r.ok) reasons = r.reasons;
    else if (r?.ok && o.businessDate && r.record.business_date !== o.businessDate) {
      reasons = { business_date: `business_date: ${r.record.business_date} is not the snapshot's date ${o.businessDate}` };
    }
    if (reasons || !r?.ok || !x.ok) {
      const cells = x.ok ? names.map((n) => x.raw[n] ?? "") : x.cells;
      const text = o.text(cells);
      quarantine.push({ id: Bun.randomUUIDv7(), ...base, lineNo: x.line, raw: text, rawHash: rawHashOf(text), reasons: reasons ?? {}, businessDate: qDate });
      continue;
    }
    const c = r.record;
    if (o.seen) {
      // ponytail: 32 hex of each hash per row of a file or snapshot in memory (~60 MB per million rows)
      const k = c.row_hash.slice(0, 32);
      const n = (nth.get(k) ?? o.seen.get(k) ?? 0) + 1;
      nth.set(k, n);
      if (n > 1) c.row_hash = sha256Hex(`${c.row_hash}#${n}`);
    }
    if (voiding && c.natural_key !== null) ends.set(c.natural_key, { deleted: null });
    from.push(x);
    raw.push({ id: Bun.randomUUIDv7(), ...base, snapshotId: o.snapshotId, lineNo: x.line, payload: x.raw, lookups: values ?? null, rowHash: c.row_hash, businessDate: c.business_date });
    recs.push({
      id: Bun.randomUUIDv7(), spaceId: s.spaceId, sourceId: s.sourceId, sourceVersionId: l.versionId, businessDate: c.business_date, bdayIndex: c.bday_index,
      extRef: c.ext_ref, accountRef: c.account_ref, amountMinor: c.amount_minor, currency: c.currency, direction: c.direction,
      eventTime: c.event_time ? new Date(c.event_time) : null, attrs: c.attrs, rowHash: c.row_hash, naturalKey: c.natural_key,
      snapshotId: o.snapshotId, originId: o.originId,
    });
  }
  let moot = 0;
  if (!o.snapshotId) {
    const why = new Map([...ends].map(([k, e]) => [k, e.why]));
    const h = await holdSignedOff(tx, s, l, o, { raw, recs, from, ends, quarantine, names });
    // a held deletion was counted read OK, a held lookup skip as skipped: each is a quarantined line now
    deletedLines -= h.held.filter((k) => why.get(k) === "deleted").length;
    skippedLines -= h.held.filter((k) => why.get(k) === "lookup").length;
    moot = h.moot;
  }
  const written = await insertBatch(tx, raw, recs, quarantine);
  const quarantined = written.quarantined;
  let added = written.added;
  // after the write: a batch that rolls back (a month without partition) runs again with the same numbers
  if (o.seen) for (const [k, n] of nth) o.seen.set(k, n);
  // a pulled line has no business date of its own: it counts on the day it arrived (as the read model always did)
  await tally(tx, s, "quarantined", byDate(quarantined.map((q) => q.businessDate ?? todayIn(q.createdAt))));
  counts.total += lines.length;
  counts.lookupSkipped += skippedLines;
  counts.ok += recs.length + deletedLines + moot;
  counts.quarantined += quarantined.length;
  counts.again += quarantine.length - quarantined.length;
  // a snapshot is replaced whole per date (a mutable snapshot source is refused at save): its loading rows never
  // supersede the active snapshot's, so a failed pull can't leave the date empty; they count once it is active
  if (o.snapshotId) {
    counts.added += added.length;
    return;
  }
  if (voiding) added = [...added, ...await restoreVoided(tx, s, raw, recs, added, ends)];
  counts.added += added.length;
  const current = byDate(added.map((a) => a.businessDate));
  const changed: string[] = [];
  if (l.spec.mutable && added.length) {
    const latest = new Map<string, string>(); // the newest record per key (UUIDv7 ids sort by creation)
    for (const a of added) if (a.naturalKey !== null && (latest.get(a.naturalKey) ?? "") < a.id) latest.set(a.naturalKey, a.id);
    const replaced = await supersede(tx, s.spaceId, s.sourceId, [...latest].map(([key, id]) => ({ key, id })));
    byDate(replaced.map((r) => r.businessDate), -1, current);
    changed.push(...replaced.map((r) => r.id));
  }
  if (voiding) {
    const voided = await voidDeleted(tx, s, ends);
    counts.deleted += voided.rows;
    // a row that voided its key's record by the conditions or a lookup counts as read OK and voided (`deleted`), no
    // longer as left out or skipped
    counts.ok += voided.left + voided.lookup;
    counts.lookupSkipped -= voided.lookup;
    byDate(voided.records.map((r) => r.businessDate), -1, current);
    changed.push(...voided.records.map((r) => r.id));
  }
  if (changed.length) await ingestHooks.onRecordChanged(tx, changed);
  await tally(tx, s, "records", current);
}

/** Why a row of a signed-off business date is quarantined (REC-FUT-16 at the source). */
export const signedOffReason = (d: string) => `Business date ${d} is signed off in a recon, so it is final: this row was not stored.`;

/** The source's signed-off dates from `since` on, read once per transaction (a file's batches share one read). */
async function closedFor(tx: InTx, s: Scope, o: Origin, since: string | null): Promise<Set<string>> {
  const c = o.closed;
  if (c && c.tx === tx && (c.since === null || (since !== null && c.since <= since))) return c.days;
  const days = await ingestHooks.closedDays(tx, s, since);
  o.closed = { tx, since, days };
  return days;
}

/**
 * REC-FUT-16 at the source (owner, 30 Nov): a business date signed off in any recon reading the source is final, so a
 * row of the batch that would add a record on such a date (a new key, a change), supersede or void one of such a date
 * (a change, a deletion) is quarantined with why and its date, never written; it counts as quarantined. A pull or file
 * only (a snapshot of a closed date is refused whole). Per natural key the batch's last line decides: held, nothing of
 * that key applies (each of its lines is quarantined); applied, an earlier line that would have been held is moot and
 * dropped. A row stored already (the same hash and date: a look back's re-read, a file sent again) changes nothing and
 * is never held: dedup drops it. The source's signed-off dates are read once per transaction (closedFor; from the
 * batch's first date for a source whose rows never change); when it has none, that read is all it costs. Only then,
 * for a source whose rows change, the current record of each key (records_current_key) says the date a change or a
 * deletion would touch. Takes the rows out of `raw`/`recs`/`from` (kept index by index) and `ends`; answers the
 * keys whose voiding line it held and how many lines it dropped as moot (they count as read OK).
 */
async function holdSignedOff(tx: InTx, s: Scope, l: Loaded, o: Origin, b: {
  raw: (typeof rawRows.$inferInsert)[]; recs: (typeof records.$inferInsert)[]; from: Extract<Line, { ok: true }>[];
  ends: Map<string, Ends>; quarantine: (typeof quarantineRows.$inferInsert)[]; names: string[];
}): Promise<{ held: string[]; moot: number }> {
  const gone = [...b.ends].flatMap(([key, e]) => (e.deleted ? [{ key, raw: e.deleted }] : []));
  if (!b.recs.length && !gone.length) return { held: [], moot: 0 };
  const since = l.spec.mutable || !b.recs.length ? null : b.recs.reduce((m, r) => (r.businessDate < m ? r.businessDate : m), b.recs[0]!.businessDate);
  const closed = await closedFor(tx, s, o, since);
  if (!closed.size) return { held: [], moot: 0 };
  const keys = [...gone.map((g) => g.key), ...b.recs.flatMap((r) => (r.naturalKey ? [r.naturalKey] : []))];
  const was = l.spec.mutable && keys.length ? await recordsOfKeys(tx, s.spaceId, s.sourceId, keys) : new Map<string, { businessDate: string }>();
  const shut = (d: string | undefined) => (d !== undefined && closed.has(d) ? d : null);
  const recHold = b.recs.map((r) => shut(r.businessDate) ?? shut(r.naturalKey ? was.get(r.naturalKey)?.businessDate : undefined));
  // a row stored already changes nothing: dedup drops it, so it is never held (records_dedup_key). Asked for every
  // row that is held itself or shares a key with a held line
  const heldKeys = new Set([...b.recs.flatMap((r, i) => (recHold[i] && r.naturalKey ? [r.naturalKey] : [])),
    ...gone.filter((g) => shut(was.get(g.key)?.businessDate)).map((g) => g.key)]);
  const cand = b.recs.flatMap((r, i) => (recHold[i] || (r.naturalKey && heldKeys.has(r.naturalKey)) ? [i] : []));
  const same = new Set<number>();
  if (cand.length) {
    const stored = new Set((await tx.select({ h: records.rowHash, d: records.businessDate }).from(records).where(and(eq(records.spaceId, s.spaceId), eq(records.sourceId, s.sourceId),
      inArray(records.rowHash, cand.map((i) => b.recs[i]!.rowHash)), isNull(records.snapshotId)))).map((r) => `${r.h}|${r.d}`));
    for (const i of cand) if (stored.has(`${b.recs[i]!.rowHash}|${b.recs[i]!.businessDate}`)) { recHold[i] = null; same.add(i); }
  }
  // per key, its last line in the batch: held (the date that holds it) or not
  const last = new Map<string, { line: number; held: string | null }>();
  const see = (key: string, line: number, held: string | null) => { if ((last.get(key)?.line ?? -1) < line) last.set(key, { line, held }); };
  b.recs.forEach((r, i) => { if (r.naturalKey) see(r.naturalKey, b.from[i]!.line, recHold[i]!); });
  for (const g of gone) see(g.key, g.raw.lineNo, shut(was.get(g.key)?.businessDate));
  const hold = (line: number, payload: Record<string, string | null>, d: string) => {
    const text = o.text(b.names.map((n) => payload[n] ?? ""));
    b.quarantine.push({ id: Bun.randomUUIDv7(), spaceId: s.spaceId, sourceId: s.sourceId, origin: o.origin, originId: o.originId, lineNo: line, raw: text, rawHash: rawHashOf(text),
      reasons: { business_date: signedOffReason(d) }, businessDate: d });
  };
  let moot = 0;
  for (let i = b.recs.length - 1; i >= 0; i--) {
    if (same.has(i)) continue;
    const key = b.recs[i]!.naturalKey;
    const held = key ? last.get(key)!.held : recHold[i]!;
    if (held) hold(b.from[i]!.line, b.from[i]!.raw, held);
    else if (!recHold[i]) continue; // applies
    else moot++;
    // held, or moot under its key's last line that applies
    b.recs.splice(i, 1); b.raw.splice(i, 1); b.from.splice(i, 1);
  }
  const heldGone: string[] = [];
  for (const g of gone) {
    const held = last.get(g.key)!.held;
    if (!held) continue;
    hold(g.raw.lineNo, g.raw.payload as Record<string, string | null>, held);
    heldGone.push(g.key);
  }
  for (const [key, x] of last) if (x.held) b.ends.delete(key);
  return { held: heldGone, moot };
}

/**
 * Rows of the batch that end not deleted, whose record was stored before (insertBatch dropped it) while their key has
 * no current record (a deletion voided it): stored again under a hash that carries what voided the stored one (its
 * `superseded_by`), followed through earlier restores of the same row (each found by the dedup key, records_dedup_key),
 * so the key counts again with a record the engine reads as new. Answers the records added.
 */
async function restoreVoided(
  tx: InTx, s: Scope, raw: (typeof rawRows.$inferInsert)[], recs: (typeof records.$inferInsert)[], added: Added[], ends: Map<string, { deleted: unknown }>,
): Promise<Added[]> {
  const stored = new Set(added.map((a) => a.id));
  const last = new Map<string, number>(); // key → index of its last record dropped as stored already
  recs.forEach((r, i) => { if (!stored.has(r.id!) && r.naturalKey != null && ends.get(r.naturalKey)?.deleted === null) last.set(r.naturalKey, i); });
  if (!last.size) return [];
  const live = await recordsOfKeys(tx, s.spaceId, s.sourceId, [...last.keys()]);
  const r2: (typeof rawRows.$inferInsert)[] = [], c2: (typeof records.$inferInsert)[] = [];
  for (const [key, i] of last) {
    if (live.has(key)) continue;
    let rowHash = recs[i]!.rowHash;
    // ponytail: one indexed lookup per earlier delete-and-restore of the same row (a handful at most)
    for (let hop = 0; hop < 50; hop++) {
      const [was] = await tx.select({ by: records.supersededBy }).from(records).where(and(eq(records.spaceId, s.spaceId), eq(records.sourceId, s.sourceId),
        eq(records.rowHash, rowHash), eq(records.businessDate, recs[i]!.businessDate), isNull(records.snapshotId)));
      if (!was) break; // free: stored under this hash
      if (!was.by) { rowHash = ""; break; } // the row counts under another key: nothing to restore
      rowHash = sha256Hex(`${rowHash}#${was.by}`);
    }
    if (!rowHash) continue;
    r2.push({ ...raw[i]!, id: Bun.randomUUIDv7(), rowHash });
    c2.push({ ...recs[i]!, id: Bun.randomUUIDv7(), rowHash });
  }
  return c2.length ? (await insertBatch(tx, r2, c2, [])).added : [];
}

/**
 * The keys of the batch that end deleted and have a current record: the deleted row's raw row is stored as their
 * tombstone (its hash carries the record it voids) and voids every current record of the key. Answers how many rows
 * voided a record and the records voided.
 */
async function voidDeleted(tx: InTx, s: Scope, ends: Map<string, Ends>): Promise<{ rows: number; left: number; lookup: number; records: { id: string; businessDate: string }[] }> {
  const gone = [...ends].flatMap(([key, e]) => (e.deleted ? [{ key, raw: e.deleted, why: e.why }] : []));
  if (!gone.length) return { rows: 0, left: 0, lookup: 0, records: [] };
  const live = await recordsOfKeys(tx, s.spaceId, s.sourceId, gone.map((g) => g.key));
  const keyOf = new Map<string, string>(), whyOf = new Map<string, Ends["why"]>(), tombs: (typeof rawRows.$inferInsert)[] = [];
  for (const g of gone) {
    const rec = live.get(g.key);
    if (!rec) continue; // nothing counts under this key: a deletion stores nothing
    const t = { ...g.raw, businessDate: rec.businessDate, rowHash: sha256Hex(`${g.raw.rowHash}#deleted#${rec.id}`) };
    tombs.push(t);
    keyOf.set(t.id!, g.key);
    whyOf.set(t.id!, g.why);
  }
  if (!tombs.length) return { rows: 0, left: 0, lookup: 0, records: [] };
  const stored = await insertTombstones(tx, tombs);
  const voided = await supersede(tx, s.spaceId, s.sourceId, stored.map((t) => ({ key: keyOf.get(t.id)!, id: t.id })));
  const n = (w: Ends["why"]) => stored.filter((t) => whyOf.get(t.id) === w).length;
  return { rows: stored.length, left: n("left"), lookup: n("lookup"), records: voided };
}

/**
 * Runs `step` (one transaction); when its batch needs a month raw_rows or records has no partition for, the step has
 * rolled back, the month is made in a short transaction of its own (makePartitions), and the step runs again. So no
 * ingest transaction ever runs DDL.
 */
async function withPartitions<T>(on: Tx, step: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await step();
    } catch (e) {
      if (!(e instanceof MissingPartition) || i >= 3) throw e;
      await makePartitions(on, e.months);
    }
  }
}

/** A connector failure as the source's state: a spec error pauses it (with `drift` when its columns changed), anything else is its last error. */
async function connectorFailed(s: Scope, on: Tx, e: unknown, prefix = "", drift: Drift | null = null): Promise<"paused" | "failed"> {
  if (!(e instanceof ConnectorError)) throw e;
  const reason = prefix + e.message;
  await inScope(s, on, (tx) => (e.kind === "spec" ? pause(tx, s, reason, drift?.columns) : setCursor(tx, s, { lastError: reason })));
  return e.kind === "spec" ? "paused" : "failed";
}

/** The columns the spec reads, as first seen under this version: what a later pull compares against. */
const baselineOf = (cols: { name: string; type: string }[], names: string[]): Baseline => cols.filter((c) => names.includes(c.name)).map((c) => ({ name: c.name, type: c.type }));

/**
 * The columns of `from` checked against the spec (driftOf); a misfit pauses the source. Saves the baseline on the first
 * pull of a version. Answers why it no longer fits, or null, and the columns read.
 */
async function checkColumns(s: Scope, on: Tx, l: Loaded, c: Connector, from: From, keyset: string[]): Promise<{ drift: Drift | null; cols: Column[] }> {
  const names = [...l.spec.fields.map((f) => f.name), ...keyset];
  const cols = await c.introspect(from);
  const baseline = l.cursor?.columnsVersionId === l.versionId ? (l.cursor.columns as Baseline) : null;
  const drift = driftOf(cols, l.spec.fields, keyset, baseline, "table" in from ? `table ${from.table}` : "the query", (t) => familyOf(l.conn!.engine as DbEngine, t));
  if (drift) return { drift, cols };
  if (!baseline) await inScope(s, on, (tx) => setCursor(tx, s, { columns: baselineOf(cols, names), columnsVersionId: l.versionId }));
  return { drift: null, cols };
}

/**
 * One watermark pull of a db_watermark source (spec §8, S7): from the stored (watermark, id) less the lookback, keyset
 * pages of `chunk` rows; each page's rows and the watermark after it commit together. A rollback asked for runs first
 * (rollBackPulls), so the pull reads again from where it put the cursor; one refused ends the pull as failed with why.
 * Order (owner, 9 Dec): the source's columns, then whether any row is past the cursor (none: nothing_new, nothing read,
 * no lookup asked), then each lookup's Ready when (waiting), then the read with its look back and lookups.
 * Answers "skipped" for a source that isn't active, has no published version or connection, or isn't of this space.
 */
export async function pullSource(s: Scope, on: Tx): Promise<"pulled" | "paused" | "failed" | "skipped" | "waiting"> {
  let l = await inScope(s, on, (tx) => load(tx, s));
  if (!l || l.status !== "active" || l.spec.input.kind !== "db_watermark" || !l.conn) return "skipped";
  // the pull's history row (source_pulls), written however it ends, a connection that can't even open included; its id
  // is the origin of every row it writes, so a rollback finds them
  const id = Bun.randomUUIDv7();
  const started = new Date();
  const counts = newCounts();
  const rolledBack = !!l.cursor?.rollbackFrom;
  if (l.cursor?.rollbackFrom) {
    const refused = await rollBackPulls(s, on, l.spec.mutable);
    if (refused) {
      await recordPull(s, on, { id, started, from: startedFromOf(l.cursor), counts, reached: l.cursor.watermark, status: "failed", error: refused }).catch(() => {});
      return "failed";
    }
    l = await inScope(s, on, (tx) => load(tx, s));
    if (!l || l.status !== "active" || l.spec.input.kind !== "db_watermark" || !l.conn) return "skipped";
  }
  const input = l.spec.input;
  const from: From = input.table !== undefined ? { table: input.table } : { query: input.query! };
  const wm = input.watermark;
  const startedFrom = startedFromOf(l.cursor);
  let reached: string | null = l.cursor?.watermark ?? null;
  let outcome: { status: "new" | "nothing_new" | "failed" | "paused" | "waiting"; error: string | null } = { status: "failed", error: "The pull stopped on an unexpected error." };
  let c: Connector | null = null;
  // refusals of the source database before the pull got in, kept on its history row even when a retry succeeded, with
  // where it connected (host and database only): Import Monitoring's Connections panel (spec 2026-11-30 §6.9)
  const tally = refusalTally();
  const target = targetOfConnection(l.conn);
  const conn = l.conn;
  let lookups: LookupRunner | null = null;
  try {
    return await tally.run(async () => {
      c = ingestHooks.connect(conn);
      const { drift, cols } = await checkColumns(s, on, l, c, from, [wm.column, ...wm.id_columns]);
      if (drift) {
        await inScope(s, on, (tx) => pause(tx, s, drift.message, drift.columns));
        outcome = { status: "paused", error: drift.message };
        return "paused" as const;
      }
      const after = l.cursor?.watermark != null && l.cursor.watermarkId != null ? { wm: l.cursor.watermark, ids: cursorIds(l.cursor.watermarkId, wm.id_columns) } : null;
      // owner, 9 Dec: a schedule runs several times to wait for its data; once it is pulled, a run that finds no row past
      // the cursor reads nothing and asks no lookup (one query), as a feed leaves a date it imported. A row the feed
      // changed (a revision stamps updated_at) or added is past it, and the pull reads as before, look back included.
      // Not after a rollback this run did (the cursor moved back: everything after it is to be read again).
      if (after?.ids && !rolledBack && !(await c.hasNew({ from, watermark: wm, after: { wm: after.wm, ids: after.ids } }))) {
        await inScope(s, on, (tx) => setCursor(tx, s, { lastSuccessAt: new Date(), lastError: null }));
        outcome = { status: "nothing_new", error: null };
        return "pulled" as const;
      }
      // a lookup whose Ready when finds no row holds the pull before anything is read (owner, 9 Dec: rows skipped for
      // want of its data would be lost past the look back). The check carries its own dates (owner, 10 Dec); `date`
      // (yesterday, Asia/Jakarta) is bound only in one that still names :business_date
      if (l.spec.lookups?.some((x) => x.ready !== undefined)) {
        lookups = runnerOf(l);
        const date = shiftDate(todayIn(new Date()), -1);
        const waiting = await lookups!.ready(date);
        if (waiting) {
          outcome = { status: "waiting", error: lookupWaitingText(waiting.name, waiting.dated ? date : undefined) };
          return "waiting" as const;
        }
      }
      const wmField = l.spec.fields.find((f) => f.name === wm.column);
      // the look back the pull uses (a date-only watermark: a day when none is set), so completeness never runs ahead of it;
      // one that doesn't fit is the connector's spec error below
      const lb = lookbackOf(conn.engine as DbEngine, cols.find((x) => x.name === wm.column)!, { seconds: input.lookback_seconds, ids: input.lookback_ids });
      const lookbackSeconds = "by" in lb && lb.by === "seconds" ? lb.n : 0;
      const origin: Origin = { origin: "pull", originId: id, snapshotId: null, text: (cells) => JSON.stringify(cells) };
      // a source's first pull (no complete_through before this run) is its baseline: no page of it completes a date
      const baseline = !l.cursor?.completeThrough;
      let n = 0;
      for await (const page of c.pullWatermark({ from, columns: l.spec.fields.map((f) => f.name), watermark: wm, after, lookback: { seconds: input.lookback_seconds, ids: input.lookback_ids }, chunk: input.chunk })) {
        const last = page[page.length - 1]!;
        const mark = { watermark: last[wm.column]!, watermarkId: idText(wm.id_columns, wm.id_columns.map((c) => last[c]!)) };
        const lines = page.map((raw) => ({ line: ++n, ok: true as const, raw }));
        // the page's lookups before its transaction: one that fails ends the pull here, nothing of the page written and
        // the cursor where the page before left it (spec 2026-12-01 §4 step 6)
        lookups ??= runnerOf(l);
        const looked = await lookupLines(lookups, lines, { calendar: l.calendar });
        await withPartitions(on, () => inScope(s, on, async (tx) => {
          await sourceLock(tx, s.sourceId);
          await writeLines(tx, s, l, origin, lines, counts, looked);
          const [was] = baseline ? [] : await tx.select({ ct: sourceCursors.completeThrough }).from(sourceCursors).where(and(eq(sourceCursors.spaceId, s.spaceId), eq(sourceCursors.sourceId, s.sourceId)));
          const ct = completeThroughOf(mark.watermark, lookbackSeconds, wmField);
          await setCursor(tx, s, { ...mark, lastSuccessAt: new Date(), lastError: null }, ct);
          if (was) await delivered(tx, s, l, completedDates(was.ct, ct));
        }));
        reached = mark.watermark;
      }
      if (!n) await inScope(s, on, (tx) => setCursor(tx, s, { lastSuccessAt: new Date(), lastError: null }));
      outcome = { status: counts.added || counts.deleted ? "new" : "nothing_new", error: null };
      return "pulled" as const;
    });
  } catch (e) {
    const r = await connectorFailed(s, on, e);
    outcome = { status: r, error: e instanceof ConnectorError ? e.message : null };
    return r;
  } finally {
    await (c as Connector | null)?.close();
    await (lookups as LookupRunner | null)?.close();
    // the history never fails the pull
    await recordPull(s, on, { id, started, from: startedFrom, counts, reached, ...outcome, refused: tally.refused((t) => sameTarget(t, target)), target }).catch(() => {});
  }
}

/** Whether a refusal was of the pull's own source database (its lookups' databases have their own, logged: db-retry.ts). */
const sameTarget = (a: DbTarget, b: DbTarget) => (a.host ?? "").toLowerCase() === (b.host ?? "").toLowerCase() && a.database === b.database;

/** Where a stored connection goes, as a pull's history row names it: host and database only; nulls when unreadable. */
function targetOfConnection(c: StoredConnection): DbTarget {
  try {
    const x = JSON.parse(decryptSecret(c.secretEnc)) as Partial<Secret>;
    return { host: typeof x.host === "string" ? x.host : null, database: typeof x.database === "string" ? x.database : null };
  } catch {
    return { host: null, database: null };
  }
}

/** How long a source's pull history is kept (source_pulls). */
export const PULL_DAYS = 30;
/** Writes one pull's history row and drops this source's rows older than PULL_DAYS (a few per pull at most). */
async function recordPull(s: Scope, on: Tx, p: {
  id: string; started: Date; from: StartedFrom; counts: Counts; reached: string | null; status: string; error: string | null; refused?: number; target?: DbTarget;
}): Promise<void> {
  await inScope(s, on, async (tx) => {
    await tx.insert(sourcePulls).values({
      id: p.id, ...s, startedAt: p.started, finishedAt: new Date(), status: p.status, rows: p.counts.total, added: p.counts.added, deleted: p.counts.deleted,
      quarantined: p.counts.quarantined, leftOut: Math.max(0, p.counts.total - p.counts.ok - p.counts.quarantined - p.counts.again - p.counts.lookupSkipped), watermark: p.reached, error: p.error,
      startedFrom: p.from, refused: p.refused ?? 0, lookupSkipped: p.counts.lookupSkipped, targetHost: p.target?.host ?? null, targetDatabase: p.target?.database ?? null,
    });
    await tx.delete(sourcePulls).where(and(eq(sourcePulls.spaceId, s.spaceId), eq(sourcePulls.sourceId, s.sourceId),
      sql`${sourcePulls.startedAt} < now() - make_interval(days => ${PULL_DAYS})`));
  });
}

/** Pulls of `s` from pull `p` on (its start, then its id): the pull and every one after it. */
const fromPull = (s: Scope, p: { id: string; startedAt: Date }) => and(eq(sourcePulls.spaceId, s.spaceId), eq(sourcePulls.sourceId, s.sourceId), isNull(sourcePulls.rolledBackAt),
  or(gt(sourcePulls.startedAt, p.startedAt), and(eq(sourcePulls.startedAt, p.startedAt), gte(sourcePulls.id, p.id))));

/**
 * Does the rollback asked for on `s` (source_cursors.rollback_from), at the start of its next pull (one job per source
 * at a time, so never beside a pull): the pull named and every later one lose what they wrote (records, raw rows,
 * quarantined lines; on a `mutable` source the records they replaced or voided count again), are marked rolled back, and the
 * cursor goes back to where that pull started, so the pull that follows reads those rows again under the published
 * version. One transaction under the source's lock, the day counters kept with it. Answers why it was refused (nothing
 * removed, the request dropped): a business date it touches is signed off (a rerun, Plan 5), or where the pull started isn't
 * known. The completion times of dates (source_deliveries) stay: a date delivered on time was, whatever came after.
 * ponytail: the source's records are found by origin_id without an index of their own (rollbacks are rare, and run
 * on the worker's statement timeout); an index on (space_id, source_id, origin_id) when a source of millions needs it.
 */
async function rollBackPulls(s: Scope, on: Tx, mutable: boolean): Promise<string | null> {
  return inScope(s, on, async (tx) => {
    await sourceLock(tx, s.sourceId);
    const cursor = and(eq(sourceCursors.spaceId, s.spaceId), eq(sourceCursors.sourceId, s.sourceId));
    const [c] = await tx.select({ from: sourceCursors.rollbackFrom }).from(sourceCursors).where(cursor);
    if (!c?.from) return null;
    const [p] = await tx.select().from(sourcePulls).where(and(eq(sourcePulls.spaceId, s.spaceId), eq(sourcePulls.sourceId, s.sourceId), eq(sourcePulls.id, c.from)));
    const drop = () => tx.update(sourceCursors).set({ rollbackFrom: null, updatedAt: NOW }).where(cursor);
    const refuse = async (why: string) => {
      await drop();
      return `Rollback not done: ${why}`;
    };
    if (!p || p.rolledBackAt) { // gone with the history (30 days) or done already: nothing left to do
      await drop();
      return null;
    }
    if (p.startedFrom == null) return refuse("where that pull started isn't known (it ran before rollback was available). Nothing was removed.");
    // the pulls that wrote something (read a row); the others are only marked
    const wrote = tx.select({ id: sourcePulls.id }).from(sourcePulls).where(and(fromPull(s, p), gt(sourcePulls.rows, 0)));
    const theirs = and(eq(records.spaceId, s.spaceId), eq(records.sourceId, s.sourceId), inArray(records.originId, wrote));
    const lines = and(eq(quarantineRows.spaceId, s.spaceId), eq(quarantineRows.sourceId, s.sourceId), eq(quarantineRows.origin, "pull"), inArray(quarantineRows.originId, wrote));
    // the records that count again: on a mutable source the ones these pulls replaced; whatever the version says now,
    // the ones their rows deleted at the source voided (their tombstones, raw rows of these pulls), only when they deleted some
    const [{ n: deletions }] = (await tx.select({ n: count() }).from(sourcePulls).where(and(fromPull(s, p), gt(sourcePulls.deleted, 0)))) as [{ n: number }];
    const tombstones = tx.select({ id: rawRows.id }).from(rawRows).where(and(eq(rawRows.spaceId, s.spaceId), eq(rawRows.sourceId, s.sourceId), eq(rawRows.origin, "pull"), inArray(rawRows.originId, wrote)));
    const replacedBy = [
      ...(mutable ? [inArray(records.supersededBy, tx.select({ id: records.id }).from(records).where(theirs))] : []),
      ...(deletions > 0 ? [inArray(records.supersededBy, tombstones)] : []),
    ];
    const comeBack = replacedBy.length ? and(eq(records.spaceId, s.spaceId), eq(records.sourceId, s.sourceId), or(...replacedBy)) : undefined;
    // a signed-off day is never changed outside a rerun: the days of their records and of those that count again; a
    // pulled line has no business date of its own
    const dates = (await tx.selectDistinct({ d: records.businessDate }).from(records).where(comeBack ? or(theirs, comeBack) : theirs)).map((r) => r.d).sort();
    for (const d of dates) if (await ingestHooks.dayClosed(tx, s, d)) return refuse(`business date ${d} is signed off in a recon, so it is final. Nothing was removed.`);
    const counted = byDate([]);
    if (comeBack) {
      // records an earlier pull wrote that one of these replaced or voided count again: their replacement or tombstone goes
      const back = await tx.update(records).set({ supersededBy: null }).where(comeBack).returning({ businessDate: records.businessDate });
      byDate(back.map((r) => r.businessDate), 1, counted);
    }
    for (const r of await tx.select({ d: records.businessDate, n: count() }).from(records).where(and(theirs, isNull(records.supersededBy))).groupBy(records.businessDate)) {
      counted.set(r.d, (counted.get(r.d) ?? 0) - r.n);
    }
    const lineDate = sql<string>`coalesce(${quarantineRows.businessDate}, (${quarantineRows.createdAt} at time zone ${DEFAULT_TIMEZONE})::date)::text`;
    const quarantined = new Map((await tx.select({ d: lineDate, n: count() }).from(quarantineRows).where(lines).groupBy(sql`1`)).map((r) => [r.d, -r.n] as const));
    await tx.delete(records).where(theirs);
    await tx.delete(rawRows).where(and(eq(rawRows.spaceId, s.spaceId), eq(rawRows.sourceId, s.sourceId), eq(rawRows.origin, "pull"), inArray(rawRows.originId, wrote)));
    await tx.delete(quarantineRows).where(lines);
    await tally(tx, s, "records", counted);
    await tally(tx, s, "quarantined", quarantined);
    await tx.update(sourcePulls).set({ rolledBackAt: NOW }).where(fromPull(s, p));
    const was = p.startedFrom as StartedFrom;
    await tx.update(sourceCursors).set({
      rollbackFrom: null, watermark: was.watermark ?? null, watermarkId: was.watermarkId ?? null,
      completeThrough: was.completeThrough ? new Date(was.completeThrough) : null, lastError: null, drift: null, updatedAt: NOW,
    }).where(cursor);
    return null;
  });
}

/**
 * Snapshot of `businessDate` for a db_snapshot source (spec §8): loaded under a `loading` snapshot, made active only
 * when the whole query was read, superseding the active one in the same transaction. A failure marks it failed and
 * leaves the active one as it was. A signed-off day is not pulled again ("day_closed": Plan 5's rerun with approval).
 */
export async function snapshotSource(s: Scope, businessDate: string, on: Tx): Promise<"active" | "failed" | "paused" | "skipped" | "day_closed"> {
  const l = await inScope(s, on, (tx) => load(tx, s));
  if (!l || l.status !== "active" || l.spec.input.kind !== "db_snapshot" || !l.conn) return "skipped";
  const query = l.spec.input.query;
  const id = Bun.randomUUIDv7();
  const ofDate = and(eq(sourceSnapshots.spaceId, s.spaceId), eq(sourceSnapshots.sourceId, s.sourceId), eq(sourceSnapshots.businessDate, businessDate));
  const started = await inScope(s, on, async (tx) => {
    await sourceLock(tx, s.sourceId);
    if (await ingestHooks.dayClosed(tx, s, businessDate)) return false;
    // a loading one now is from a worker that died: the job of this source and date runs once at a time (stately key)
    await tx.update(sourceSnapshots).set({ status: "failed", error: "Stopped before it finished.", finishedAt: NOW }).where(and(ofDate, eq(sourceSnapshots.status, "loading")));
    await tx.insert(sourceSnapshots).values({ id, ...s, businessDate, status: "loading" });
    return true;
  });
  if (!started) return "day_closed";
  const counts = newCounts();
  const c = ingestHooks.connect(l.conn);
  const lookups = runnerOf(l);
  let drift: Drift | null = null;
  try {
    drift = (await checkColumns(s, on, l, c, { query, businessDate }, [])).drift;
    if (drift) throw new ConnectorError("spec", null, drift.message);
    const origin: Origin = { origin: "snapshot", originId: id, snapshotId: id, businessDate, text: (cells) => JSON.stringify(cells), seen: new Map() };
    let n = 0;
    for await (const page of c.pullSnapshot(query, businessDate, { columns: l.spec.fields.map((f) => f.name), chunk: SNAPSHOT_CHUNK })) {
      const lines = page.map((raw) => ({ line: ++n, ok: true as const, raw }));
      const looked = await lookupLines(lookups, lines, { calendar: l.calendar, arrivedDate: businessDate });
      await withPartitions(on, () => inScope(s, on, (tx) => writeLines(tx, s, l, origin, lines, counts, looked)));
    }
    const kept = await inScope(s, on, async (tx) => {
      await sourceLock(tx, s.sourceId);
      // signed off while it loaded (a sign-off takes this lock too): final, the active snapshot stays
      if (await ingestHooks.dayClosed(tx, s, businessDate)) {
        await tx.update(sourceSnapshots).set({ status: "failed", error: SIGNED_OFF_SNAPSHOT(businessDate), finishedAt: NOW }).where(eq(sourceSnapshots.id, id));
        return "closed" as const;
      }
      // a pull that gave no record never replaces a date that has data: no rows (an empty table, a wrong filter, a day
      // not loaded yet), or every row quarantined (a changed format, a wrong column); its quarantined lines stay
      if (counts.ok === 0) {
        const [active] = await tx.select({ rows: sourceSnapshots.rows }).from(sourceSnapshots).where(and(ofDate, eq(sourceSnapshots.status, "active")));
        if (active && active.rows > 0) {
          const error = n === 0 ? EMPTY_SNAPSHOT : QUARANTINED_SNAPSHOT;
          await tx.update(sourceSnapshots).set({ status: "failed", error, finishedAt: NOW }).where(eq(sourceSnapshots.id, id));
          await setCursor(tx, s, { lastError: `Snapshot ${businessDate}: ${error}` });
          return true;
        }
      }
      await tx.update(sourceSnapshots).set({ status: "superseded" }).where(and(ofDate, eq(sourceSnapshots.status, "active")));
      await tx.update(sourceSnapshots).set({ status: "active", rows: counts.added, finishedAt: NOW }).where(eq(sourceSnapshots.id, id));
      // the date's records are this snapshot's alone now (a snapshot source has no others): set, not add
      await tally(tx, s, "records", new Map([[businessDate, counts.added]]), true);
      await setCursor(tx, s, { lastSuccessAt: new Date(), lastError: null }, endOfDay(businessDate));
      if (counts.ok > 0) await delivered(tx, s, l, [businessDate]); // an empty snapshot completes nothing
      return false;
    });
    return kept === "closed" ? "day_closed" : kept ? "failed" : "active";
  } catch (e) {
    const reason = e instanceof ConnectorError ? e.message : "The snapshot stopped on an unexpected error.";
    await inScope(s, on, (tx) => tx.update(sourceSnapshots).set({ status: "failed", rows: counts.added, error: reason, finishedAt: NOW })
      .where(and(eq(sourceSnapshots.id, id), eq(sourceSnapshots.status, "loading"))));
    return connectorFailed(s, on, e, `Snapshot ${businessDate}: `, drift);
  } finally {
    await c.close();
    await lookups?.close();
  }
}

/** The complete files of a file_inbox source's folder not seen yet (by name, size and time), with their sha256. */
export async function scanSource(s: Scope, on: Tx, now = Date.now()): Promise<InboxFile[]> {
  const l = await inScope(s, on, (tx) => load(tx, s));
  if (!l || l.status !== "active" || l.spec.input.kind !== "file_inbox") return [];
  let found;
  try {
    found = await completeFiles(loadWorkerConfig(process.env).INBOX_ROOTS, l.spec.input, now);
  } catch (e) {
    if (!(e instanceof InboxError)) throw e;
    await inScope(s, on, (tx) => setCursor(tx, s, { lastError: e.message }));
    return [];
  }
  if (!found.length) return [];
  const seen = await inScope(s, on, (tx) => tx.select({ name: sourceFiles.name, size: sourceFiles.size, at: sourceFiles.modifiedAt, retryAt: sourceFiles.retryAt }).from(sourceFiles)
    .where(and(eq(sourceFiles.spaceId, s.spaceId), eq(sourceFiles.sourceId, s.sourceId), inArray(sourceFiles.name, found.map((f) => f.name)))));
  const key = (name: string, size: number, at: number) => `${name}\u0000${size}\u0000${at}`;
  // a file whose lookup failed is seen until its retry is due (lookupRetry), then read again
  const known = new Set(seen.filter((x) => !x.retryAt || x.retryAt.getTime() > now).map((x) => key(x.name, x.size, x.at.getTime())));
  const out: InboxFile[] = [];
  for (const f of found.filter((x) => !known.has(key(x.name, x.size, x.modifiedAt)))) {
    out.push({ name: f.name, size: f.size, modifiedAt: f.modifiedAt, sha256: await sha256Of(Bun.file(f.path).stream()) });
  }
  return out;
}

/** When a file whose lookup failed is read again: 15 minutes after its first try, then every hour. */
export const lookupRetry = (attempts: number) => (attempts <= 1 ? { ms: 15 * 60_000, text: "15 minutes" } : { ms: 60 * 60_000, text: "an hour" });

/** A fault of the whole file: it is recorded failed with `message`; `schema` = its layout changed, which also pauses the source (with `drift` per column when known). */
class FileFailure extends Error {
  constructor(message: string, readonly schema: boolean, readonly drift: DriftColumn[] | null = null) { super(message); }
}

/** The bytes of a stream, hashed as they pass. */
async function* hashed(src: AsyncIterable<Uint8Array>, h: Bun.CryptoHasher): AsyncGenerator<Uint8Array> {
  for await (const b of src) { h.update(b); yield b; }
}

/**
 * Ingests one file the scan found (spec §7 step 3a): the same content as an ingested file → `rejected` "Same file
 * already ingested"; a known name with new content → its next version. All its rows, its quarantine and its
 * source_files row commit together. A quote never closed, a line over 1 MB or a header of another width or names → `failed`,
 * nothing of it written (the header case pauses the source too). The same arrival again → "skipped".
 */
export async function ingestFile(s: Scope, f: InboxFile, on: Tx): Promise<"ingested" | "rejected" | "failed" | "skipped"> {
  const l = await inScope(s, on, (tx) => load(tx, s));
  if (!l || l.status !== "active" || l.spec.input.kind !== "file_inbox") return "skipped";
  const input = l.spec.input;
  let file: string;
  try {
    file = await inboxFile(loadWorkerConfig(process.env).INBOX_ROOTS, input.path, f.name);
  } catch (e) {
    if (!(e instanceof InboxError)) throw e;
    await inScope(s, on, (tx) => setCursor(tx, s, { lastError: e.message }));
    return "skipped";
  }
  const row = { id: Bun.randomUUIDv7(), ...s, name: f.name, sha256: f.sha256, size: f.size, modifiedAt: new Date(f.modifiedAt), businessDate: fileDateOf(f.name) };
  const mine = and(eq(sourceFiles.spaceId, s.spaceId), eq(sourceFiles.sourceId, s.sourceId));
  const arrival = and(mine, eq(sourceFiles.name, f.name), eq(sourceFiles.size, f.size), eq(sourceFiles.modifiedAt, row.modifiedAt));
  const lookups = runnerOf(l);
  const ctx: MapContext = { calendar: l.calendar, fileName: f.name };
  const excelMaxMb = loadWorkerConfig(process.env).EXCEL_MAX_MB;
  try {
    // the file's lookups first, outside the write transaction and the source's lock: every key of the file is asked
    // (the answers kept for the run), so the write below asks nothing and holds no transaction open on another
    // database. A lookup that fails here writes nothing of the file.
    if (lookups) {
      let batch: Line[] = [];
      for await (const line of readRows(Bun.file(file).stream(), input.format, l.spec.fields.map((x) => x.name), { excelMaxMb })) {
        if (!line.ok && line.fatal) break; // the write's read says so, and records the file failed
        batch.push(line);
        if (batch.length >= FILE_BATCH) { await lookupLines(lookups, batch, ctx); batch = []; }
      }
      if (batch.length) await lookupLines(lookups, batch, ctx);
    }
    return await withPartitions(on, () => inScope(s, on, async (tx) => {
      await sourceLock(tx, s.sourceId);
      const [arrived] = await tx.select({ id: sourceFiles.id, retryAt: sourceFiles.retryAt }).from(sourceFiles).where(arrival);
      if (arrived && (!arrived.retryAt || arrived.retryAt.getTime() > Date.now())) return "skipped" as const;
      // a failed try whose retry is due: read again now (its row goes; this try writes the file's own)
      if (arrived) await tx.delete(sourceFiles).where(and(mine, eq(sourceFiles.id, arrived.id)));
      const [same] = await tx.select({ id: sourceFiles.id }).from(sourceFiles).where(and(mine, eq(sourceFiles.sha256, f.sha256), eq(sourceFiles.status, "ingested")));
      if (same) {
        await tx.insert(sourceFiles).values({ ...row, status: "rejected", reason: "Same file already ingested", versionOf: same.id });
        return "rejected" as const;
      }
      const [prev] = await tx.select({ id: sourceFiles.id, version: sourceFiles.version }).from(sourceFiles)
        .where(and(mine, eq(sourceFiles.name, f.name), eq(sourceFiles.status, "ingested"))).orderBy(desc(sourceFiles.version)).limit(1);
      const origin: Origin = { origin: "file", originId: row.id, snapshotId: null, fileName: f.name, text: (cells) => cells.join(input.format.kind === "delimited" ? input.format.delimiter : "|"), seen: new Map() };
      const counts = newCounts();
      const h = new Bun.CryptoHasher("sha256");
      let batch: Line[] = [];
      // the lookups' answers as asked above (`cached`): nothing is asked inside this transaction
      const write = async (lines: Line[]) => writeLines(tx, s, l, origin, lines, counts, await lookupLines(lookups, lines, ctx, true));
      for await (const line of readRows(hashed(Bun.file(file).stream(), h), input.format, l.spec.fields.map((x) => x.name), { excelMaxMb })) {
        if (!line.ok && line.fatal) throw new FileFailure(Object.values(line.reasons)[0] ?? "The file can't be read.", line.fatal === "schema", line.drift);
        batch.push(line);
        if (batch.length >= FILE_BATCH) { await write(batch); batch = []; }
      }
      if (batch.length) await write(batch);
      // a file still being written when the scan hashed it: not recorded, so its next arrival is read again
      if (h.digest("hex") !== f.sha256) throw new Error("ingest: the file changed after the scan hashed it");
      await tx.insert(sourceFiles).values({
        ...row, status: "ingested", version: (prev?.version ?? 0) + 1, versionOf: prev?.id ?? null,
        rowsTotal: counts.total, rowsOk: counts.ok, rowsNew: counts.added, rowsQuarantined: counts.quarantined, rowsDeleted: counts.deleted, lookupSkipped: counts.lookupSkipped,
      });
      await setCursor(tx, s, { lastSuccessAt: new Date(), lastError: null }, row.businessDate ? endOfDay(row.businessDate) : null);
      if (row.businessDate && counts.ok > 0) await delivered(tx, s, l, [row.businessDate]); // a file with no row OK completes nothing
      return "ingested" as const;
    }));
  } catch (e) {
    // a lookup that failed (spec 2026-12-01 §4 step 6): nothing of the file is written; the try is recorded failed with
    // when it is read again (lookupRetry), so a lookup that keeps failing isn't asked again for the whole file every scan
    if (e instanceof ConnectorError) {
      await inScope(s, on, async (tx) => {
        await sourceLock(tx, s.sourceId);
        const [was] = await tx.select({ attempts: sourceFiles.attempts }).from(sourceFiles).where(arrival);
        const attempts = (was?.attempts ?? 0) + 1;
        const retry = lookupRetry(attempts);
        const reason = `${e.message} Read again in ${retry.text}.`;
        const set = { status: "failed", reason, attempts, retryAt: new Date(Date.now() + retry.ms) };
        await tx.insert(sourceFiles).values({ ...row, ...set }).onConflictDoUpdate({
          target: [sourceFiles.spaceId, sourceFiles.sourceId, sourceFiles.name, sourceFiles.size, sourceFiles.modifiedAt], set,
        });
        await setCursor(tx, s, { lastError: `${f.name}: ${e.message}` });
      });
      return "failed";
    }
    if (!(e instanceof FileFailure)) throw e;
    await inScope(s, on, async (tx) => {
      await sourceLock(tx, s.sourceId);
      await tx.insert(sourceFiles).values({ ...row, status: "failed", reason: e.message }).onConflictDoNothing();
      if (e.schema) await pause(tx, s, `${f.name}: ${e.message}`, e.drift);
    });
    return "failed";
  } finally {
    await lookups?.close();
  }
}

/**
 * A scheduled run of a source (queue ingest.pull): a watermark source pulls; a file inbox source scans its folder and
 * queues each new file (ingest.file, one job per source and sha256); a snapshot source queues the snapshot of the
 * business day before today in its calendar (ingest.snapshot, one job per source and date).
 */
export async function runSource(s: Scope, on: Tx, now = new Date()): Promise<void> {
  const l = await inScope(s, on, (tx) => load(tx, s));
  if (!l || l.status !== "active") return;
  if (l.spec.input.kind === "db_watermark") await pullSource(s, on);
  else if (l.spec.input.kind === "file_inbox") {
    for (const f of await scanSource(s, on, now.getTime())) await enqueue(QUEUES.ingestFile, { ...s, file: f }, { key: `${s.sourceId}:${f.sha256}` });
  } else {
    const businessDate = previousBusinessDay(l.calendar, todayIn(now));
    await enqueue(QUEUES.ingestSnapshot, { ...s, businessDate }, { key: `${s.sourceId}:${businessDate}` });
  }
}

/**
 * Schedules source `s`'s runs (queue ingest.pull, keyed by the source): a snapshot source on its cron; a pulled or
 * folder source has none of its own, the schedule's minute reads its When to read (schedule.ts dispatchSources, owner
 * 9 Dec), so a cron left from before goes.
 */
export async function scheduleSource(s: Scope, spec: SourceSpec): Promise<void> {
  if (spec.input.kind === "db_snapshot") await scheduleEvery(QUEUES.ingestPull, s.sourceId, spec.input.schedule, s);
  else await unschedule(QUEUES.ingestPull, s.sourceId);
}

/** A deleted source's pull schedule goes with it (Delete source, owner 7 Dec); none = nothing to do. */
export async function unscheduleSource(sourceId: string): Promise<void> {
  await unschedule(QUEUES.ingestPull, sourceId);
}

/** maintenance.partitions: this month and the next two of raw_rows and records, so ingest never has to make one. */
export async function ensureIngestPartitions(on: Tx, now = new Date()): Promise<void> {
  await on.transaction(async (tx) => {
    await ensureMonthPartitions(tx, rawRows, now, 3);
    await ensureMonthPartitions(tx, records, now, 3);
  });
}

/** The job handlers of ingest, on the worker's pool `on` (src/worker.ts passes workerDb). */
export const ingestHandlers = (on: Tx): Partial<Record<QueueName, JobHandler>> => ({
  [QUEUES.ingestSchedule]: async () => { await dispatchSources(on); },
  [QUEUES.ingestPull]: async ({ data }) => { await runSource(data as Scope, on); },
  [QUEUES.ingestFile]: async ({ data }) => {
    const d = data as Scope & { file: InboxFile };
    await ingestFile({ spaceId: d.spaceId, sourceId: d.sourceId }, d.file, on);
  },
  [QUEUES.ingestSnapshot]: async ({ data }) => {
    const d = data as Scope & { businessDate: string };
    await snapshotSource({ spaceId: d.spaceId, sourceId: d.sourceId }, d.businessDate, on);
  },
  [QUEUES.maintenancePartitions]: async () => { await ensureIngestPartitions(on); },
});

// ------------------------------------------------------------------------------------------------ read model
// What the sources screens show of each source (the sources module's list and detail call it): its health through
// sourceHealth, the records and quarantined lines of the business date that health judges, the next scheduled run and
// a paused source's drift. A fixed number of queries for a whole page of sources, never one per source.

/** A source as the sources list reads it: `spec` = its published version's (null = none yet). */
export type ReadSource = { id: string; spaceId: string; kind: SourceKind; status: SourceStatus; spec: SourceSpec | null };
export type SourceState = Pick<SourceDto, "health" | "rowsToday" | "quarantinedToday" | "nextRunAt" | "drift">;
const NO_STATE: SourceState = { health: null, rowsToday: null, quarantinedToday: null, nextRunAt: null, drift: null };

/** Health inputs a source's recons set (recon's reconHealthInputs), by source id. */
export type HealthInputs = Map<string, { graceMinutes: number | null; deadline: string | null }>;

/**
 * The state of each of `list` as space `viewer` sees it, by source id. A source without a published version has none.
 * `quarantinedToday` is null for a source shared to `viewer` (its quarantine stays with the owner, 0014 RLS). Health is
 * judged on the stricter of the source's own inputs (its spec's `health`) and those of the recons reading it (`recon`).
 */
export async function sourceStates(tx: InTx, list: ReadSource[], viewer: string, now = new Date(), recon: HealthInputs = new Map()): Promise<Map<string, SourceState>> {
  const out = new Map(list.map((x) => [x.id, NO_STATE]));
  const pub = list.filter((x): x is ReadSource & { spec: SourceSpec } => x.spec !== null);
  if (!pub.length) return out;
  const ids = pub.map((x) => x.id);
  const cals = await tx.select({ code: calendars.code, weekend: calendars.weekend, holidays: calendars.holidays }).from(calendars)
    .where(inArray(calendars.code, [...new Set(pub.map((x) => x.spec.calendar))]));
  const calOf = new Map(cals.map((c) => [c.code, makeCalendar(c)]));
  const cursors = new Map((await tx.select().from(sourceCursors).where(inArray(sourceCursors.sourceId, ids))).map((c) => [c.sourceId, c]));
  const snaps = await tx.select({ id: sourceSnapshots.sourceId, date: max(sourceSnapshots.businessDate) }).from(sourceSnapshots)
    .where(and(inArray(sourceSnapshots.sourceId, ids), eq(sourceSnapshots.status, "active"))).groupBy(sourceSnapshots.sourceId);
  const files = await tx.select({ id: sourceFiles.sourceId, date: max(sourceFiles.businessDate) }).from(sourceFiles)
    .where(and(inArray(sourceFiles.sourceId, ids), eq(sourceFiles.status, "ingested"))).groupBy(sourceFiles.sourceId);
  const latest = new Map([...snaps, ...files].map((r) => [r.id, r.date]));
  const today = todayIn(now);
  const judged = pub.flatMap((x) => {
    const calendar = calOf.get(x.spec.calendar);
    if (!calendar) return [];
    const c = cursors.get(x.id);
    const own = x.spec.health ?? {}, r = recon.get(x.id);
    const graceMinutes = stricter(own.graceMinutes ?? null, r?.graceMinutes ?? null), deadline = stricter(own.deadline ?? null, r?.deadline ?? null);
    const h = sourceHealth({
      kind: x.kind, status: x.status, lastError: c?.lastError ?? null, completeThrough: c?.completeThrough ?? null, calendar,
      latestActiveDate: latest.get(x.id) ?? null, graceSeconds: graceMinutes === null ? null : graceMinutes * 60,
      deadline: deadline === null ? null : healthDeadline(calendar, today, deadline),
    }, now);
    return [{ x, c, health: { ...h, lastError: c?.lastError ?? null, lastReadAt: c?.lastSuccessAt?.toISOString() ?? null, graceMinutes, deadline } }];
  });
  if (!judged.length) return out;
  // the day counters (schema.ts sourceDayCounts); a shared source's quarantined counter is not readable here (0019 RLS)
  const c = sourceDayCounts;
  const counted = await tx.select({ id: c.sourceId, kind: c.kind, n: c.n }).from(c)
    .where(or(...judged.map((j) => and(eq(c.spaceId, j.x.spaceId), eq(c.sourceId, j.x.id), eq(c.businessDate, j.health.businessDate)))));
  const rows = new Map(counted.filter((r) => r.kind === "records").map((r) => [r.id, r.n]));
  const quarantined = new Map(counted.filter((r) => r.kind === "quarantined").map((r) => [r.id, r.n]));
  for (const { x, c, health } of judged) {
    const i = x.spec.input;
    out.set(x.id, {
      health,
      rowsToday: rows.get(x.id) ?? 0,
      quarantinedToday: x.spaceId === viewer ? (quarantined.get(x.id) ?? 0) : null,
      nextRunAt: x.status !== "active" ? null : (i.kind === "db_snapshot" ? nextRunOf(i.schedule, now) : new Date(nextReadAt(i.when, now.getTime()))).toISOString(),
      drift: x.status === "paused" && c?.drift ? { checkedAt: c.updatedAt.toISOString(), columns: c.drift as DriftColumn[] } : null,
    });
  }
  return out;
}

/** A source whose deliveries are counted: its published spec and when it was made. */
export type DeliverySource = { id: string; spaceId: string; kind: SourceKind; spec: SourceSpec; createdAt: Date };

const uuids = (ids: string[]) => `{${ids.join(",")}}`;
/**
 * `t`'s rows of the sources `list` by (space_id, source_id), the order its indexes lead with. A source id is unique
 * across spaces (sources.id is the primary key), so the two lists select exactly those sources' rows.
 */
const ofSources = (t: { spaceId: AnyColumn; sourceId: AnyColumn }, list: { spaceId: string; id: string }[]) =>
  and(inArray(t.spaceId, [...new Set(list.map((x) => x.spaceId))]), inArray(t.sourceId, list.map((x) => x.id)));

/**
 * The due inputs each of `list` takes from the recons that read it, by source id: over every space's published recons
 * (recon_source_due, drizzle/0068), so they never depend on who asks.
 */
async function reconDueRules(tx: InTx, list: { spaceId: string; id: string }[]): Promise<Map<string, DueRule>> {
  if (!list.length) return new Map();
  const rows = await tx.select({ id: sql<string>`source_id`, grace: sql<number | null>`grace_minutes`, deadline: sql<string | null>`deadline`, close: sql<number | null>`close_minutes` })
    .from(sql`recon_source_due(${uuids(list.map((x) => x.spaceId))}::uuid[], ${uuids(list.map((x) => x.id))}::uuid[])`);
  return new Map(rows.map((r) => [r.id, { graceMinutes: r.grace, deadline: r.deadline, closeMinutes: r.close }]));
}

/** Rows of `rows` grouped by source id, once. */
function bySource<T extends { id: string }>(rows: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const l = out.get(r.id);
    if (l) l.push(r);
    else out.set(r.id, [r]);
  }
  return out;
}

/**
 * On time, late, missing and unknown business dates `from`..`to` of each of `list` at `now`, by source id (rules.ts
 * deliveryTally); null for a source whose calendar is missing (its business dates can't be told). A completion is
 * judged by the due time kept with it; a date without one by the source's rule today (dueRule with the recons reading
 * it in every space). A fixed number of queries for the whole list, each by (space_id, source_id).
 */
export async function deliveryCounts(tx: InTx, list: DeliverySource[], from: string, to: string, now: Date): Promise<Map<string, DeliveryTally | null>> {
  if (!list.length) return new Map();
  const dates: string[] = [];
  for (let d = from; d <= to; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) dates.push(d);
  const cals = await tx.select({ code: calendars.code, weekend: calendars.weekend, holidays: calendars.holidays }).from(calendars)
    .where(inArray(calendars.code, [...new Set(list.map((x) => x.spec.calendar))]));
  const calOf = new Map(cals.map((c) => [c.code, makeCalendar(c)]));
  const d = sourceDeliveries, sn = sourceSnapshots, f = sourceFiles;
  const done = bySource(await tx.select({ id: d.sourceId, date: d.businessDate, at: d.completedAt, dueAt: d.dueAt }).from(d)
    .where(and(ofSources(d, list), gte(d.businessDate, from), lte(d.businessDate, to))));
  // a date is delivered by an active snapshot or an ingested file with rows; an empty one completes nothing
  const snaps = await tx.selectDistinct({ id: sn.sourceId, date: sn.businessDate }).from(sn)
    .where(and(ofSources(sn, list), eq(sn.status, "active"), gt(sn.rows, 0), gte(sn.businessDate, from), lte(sn.businessDate, to)));
  const files = await tx.selectDistinct({ id: f.sourceId, date: f.businessDate }).from(f)
    .where(and(ofSources(f, list), eq(f.status, "ingested"), gt(f.rowsOk, 0), gte(f.businessDate, from), lte(f.businessDate, to)));
  const delivered = bySource([...snaps, ...files]);
  const cursors = new Map((await tx.select({ id: sourceCursors.sourceId, ct: sourceCursors.completeThrough, columns: sourceCursors.columns }).from(sourceCursors)
    .where(ofSources(sourceCursors, list))).map((c) => [c.id, c]));
  const recon = await reconDueRules(tx, list);
  const out = new Map<string, DeliveryTally | null>();
  for (const x of list) {
    const calendar = calOf.get(x.spec.calendar);
    if (!calendar) { out.set(x.id, null); continue; }
    const c = cursors.get(x.id);
    // a watermark of no date or time (a sequence number) gives no completeness: told by its column's type, as first
    // pulled (else the spec's field), so a time watermark that pulls nothing still turns missing once due
    let untimed = false;
    if (x.spec.input.kind === "db_watermark" && !c?.ct) {
      const wm = x.spec.input.watermark.column;
      const type = (c?.columns as Baseline | null)?.find((b) => b.name === wm)?.type ?? x.spec.fields.find((b) => b.name === wm)?.type;
      untimed = type !== undefined && !isTimeType(type);
    }
    out.set(x.id, deliveryTally({
      kind: x.kind, calendar, createdAt: x.createdAt, rule: dueRule(x.spec.health, recon.get(x.id)),
      completed: new Map((done.get(x.id) ?? []).map((r) => [r.date, { at: r.at, dueAt: r.dueAt }])),
      delivered: new Set((delivered.get(x.id) ?? []).flatMap((r) => (r.date ? [r.date] : []))),
      completeThrough: c?.ct ?? null, untimed,
    }, dates, now));
  }
  return out;
}

/**
 * Rebuilds the day counters of space `spaceId` from its rows, as count(*) would give them: for rows written without
 * the pipeline (the demo seed, tests). Ingest keeps them itself (tally).
 */
export async function recountDays(tx: InTx, spaceId: string): Promise<void> {
  const c = sourceDayCounts;
  await tx.delete(c).where(eq(c.spaceId, spaceId));
  await tx.insert(c).select(tx.select({
    spaceId: records.spaceId, sourceId: records.sourceId, businessDate: records.businessDate, kind: sql<string>`'records'`.as("kind"), n: count().as("n"),
  }).from(records).where(and(eq(records.spaceId, spaceId), currentRecord(tx))).groupBy(records.spaceId, records.sourceId, records.businessDate));
  const lineDate = sql<string>`coalesce(${quarantineRows.businessDate}, (${quarantineRows.createdAt} at time zone ${DEFAULT_TIMEZONE})::date)`;
  await tx.insert(c).select(tx.select({
    spaceId: quarantineRows.spaceId, sourceId: quarantineRows.sourceId, businessDate: lineDate.as("business_date"), kind: sql<string>`'quarantined'`.as("kind"), n: count().as("n"),
  }).from(quarantineRows).where(eq(quarantineRows.spaceId, spaceId)).groupBy(sql`1`, sql`2`, sql`3`)); // by position: the zone is a bound parameter, twice it would be two expressions
}

// ------------------------------------------------------------------------------------------------ routes
// GET …/sources/:sourceId/files, /snapshots (the space's own sources and those shared to it, newest first),
// /quarantine (own sources only: rejected lines are the owner's to fix), POST …/run (source_admin, own source).

const inSpace = <T>(ctx: Ctx, fn: (tx: InTx, spaceId: string) => Promise<T>) =>
  withSpace({ spaceIds: [ctx.space!.id], userId: ctx.user.id }, (tx) => fn(tx, ctx.space!.id));

/** Source `id` as `spaceId` may read it (its own, or shared to it unless `ownOnly`); 404 otherwise. */
async function readable(tx: InTx, spaceId: string, id: string, ownOnly: boolean) {
  const shared = exists(tx.select(one).from(sourceShares).where(and(eq(sourceShares.spaceId, sources.spaceId), eq(sourceShares.sourceId, sources.id), eq(sourceShares.toSpaceId, spaceId))));
  const [s] = await tx.select({ id: sources.id, spaceId: sources.spaceId, name: sources.name, kind: sources.kind, status: sources.status }).from(sources)
    .where(and(eq(sources.id, id), ownOnly ? eq(sources.spaceId, spaceId) : or(eq(sources.spaceId, spaceId), shared)));
  if (!s) throw notFound("source");
  return s;
}
const day = (d: string | null) => d;
const iso = (d: Date | null) => d?.toISOString() ?? null;

export function filePage(ctx: Ctx, id: string, q: IngestListQuery): Promise<Page<SourceFileDto>> {
  return inSpace(ctx, async (tx, spaceId) => {
    const s = await readable(tx, spaceId, id, false);
    const where = and(eq(sourceFiles.spaceId, s.spaceId), eq(sourceFiles.sourceId, s.id));
    return pageQuery({
      rows: tx.select().from(sourceFiles).where(where).$dynamic(), count: tx.select(one).from(sourceFiles).where(where).$dynamic(),
      orderBy: [desc(sourceFiles.receivedAt), desc(sourceFiles.id)], query: q, on: tx,
      map: (f) => ({
        id: f.id, name: f.name, sha256: f.sha256, size: f.size, status: f.status as SourceFileDto["status"], reason: f.reason, version: f.version, versionOf: f.versionOf,
        businessDate: day(f.businessDate), rowsTotal: f.rowsTotal, rowsOk: f.rowsOk, rowsNew: f.rowsNew, rowsQuarantined: f.rowsQuarantined, rowsDeleted: f.rowsDeleted, lookupSkipped: f.lookupSkipped, receivedAt: f.receivedAt.toISOString(),
      }),
    });
  });
}

export function snapshotPage(ctx: Ctx, id: string, q: IngestListQuery): Promise<Page<SourceSnapshotDto>> {
  return inSpace(ctx, async (tx, spaceId) => {
    const s = await readable(tx, spaceId, id, false);
    const where = and(eq(sourceSnapshots.spaceId, s.spaceId), eq(sourceSnapshots.sourceId, s.id));
    const page = await pageQuery({
      rows: tx.select().from(sourceSnapshots).where(where).$dynamic(), count: tx.select(one).from(sourceSnapshots).where(where).$dynamic(),
      orderBy: [desc(sourceSnapshots.businessDate), desc(sourceSnapshots.startedAt), desc(sourceSnapshots.id)], query: q, on: tx,
      map: (x) => ({
        id: x.id, businessDate: x.businessDate, status: x.status as SourceSnapshotDto["status"], rows: x.rows, error: x.error,
        startedAt: x.startedAt.toISOString(), finishedAt: iso(x.finishedAt),
      }),
    });
    // ponytail: one dayClosed call per distinct date of the page (≤ 100), a no-op until Plan 5; a set-based hook if it reads a table then
    const closed = new Map<string, boolean>();
    for (const d of new Set(page.items.map((x) => x.businessDate))) closed.set(d, await ingestHooks.dayClosed(tx, { spaceId: s.spaceId, sourceId: s.id }, d));
    return { ...page, items: page.items.map((x) => ({ ...x, closed: closed.get(x.businessDate) ?? false })) };
  });
}

export function quarantinePage(ctx: Ctx, id: string, q: IngestListQuery): Promise<Page<QuarantineRowDto>> {
  return inSpace(ctx, async (tx, spaceId) => {
    const s = await readable(tx, spaceId, id, true);
    const where = and(eq(quarantineRows.spaceId, s.spaceId), eq(quarantineRows.sourceId, s.id));
    // a file's line names its file (origin_id = the source_files row, same space)
    const file = and(eq(quarantineRows.origin, "file"), eq(sourceFiles.spaceId, quarantineRows.spaceId), eq(sourceFiles.id, quarantineRows.originId));
    return pageQuery({
      rows: tx.select({ r: quarantineRows, name: sourceFiles.name, version: sourceFiles.version }).from(quarantineRows).leftJoin(sourceFiles, file).where(where).$dynamic(),
      count: tx.select(one).from(quarantineRows).where(where).$dynamic(),
      orderBy: [desc(quarantineRows.createdAt), desc(quarantineRows.id)], query: q, on: tx,
      map: ({ r, name, version }) => ({
        id: r.id, origin: r.origin as QuarantineRowDto["origin"], originId: r.originId, file: name === null ? null : { name, version }, line: r.lineNo, raw: r.raw,
        reasons: r.reasons as Record<string, string>, businessDate: day(r.businessDate), createdAt: r.createdAt.toISOString(),
      }),
    });
  });
}

/**
 * Source `s`'s records and quarantined lines per business date, for the `days` dates up to `to` (the source detail's
 * volume chart; the day counters, sourceDayCounts): every date listed, 0 where nothing came.
 */
export async function sourceDays(tx: InTx, s: Scope, to: string, days = 14): Promise<{ date: string; records: number; quarantined: number }[]> {
  const dates = Array.from({ length: days }, (_, i) => new Date(Date.parse(`${to}T00:00:00Z`) - (days - 1 - i) * 86_400_000).toISOString().slice(0, 10));
  const c = sourceDayCounts;
  const rows = await tx.select({ date: c.businessDate, kind: c.kind, n: c.n }).from(c)
    .where(and(eq(c.spaceId, s.spaceId), eq(c.sourceId, s.sourceId), inArray(c.businessDate, dates)));
  const n = (date: string, kind: string) => rows.find((r) => r.date === date && r.kind === kind)?.n ?? 0;
  return dates.map((date) => ({ date, records: n(date, "records"), quarantined: n(date, "quarantined") }));
}

/**
 * For the sources list (one query each for a page): records per business date of each of `list` over the `days` dates up
 * to its own `to`, oldest first; and its last watermark pull (the caller's space's own, RLS).
 */
export async function listTrends(tx: InTx, list: (Scope & { to: string })[], days = 7): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  if (!list.length) return out;
  const dateOf = (to: string, i: number) => new Date(Date.parse(`${to}T00:00:00Z`) - (days - 1 - i) * 86_400_000).toISOString().slice(0, 10);
  const first = list.map((x) => dateOf(x.to, 0)).sort()[0]!, last = list.map((x) => x.to).sort().at(-1)!;
  const c = sourceDayCounts;
  const rows = await tx.select({ id: c.sourceId, date: c.businessDate, n: c.n }).from(c)
    .where(and(inArray(c.sourceId, list.map((x) => x.sourceId)), eq(c.kind, "records"), sql`${c.businessDate} between ${first}::date and ${last}::date`));
  for (const x of list) out.set(x.sourceId, Array.from({ length: days }, (_, i) => rows.find((r) => r.id === x.sourceId && r.date === dateOf(x.to, i))?.n ?? 0));
  return out;
}
/**
 * Each source's last arrival (owner, 9 Dec: the sources list says it, as Monitoring does a feed's): its newest
 * business date that became complete and when (source_deliveries), by source id; a source without one is absent.
 */
export async function lastArrivals(tx: InTx, ids: string[]): Promise<Map<string, { date: string; at: Date }>> {
  if (!ids.length) return new Map();
  const d = sourceDeliveries;
  const rows = await tx.selectDistinctOn([d.sourceId], { id: d.sourceId, date: d.businessDate, at: d.completedAt }).from(d)
    .where(inArray(d.sourceId, ids)).orderBy(d.sourceId, desc(d.businessDate));
  return new Map(rows.map((r) => [r.id, { date: r.date, at: r.at }]));
}

export async function lastPulls(tx: InTx, ids: string[]): Promise<Map<string, typeof sourcePulls.$inferSelect>> {
  if (!ids.length) return new Map();
  const rows = await tx.selectDistinctOn([sourcePulls.sourceId]).from(sourcePulls).where(inArray(sourcePulls.sourceId, ids))
    .orderBy(sourcePulls.sourceId, desc(sourcePulls.startedAt));
  return new Map(rows.map((r) => [r.sourceId, r]));
}

/**
 * GET …/pulls (the Pull history card): a watermark source's pulls of the last PULL_DAYS days, newest first, each with
 * when a rollback removed what it wrote and what it offers now (rules.ts pullRollback); its own space only.
 */
export function pullPage(ctx: Ctx, id: string, q: IngestListQuery): Promise<Page<SourcePullDto>> {
  return inSpace(ctx, async (tx, spaceId) => {
    const s = await readable(tx, spaceId, id, true);
    const where = and(eq(sourcePulls.spaceId, s.spaceId), eq(sourcePulls.sourceId, s.id));
    const [w] = await tx.select({ id: sourcePulls.id, startedAt: sourcePulls.startedAt }).from(sourceCursors)
      .innerJoin(sourcePulls, and(eq(sourcePulls.spaceId, sourceCursors.spaceId), eq(sourcePulls.id, sourceCursors.rollbackFrom)))
      .where(and(eq(sourceCursors.spaceId, s.spaceId), eq(sourceCursors.sourceId, s.id)));
    return pageQuery({
      rows: tx.select().from(sourcePulls).where(where).$dynamic(), count: tx.select(one).from(sourcePulls).where(where).$dynamic(),
      orderBy: [desc(sourcePulls.startedAt), desc(sourcePulls.id)], query: q, on: tx,
      map: (p) => ({
        id: p.id, startedAt: p.startedAt.toISOString(), finishedAt: p.finishedAt.toISOString(), status: p.status as SourcePullDto["status"],
        rows: p.rows, added: p.added, quarantined: p.quarantined, leftOut: p.leftOut, deleted: p.deleted, watermark: p.watermark, error: p.error,
        rolledBackAt: iso(p.rolledBackAt), rollback: pullRollback(p, w ?? null), refused: p.refused, lookupSkipped: p.lookupSkipped,
      }),
    });
  });
}

/**
 * POST …/pulls/:pullId/rollback (owner, 25 Nov: a changed mapping stored rows pulled again a second time): asks for
 * that pull and every later one to be rolled back, and queues a pull, which does it first (rollBackPulls) and then reads
 * those rows again under the published version. 400 for a pull that stored nothing new; 409 `invalid_state` while paused, for
 * a pull rolled back already, one whose start isn't known, or while another rollback waits. A closed day is checked when
 * the rollback runs: refused then, the pull it ran in says why in Pull history.
 */
export function rollbackPull(ctx: Ctx, id: string, pullId: string): Promise<RollbackPullDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const s = await readable(tx, spaceId, id, true);
    const scope = { spaceId, sourceId: s.id };
    const [p] = await tx.select().from(sourcePulls).where(and(eq(sourcePulls.spaceId, spaceId), eq(sourcePulls.sourceId, s.id), eq(sourcePulls.id, pullId)));
    if (!p) throw notFound("pull");
    const l = await load(tx, scope);
    if (!l) throw new ApiError("bad_request", "This source has no published version yet. Approve one first.");
    if (s.status === "paused") {
      throw new ApiError("invalid_state", `This source is paused${l.cursor?.lastError ? `: ${l.cursor.lastError}` : ""}. Approve a new version to start it again, then roll back.`);
    }
    if (p.rolledBackAt) throw new ApiError("invalid_state", "This pull was rolled back already.");
    if (!storedRows(p)) throw new ApiError("bad_request", "This pull stored nothing new, so there's nothing to roll back. Pick a pull that stored rows.");
    if (p.startedFrom == null) {
      throw new ApiError("invalid_state", "Where this pull started isn't known: it ran before rollback was available. Roll back an earlier pull that offers it.");
    }
    if (l.cursor?.rollbackFrom) throw new ApiError("invalid_state", "A rollback of this source is already waiting. It runs before the next pull.");
    const [{ n }] = (await tx.select({ n: count() }).from(sourcePulls)
      .where(and(fromPull(scope, p), or(gt(sourcePulls.added, 0), gt(sourcePulls.quarantined, 0), gt(sourcePulls.deleted, 0))))) as [{ n: number }];
    await setCursor(tx, scope, { rollbackFrom: p.id });
    // in this transaction: a pull that starts before it commits would not see the request
    await enqueue(QUEUES.ingestPull, scope, { key: s.id, tx });
    await recordActivity(tx, ctx, { action: "source.rollback", target: { type: "source", id: s.id, label: s.name }, after: { pullId: p.id, startedAt: p.startedAt.toISOString(), pulls: n } });
    return { pulls: n };
  });
}

/**
 * GET …/records (owner, 21 Nov: the Records tab): the source's current records (a mutable row's latest, an active
 * snapshot's), newest business date first, then newest written; `q` = the start of a reference or account (prefix,
 * the records_source_* indexes), `businessDate` = that date only. Also through a share, as the records' read policy allows.
 */
export function recordPage(ctx: Ctx, id: string, q: RecordListQuery): Promise<Page<SourceRecordDto>> {
  return inSpace(ctx, async (tx, spaceId) => {
    const s = await readable(tx, spaceId, id, false);
    const text = q.q?.trim();
    const like = text ? `${likeEscape(text)}%` : null;
    const where = and(eq(records.spaceId, s.spaceId), eq(records.sourceId, s.id), currentRecord(tx),
      q.businessDate ? eq(records.businessDate, q.businessDate) : undefined,
      like ? or(sql`${records.extRef} like ${like}`, sql`${records.accountRef} like ${like}`) : undefined);
    // a file's record names its file (origin_id = the source_files row of the same space)
    const file = and(eq(sourceFiles.spaceId, records.spaceId), eq(sourceFiles.id, records.originId));
    return pageQuery({
      rows: tx.select({ r: records, name: sourceFiles.name }).from(records).leftJoin(sourceFiles, file).where(where).$dynamic(),
      count: tx.select(one).from(records).where(where).$dynamic(),
      orderBy: [desc(records.businessDate), desc(records.seq)], query: q, on: tx,
      map: ({ r, name }) => ({
        id: r.id, businessDate: r.businessDate, amountMinor: r.amountMinor?.toString() ?? null, currency: r.currency, direction: r.direction,
        eventTime: iso(r.eventTime), extRef: r.extRef, accountRef: r.accountRef, naturalKey: r.naturalKey,
        attrs: r.attrs as SourceRecordDto["attrs"], origin: { kind: r.snapshotId ? "snapshot" : name !== null ? "file" : "pull", file: name },
        createdAt: r.createdAt.toISOString(),
      }),
    });
  });
}

/**
 * POST …/run: queues a run of the space's own source now (a pull, or an inbox scan), or for a snapshot source the
 * snapshot of `businessDate` again. 409 `day_closed` for a closed day (a rerun with approval, Plan 5), 409
 * `invalid_state` while paused. A run already waiting takes this one in (queued false, no entry).
 */
export function runSourceNow(ctx: Ctx, id: string, b: RunSourceBody): Promise<RunSourceDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const s = await readable(tx, spaceId, id, true);
    const scope = { spaceId, sourceId: s.id };
    const l = await load(tx, scope);
    if (!l) throw new ApiError("bad_request", "This source has no published version yet. Approve one first.");
    if (s.status === "paused") {
      throw new ApiError("invalid_state", `This source is paused${l.cursor?.lastError ? `: ${l.cursor.lastError}` : ""}. Approve a new version to start it again.`);
    }
    let job: string | null;
    if (s.kind === "db_snapshot") {
      if (!b.businessDate) throw new ApiError("bad_request", "Name the business date to pull again.");
      if (b.businessDate > todayIn(new Date())) throw new ApiError("bad_request", `Business date ${b.businessDate} hasn't started yet. Pull a date up to today.`);
      if (await ingestHooks.dayClosed(tx, scope, b.businessDate)) {
        throw new ApiError("day_closed", `Business date ${b.businessDate} is signed off in a recon, so it is final. Nothing was changed.`);
      }
      job = await enqueue(QUEUES.ingestSnapshot, { ...scope, businessDate: b.businessDate }, { key: `${s.id}:${b.businessDate}` });
    } else {
      if (b.businessDate) throw new ApiError("bad_request", "Only a snapshot source pulls a business date. Send no date.");
      job = await enqueue(QUEUES.ingestPull, scope, { key: s.id });
    }
    if (job) await recordActivity(tx, ctx, { action: "source.run", target: { type: "source", id: s.id, label: s.name }, after: { businessDate: b.businessDate ?? null } });
    return { queued: job !== null };
  });
}
