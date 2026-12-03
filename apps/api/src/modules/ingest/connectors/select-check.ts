// SELECT only, enforced in code (the owner's DWH rule, AGENTS.md §3; spec 2026-12-01 §5): a SELECT written by a person
// (a database source's own SELECT, a source lookup) is read token by token, the way its database will read it, before it
// is ever sent; anything this file can't read for sure is refused rather than guessed at.
//
// - Tokens: words, quoted identifiers ("…" everywhere but MySQL; […] on SQL Server; `…` on MySQL), string literals
//   ('…' with '' doubled; N'…' and X'…' too), numbers, `:name` parameters, operators and punctuation. Refused because
//   they can't be read safely: a comment (-- /* */ #), PostgreSQL's E'…', U&'…' and $tag$ … $tag$, Oracle's q'…', a
//   backslash inside a literal (PostgreSQL and MySQL may read it as an escape), a variable (@x), and anything unterminated.
// - Structure: one statement, starting with SELECT or WITH; no `;`; parentheses never close more than they opened and
//   end balanced; at the top level a SELECT only starts the statement or follows UNION / INTERSECT / EXCEPT / MINUS, so
//   SQL Server can't be handed a second statement without a `;`; each CTE of a WITH is itself a SELECT (or VALUES).
// - Words: none of DENIED (statements that write, change the schema or the session, run code, reach another server,
//   lock, wait) nor a function of DENIED_PREFIX (xp_, sp_, dblink, lo_, pg_advisory …), matched on whole tokens, quoted
//   identifiers included ([CREATE] counts), never inside a string.
// On SQL Server this check is the protection: only the checked SELECT is ever sent (the user's DWH rule: no BEGIN,
// ROLLBACK, SET or COMMIT either), with a read-only login recommended. PostgreSQL also runs it in a READ ONLY
// transaction (connectors/postgres.ts).
import { specError } from "./errors";

export type CheckDialect = "postgres" | "mysql" | "mssql" | "oracle";
export type Token = { kind: "word" | "qident" | "string" | "number" | "param" | "op" | "open" | "close" | "comma" | "dot"; text: string; start: number; end: number };

/**
 * Statement words and clauses that never belong in a plain SELECT, refused also inside a quoted name ([CREATE]). A word
 * that is also a common column name (comment, load, output, replace …) isn't listed: it can only start a statement,
 * and a second statement is refused on its own (checkSelect), as is everything it would need (INTO, SET, ;).
 */
const DENIED = new Set([
  "INSERT", "UPDATE", "DELETE", "MERGE", "UPSERT", "TRUNCATE", "DROP", "ALTER", "CREATE", "EXEC", "EXECUTE", "CALL", "GRANT", "REVOKE", "DENY", "INTO",
  "BACKUP", "RESTORE", "DBCC", "SHUTDOWN", "KILL", "OPENROWSET", "OPENQUERY", "OPENDATASOURCE", "OPENXML", "BULK", "DISABLE", "ENABLE", "WRITETEXT",
  "UPDATETEXT", "READTEXT", "RECEIVE", "SEND", "COMMIT", "BEGIN", "ROLLBACK", "SAVE", "SAVEPOINT", "SET", "DECLARE", "GO", "WAITFOR", "RECONFIGURE", "COPY",
  "PREPARE", "DEALLOCATE", "LISTEN", "NOTIFY", "UNLISTEN", "VACUUM", "REINDEX", "CHECKPOINT", "RAISERROR", "THROW", "REVERT", "SETUSER", "OUTFILE",
  "DUMPFILE", "UPDLOCK", "XLOCK", "TABLOCK", "TABLOCKX", "HOLDLOCK", "PAGLOCK", "SLEEP", "BENCHMARK", "GET_LOCK", "RELEASE_LOCK", "LOAD_FILE",
]);
/** Functions that act on the server, sleep, write, or run SQL text of their own: any word starting so (unquoted). */
const DENIED_PREFIX = [
  "XP_", "SP_", "DBLINK", "LO_", "PG_ADVISORY", "PG_TRY_ADVISORY", "PG_TERMINATE_BACKEND", "PG_CANCEL_BACKEND", "PG_RELOAD_CONF", "PG_ROTATE_LOGFILE", "PG_PROMOTE",
  "PG_SWITCH_WAL", "PG_CREATE_", "PG_DROP_", "PG_SLEEP", "PG_NOTIFY", "PG_READ_FILE", "PG_READ_BINARY_FILE", "PG_LS_", "PG_STAT_FILE", "PG_LOGICAL_",
  "PG_REPLICATION_", "PG_IMPORT_", "PG_FILE_", "SET_CONFIG", "NEXTVAL", "SETVAL", "TXID_CURRENT", "PG_CURRENT_XACT_ID", "QUERY_TO_XML", "CURSOR_TO_XML", "FN_XE_",
  "FN_TRACE_", "DBMS_", "UTL_",
];
/** Why a word is refused, or null; `quoted`: a quoted name, held to the statement words only. */
const denied = (word: string, quoted = false): string | null => {
  const w = word.toUpperCase();
  return DENIED.has(w) || (!quoted && DENIED_PREFIX.some((p) => w.startsWith(p))) ? w : null;
};

