// The clean-up job (spec "Operasional"): cross-module like the seeds, so it only calls each owning module's purge.
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { client } from "../kernel/db";
import { errorDetail } from "../kernel/errors";
import { LOCKS } from "../kernel/locks";
import { log } from "../kernel/log";
import { purgeAudit } from "../modules/audit";
import { purgeAuth } from "../modules/auth";
import { purgeImports } from "../modules/imports";
import { tendInbox } from "../modules/inbox";
import { purgeCalls } from "../modules/integrations";
import { purgeOAuth } from "../modules/oauth";
import { purgeReports } from "../modules/reports";
import { purgeCounts } from "../modules/sources";

/**
 * One clean-up pass on one pool connection under the session lock LOCKS.janitor (`pg_try_advisory_lock`): null when
 * another process holds it, else the rows deleted per table (logged at info). Each delete commits on its own.
 */
export async function runJanitor(): Promise<Record<string, number> | null> {
  const conn = await client.reserve();
  try {
    const db = drizzle({ client: conn });
    const [lock] = await db.execute<{ ok: boolean }>(sql`select pg_try_advisory_lock(${LOCKS.janitor}) as ok`);
    if (!lock?.ok) return null;
    try {
      const counts = { ...(await purgeAuth(db)), ...(await purgeOAuth(db)), ...(await purgeAudit(db)), ...(await purgeCalls(db)), ...(await tendInbox(db)), ...(await purgeReports(db)), ...(await purgeImports(db)), ...(await purgeCounts(db)) };
      log.info({ counts }, "janitor");
      return counts;
    } finally {
      // A failed unlock (a broken connection drops the lock anyway) must not hide the error above.
      await db.execute(sql`select pg_advisory_unlock(${LOCKS.janitor})`).catch(() => {});
    }
  } finally {
    conn.release();
  }
}

/**
 * Runs the janitor now and every 5 minutes (the timer never keeps the process alive; a tick while a run is in flight
 * is skipped; a failure logs the error as `errorDetail` does, never the SQL or its parameters). `run` is for tests.
 * Returns the stop function: it clears the timer and resolves once the run in flight, if any, has ended,
 * so the shutdown can close the pool after it.
 */
export function startJanitor(run: () => Promise<unknown> = runJanitor): () => Promise<void> {
  let running: Promise<void> | null = null;
  const tick = () => {
    running ??= run().then(
      () => {},
      (err: unknown) => log.error({ err: errorDetail(err) }, "janitor failed"),
    ).finally(() => (running = null));
  };
  tick();
  const timer = setInterval(tick, 5 * 60_000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
