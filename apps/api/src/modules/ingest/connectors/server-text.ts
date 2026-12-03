// What a database said about a query it refused, sanitised (owner, 3 Dec 2026): "column s.tid does not exist, at
// character 131. Hint: Perhaps you meant to reference the column "k.tid"." tells a source admin what to fix where
// "The database refused the query (42703)." doesn't. Only a query's own error from the server carries it: never a
// connection, login, TLS or timeout error, never a driver's own failure (its text may name the host or the user).
//
// - Read per driver: PostgreSQL (Bun.SQL's PostgresError: `message`, `position`, `hint`), SQL Server (mssql's
//   RequestError: `number`, `message`, `lineNumber`), MySQL (mysql2: `sqlMessage`, `sqlState`) and Oracle (oracledb:
//   `ORA-nnnnn: …`, its first line). Never `detail`, `where`, `internalQuery`, mysql2's `sql`, mssql's `serverName`:
//   they quote row values, the SQL or the server.
// - Sanitised: control characters and runs of spaces become one space; the connection's host, user and password are
//   masked wherever they appear; a quoted span stays only when it is a name the database quotes ("column "k.tid"",
//   "Invalid column name 'tid'", "near the keyword 'FROM'", Oracle's ""S"."TID": invalid identifier") and looks like
//   one, else its content is masked (a value: "invalid input syntax for type integer: "***""); then every run of 6 or
//   more digits is masked (a card or account number in a name or anywhere else); at most SERVER_TEXT_MAX characters.
// - A position (PostgreSQL) or line (SQL Server) is told against the person's own query, not the SQL actually sent (the
//   query wrapped, `:keys` and `:business_date` bound): the drivers note the statement they sent on the error
//   (noteSent), and positionIn maps it back. A position outside the person's query is left out.
// Where it is shown: the answers of a source admin's or config maker's own actions (connection and query tests, the
// preview, Test on the sample, the lookup connection test). A pull's stored failure keeps the fixed sentence and the
// code only (any member of the space, or of a space the source is shared to, reads it); no log line carries it.

/** The most characters of a server's text shown, hint and position included. */
export const SERVER_TEXT_MAX = 300;
const MASK = "***";

/** Where a driver keeps the statement it sent on an error it throws: a symbol, so no log or JSON ever writes it. */
const SENT = Symbol("recon.sentSql");

/** `e` (a driver's error) noted with `sql`, the statement it sent; `e` itself, to throw again. */
export function noteSent(e: unknown, sql: string): unknown {
  if (e && typeof e === "object" && !(SENT in e)) {
    try { Object.defineProperty(e, SENT, { value: sql, enumerable: false, configurable: true }); } catch { /* a frozen error keeps no note */ }
  }
  return e;
}
function sentOf(e: unknown): string | null {
  const v = e && typeof e === "object" ? (e as Record<symbol, unknown>)[SENT] : null;
  return typeof v === "string" ? v : null;
}

/** The parts a server's error has: its message, a hint, a 1-based character position or a line in the SQL sent. */
type Parts = { message: string; hint: string | null; position: number | null; line: number | null };

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const int = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** SQLSTATE classes that aren't a query's: connection (08), login (28), database (3D), operator intervention (57). */
const NOT_A_QUERY = /^(08|28|3D|57)/;

