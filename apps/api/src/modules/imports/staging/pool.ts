// The staging database (DEC-066): recon_engine_import, where the stg_* tables and import_file_history live. Not ours:
// we never migrate it; import-host wrote it before us and both may write it during the switch. Two lazy pools, opened on
// first use only: the API's (5 s statements, like kernel/db.ts) and the worker's (JOB_STATEMENT_TIMEOUT_MS, a day's
// load). STAGING_DATABASE_URL unset = every caller gets the 409 the Import pages show as their empty state.
// A connection the server refuses by its pg_hba.conf (kofisdb does now and then, 30 Nov) is tried again, 3 attempts in
// all (kernel/db-retry.ts `retryingClient`): only a statement that never reached the server, or a transaction whose
// body never started, so a claim, insert or markImported never runs twice.
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { loadStagingConfig } from "../../../kernel/config";
import { type DbTarget, retryingClient, targetOf } from "../../../kernel/db-retry";
import type { Tx } from "../../../kernel/db";
import { ApiError } from "../../../kernel/errors";

export const NOT_SET_UP = "The staging database isn't set up on this server.";
/** Why a staging operation failed when the server kept refusing this host (after the retries); follows CONNECTION_FAILED. */
export const STAGING_REFUSED = "The staging database's access rules (pg_hba.conf) refused this host, so it couldn't connect (28000). "
  + "The next run tries again; if it keeps happening, ask the database administrator to allow this host.";

/**
 * Why a staging operation failed when the server couldn't be reached on the network (refused, reset, timed out: its
 * code follows); follows CONNECTION_FAILED.
 */
export const STAGING_UNREACHABLE = "The staging database couldn't be reached";

type Pool = { client: SQL; db: Tx };
/** How a pool's client is made: Bun.SQL; a test puts a client that refuses connections in its place. */
export const stagingHooks = { client: (url: string, options: SQL.Options): SQL => new SQL(url, options) };
let apiPool: Pool | undefined;
let jobPool: Pool | undefined;

const settings = () => loadStagingConfig(process.env);

/** STAGING_DATABASE_URL of `env`, or the 409 `invalid_state` every Import route that needs staging answers without one. */
export function stagingUrlOrThrow(env: Record<string, string | undefined>): string {
  const url = loadStagingConfig(env).STAGING_DATABASE_URL;
  if (!url) throw new ApiError("invalid_state", NOT_SET_UP);
  return url;
}

function open(statementTimeoutMs: number): Pool {
  const c = settings();
  const url = stagingUrlOrThrow(process.env);
  const client = stagingHooks.client(url, {
    max: c.STAGING_POOL_MAX,
    connection: { statement_timeout: statementTimeoutMs, idle_in_transaction_session_timeout: 10000, application_name: "recon-imports" },
  });
  return { client, db: drizzle({ client: retryingClient(client, targetOf(url)) }) };
}

/** Where staging is (host and database names only); nulls when it isn't set up. */
export const stagingTarget = (): DbTarget => targetOf(settings().STAGING_DATABASE_URL);

/** Whether a staging database is configured. */
export const stagingSet = (): boolean => !!settings().STAGING_DATABASE_URL;

/** The API's staging handle (5 s statements); throws 409 `invalid_state` when staging isn't set up. */
export const staging = (): Tx => (apiPool ??= open(5000)).db;

/** The worker's staging handle (JOB_STATEMENT_TIMEOUT_MS statements), for a run's reads and writes. */
export const stagingForJobs = (): Tx => (jobPool ??= open(settings().JOB_STATEMENT_TIMEOUT_MS)).db;

/** Where things are in staging: the schema of every table, the history table, the role a created table is granted to. */
export function stagingNames(): { schema: string; history: string; readonlyRole: string | null } {
  const c = settings();
  return { schema: c.STAGING_SCHEMA, history: c.STAGING_HISTORY_TABLE, readonlyRole: c.STAGING_READONLY_ROLE ?? null };
}

/** Closes whichever pool was opened (shutdown). */
export async function closeStaging(): Promise<void> {
  const open = [apiPool, jobPool].filter((p): p is Pool => !!p);
  apiPool = jobPool = undefined;
  await Promise.all(open.map((p) => p.client.close()));
}
