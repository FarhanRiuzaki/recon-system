// The job kernel (spec §9, DEC-035, spike S2 in docs/recon/spikes.md): pg-boss queues in PostgreSQL, no broker.
// pg-boss's schema is installed by db:migrate (migrateJobs, as the owner); here pg-boss runs with migrate: false, as the
// app role, over a Bun SQL pool of its own.
import { SQL } from "bun";
import { sql } from "drizzle-orm";
import { fromBunSql, fromDrizzle, PgBoss, type ConstructorOptions, type QueueOptions } from "pg-boss";
import type { InTx } from "./db";
import { loadJobsConfig } from "./config";
import { errorDetail } from "./errors";
import { log } from "./log";

/** The queues (spec §9 table). Each job carries a key (its config, source, file…): see `enqueue`. */
export const QUEUES = {
  ingestSchedule: "ingest.schedule",
  ingestPull: "ingest.pull",
  ingestFile: "ingest.file",
  ingestSnapshot: "ingest.snapshot",
  maintenancePartitions: "maintenance.partitions",
  reconSchedule: "recon.schedule",
  reconTick: "recon.tick",
  reconDaily: "recon.daily",
  reconHeavy: "recon.heavy",
  breaksSla: "breaks.sla",
  reconStats: "recon.stats",
  integrationsAction: "integrations.action",
  reportsMake: "reports.make",
  reportsSend: "reports.send",
  importsBeat: "imports.beat",
  importsRun: "imports.run",
  sourcesCount: "sources.count",
} as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

/** Jobs of one queue a worker process runs at once, so EOD runs and reruns don't starve the 2-minute ticks. */
export const CONCURRENCY: Record<QueueName, number> = {
  "ingest.schedule": 1, "ingest.pull": 4, "ingest.file": 2, "ingest.snapshot": 2, "maintenance.partitions": 1, "recon.schedule": 1, "recon.tick": 4, "recon.daily": 2, "recon.heavy": 1, "breaks.sla": 1, "recon.stats": 2, "integrations.action": 4,
  // one report at a time per worker: a PDF launches Chromium (DEC-060; tibsdev: at most 2 heavy jobs)
  "reports.make": 1,
  // a file to an FTP / SFTP server (DEC-072): a few servers side by side; one send of a file at a time (keyed by the send)
  "reports.send": 2,
  "imports.beat": 1,
  // one run per feed at a time (stately, keyed by the feed); a few feeds side by side
  "imports.run": 2,
  // a source version's rows counted through its lookups (Count all rows): a slow lookup holds a slot for a long time
  "sources.count": 2,
};

/**
 * The worker processes a deployment may split the queues into (owner, 4 Dec 2026), so a big file, a recon run and a pull
 * don't share one process's thread and memory: `files` the Import feeds and file inboxes, `recon` the recon runs and
 * their upkeep, `ingest` the source pulls and Count all rows, `misc` reports, Open API actions and maintenance. Every
 * queue is in exactly one group; a worker takes the groups or queues WORKER_QUEUES names (empty = all).
 */
export const WORKER_GROUPS = {
  files: ["imports.run", "imports.beat", "ingest.file"],
  recon: ["recon.schedule", "recon.tick", "recon.daily", "recon.heavy", "breaks.sla", "recon.stats"],
  ingest: ["ingest.schedule", "ingest.pull", "ingest.snapshot", "sources.count"],
  misc: ["reports.make", "reports.send", "integrations.action", "maintenance.partitions"],
} as const satisfies Record<string, readonly QueueName[]>;
/** The most jobs of one queue a worker may be told to run at once (WORKER_CONCURRENCY). */
export const WORKER_CONCURRENCY_MAX = 32;

/** A worker process's queues and how many jobs of each it runs at once. */
export type WorkerPlan = { queues: QueueName[]; concurrency: Record<QueueName, number> };

/**
 * WORKER_QUEUES and WORKER_CONCURRENCY read (config.ts): the queues of the groups and names listed (empty = every
 * queue), each at CONCURRENCY unless WORKER_CONCURRENCY says `queue=n`. Throws naming the key and the word it can't read.
 */
