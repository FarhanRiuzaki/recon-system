// The imports module's job handlers, on the worker's pool (DEC-036). imports.beat: the worker's minute (schema.ts
// importHeartbeat), so the API can tell a running worker and a firing cron from neither (Monitoring's banner); once an
// hour it also removes the file feeds' kept files past IMPORT_FILE_RETENTION_DAYS (the worker writes them: the API's
// mount is read-only), under the janitor's lock (a session lock on a connection of its own, as the janitor takes it, so
// no transaction stays open while the folders are walked) so one process at a time does.
import type { SQL } from "bun";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { loadImportFilesConfig } from "../../kernel/config";
import type { Tx } from "../../kernel/db";
import type { JobHandler, QueueName } from "../../kernel/jobs";
import { LOCKS } from "../../kernel/locks";
import { log } from "../../kernel/log";
import { runJob, type RunJob } from "./engine";
import { purgeKeptFiles } from "./files";
import { packageLocks } from "./packages";
import { importHeartbeat } from "./schema";

export const BEAT_KEY = "worker";

/** Writes the worker's minute. */
export async function beat(on: Tx): Promise<void> {
  await on.insert(importHeartbeat).values({ key: BEAT_KEY }).onConflictDoUpdate({ target: importHeartbeat.key, set: { at: sql`now()` } });
}

const PURGE_EVERY_MS = 3_600_000;
let lastPurge = 0;

/**
 * Removes kept files past IMPORT_FILE_RETENTION_DAYS (files.ts purgeKeptFiles), at most once an hour per process unless
 * `force`, while holding the janitor's lock (another process purging = skipped); the files removed, or null when skipped.
 */
export async function purgeImportFiles(client: Pick<SQL, "reserve">, now = Date.now(), force = false): Promise<number | null> {
  if (!force && now - lastPurge < PURGE_EVERY_MS) return null;
  lastPurge = now;
  const days = loadImportFilesConfig(process.env).IMPORT_FILE_RETENTION_DAYS;
  const conn = await client.reserve();
  try {
    const one = drizzle({ client: conn });
    const [l] = (await one.execute(sql`select pg_try_advisory_lock(${LOCKS.janitor}) as ok`)) as unknown as { ok: boolean }[];
    if (!l?.ok) return null;
    try {
      const removed = await purgeKeptFiles(days, now);
      if (removed) log.info({ removed, days }, "import files purged");
      return removed;
    } finally {
      await one.execute(sql`select pg_advisory_unlock(${LOCKS.janitor})`).catch(() => {});
    }
  } finally {
    conn.release();
  }
}

/** imports.run: one feed's run (scheduled: its pending dates; manual: the dates asked), engine.ts runJob. */
export function importsHandlers(on: Tx, client: Pick<SQL, "reserve">): Partial<Record<QueueName, JobHandler>> {
  // a zip package's download is shared by the feeds naming it, one at a time across worker processes (packages.ts)
  packageLocks.client = client;
  return {
    "imports.beat": async () => {
      await beat(on);
      await purgeImportFiles(client).catch((e: unknown) => log.warn({ err: { name: (e as Error).name } }, "import files purge failed"));
    },
    "imports.run": async (job) => { await runJob(on, job.data as RunJob, Date.now(), { jobId: job.id }); },
  };
}