/** The server's own parts of a query error, by driver; null for anything else (a connection, a driver's own failure). */
function partsOf(e: unknown): Parts | null {
  const o = (e ?? {}) as Record<string, unknown>;
  const name = typeof o.name === "string" ? o.name : "";
  // PostgreSQL (Bun.SQL): SQLSTATE in errno
  if (name === "PostgresError" && typeof o.errno === "string" && /^[0-9A-Z]{5}$/.test(o.errno)) {
    if (NOT_A_QUERY.test(o.errno)) return null;
    const message = str(o.message);
    return message ? { message, hint: str(o.hint), position: int(o.position), line: null } : null;
  }
  // SQL Server (mssql on tedious): the server's number, its message and line
  if (name === "RequestError" && typeof o.number === "number") {
    const info = (((o.originalError ?? {}) as Record<string, unknown>).info ?? {}) as Record<string, unknown>;
    const message = str(info.message) ?? str(o.message);
    return message ? { message, hint: null, position: null, line: int(o.lineNumber) ?? int(info.lineNumber) } : null;
  }
  // MySQL (mysql2): the server's message apart from the SQL it keeps in `sql`
  if (typeof o.sqlMessage === "string" && typeof o.sqlState === "string") {
    if (NOT_A_QUERY.test(o.sqlState)) return null;
    const message = str(o.sqlMessage);
    return message ? { message, hint: null, position: null, line: null } : null;
  }
  // Oracle (oracledb): "ORA-00904: "TID": invalid identifier" then a help line
  if (typeof o.code === "string" && /^ORA-\d{5}$/.test(o.code) && typeof o.message === "string") {
    const first = o.message.split("\n")[0]!.replace(/^ORA-\d{5}:\s*/, "");
    return first.trim() ? { message: first, hint: null, position: null, line: null } : null;
  }
  return null;
}

/**
 * A name the database quotes in its message: right after one of these words (a column, a table, "near the keyword") or
 * right before ": invalid identifier" (Oracle). Never after "value", "user", "login" or "principal".
 */
const NAME_BEFORE = new RegExp(`(?:^|[^\\p{L}\\p{N}_])(?:${[
  "column", "column name", "columns", "object", "object name", "relation", "table", "table or view", "view", "schema", "function", "procedure", "stored procedure",
  "aggregate", "type", "database", "identifier", "multi-part identifier", "alias", "index", "constraint", "sequence", "operator", "cursor", "field", "trigger",
  "collation", "near", "near the keyword", "at or near", "reference the column", "of relation", "in table",
].map((w) => w.replace(/ /g, "\\s+")).join("|")})\\s*$`, "iu");
const NAME_AFTER = /^\s*(?::\s*invalid identifier|is not a recognized)/i;
/** MySQL's clause names ("Unknown column 'x' in 'field list'"): words of its own, never a value. */
const CLAUSES = new Set(["field list", "where clause", "on clause", "order clause", "group statement", "having clause", "from clause"]);
/** One part of a name: a letter or `_` first, then letters, digits, `_`, `$`, `#`, `@`; dots between parts. */
const NAME = /^[\p{L}_#@][\p{L}\p{N}_$#@]{0,127}$/u;

/** `s` with every occurrence of `v` masked; `word`: only as a whole word. */
function maskValue(s: string, v: string, word: boolean): string {
  const esc = v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return s.replace(new RegExp(word ? `(?<![\\p{L}\\p{N}_])${esc}(?![\\p{L}\\p{N}_])` : esc, "giu"), MASK);
}

/**
 * `text` sanitised (see the file header): spaces, the connection's `redact` values (host and user as words of 2 or more
 * characters, a password of 4 or more anywhere), quoted values, digit runs of 6 or more; not yet capped.
 */
export function sanitizeServerText(text: string, redact: { host?: string; user?: string; password?: string } = {}): string {
  let s = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  for (const v of [redact.host, redact.user]) if (v && v.length >= 2) s = maskValue(s, v, true);
  if (redact.password && redact.password.length >= 4) s = maskValue(s, redact.password, false);
  let out = "";
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    // an apostrophe inside a word ("doesn't") is no quote
    const isQuote = ch === '"' || ch === "`" || (ch === "'" && !(/[\p{L}]/u.test(s[i - 1] ?? "") && /[\p{L}]/u.test(s[i + 1] ?? "")));
    if (!isQuote) { out += ch; i++; continue; }
    // the quoted span, its quote doubled inside it; a chain of quoted parts joined by dots ("S"."TID") is one name
    const parts: string[] = [];
    let j = i;
    let closed = true;
    for (;;) {
      let k = j + 1;
      let part = "";
      for (;;) {
        if (k >= s.length) { closed = false; break; }
        if (s[k] === ch && s[k + 1] === ch) { part += ch; k += 2; continue; }
        if (s[k] === ch) break;
        part += s[k];
        k++;
      }
      if (!closed) break;
      parts.push(part);
      j = k + 1;
      if (s[j] === "." && s[j + 1] === ch) { j++; continue; } // j at the next part's opening quote
      break;
    }
    if (!closed) { out += `${ch}${MASK}`; break; } // an unterminated quote: nothing after it is shown
    const names = parts.flatMap((p) => p.split("."));
    const isName = names.every((n) => NAME.test(n)) && (NAME_BEFORE.test(out) || NAME_AFTER.test(s.slice(j)));
    const isClause = parts.length === 1 && CLAUSES.has(parts[0]!.toLowerCase());
    out += isName || isClause ? s.slice(i, j) : parts.map(() => `${ch}${MASK}${ch}`).join(".");
    i = j;
  }
  return out.replace(/\d{6,}/g, MASK);
}