const refuse = (message: string): never => { throw specError(message); };
const NOT_READ = "The query has text it can't read safely";

/** `query` as tokens, or a spec error for what can't be read for sure (see the file header). */
export function tokenize(d: CheckDialect, query: string): Token[] {
  const q = query;
  const out: Token[] = [];
  let i = 0;
  const push = (kind: Token["kind"], start: number, end: number) => out.push({ kind, text: q.slice(start, end), start, end });
  /** A quoted run from `i` (its opening quote) to its closing `close`, `close` doubled inside it; the index after it. */
  const quoted = (open: number, close: string, what: string): number => {
    let j = open + 1;
    for (;;) {
      const k = q.indexOf(close, j);
      if (k < 0) refuse(`The query has ${what} that never ends.`);
      if (q[k + 1] === close) { j = k + 2; continue; }
      return k + 1;
    }
  };
  while (i < q.length) {
    const c = q[i]!, n = q[i + 1];
    if (/\s/.test(c)) { i++; continue; }
    if ((c === "-" && n === "-") || (c === "/" && n === "*") || (c === "#" && d === "mysql")) refuse("The query must have no comments (-- or /* */ or #).");
    if (c === "'") {
      const end = quoted(i, "'", "a text in quotes");
      if ((d === "postgres" || d === "mysql") && q.slice(i, end).includes("\\")) refuse(`${NOT_READ}: a backslash inside a text in quotes. Write the text without one.`);
      push("string", i, end); i = end; continue;
    }
    if (c === '"') {
      const end = quoted(i, '"', d === "mysql" ? "a text in quotes" : "a name in quotes");
      if (d === "mysql" && q.slice(i, end).includes("\\")) refuse(`${NOT_READ}: a backslash inside a text in quotes. Write the text without one.`);
      push(d === "mysql" ? "string" : "qident", i, end); i = end; continue;
    }
    if (c === "[" && d === "mssql") { const end = quoted(i, "]", "a name in brackets"); push("qident", i, end); i = end; continue; }
    if (c === "`" && d === "mysql") { const end = quoted(i, "`", "a name in backquotes"); push("qident", i, end); i = end; continue; }
    if (c === "$") refuse(`${NOT_READ}: $. Write the query without dollar quotes or $ names.`);
    if (c === "@") refuse(`${NOT_READ}: @. A plain SELECT uses no variables.`);
    if (c === "\\") refuse(`${NOT_READ}: a backslash.`);
    if (/[A-Za-z_\u0080-\uffff]/.test(c) || (c === "#" && d === "mssql")) { // SQL Server: #temp names
      // a prefixed literal: N'…' and X'…'/B'…' read as plain ones; E'…', U&'…' and Oracle's q'…' are refused
      if (n === "'" && /[NnXxBb]/.test(c)) { const end = quoted(i + 1, "'", "a text in quotes"); push("string", i, end); i = end; continue; }
      if (n === "'" && /[EeQq]/.test(c)) refuse(`${NOT_READ}: ${c}'…'. Write the text as a plain '…'.`);
      if ((c === "U" || c === "u") && n === "&") refuse(`${NOT_READ}: U&. Write the text as a plain '…'.`);
      let j = i + 1;
      while (j < q.length && /[A-Za-z0-9_$#\u0080-\uffff]/.test(q[j]!)) j++;
      push("word", i, j); i = j; continue;
    }
    if (/[0-9]/.test(c) || (c === "." && n !== undefined && /[0-9]/.test(n))) {
      let j = i + 1;
      while (j < q.length && /[0-9.eE]/.test(q[j]!)) j += q[j] === "e" || q[j] === "E" ? (/[+-]/.test(q[j + 1] ?? "") ? 2 : 1) : 1;
      push("number", i, j); i = j; continue;
    }
    if (c === ":" && n === ":") { push("op", i, i + 2); i += 2; continue; }
    if (c === ":" && n !== undefined && /[A-Za-z_]/.test(n)) {
      let j = i + 2;
      while (j < q.length && /[A-Za-z0-9_]/.test(q[j]!)) j++;
      push("param", i, j); i = j; continue;
    }
    if (c === "(") { push("open", i, i + 1); i++; continue; }
    if (c === ")") { push("close", i, i + 1); i++; continue; }
    if (c === ",") { push("comma", i, i + 1); i++; continue; }
    if (c === ".") { push("dot", i, i + 1); i++; continue; }
    if (c === ";") refuse("The query must be one SELECT, without ';'.");
    if (c === "[" || c === "]") { push("op", i, i + 1); i++; continue; } // an array subscript (PostgreSQL); SQL Server's names are read above
    if ("+-*/%=<>!|&^~?{}#".includes(c)) {
      let j = i + 1;
      while (j < q.length && "=<>!|&^~".includes(q[j]!)) j++;
      push("op", i, j); i = j; continue;
    }
    refuse(`${NOT_READ}: ${JSON.stringify(c)}.`);
  }
  return out;
}

const word = (t: Token | undefined, ...w: string[]) => t?.kind === "word" && w.includes(t.text.toUpperCase());
/** A quoted identifier's name, its quotes and doubled quotes taken off. */
const unquote = (t: Token) => t.text.slice(1, -1).replace(/""|\]\]|``/g, (m) => m[0]!);

