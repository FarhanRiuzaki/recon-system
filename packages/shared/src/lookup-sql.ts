// What a lookup's SQL names (spec docs/superpowers/specs/2026-12-01-source-lookups-design.md §3), read for the wizard: the
// `:keys` columns it reads (`k.<name>`, the keys to send) and the names of its top-level SELECT list (the columns it
// brings). A suggestion only, never a check: it reads leniently (a comment is skipped, an unterminated text runs to the
// end) and refuses nothing. SELECT only is enforced by the API alone (apps/api/src/modules/ingest/connectors/
// select-check.ts), at every save and before every run; nothing here weakens or replaces it. The tokens follow that
// file's kinds, for both lookup engines at once ("…" and […] names).
import { KEY_NO, KEYS_PLACEHOLDER } from "./lookups";

type Tok = { kind: "word" | "qident" | "string" | "number" | "param" | "op" | "open" | "close" | "comma" | "dot"; text: string };

/** Zero-width characters a paste brings (zero-width space and joiners, word joiner, byte-order mark, soft hyphen). */
const ZERO_WIDTH = /[\u00AD\u180E\u200B-\u200D\u2060-\u2064\uFEFF]/u;

/** `q` as tokens, leniently: comments are skipped, anything unterminated ends the text. */
function tokens(q: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  /** The index after a run quoted by `close` from `open` (doubled `close` inside), or the end. */
  const quoted = (open: number, close: string): number => {
    let j = open + 1;
    for (;;) {
      const k = q.indexOf(close, j);
      if (k < 0) return q.length;
      if (q[k + 1] === close) { j = k + 2; continue; }
      return k + 1;
    }
  };
  while (i < q.length) {
    const c = q[i]!, n = q[i + 1];
    if (/\s/.test(c) || ZERO_WIDTH.test(c)) { i++; continue; } // a zero-width character is no part of a name here
    if (c === "-" && n === "-") { const e = q.indexOf("\n", i); i = e < 0 ? q.length : e; continue; }
    if (c === "/" && n === "*") { const e = q.indexOf("*/", i + 2); i = e < 0 ? q.length : e + 2; continue; }
    const push = (kind: Tok["kind"], end: number) => { out.push({ kind, text: q.slice(i, end) }); i = end; };
    if (c === "'") { push("string", quoted(i, "'")); continue; }
    if (c === '"') { push("qident", quoted(i, '"')); continue; }
    if (c === "[") { push("qident", quoted(i, "]")); continue; }
    if (/[A-Za-z_\u0080-\uffff#]/.test(c)) {
      if (n === "'" && /[NnXxBbEe]/.test(c)) { const start = i; i++; const end = quoted(i, "'"); out.push({ kind: "string", text: q.slice(start, end) }); i = end; continue; }
      let j = i + 1;
      while (j < q.length && /[A-Za-z0-9_$#\u0080-\uffff]/.test(q[j]!) && !ZERO_WIDTH.test(q[j]!)) j++;
      push("word", j); continue;
    }
    if (/[0-9]/.test(c) || (c === "." && n !== undefined && /[0-9]/.test(n))) {
      let j = i + 1;
      while (j < q.length && /[0-9.eE]/.test(q[j]!)) j++;
      push("number", j); continue;
    }
    if (c === ":" && n !== undefined && /[A-Za-z_]/.test(n)) {
      let j = i + 2;
      while (j < q.length && /[A-Za-z0-9_]/.test(q[j]!)) j++;
      push("param", j); continue;
    }
    if (c === "(") { push("open", i + 1); continue; }
    if (c === ")") { push("close", i + 1); continue; }
    if (c === ",") { push("comma", i + 1); continue; }
    if (c === ".") { push("dot", i + 1); continue; }
    let j = i + 1;
    while (j < q.length && "=<>!|&^~:".includes(q[j]!)) j++;
    push("op", j);
  }
  return out;
}

const isName = (t: Tok | undefined): t is Tok => t?.kind === "word" || t?.kind === "qident";
const isWord = (t: Tok | undefined, ...w: string[]) => t?.kind === "word" && w.includes(t.text.toUpperCase());
/** A name as the lookup reads it: quotes off (doubled quotes undone), lower case (answers are matched in lower case). */
const nameOf = (t: Tok) => (t.kind === "qident" ? t.text.slice(1, -1).replace(/""|\]\]/g, (m) => m[0]!) : t.text).toLowerCase();

/** Words that end a table reference instead of naming its alias (`FROM :keys k JOIN …`, `FROM :keys WHERE …`). */
const CLAUSE = new Set([
  "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "OUTER", "ON", "WHERE", "GROUP", "ORDER", "HAVING", "UNION", "INTERSECT", "EXCEPT", "LIMIT", "OFFSET",
  "FETCH", "WINDOW", "APPLY", "USING", "NATURAL", "LATERAL", "FOR", "OPTION",
]);
/** Words a SELECT item may end with that are no alias of their own (`CASE … END`, `x IS NULL`). */
const NOT_ALIAS = new Set(["END", "NULL", "TRUE", "FALSE", "ASC", "DESC", "DISTINCT", "ALL", "AND", "OR", "NOT", "IS", "THEN", "ELSE", "WHEN", "CASE", "AS"]);

/** The alias `:keys` goes by in `ts` (`FROM :keys k`, `:keys AS k`), else `k`. */
function keysAlias(ts: Tok[]): string {
  const at = ts.findIndex((t) => t.kind === "param" && t.text.toLowerCase() === KEYS_PLACEHOLDER);
  if (at < 0) return "k";
  let next = ts[at + 1];
  if (isWord(next, "AS")) next = ts[at + 2];
  return isName(next) && !(next.kind === "word" && CLAUSE.has(next.text.toUpperCase())) ? nameOf(next) : "k";
}

/** The name a SELECT item gives its column (`x AS name`, `x name`, `t.name`, `name`, SQL Server's `name = x`), or null. */
function itemName(item: Tok[]): string | null {
  const last = item.at(-1);
  if (!isName(last)) return null;
  if (item.length >= 3 && isName(item[0]) && item[1]?.kind === "op" && item[1].text === "=") return nameOf(item[0]);
  if (item.length === 1) return nameOf(last);
  const prev = item.at(-2)!;
  if (isWord(prev, "AS")) return nameOf(last);
  if (prev.kind === "dot") {
    // `t.name` or `schema.t.name`: a plain column, named as it is
    return item.every((t, i) => (i % 2 === 0 ? isName(t) : t.kind === "dot")) ? nameOf(last) : null;
  }
  if (last.kind === "word" && NOT_ALIAS.has(last.text.toUpperCase())) return null;
  // an alias without AS: after a name, a closing parenthesis, a text or a number (`MAX(t.x) x`, `t.x name`)
  return ["word", "qident", "close", "string", "number"].includes(prev.kind) ? nameOf(last) : null;
}

/**
 * What `query` names: `keys`, the `:keys` columns it reads (`k.<name>`, `k` being the alias `:keys` goes by), in the
 * order they first stand, without `_k`; `columns`, the names of the top-level SELECT list in order, without `_k` (null
 * when no SELECT list is read yet); `unnamed`, how many items of that list have no name of their own (`*`, an
 * expression without AS).
 */
export function lookupSqlOutline(query: string): { keys: string[]; columns: string[] | null; unnamed: number } {
  const ts = tokens(query);
  const alias = keysAlias(ts);
  const keys: string[] = [];
  ts.forEach((t, i) => {
    const col = ts[i + 2];
    if (!isName(t) || nameOf(t) !== alias || ts[i + 1]?.kind !== "dot" || !isName(col) || ts[i - 1]?.kind === "dot") return;
    const n = nameOf(col);
    if (n !== KEY_NO && !keys.includes(n)) keys.push(n);
  });
  // the statement's own SELECT: the first at the top level (a WITH's parts sit inside parentheses)
  let depth = 0, start = -1;
  for (const [i, t] of ts.entries()) {
    if (t.kind === "open") depth++;
    else if (t.kind === "close") depth--;
    else if (depth === 0 && isWord(t, "SELECT")) { start = i + 1; break; }
  }
  if (start < 0) return { keys, columns: null, unnamed: 0 };
  let i = start;
  while (isWord(ts[i], "DISTINCT", "ALL")) i++;
  if (isWord(ts[i], "TOP")) {
    i++;
    if (ts[i]?.kind === "open") { let d = 0; do { if (ts[i]!.kind === "open") d++; if (ts[i]!.kind === "close") d--; i++; } while (i < ts.length && d > 0); } else i++;
    if (isWord(ts[i], "PERCENT")) i++;
    if (isWord(ts[i], "WITH") && isWord(ts[i + 1], "TIES")) i += 2;
  }
  const items: Tok[][] = [[]];
  depth = 0;
  for (; i < ts.length; i++) {
    const t = ts[i]!;
    if (depth === 0 && isWord(t, "FROM", "INTO", "WHERE", "UNION", "INTERSECT", "EXCEPT", "GROUP", "ORDER")) break;
    if (t.kind === "open") depth++;
    if (t.kind === "close") depth--;
    if (depth === 0 && t.kind === "comma") { items.push([]); continue; }
    items.at(-1)!.push(t);
  }
  const columns: string[] = [];
  let unnamed = 0;
  for (const item of items) {
    if (!item.length) continue;
    const n = itemName(item);
    if (n === null) unnamed++;
    else if (n !== KEY_NO && !columns.includes(n)) columns.push(n);
  }
  return { keys, columns, unnamed };
}
