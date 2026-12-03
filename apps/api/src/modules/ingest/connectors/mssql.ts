// SQL Server through mssql 12.7.15 on tedious (spike S7: connectionTimeout works in Bun; no server was there to test
// the rest). One pooled connection per connector; requestTimeout caps each statement. SQL Server has no read-only
// session, and nothing but a SELECT is ever sent to it (the user's DWH rule: no BEGIN, ROLLBACK, SET or COMMIT either,
// not even in a transaction rolled back): each call is one parameterised request holding only the SELECT that
// select-check.ts passed (one statement, nothing that writes, runs code or changes the session). The login should be
// read-only too (spec §7).
import { ConnectionPool, type Request } from "mssql";
import type { Column } from "./dialect";
import type { Driver, DriverConfig } from "./index";
import { batches } from "./index";
import { noteSent } from "./server-text";

/** `q` run by `r`; its error noted with the statement sent (a refusal's line is told against the person's query: server-text.ts). */
async function query(r: Request, q: string) {
  try { return await r.query(q); } catch (e) { throw noteSent(e, q); }
}

export function mssqlDriver(c: DriverConfig): Driver {
  return mssqlDriverOver(new ConnectionPool({
    server: c.host, port: c.port, database: c.database, user: c.user, password: c.password,
    connectionTimeout: c.connectTimeoutSeconds * 1000, requestTimeout: c.statementTimeoutMs,
    options: { encrypt: c.tls, trustServerCertificate: false, useUTC: true }, pool: { max: 1, min: 0 },
  }));
}

/** The driver over `pool` (mssqlDriver's, or a test's stand-in with the same members). */
export function mssqlDriverOver(pool: Pick<ConnectionPool, "connect" | "request" | "close">): Driver {
  let ready: Promise<Pick<ConnectionPool, "request">> | undefined;
  const request = async (params: (string | null)[]): Promise<Request> => {
    const r = (await (ready ??= pool.connect())).request();
    params.forEach((v, i) => r.input(`p${i}`, v));
    return r;
  };
  return {
    rows: async (q, params) => (await query(await request(params), q)).recordset,
    async describe(q, params) {
      const { recordset } = await query(await request(params), q);
      // datetime2/datetimeoffset with their scale, so a cursor is read back at the column's precision (dialect.ts)
      return Object.values(recordset.columns).map((x): Column => {
        const type = x.type.declaration ?? "nvarchar";
        return { name: x.name, type: /^datetime(2|offset)$/.test(type) && x.scale !== undefined ? `${type}(${x.scale})` : type, nullable: x.nullable ?? null };
      });
    },
    async *stream(q, params, chunk) {
      const r = await request(params);
      const s = r.toReadableStream({ highWaterMark: chunk });
      void r.query(q).catch(() => {}); // the stream carries the error
      try {
        yield* batches(s, chunk);
      } catch (e) {
        throw noteSent(e, q);
      } finally {
        s.destroy();
      }
    },
    close: () => pool.close().catch(() => {}),
  };
}
