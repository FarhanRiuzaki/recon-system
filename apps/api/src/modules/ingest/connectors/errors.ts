// What went wrong talking to a source database, as one fixed English sentence per class with the driver's code
// quoted (ORA-01017, ER_ACCESS_DENIED_ERROR, ELOGIN, 28P01 …). The driver's own message is read by nobody: it can
// echo the host, the user or the SQL, so it never reaches an answer, a log line or this error (no `cause` kept). The
// one exception is a query the server refused: its own words, sanitised (server-text.ts), ride along as `serverText`,
// apart from the sentence, and only the answers of a source admin's own actions show them (withServerText).
//
// Codes per driver, as far as checked: PostgreSQL (Bun.SQL) puts SQLSTATE in `errno` and its own ERR_POSTGRES_* in
// `code` (both seen against the local cluster); mysql2 ER_* / Node socket codes; mssql ELOGIN / ESOCKET / ETIMEOUT with
// the server's number in `originalError.info.number` (4060 = database not found); oracledb ORA-* / NJS-* in `code`.
// Only PostgreSQL's codes were seen on a real server (spike S7, this task's tests); the others come from the drivers'
// documentation and S7's closed-port / blackhole runs (docs/recon/spikes.md).
// PostgreSQL's 28000 is a login refused by the server's pg_hba.conf rules when its message names pg_hba.conf
// (kernel/db-retry.ts `isHbaRefusal`, the only reading of the driver's text, never quoted): kind `access`, a sentence
// that sends it to the database administrator, not to the password. 28000 without it and 28P01 stay `login`.
import { isHbaRefusal } from "../../../kernel/db-retry";
import { serverTextOf } from "./server-text";

export type ConnectorErrorKind = "timeout" | "login" | "access" | "tls" | "host" | "database" | "query" | "spec";

const CODES: Record<Exclude<ConnectorErrorKind, "access" | "query" | "spec">, string[]> = {
  timeout: ["ETIMEDOUT", "ETIMEOUT", "ERR_POSTGRES_CONNECTION_TIMEOUT", "ERR_MYSQL_CONNECTION_TIMEOUT", "PROTOCOL_SEQUENCE_TIMEOUT", "NJS-510"],
  login: ["28P01", "28000", "ER_ACCESS_DENIED_ERROR", "ER_DBACCESS_DENIED_ERROR", "ER_NOT_SUPPORTED_AUTH_MODE", "ELOGIN", "ORA-01017", "ORA-28000", "ORA-28001", "ORA-01005"],
  tls: [
    "ERR_POSTGRES_TLS_NOT_AVAILABLE", "ERR_POSTGRES_TLS_UPGRADE_FAILED", "HANDSHAKE_NO_SSL_SUPPORT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN",
    "DEPTH_ZERO_SELF_SIGNED_CERT", "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_GET_ISSUER_CERT", "ORA-29024",
  ],
  host: [
    "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ECONNRESET", "ERR_POSTGRES_CONNECTION_REFUSED", "ERR_MYSQL_CONNECTION_REFUSED",
    "ESOCKET", "NJS-503", "NJS-501", "NJS-511", "ORA-12541", "ORA-12545", "ORA-12543",
  ],
  database: ["3D000", "ER_BAD_DB_ERROR", "4060", "ORA-12514", "ORA-12505", "NJS-518"],
};
/** TLS codes that mean the server offers no TLS at all (the other TLS codes: its certificate isn't trusted). */
export const NO_TLS_CODES = ["ERR_POSTGRES_TLS_NOT_AVAILABLE", "HANDSHAKE_NO_SSL_SUPPORT"];
/** TLS codes that mean the certificate is fine but names another host (Node's tls, which pg/Bun, mysql2 and tedious all use). */
export const HOSTNAME_MISMATCH_CODES = ["ERR_TLS_CERT_ALTNAME_INVALID"];
/** Timeouts of a statement (not of the connect): their message names the statement timeout. */
const STATEMENT_TIMEOUTS = ["57014", "ER_QUERY_TIMEOUT", "ORA-01013", "DPI-1067", "NJS-123"];
const KIND = new Map<string, ConnectorErrorKind>([
  ...Object.entries(CODES).flatMap(([k, codes]) => codes.map((c): [string, ConnectorErrorKind] => [c, k as ConnectorErrorKind])),
  ...STATEMENT_TIMEOUTS.map((c): [string, ConnectorErrorKind] => [c, "timeout"]),
]);
/** A code is quoted only when it looks like one: letters, digits, `_` and `-`. */
const SAFE_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$/;

const text = (kind: ConnectorErrorKind, code: string | null, seconds: number): string => {
  const c = code ? ` (${code})` : "";
  switch (kind) {
    case "timeout": return `The server did not answer within ${seconds} s.`;
    case "login": return `The server refused the login${c}. Check the user and password.`;
    case "access": return `The database server's access rules (pg_hba.conf) refused this host, so it couldn't connect${c}. `
      + "Try again in a moment; if it keeps happening, ask the database administrator to allow this host.";
    case "tls": return `The server's TLS certificate is not trusted, or the server does not offer TLS${c}.`;
    case "host": return `The host could not be reached${c}. Check the host and port, and that this server may connect to it.`;
    case "database": return `The database was not found${c}. Check the database name.`;
    default: return `The database refused the query${c}.`;
  }
};

/**
 * A failure of a source connector: `kind` decides the sentence, `code` is the driver's code (or null). `serverText`: a
 * query's refusal in the server's own words, sanitised (server-text.ts), never part of `message`.
 */
