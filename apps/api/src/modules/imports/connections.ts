// The host connection (spec §4.1, DEC-066): one DWH connection every host feed reads through, edited from the Feeds
// page. Its password is encrypted with DATA_ENCRYPTION_KEY and never answered nor logged; a test connects and runs
// SELECT 1 through the ingest SQL Server connector, 20 a minute per user, one log line without the login or password.
import { count, eq, sql } from "drizzle-orm";
import type { ImportConnectionBody, ImportConnectionDto, ImportConnectionTestBody, ImportConnectionTestDto } from "@starterkit/shared/contracts/imports";
import { decryptSecret, encryptSecret } from "../../kernel/crypto";
import { db, type Tx } from "../../kernel/db";
import { ApiError, notFound, tooManyAttempts } from "../../kernel/errors";
import { log } from "../../kernel/log";
import { recordActivity } from "../audit";
import { type Ctx, RateLimiter, retryText } from "../auth";
import { type Connector, ConnectorError, connectorFor, within } from "../ingest";
import { importConnections, importFeeds } from "./schema";

/** What the form shows and the connector needs, apart from the password. */
export type ConnectionOptions = Omit<ImportConnectionBody, "password">;
type Row = typeof importConnections.$inferSelect;

/** A test's deadline in all, under the web's 10 s wait for an answer. */
const TEST_SECONDS = 8;
const tests = new RateLimiter("import-connection-test", 20, 60_000);

const OPTION_KEYS = ["engine", "host", "port", "database", "user", "tls", "connectTimeoutSeconds", "statementTimeoutSeconds"] as const;
const optionsOf = (b: ConnectionOptions): ConnectionOptions => Object.fromEntries(OPTION_KEYS.map((k) => [k, b[k]])) as ConnectionOptions;

async function hostRow(on: Tx = db): Promise<Row | null> {
  const [r] = await on.select().from(importConnections).where(eq(importConnections.scope, "host"));
  return r ?? null;
}

async function dto(r: Row, on: Tx = db): Promise<ImportConnectionDto> {
  const [{ n }] = await on.select({ n: count() }).from(importFeeds).where(eq(importFeeds.kind, "db_host")) as [{ n: number }];
  return { id: r.id, scope: r.scope as "host", ...(r.options as ConnectionOptions), usedBy: n, updatedAt: r.updatedAt.toISOString() };
}

/** GET /v1/imports/connections/host: the host connection, or 404 before one is saved. */
export async function hostConnection(): Promise<ImportConnectionDto> {
  const r = await hostRow();
  if (!r) throw notFound("host connection");
  return dto(r);
}

/** Where the host connection goes (the DWH), host and database names only; nulls before one is saved. */
export async function hostTarget(on: Tx = db): Promise<{ host: string | null; database: string | null }> {
  const r = await hostRow(on);
  const o = r?.options as ConnectionOptions | undefined;
  return { host: o?.host ?? null, database: o?.database ?? null };
}

/** Whether a host connection is saved (a host feed's scheduler needs one). */
export const hasHostConnection = async (on: Tx = db): Promise<boolean> => !!(await hostRow(on));

/**
 * PUT /v1/imports/connections/host: saves the host connection (the first one needs a password; left out later, the
 * stored one stays). One `import.connection_save` entry with what changed, `password: true` when it was replaced.
 */