export function workerPlan(queuesText: string, concurrencyText: string): WorkerPlan {
  const all = Object.values(QUEUES) as QueueName[];
  const isQueue = (w: string): w is QueueName => (all as string[]).includes(w);
  const words = queuesText.split(",").map((w) => w.trim()).filter(Boolean);
  const picked = new Set<QueueName>();
  for (const w of words) {
    if (w in WORKER_GROUPS) for (const q of WORKER_GROUPS[w as keyof typeof WORKER_GROUPS]) picked.add(q);
    else if (isQueue(w)) picked.add(w);
    else throw new Error(`Invalid configuration: WORKER_QUEUES: "${w}" is neither a group (${Object.keys(WORKER_GROUPS).join(", ")}) nor a queue name.`);
  }
  const concurrency = { ...CONCURRENCY };
  for (const e of concurrencyText.split(",").map((w) => w.trim()).filter(Boolean)) {
    const m = /^([a-z.]+)\s*=\s*(\d+)$/.exec(e);
    const n = m ? Number(m[2]) : NaN;
    if (!m || !isQueue(m[1]!) || !(n >= 1 && n <= WORKER_CONCURRENCY_MAX)) {
      throw new Error(`Invalid configuration: WORKER_CONCURRENCY: "${e}" isn't <queue>=<1 to ${WORKER_CONCURRENCY_MAX}>.`);
    }
    concurrency[m[1] as QueueName] = n;
  }
  return { queues: words.length ? all.filter((q) => picked.has(q)) : all, concurrency };
}

/**
 * Queue options that boss() writes to every queue on start (create, then update, so an existing queue takes a change).
 * heartbeatSeconds: a running handler refreshes its job every heartbeatSeconds / 2 (pg-boss's default refresh); a job
 * whose worker died is failed and retried once its heartbeat is that old, plus up to one supervise pass (60 s), instead
 * of waiting out expireInSeconds (pg-boss's default 900 s, still the bound on a handler that is alive but stuck).
 * The ingest queues set expireInSeconds above their longest legitimate run (spike S2). ingest.file: a 1M-line file
 * took 58 s end to end (docs/recon/spikes.md "S1 ingest (Plan 2)"), so 1800 s is 3× a 10M-line file at that rate.
 * ingest.pull is chunked per page and gets the same; a snapshot of a whole position per date may take longer.
 * The recon queues (spike S1, docs/recon/spikes.md): a daily run of 3M records per side took 376 s, so recon.daily (one
 * business date) gets 3600 s; recon.heavy runs a manual run or a simulation of up to 31 dates, and a simulation runs the
 * published version over them too: 2 × 31 × 376 s ≈ 6.5 h, so 8 h; recon.tick (p95 1.2 s, catch-up 1.85 s) 600 s;
 * recon.schedule (the minute that starts the scheduled runs, a read of every config) 300 s, one at a time. A
 * handler past its expiry is failed and its signal aborted (JobHandler `signal`): the engine stops between steps.
 */
export const QUEUE_OPTIONS: Record<QueueName, QueueOptions> = {
  // the sources' schedule minute (ingest schedule.ts): a read of every source and a few sends; never retried, the next
  // minute looks again and a slot it missed is still due then
  "ingest.schedule": { heartbeatSeconds: 30, expireInSeconds: 120, retryLimit: 0 },
  "ingest.pull": { heartbeatSeconds: 30, expireInSeconds: 1800 }, "ingest.file": { heartbeatSeconds: 30, expireInSeconds: 1800 },
  "ingest.snapshot": { heartbeatSeconds: 30, expireInSeconds: 3600 }, "maintenance.partitions": { heartbeatSeconds: 30, expireInSeconds: 600 },
  "recon.schedule": { heartbeatSeconds: 30, expireInSeconds: 300 }, "recon.tick": { heartbeatSeconds: 30, expireInSeconds: 600 },
  "recon.daily": { heartbeatSeconds: 30, expireInSeconds: 3600 }, "recon.heavy": { heartbeatSeconds: 30, expireInSeconds: 28_800 }, "breaks.sla": { heartbeatSeconds: 30 },
  // one config and date (a 200k-row day of Operation result is a few seconds), or the nightly sweep of every config over 7 days
  "recon.stats": { heartbeatSeconds: 30, expireInSeconds: 3600 },
  // one bank call per job (an operation's limit is at most 60 s); never retried: a run is sent at most once (O4)
  "integrations.action": { heartbeatSeconds: 30, expireInSeconds: 300, retryLimit: 0 },
  // a file of up to 92 days of results (DEC-060); retried twice, the file row keeps one result
  "reports.make": { heartbeatSeconds: 30, expireInSeconds: 3600, retryLimit: 2 },
  // one upload; never retried by the queue: the send row counts its own tries and queues the next (REPORT_SEND_RETRY_MINUTES)
  "reports.send": { heartbeatSeconds: 30, expireInSeconds: 1800, retryLimit: 0 },
  // the Import section's worker minute: one upsert; a missed one is not worth a retry, the next minute writes again
  "imports.beat": { heartbeatSeconds: 30, expireInSeconds: 60, retryLimit: 0 },
  // a feed's run: its pending dates, about a second each (import-host); never retried: the next run time takes what is
  // left, and a date a dead run held is reclaimed after 60 minutes
  "imports.run": { heartbeatSeconds: 30, expireInSeconds: 3600, retryLimit: 0 },
  // Count all rows (owner, 3 Dec): up to 200,000 rows through up to 3 lookups, a slow one 30 s per 500 rows; it stops
  // after 3 hours (COUNT_MAX_HOURS) and is never retried: the person counts again
  "sources.count": { heartbeatSeconds: 30, expireInSeconds: 10_800, retryLimit: 0 },
};