/** `s` cut to `max` characters, ending with "…" when cut. */
const cap = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

/** `s` ending with one full stop (none added after ? or !). */
const sentence = (s: string) => (/[.?!…]$/.test(s) ? s : `${s}.`);

/**
 * The 1-based character of `query` (the person's SELECT) that character `pos` of `sent` (what the driver sent: the
 * query wrapped, its `:name` parameters bound) stands for; null when it is outside the query or the query can't be
 * found in `sent` for sure. A position inside a bound parameter is that parameter's own.
 */
export function positionIn(sent: string, query: string, pos: number): number | null {
  const q = query.trim();
  if (!q || pos < 1 || pos > sent.length) return null;
  // the query's text between its parameters, found in order in what was sent
  const params = [...q.matchAll(/:[A-Za-z_][A-Za-z0-9_]*/g)].map((m) => ({ at: m.index, len: m[0].length }));
  const chunks: { q: number; len: number }[] = [];
  let from = 0;
  for (const p of params) { chunks.push({ q: from, len: p.at - from }); from = p.at + p.len; }
  chunks.push({ q: from, len: q.length - from });
  const first = q.slice(0, chunks[0]!.len);
  if (!first || sent.indexOf(first) < 0 || sent.indexOf(first) !== sent.lastIndexOf(first)) return null;
  let cursor = sent.indexOf(first);
  const at = pos - 1;
  for (const [n, c] of chunks.entries()) {
    const text = q.slice(c.q, c.q + c.len);
    const s = n === 0 ? cursor : text ? sent.indexOf(text, cursor) : cursor;
    if (s < 0) return null;
    if (at < s) return n === 0 ? null : params[n - 1]!.at + 1; // inside the parameter bound before this text
    if (at < s + c.len) return c.q + (at - s) + 1;
    cursor = s + c.len;
  }
  return null; // past the query: the wrapper's own text
}

/** The 1-based line of `query` that line `line` of `sent` stands for (no wrapper or bound parameter breaks a line); null when outside it. */
export function lineIn(sent: string, query: string, line: number): number | null {
  const q = query.trim();
  const start = q ? sent.indexOf(q.split(/:[A-Za-z_]/)[0]!) : -1;
  if (start < 0) return null;
  const before = sent.slice(0, start).split("\n").length - 1;
  const n = line - before;
  return n >= 1 && n <= q.split("\n").length ? n : null;
}

/**
 * The server's sanitised words about a query `e` it refused (see the file header), or null when `e` isn't a server's
 * query error. `query`: the person's own SELECT, to tell a position or line against it; `redact`: the connection's
 * host, user and password, masked wherever they appear.
 */
export function serverTextOf(e: unknown, o: { query?: string | undefined; redact?: { host?: string; user?: string; password?: string } | undefined } = {}): string | null {
  const p = partsOf(e);
  if (!p) return null;
  const message = sanitizeServerText(p.message, o.redact).replace(/[.\s]+$/, "");
  if (!message) return null;
  const sent = sentOf(e);
  const pos = p.position && sent && o.query ? positionIn(sent, o.query, p.position) : null;
  const multiLine = !!o.query && o.query.trim().includes("\n");
  const line = p.line && sent && o.query && multiLine ? lineIn(sent, o.query, p.line) : null;
  const where = pos ? `, at character ${pos}` : line ? `, at line ${line}` : "";
  const hint = p.hint ? sanitizeServerText(p.hint, o.redact) : "";
  return cap(`${sentence(message + where)}${hint ? ` Hint: ${sentence(hint)}` : ""}`, SERVER_TEXT_MAX);
}