export async function saveHostConnection(ctx: Ctx, b: ImportConnectionBody): Promise<ImportConnectionDto> {
  return db.transaction(async (tx) => {
    const [cur] = await tx.select().from(importConnections).where(eq(importConnections.scope, "host")).for("update");
    const next = optionsOf(b);
    if (!cur && !b.password) throw new ApiError("bad_request", "Enter the password: the host connection has none yet.");
    const before = cur ? (cur.options as ConnectionOptions) : null;
    const changed = OPTION_KEYS.filter((k) => !before || before[k] !== next[k]);
    if (cur && !changed.length && !b.password) return dto(cur, tx);
    let row: Row;
    if (cur) {
      [row] = await tx.update(importConnections).set({
        options: next, ...(b.password ? { secretEnc: encryptSecret(b.password) } : {}), updatedAt: sql`now()`, updatedBy: ctx.user.id,
      }).where(eq(importConnections.id, cur.id)).returning() as [Row];
    } else {
      [row] = await tx.insert(importConnections).values({ id: Bun.randomUUIDv7(), scope: "host", engine: "mssql", options: next, secretEnc: encryptSecret(b.password!), updatedBy: ctx.user.id }).returning() as [Row];
    }
    const pick = (o: ConnectionOptions | null) => (o ? Object.fromEntries(changed.map((k) => [k, o[k]])) : null);
    await recordActivity(tx, ctx, {
      action: "import.connection_save", target: { type: "import_connection", id: row.id, label: "Host connection" },
      before: pick(before), after: { ...pick(next), ...(b.password ? { password: true } : {}) },
    });
    return dto(row, tx);
  });
}

/**
 * How a connector is made from saved or typed settings; tests swap `connect` for one over their own source database
 * (as ingestHooks.connect), never a real DWH.
 */
export const importsHooks = {
  connect: (o: ConnectionOptions, password: string): Connector => connectorFor(o.engine, { host: o.host, port: o.port, database: o.database, user: o.user, password }, {
    tls: o.tls, connectTimeoutSeconds: o.connectTimeoutSeconds, statementTimeoutMs: o.statementTimeoutSeconds * 1000,
  }),
};

/** The connector of saved or typed settings (closed by `within`). */
export const connectorOf = (o: ConnectionOptions, password: string): Connector => importsHooks.connect(o, password);

/** The saved host connection's settings and password, for a run or a preview; 409 when none is saved. */
export async function hostCredential(on: Tx = db): Promise<{ options: ConnectionOptions; password: string }> {
  const r = await hostRow(on);
  if (!r) throw new ApiError("invalid_state", "Save the host connection first: host feeds read the DWH through it.");
  return { options: r.options as ConnectionOptions, password: decryptSecret(r.secretEnc) };
}

/**
 * POST /v1/imports/connections/test (typed; no password = the stored one's, only for the same engine, host, port, database and login) and …/host/test (stored): connects and
 * runs SELECT 1. A failure answers ok false with the connector's fixed sentence and code, never the driver's text.
 */
export async function testConnection(ctx: Ctx, typed: ImportConnectionTestBody | null): Promise<ImportConnectionTestDto> {
  const wait = await tests.hit(ctx.user.id);
  if (wait !== null) throw tooManyAttempts(wait, retryText(wait));
  let target: { options: ConnectionOptions; password: string };
  if (typed?.password) target = { options: optionsOf(typed), password: typed.password };
  else {
    const stored = await hostCredential();
    // the stored password goes only to the database and login it was saved for (PO REC-F2a, as a source's connection)
    if (typed && !(["engine", "host", "port", "database", "user"] as const).every((k) => typed[k] === stored.options[k])) {
      throw new ApiError("bad_request", "Type the password again: the saved one goes only to the database and login it was saved for.");
    }
    target = { options: typed ? optionsOf(typed) : stored.options, password: stored.password };
  }
  const o = target.options;
  let result = "error";
  try {
    const version = await within(connectorOf(o, target.password), TEST_SECONDS, async (c) => { await c.test(); return (await c.server()).version; });
    result = "ok";
    return { ok: true, message: "Connected and ran SELECT 1.", code: null, version: version || null };
  } catch (e) {
    if (!(e instanceof ConnectorError)) throw e;
    result = e.kind;
    return { ok: false, message: e.message, code: e.code, version: null };
  } finally {
    log.info({ userId: ctx.user.id, engine: o.engine, host: o.host, port: o.port, result }, "import connection test");
  }
}