/** The cron time zone of every schedule. */
export const JOB_TZ = "Asia/Jakarta";

/**
 * How long stop() waits for running jobs: 5 s under the pod's default terminationGracePeriodSeconds (30 s), so the jobs
 * still running are failed (and retried by another worker) before the kill instead of waiting out their heartbeat.
 */
const STOP_GRACE_MS = 25_000;

/** A job's handler; `signal` aborts when pg-boss gave the job up (expired, or the worker stops past its grace). */
export type JobHandler = (job: { id: string; data: unknown; signal?: AbortSignal }) => Promise<void>;

let pool: SQL | undefined;
/**
 * pg-boss's pool: DATABASE_URL, JOBS_POOL_MAX connections (3 by default, apart from the API's and the worker's pools),
 * the API pool's timeouts (its statements are short). Opened on first use, so db:migrate can import QUEUES without a
 * DATABASE_URL.
 */
function jobsPool(): SQL {
  if (pool) return pool;
  const { DATABASE_URL, JOBS_POOL_MAX } = loadJobsConfig(process.env);
  return (pool = new SQL(DATABASE_URL, { max: JOBS_POOL_MAX, connection: { statement_timeout: 5000, idle_in_transaction_session_timeout: 10000 } }));
}

/** A PostgreSQL uuid[] as Bun.SQL answers it: its text, `{}` or `{<uuid>,<uuid>,…}`. */
const UUID_ARRAY = /^\{(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:,[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})*)?\}$/i;

/**
 * pg-boss's database over Bun.SQL (fromBunSql) with each uuid[] in an answer as an array of ids. Bun answers a uuid[]
 * column as its text, and pg-boss 12 reads the ids its heartbeat refreshed from one (touch: `settled`): as text no job
 * was among them, so every job still running at its first refresh (heartbeatSeconds / 2, 15 s) was taken as no longer
 * its worker's and had its signal aborted (owner, 7 Dec: Count all rows stopped after 15 s, said to have taken 3 hours;
 * a recon run past 15 s stopped between steps the same way). Only values that are exactly such a list change.
 */
export function bossDatabase(client: SQL): ReturnType<typeof fromBunSql> {
  const base = fromBunSql(client);
  return {
    ...base,
    async executeSql(text: string, values?: unknown[]) {
      const r = await base.executeSql(text, values);
      for (const row of (r.rows ?? []) as Record<string, unknown>[]) {
        for (const [k, v] of Object.entries(row)) if (typeof v === "string" && UUID_ARRAY.test(v)) row[k] = v === "{}" ? [] : v.slice(1, -1).split(",");
      }
      return r;
    },
  };
}

function newBoss(options: ConstructorOptions): PgBoss {
  const b = new PgBoss({ db: bossDatabase(jobsPool()), migrate: false, ...options });
  b.on("error", (err) => log.error({ err: errorDetail(err) }, "job queue error"));
  return b;
}

let producer: Promise<PgBoss> | undefined;
/**
 * The process's pg-boss for sending and reading jobs (no maintenance, no cron), started on first use. It brings every
 * queue in line with QUEUE_OPTIONS (`ensureQueues`).
 */
export function boss(): Promise<PgBoss> {
  producer ??= (async () => {
    const b = newBoss({ supervise: false, schedule: false });
    await b.start();
    await syncQueues(b, QUEUE_OPTIONS);
    return b;
  })().catch((err: unknown) => {
    producer = undefined;
    throw err;
  });
  return producer;
}

/**
 * Creates the queues that don't exist yet, all `stately` (per key at most one job queued and one active; a queue's
 * policy is fixed once created), then writes `options` to each, existing ones included (pg-boss's createQueue leaves an
 * existing queue as it is). A job keeps the options its queue had when it was sent. Retries (2) and retention stay
 * pg-boss's defaults.
 */
export async function ensureQueues(options: Record<QueueName, QueueOptions> = QUEUE_OPTIONS): Promise<void> {
  await syncQueues(await boss(), options);
}

async function syncQueues(b: PgBoss, options: Record<QueueName, QueueOptions>): Promise<void> {
  for (const name of Object.values(QUEUES)) {
    await b.createQueue(name, { policy: "stately", ...options[name] });
    await b.updateQueue(name, options[name]);
  }
}

