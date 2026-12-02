// An import feed's mapping (spec §4.5): each target column from one CEL expression over `row` (the query's columns as
// text, NULL as ""), `code` (the row's code rule) and `out` (the columns mapped before it); a file feed's also over
// `file` (owner, 2 Dec: its File date, name, zip member and report date, FILE_MAPPING_VALUES), which a host feed's
// refuses. The ingest CEL rules hold (length, allowlist, type check); total helpers are added for this compiler only.
// A value "" is NULL.
import type { ImportCodeRules } from "@starterkit/shared/contracts/imports";
import { FILE_MAPPING_VALUES, type FeedKind, type FileMappingKey, fileRef } from "@starterkit/shared/import-files";
import { celCompiler, type Compiled, type ExtraFunction, runCompiled } from "../ingest";

const realYmd = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
const ymd = (y: number, m: number, d: number) => (realYmd(y, m, d) ? `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : "");

/**
 * `s` read with `fmt` (ddMMyy = 20yy, ddMMyyyy, yyyyMMdd, yyyy-MM-dd) as YYYY-MM-DD; "" when it isn't a real date.
 * Several formats separated by `|` are tried in order (import-biller's date_value("%Y%m%d", …)).
 */
export function parseDate(s: string, fmt: string): string {
  if (fmt.includes("|")) {
    for (const f of fmt.split("|")) { const v = parseDate(s, f); if (v) return v; }
    return "";
  }
  const v = s.trim();
  const m = {
    ddMMyy: /^(\d{2})(\d{2})(\d{2})$/, ddMMyyyy: /^(\d{2})(\d{2})(\d{4})$/, yyyyMMdd: /^(\d{4})(\d{2})(\d{2})$/, "yyyy-MM-dd": /^(\d{4})-(\d{2})-(\d{2})$/,
  }[fmt]?.exec(v);
  if (!m) return "";
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (fmt === "ddMMyy") return ymd(2000 + c, b, a);
  if (fmt === "ddMMyyyy") return ymd(c, b, a);
  return ymd(a, b, c);
}

/** YYYY-MM-DD `n` days later (earlier when negative); "" when `s` isn't a real date. */
export function addDays(s: string, n: number): string {
  if (parseDate(s, "yyyy-MM-dd") === "") return "";
  return new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * A decimal string with its point moved `n` places (exact, no float): scale("5000000", -2) = "50000.00", as Python's
 * Decimal(int).scaleb(-2); a negative `n` keeps |n| decimals. "" when `s` isn't a number.
 */
export function scale(s: string, n: number): string {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(s.trim());
  if (!m || !Number.isInteger(n)) return "";
  // value = digits × 10^-frac; moved: digits × 10^(n - frac), written with max(0, frac - n) decimals
  const frac = (m[3] ?? "").length;
  const digits = (m[2]! + (m[3] ?? "")).replace(/^0+(?=\d)/, "");
  const decimals = frac - n;
  const out = decimals <= 0 ? (digits === "0" ? "0" : digits + "0".repeat(-decimals))
    : `${digits.padStart(decimals + 1, "0").slice(0, -decimals)}.${digits.padStart(decimals + 1, "0").slice(-decimals)}`;
  return m[1] === "-" && /[1-9]/.test(out) ? `-${out}` : out;
}

/**
 * `s` read with `fmt` (HHmmss, HH:mm:ss) as HH:MM:SS; "" when it isn't a time of day. Several formats separated by `|`
 * are tried in order (import-biller's time_value("%H:%M:%S", "%H%M%S")).
 */
export function parseTime(s: string, fmt: string): string {
  if (fmt.includes("|")) {
    for (const f of fmt.split("|")) { const v = parseTime(s, f); if (v) return v; }
    return "";
  }
  const m = fmt === "HHmmss" ? /^(\d{2})(\d{2})(\d{2})$/.exec(s.trim()) : fmt === "HH:mm:ss" ? /^(\d{2}):(\d{2}):(\d{2})$/.exec(s.trim()) : null;
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59 || Number(m[3]) > 59) return "";
  return `${m[1]}:${m[2]}:${m[3]}`;
}

/**
 * An amount written as digits only, with `implied` decimals (import-biller's digits_amount: "100000000" with 2 →
 * "1000000.00"); "" for "" (NULL). Anything else (a separator, a sign: the sender's format changed) is answered as it
 * is, so the numeric column's check refuses the row and the date fails rather than a guessed amount loading.
 */
export function digitsAmount(s: string, implied: number): string {
  if (s === "") return "";
  if (!/^\d+$/.test(s) || !Number.isInteger(implied) || implied < 0 || implied > 18) return s;
  return scale(s, -implied);
}

/** `s` without a leading `prefix` (any letter case), else `s` as it is. */
export const stripPrefix = (s: string, prefix: string): string => (s.toUpperCase().startsWith(prefix.toUpperCase()) ? s.slice(prefix.length) : s);

const EXTRA: Record<string, ExtraFunction> = {
  parse_date: { signature: "parse_date(string, string): string", run: parseDate as ExtraFunction["run"] },
  add_days: { signature: "add_days(string, int): string", run: addDays as ExtraFunction["run"] },
  scale: { signature: "scale(string, int): string", run: scale as ExtraFunction["run"] },
  parse_time: { signature: "parse_time(string, string): string", run: parseTime as ExtraFunction["run"] },
  strip_prefix: { signature: "strip_prefix(string, string): string", run: stripPrefix as ExtraFunction["run"] },
  digits_amount: { signature: "digits_amount(string, int): string", run: digitsAmount as ExtraFunction["run"] },
};

/**
 * What a file feed's row is read with besides its columns (`file.<key>`): each text, "" (NULL) when the file has none:
 * `member` outside a zip, `reportDate` without a report date in its header.
 */
export type FileValues = Record<FileMappingKey, string>;

const ROW_VARS = [["row", "map"], ["code", "map"], ["out", "map"]] as const;
/** `file` is a record of its keys only: `file.dat` is refused when the mapping is compiled (saved, previewed, run). */
const FILE_SCHEMA = Object.fromEntries(FILE_MAPPING_VALUES.map((v) => [v.key, "string"]));
const hostCompiler = celCompiler(ROW_VARS, EXTRA);
const fileCompiler = celCompiler([...ROW_VARS, ["file", FILE_SCHEMA]], EXTRA);
const refs = FILE_MAPPING_VALUES.map((v) => fileRef(v.key));
const FILE_KEYS = `${refs.slice(0, -1).join(", ")} and ${refs.at(-1)}`;

/**
 * Compiles one mapping expression of a `kind` feed, or says why it is refused: a file value
 * that doesn't exist names the ones that do; `file` in a host feed's mapping says it is a file feed's.
 */
export function compileMapping(expr: string, kind: FeedKind): Compiled | { error: string } {
  const c = (kind === "file" ? fileCompiler : hostCompiler)(expr);
  if (!("error" in c)) return c;
  if (kind === "file") {
    const key = /No such key: (\S+)/.exec(c.error)?.[1];
    return key ? { error: `file has no value ${key}: a file feed's mapping reads ${FILE_KEYS}` } : c;
  }
  return /Unknown variable: file\b/.test(c.error) ? { error: `${FILE_KEYS} are read only in a file feed's mapping: a host feed's rows come from the DWH, not a file` } : c;
}

