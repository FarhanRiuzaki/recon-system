// The sources' schedule (owner, 9 Dec: When to read typed as a recon's schedule). One cron job, every minute on its own
// queue ingest.schedule (worker.ts), looks at every active source of an active space whose published version is pulled
// or reads a folder, and queues the read its When to read has due (shared sources.ts readSlotAt): once per slot of its
// window, from, from + every, … through to. The slot it queued is kept on its cursor (scheduled_at), so a slot a
// stopped worker missed is still read on the next minute within the window, and none twice. A snapshot source keeps
// its own cron (service.ts scheduleSource).
//
// Chosen over a pg-boss schedule per source (the cron before 9 Dec): a cron can't say "every 45 minutes from 04:15", as
// the recon schedule found (engine schedule.ts). ponytail: one read of every source each minute; shard by space if it
// grows past a few hundred milliseconds.
import { type ReadWhen, readSlotAt } from "@starterkit/shared/sources";
import type { SourceSpec } from "@starterkit/shared/contracts/sources";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { Tx } from "../../kernel/db";
import { errorDetail } from "../../kernel/errors";
import { enqueue, QUEUES, scheduleKeys, unschedule } from "../../kernel/jobs";
import { log } from "../../kernel/log";
import { sources, sourceVersions } from "../sources";
import { spaces, withSpace } from "../spaces";
import { sourceCursors } from "./schema";

/** A source the schedule reads for: its When to read and the last slot queued. */
type Scheduled = { spaceId: string; sourceId: string; when: ReadWhen | undefined; scheduledAt: Date | null };

/** The pulled and folder sources the schedule looks at (active, published, in a space that isn't archived). */
async function scheduled(on: Tx): Promise<Scheduled[]> {
  const ids = (await on.select({ id: spaces.id }).from(spaces).where(ne(spaces.status, "archived"))).map((s) => s.id);
  if (!ids.length) return [];
  return withSpace({ spaceIds: ids, userId: null }, async (tx) => {
    const rows = await tx.select({ spaceId: sources.spaceId, sourceId: sources.id, spec: sourceVersions.spec, scheduledAt: sourceCursors.scheduledAt }).from(sources)
      .innerJoin(sourceVersions, and(eq(sourceVersions.spaceId, sources.spaceId), eq(sourceVersions.sourceId, sources.id), eq(sourceVersions.status, "published")))
      .leftJoin(sourceCursors, and(eq(sourceCursors.spaceId, sources.spaceId), eq(sourceCursors.sourceId, sources.id)))
      .where(and(inArray(sources.spaceId, ids), eq(sources.status, "active")));
    return rows.flatMap((r) => {
      const input = (r.spec as SourceSpec | null)?.input;
      return input && input.kind !== "db_snapshot" ? [{ spaceId: r.spaceId, sourceId: r.sourceId, when: input.when, scheduledAt: r.scheduledAt }] : [];
    });
  }, on);
}

/**
 * The schedule's minute (ingest.schedule): queues each source's due read on ingest.pull (keyed by the source, as every
 * pull, so one waiting read covers a slot that comes while it waits) and keeps the slot on its cursor. A source the
 * schedule sees for the first time (scheduled_at null: new, or every source on the first minute after 9 Dec's deploy)
 * starts at its current slot without a read, so no slot the cron before read is read again. Answers the sources queued.
 */
export async function dispatchSources(on: Tx, now = new Date()): Promise<string[]> {
  const seen: { spaceId: string; sourceId: string; slot: Date }[] = [];
  const queued: string[] = [];
  for (const s of await scheduled(on)) {
    const at = readSlotAt(s.when, now.getTime());
    if (at === null) continue;
    const slot = new Date(at);
    if (s.scheduledAt && s.scheduledAt >= slot) continue;
    if (s.scheduledAt) {
      try {
        await enqueue(QUEUES.ingestPull, { spaceId: s.spaceId, sourceId: s.sourceId }, { key: s.sourceId });
        queued.push(s.sourceId);
      } catch (e) {
        log.warn({ sourceId: s.sourceId, err: errorDetail(e) }, "scheduled source read not queued: the next minute tries again");
        continue;
      }
    }
    seen.push({ spaceId: s.spaceId, sourceId: s.sourceId, slot });
  }
  if (seen.length) {
    await withSpace({ spaceIds: [...new Set(seen.map((x) => x.spaceId))], userId: null }, (tx) =>
      tx.insert(sourceCursors).values(seen.map((x) => ({ spaceId: x.spaceId, sourceId: x.sourceId, scheduledAt: x.slot })))
        .onConflictDoUpdate({ target: [sourceCursors.spaceId, sourceCursors.sourceId], set: { scheduledAt: sql`excluded.scheduled_at` } }), on);
  }
  return queued;
}

/**
 * At the worker's start: the pg-boss schedule of each source that isn't a snapshot goes (its reads come from
 * dispatchSources now), and so does that of a source no longer there. Answers the keys removed.
 */
export async function dropSourceCrons(on: Tx): Promise<string[]> {
  const ids = (await on.select({ id: spaces.id }).from(spaces)).map((s) => s.id);
  const snapshots = new Set(ids.length ? await withSpace({ spaceIds: ids, userId: null }, async (tx) =>
    (await tx.select({ id: sourceVersions.sourceId, spec: sourceVersions.spec }).from(sourceVersions)
      .where(and(inArray(sourceVersions.spaceId, ids), eq(sourceVersions.status, "published"))))
      .filter((v) => (v.spec as SourceSpec | null)?.input.kind === "db_snapshot").map((v) => v.id), on) : []);
  const gone = (await scheduleKeys(QUEUES.ingestPull)).filter((k) => !snapshots.has(k));
  for (const k of gone) await unschedule(QUEUES.ingestPull, k);
  return gone;
}
