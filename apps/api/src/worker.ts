// The worker process (spec §6, DEC-035): same image as the API, `bun src/worker.ts`. Runs the job handlers and the
// cron on pg-boss; its only port is the probe (GET /healthz on API_HOST:WORKER_HEALTH_PORT).
import { loadWorkerConfig } from "./kernel/config";
import { closeJobs, enqueue, type JobHandler, type QueueName, QUEUES, scheduleEvery, startWorker, unschedule, workerAlive, workerPlan } from "./kernel/jobs";
import { log } from "./kernel/log";
import { workerClient, workerDb } from "./kernel/worker-db";
import { engineHandlers, queueBackfill } from "./modules/engine";
import { closeStaging, importsHandlers, syncAllSchedules } from "./modules/imports";
import { dropSourceCrons, ingestHandlers } from "./modules/ingest";
import { callsLogged, integrationsHandlers } from "./modules/integrations";
import { reportsHandlers } from "./modules/reports";
import { sourcesHandlers } from "./modules/sources";

const { API_HOST, WORKER_HEALTH_PORT, WORKER_QUEUES, WORKER_CONCURRENCY } = loadWorkerConfig(process.env);
// the queues this process takes (WORKER_QUEUES: a group such as files or recon, or every queue when empty), so a
// deployment can run one worker per group (docker-compose.yml) and a big file doesn't share a thread with a recon run
const plan = workerPlan(WORKER_QUEUES, WORKER_CONCURRENCY);
const takes = (q: QueueName): boolean => plan.queues.includes(q);

/** The job handlers, on the worker's pool (DEC-036): ingest (Plan 2), recon runs and simulations (Plan 3), approval actions (stage 4), Count all rows. */
const ALL: Partial<Record<QueueName, JobHandler>> = { ...ingestHandlers(workerDb), ...engineHandlers(workerDb), ...integrationsHandlers(workerDb), ...reportsHandlers(workerDb), ...importsHandlers(workerDb, workerClient), ...sourcesHandlers(workerDb) };
const HANDLERS = Object.fromEntries(Object.entries(ALL).filter(([q]) => takes(q as QueueName))) as Partial<Record<QueueName, JobHandler>>;

const stopWorker = await startWorker(HANDLERS, {}, plan.concurrency);
// each queue's crons and start-up jobs are set by the worker that takes the queue (once per start; all keyed)
if (takes(QUEUES.maintenancePartitions)) {
  // Partitions daily at 00:10 Asia/Jakarta, and once now: a fresh install has none, and ingest makes one only as a fallback.
  await scheduleEvery(QUEUES.maintenancePartitions, "daily", "10 0 * * *", {});
  await enqueue(QUEUES.maintenancePartitions, {}, { key: "start" });
}
if (takes(QUEUES.reconSchedule)) {
  // The recon schedule's minute (engine schedule.ts dispatch): starts each due tick or daily run, from state, so a worker
  // that was down catches up on its first minute.
  await scheduleEvery(QUEUES.reconSchedule, "schedule", "* * * * *", {});
  await unschedule(QUEUES.reconTick, "schedule"); // its first home (wt/task6 before review): a tick slot each minute
}
if (takes(QUEUES.reconStats)) {
  // the dashboard's rollup (engine stats.ts): every config's last 7 business dates again at 01:15, the net under the per-change jobs
  await scheduleEvery(QUEUES.reconStats, "sweep", "15 1 * * *", { sweep: true });
  // and once at start: every date of the last 184 with results and no rollup row yet (keyed: a restart adds none while one waits)
  await queueBackfill();
}
if (takes(QUEUES.integrationsAction)) {
  // approval actions left sending by a worker that died after the call went out become timeout, never sent again (O4)
  await scheduleEvery(QUEUES.integrationsAction, "sweep", "* * * * *", { sweep: true });
  // posting groups whose cutoff has passed are closed and their one run queued (stage 5)
  await scheduleEvery(QUEUES.integrationsAction, "groups", "* * * * *", { groups: true });
}
if (takes(QUEUES.ingestSchedule)) {
  // the sources' schedule minute (ingest schedule.ts, owner 9 Dec): queues each pulled or folder source's due read; the
  // per-source crons of before go
  await scheduleEvery(QUEUES.ingestSchedule, "schedule", "* * * * *", {});
  const dropped = await dropSourceCrons(workerDb);
  if (dropped.length) log.info({ sources: dropped.length }, "source crons replaced by the schedule minute");
}
// the Import section's worker minute (Monitoring tells a stopped worker or a stuck cron from it, DEC-066)
if (takes(QUEUES.importsBeat)) await scheduleEvery(QUEUES.importsBeat, "beat", "* * * * *", {});
// every feed's cron schedules as its spec and switch say (also re-keys schedules made before crons)
if (takes(QUEUES.importsRun)) await syncAllSchedules(workerDb);
// 200 while the queue loops are alive (fetched within 60 s or holding a job), else 503; anything else 404.
const server = Bun.serve({
  hostname: API_HOST,
  port: WORKER_HEALTH_PORT,
  fetch: (r) => new Response(null, { status: r.method === "GET" && new URL(r.url).pathname === "/healthz" ? (workerAlive() ? 200 : 503) : 404 }),
});
log.info({ url: server.url.href, queues: plan.queues }, "worker running");

let stopping = false;
/** Take no new job, let the running ones end (25 s at most), close both pools, exit 0. */
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, "shutting down");
  await stopWorker();
  await callsLogged(); // the call rows of the last sends are written before the pools close
  await server.stop(true);
  await closeJobs();
  await closeStaging();
  await workerClient.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