export type CompiledMapping = { column: string; run: Compiled | null }[];

/** Every expression of a `kind` feed's mapping compiled (an empty one is NULL); the first refusal as `{ column, error }`. */
export function compileAll(mapping: readonly { column: string; expr: string }[], kind: FeedKind): CompiledMapping | { column: string; error: string } {
  const out: CompiledMapping = [];
  for (const m of mapping) {
    if (m.expr.trim() === "") { out.push({ column: m.column, run: null }); continue; }
    const c = compileMapping(m.expr, kind);
    if ("error" in c) return { column: m.column, error: c.error };
    out.push({ column: m.column, run: c });
  }
  return out;
}

export type Raw = Record<string, string | null>;
export type Mapped = { values: Record<string, string | null> } | { unmapped: string } | { error: string };

/**
 * One source row mapped. The code rule first (import-host's gate: a code without a rule, or not verified, can't be
 * loaded and fails its date), then each column in order; a runtime failure names its column. `file`: a file feed's
 * row's file values (a mapping compiled for a file feed reads them; a host feed's has none).
 */
export function mapRow(raw: Raw, rules: ImportCodeRules | null | undefined, mapping: CompiledMapping, file?: FileValues | null): Mapped {
  const row = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v ?? ""]));
  let code: Record<string, string> = { source_type: "", transaction_type: "" };
  if (rules) {
    const value = (row[rules.column] ?? "").trim();
    const rule = rules.rules.find((r) => r.code === value);
    if (!rule) return { unmapped: `${rules.column} ${value || "(empty)"} has no rule` };
    if (!rule.verified) return { unmapped: `${rules.column} ${value} is not verified yet: check the mapping on these rows, then mark it verified` };
    code = { source_type: rule.sourceType, transaction_type: rule.transactionType };
  }
  const values: Record<string, string | null> = {};
  const out: Record<string, string> = {};
  for (const m of mapping) {
    let v: string | null = null;
    if (m.run) {
      const r = runCompiled(m.run, file ? { row, code, out, file } : { row, code, out });
      if (!r.ok) return { error: `${m.column}: ${r.reason}` };
      v = r.value === null || r.value === undefined ? null : String(r.value);
    }
    values[m.column] = v === "" ? null : v;
    out[m.column] = v ?? "";
  }
  return { values };
}

/** A file's values for its rows: `member` and `reportDate` "" (NULL) when there is none. */
export const fileValues = (o: { date: string; name: string; member?: string | null; reportDate?: string | null }): FileValues =>
  ({ date: o.date, name: o.name, member: o.member ?? "", reportDate: o.reportDate ?? "" });