/** The words that may come right before a top-level SELECT that isn't the statement's first (set operations). */
const BEFORE_SELECT = ["UNION", "INTERSECT", "EXCEPT", "MINUS", "ALL", "DISTINCT"];
/** What may follow a top-level WITH that isn't the statement's start: a table hint (…) or a clause word. */
const AFTER_WITH = ["ORDINALITY", "TIES", "TIME", "LOCAL", "CHECK", "ROLLUP", "CUBE", "NOWAIT", "RECURSIVE"];

/**
 * IT's SELECT trimmed, or a spec error: read by tokenize, then one statement starting with SELECT or WITH (WITH not on
 * SQL Server: it can't be a subquery, and every query here is read through one), balanced parentheses, no second
 * statement, every CTE a SELECT, and none of the DENIED words or functions.
 */
export function checkSelect(d: CheckDialect, query: string): string {
  const q = query.trim();
  const ts = tokenize(d, q);
  if (!word(ts[0], "SELECT", "WITH")) refuse("The query must start with SELECT or WITH.");
  if (d === "mssql" && word(ts[0], "WITH")) refuse("SQL Server can't run a WITH query as a subquery: write it as one SELECT.");
  let depth = 0;
  // the statement's own SELECT: the first token, or after a WITH the first one at the top level (after its parts)
  let main = word(ts[0], "SELECT");
  for (const [i, t] of ts.entries()) {
    if (t.kind === "open") depth++;
    if (t.kind === "close" && --depth < 0) refuse("The query closes a parenthesis it never opened.");
    const w = t.kind === "word" ? denied(t.text) : t.kind === "qident" ? denied(unquote(t), true) : null;
    if (w) refuse(`The query must be a plain SELECT: ${w} isn't allowed.`);
    if (depth === 0 && i > 0 && word(t, "SELECT")) {
      if (!main) main = true;
      else if (!word(ts[i - 1], ...BEFORE_SELECT)) refuse("The query must be one SELECT: a second statement isn't allowed.");
    }
    if (depth === 0 && i > 0 && word(t, "WITH") && ts[i + 1]?.kind !== "open" && !word(ts[i + 1], ...AFTER_WITH)) refuse("The query must be one SELECT: a second statement isn't allowed.");
  }
  if (depth !== 0) refuse("The query opens a parenthesis it never closes.");
  if (word(ts[0], "WITH")) checkCtes(ts);
  return q;
}

/** Each CTE of a WITH is a SELECT (or VALUES), and the statement after them is a SELECT. */
function checkCtes(ts: Token[]): void {
  let i = word(ts[1], "RECURSIVE") ? 2 : 1;
  for (;;) {
    i++; // the CTE's name
    if (ts[i]?.kind === "open") i = closing(ts, i) + 1; // its column list
    if (!word(ts[i], "AS")) refuse("The query's WITH must name each part, then AS ( SELECT … ).");
    i++;
    if (word(ts[i], "NOT")) i++;
    if (word(ts[i], "MATERIALIZED")) i++;
    if (ts[i]?.kind !== "open" || !word(ts[i + 1], "SELECT", "WITH", "VALUES")) refuse("Each part of the query's WITH must be a SELECT.");
    i = closing(ts, i) + 1;
    if (ts[i]?.kind === "comma") { i++; continue; }
    if (!word(ts[i], "SELECT")) refuse("After its WITH parts, the query must be a SELECT.");
    return;
  }
}
const closing = (ts: Token[], open: number): number => {
  let depth = 0;
  for (let i = open; i < ts.length; i++) {
    if (ts[i]!.kind === "open") depth++;
    if (ts[i]!.kind === "close" && --depth === 0) return i;
  }
  return refuse("The query opens a parenthesis it never closes.");
};