/**
 * Queues a job of `queue` under `key` (its config, source, file…), to start no sooner than `startAfter`; `id` = the
 * job's id when the caller keeps it (a recon run's id); `tx` = the transaction to write the job in, so it commits (or
 * not) with the caller's rows; `singletonSeconds` = at most one job of that key in each such slot of time. Null when a
 * job with that key is already queued: the two are merged (one queued and one
 * active per key, never two of either).
 */
export async function enqueue(queue: QueueName, data: object, opts: { key: string; startAfter?: Date; id?: string; tx?: InTx; singletonSeconds?: number }): Promise<string | null> {
  return (await boss()).send(queue, data, {
    singletonKey: opts.key, startAfter: opts.startAfter, id: opts.id, singletonSeconds: opts.singletonSeconds, ...(opts.tx ? { db: fromDrizzle(opts.tx, sql) } : {}),
  });
}

/**
 * Whether job `id` of `queue` may still run: queued, waiting for a retry or running. False once it completed, failed
 * for good or was cancelled, and for a job pg-boss doesn't have (never sent, or deleted after its retention).
 */
export async function jobAlive(queue: QueueName, id: string): Promise<boolean> {
  const job = await (await boss()).getJobById(queue, id);
  return !!job && (job.state === "created" || job.state === "retry" || job.state === "active");
}

/**
 * Sends `data` to `queue` under `key` on every `cron` occurrence, evaluated in Asia/Jakarta. Replaces the schedule of
 * the same queue and key. Occurrences missed while no worker ran come as one job for the latest of them (catch-up).
 */
export async function scheduleEvery(queue: QueueName, key: string, cron: string, data: object): Promise<void> {
  await (await boss()).schedule(queue, cron, data, { tz: JOB_TZ, key, singletonKey: key, missed: "once" });
}

/** The keys of every schedule of `queue` (a module bringing its schedules in line). */
export async function scheduleKeys(queue: QueueName): Promise<string[]> {
  return (await (await boss()).getSchedules(queue)).map((s) => s.key);
}

export async function unschedule(queue: QueueName, key: string): Promise<void> {
  await (await boss()).unschedule(queue, key);
}

/** pg-boss intervals a test shortens; production keeps the defaults. */
export type WorkerTuning = { pollingSeconds?: number; superviseSeconds?: number };

const running = new Set<PgBoss>();

/**
 * Runs `handlers`, each queue at most `concurrency[queue]` (CONCURRENCY, or the worker's plan) jobs at once in this process, plus pg-boss's maintenance
 * (expiry of jobs whose worker died) and the cron. A handler that throws fails the job, which pg-boss retries. Returns
 * stop: it takes no new job, waits for the running ones (STOP_GRACE_MS at most) and fails what is still running.
 */
export async function startWorker(handlers: Partial<Record<QueueName, JobHandler>>, tuning: WorkerTuning = {}, concurrency: Record<QueueName, number> = CONCURRENCY): Promise<() => Promise<void>> {
  await boss(); // the queues exist
  const { pollingSeconds = 2, superviseSeconds = 60 } = tuning;
  // reindex: false: REINDEX needs the owner, and the worker connects as the app role.
  const b = newBoss({ supervise: true, schedule: true, reindex: false, superviseIntervalSeconds: superviseSeconds, monitorIntervalSeconds: superviseSeconds });
  await b.start();
  for (const [queue, handle] of Object.entries(handlers) as [QueueName, JobHandler][]) {
    await b.work(queue, { localConcurrency: concurrency[queue], pollingIntervalSeconds: pollingSeconds }, async ([job]) => {
      if (job) await handle({ id: job.id, data: job.data, signal: job.signal });
    });
  }
  running.add(b);
  return async () => {
    running.delete(b);
    await b.stop({ graceful: true, timeout: STOP_GRACE_MS, close: false });
  };
}

/**
 * True while a worker runs and each of its queue loops has fetched within 60 s or holds a job (the worker's /healthz).
 * A worker with no handlers counts as alive while started.
 */
export function workerAlive(now = Date.now()): boolean {
  if (!running.size) return false;
  for (const b of running) {
    for (const w of b.getWipData()) if (w.count === 0 && now - (w.lastFetchedOn ?? w.createdOn) > 60_000) return false;
  }
  return true;
}

/** Stops the sending pg-boss and closes pg-boss's pool (after every stop() returned; the worker's shutdown). */
export async function closeJobs(): Promise<void> {
  const b = producer && (await producer.catch(() => undefined));
  producer = undefined;
  await b?.stop({ graceful: false, close: false });
  await pool?.close();
  pool = undefined;
}

/** Whether `cron` is a schedule pg-boss accepts, evaluated in Asia/Jakarta (a source's snapshot schedule, at save). */
export async function isCron(cron: string): Promise<boolean> {
  const b = await boss();
  try {
    b.previewSchedule(cron, { tz: JOB_TZ, count: 1 });
    return true;
  } catch {
    return false;
  }
}