export class ConnectorError extends Error {
  /** `seconds`: for a timeout, the time actually spent (all attempts); null = the connector's connect timeout. */
  constructor(readonly kind: ConnectorErrorKind, readonly code: string | null, message: string, readonly seconds: number | null = null, readonly certName: string | null = null,
    readonly serverText: string | null = null) {
    super(message);
    this.name = "ConnectorError";
  }
}

/**
 * `e`'s sentence with the server's own words after it ("The database refused the query (42703): column s.tid does not
 * exist, at character 131."): for the answer of a source admin's or config maker's own action only, never a stored
 * failure or a log line.
 */
export const withServerText = (e: ConnectorError): string => (e.serverText ? `${e.message.replace(/\.$/, "")}: ${e.serverText}` : e.message);

/** A mistake in the source's spec against the source (unknown column, a SELECT that isn't one): the message is ours. */
export const specError = (message: string) => new ConnectorError("spec", null, message);

/** The codes an error carries, most specific first (server numbers, nested causes, then the outer code). */
function codesOf(e: unknown): string[] {
  const o = (e ?? {}) as Record<string, unknown>;
  const orig = (o.originalError ?? {}) as Record<string, unknown>;
  const info = (orig.info ?? {}) as Record<string, unknown>;
  const cause = (o.cause ?? {}) as Record<string, unknown>;
  return [o.errno, info.number, orig.number, o.number, orig.code, cause.code, o.code]
    .filter((v) => typeof v === "string" || typeof v === "number").map(String).filter((v) => SAFE_CODE.test(v));
}

/** A host name as a certificate lists it: letters, digits, `.`, `-`, `_`, `*`; anything else is not quoted. */
const CERT_NAME = /^[A-Za-z0-9*][A-Za-z0-9*._-]{0,252}$/;

/**
 * The first DNS name (else the CN) the certificate of a hostname mismatch carries: Node's error has `cert`
 * (`subjectaltname` "DNS:a, IP Address:1.2.3.4", `subject.CN`); without it, the message's "DNS:a" list. Null when none.
 */
function certNameOf(e: unknown): string | null {
  const top = (e ?? {}) as Record<string, unknown>;
  // tedious wraps the TLS error in originalError, others in cause
  for (const o of [top, (top.originalError ?? {}) as Record<string, unknown>, (top.cause ?? {}) as Record<string, unknown>]) {
    const cert = (o.cert ?? {}) as { subjectaltname?: unknown; subject?: { CN?: unknown } };
    const alt = typeof cert.subjectaltname === "string" ? cert.subjectaltname : typeof o.message === "string" ? o.message : "";
    const dns = /DNS:([^\s,]+)/.exec(alt)?.[1];
    const name = dns ?? (typeof cert.subject?.CN === "string" ? cert.subject.CN : null);
    if (name && CERT_NAME.test(name)) return name;
  }
  return null;
}

/** Where a ConnectorError keeps the driver's error it was read from: a symbol, so no log line or answer ever writes it. */
const DRIVER_ERROR = Symbol("recon.driverError");
/** `c` keeping `e`, the driver's error it was read from, so a later classify with the query reads its refusal again. */
export function keepDriverError(c: ConnectorError, e: unknown): ConnectorError {
  Object.defineProperty(c, DRIVER_ERROR, { value: e, enumerable: false });
  return c;
}

/**
 * What classify reads besides the error: the connector's timeouts (s), and for a query's refusal the connection's
 * host, user and password to mask (`redact`).
 */
export type Timeouts = { connectS: number; statementS: number; redact?: { host?: string; user?: string; password?: string } };

/**
 * A driver's error as a ConnectorError; one already is passes through. `connectS` / `statementS` = the connector's
 * timeouts. `query`: the person's own SELECT the failed statement carried, so a refusal's position is told against it.
 */
export function classify(e: unknown, t: Timeouts, query?: string): ConnectorError {
  if (e instanceof ConnectorError) {
    const raw = (e as unknown as Record<symbol, unknown>)[DRIVER_ERROR];
    return e.kind === "query" && query !== undefined && raw !== undefined ? classify(raw, t, query) : e;
  }
  const codes = codesOf(e);
  const hit = codes.find((c) => KIND.has(c));
  const kind = hit === "28000" && isHbaRefusal(e) ? "access" : hit ? KIND.get(hit)! : "query";
  const code = hit ?? codes[0] ?? null;
  const certName = hit && HOSTNAME_MISMATCH_CODES.includes(hit) ? certNameOf(e) : null;
  const serverText = kind === "query" ? serverTextOf(e, { query, redact: t.redact }) : null;
  return new ConnectorError(kind, code, text(kind, code, hit && STATEMENT_TIMEOUTS.includes(hit) ? t.statementS : t.connectS), null, certName, serverText);
}

/** The timeout of a whole operation (connect and statements together), with no driver code. */
export const deadlineError = (seconds: number) => new ConnectorError("timeout", null, text("timeout", null, seconds), seconds);

/** A connect that timed out (not a statement) after `seconds` spent in all. */
export const isConnectTimeout = (e: ConnectorError) => e.kind === "timeout" && e.code !== null && !STATEMENT_TIMEOUTS.includes(e.code);
export const connectTimeoutError = (code: string | null, seconds: number) => new ConnectorError("timeout", code, text("timeout", code, seconds), seconds);