/** How often `:name` stands in the code of a checked query (a literal holding the text isn't the parameter). */
export const paramCount = (d: CheckDialect, q: string, name: string) => tokenize(d, q).filter((t) => t.kind === "param" && t.text === `:${name}`).length;

/** A checked query with each `:name` parameter token of `bind` replaced by what its function gives, in text order. */
export function bindParams(d: CheckDialect, q: string, bind: Record<string, () => string>): string {
  let out = "", at = 0;
  for (const t of tokenize(d, q)) {
    const f = t.kind === "param" ? bind[t.text.slice(1)] : undefined;
    if (!f) continue;
    out += q.slice(at, t.start) + f();
    at = t.end;
  }
  return out + q.slice(at);
}

/** Words that end a FROM's one table (its alias may stand before them). */
const AFTER_TABLE = ["WHERE", "GROUP", "ORDER", "HAVING", "LIMIT", "OFFSET", "FETCH", "WINDOW", "QUALIFY", "FOR"];
/** Words that join another table, or read a set of rows instead of a table, after a FROM's first one. */
const JOINS = ["JOIN", "INNER", "LEFT", "RIGHT", "FULL", "OUTER", "CROSS", "NATURAL", "APPLY", "LATERAL", "STRAIGHT_JOIN", "PIVOT", "UNPIVOT", "TABLESAMPLE"];

/**
 * The one table a checked SELECT reads (Count all rows, owner 3 Dec: "Rows in the table"): the name right after its
 * top-level FROM, as written (each part a word or a quoted name, `.` between), when the query has exactly one top-level
 * FROM naming exactly one table, with the SELECT that reads all of it (`query`, to count it); else why it can't be told, as a sentence. A subquery, a join, a list of tables, a
 * WITH, a set operation or a function in the FROM all answer why.
 */
export function fromTableOf(d: CheckDialect, query: string): { name: string; query: string } | { why: string } {
  const ts = tokenize(d, checkSelect(d, query));
  if (word(ts[0], "WITH")) return { why: "The query starts with WITH, so the table it reads can't be told." };
  let depth = 0;
  const froms: number[] = [];
  for (const [i, t] of ts.entries()) {
    if (t.kind === "open") depth++;
    if (t.kind === "close") depth--;
    if (depth !== 0) continue;
    if (word(t, "UNION", "INTERSECT", "EXCEPT", "MINUS")) return { why: "The query combines several SELECTs, so it reads more than one table." };
    if (word(t, "FROM")) froms.push(i);
  }
  if (froms.length !== 1) return { why: froms.length ? "The query has more than one FROM, so the table it reads can't be told." : "The query reads no table." };
  let i = froms[0]! + 1;
  const part = (t: Token | undefined) => t?.kind === "qident" || (t?.kind === "word" && !denied(t.text));
  if (ts[i]?.kind === "open") return { why: "The query reads a subquery, so the table it reads can't be told." };
  if (ts[i]?.kind === "param") return { why: "The query reads a parameter, not a table." };
  if (!part(ts[i])) return { why: "The table after the query's FROM can't be read." };
  const first = i;
  while (ts[i + 1]?.kind === "dot" && part(ts[i + 2])) i += 2;
  if (i - first > 4) return { why: "The table after the query's FROM can't be read." };
  const name = ts.slice(first, i + 1).map((t) => t.text).join("");
  i++;
  if (ts[i]?.kind === "open") return { why: "The query reads a function's rows, not a table." };
  // an alias: AS name, or a bare name that isn't a clause word
  if (word(ts[i], "AS")) i++;
  if (ts[i] && (ts[i]!.kind === "qident" || (ts[i]!.kind === "word" && !word(ts[i], ...AFTER_TABLE, ...JOINS, "WITH")))) i++;
  const next = ts[i];
  const found = { name, query: `SELECT * FROM ${name}` };
  if (!next) return found;
  if (next.kind === "comma" || word(next, ...JOINS)) return { why: "The query joins more than one table, so the table it reads can't be told." };
  if (word(next, ...AFTER_TABLE)) return found;
  return { why: "The query reads its table with options, so the table it reads can't be told." };
}
