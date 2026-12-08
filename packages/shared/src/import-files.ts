// Import file feeds (docs/superpowers/specs/2026-12-01-import-file-feeds-design.md, stage 1): the names, limits and rules
// a form or a screen needs as values, zod-free for client code. A file feed reads one MIS date's file from an FTP or SFTP
// server, at a path made from the date, and loads it through the shared engine (stg table, mapping, history, revisions).

/** What a feed reads: the DWH through the host connection, or a file from its own FTP / SFTP server. */
export const FEED_KINDS = ["db_host", "file"] as const;
export type FeedKind = (typeof FEED_KINDS)[number];

/** A file feed's server. */
export const FILE_ENGINES = ["ftp", "sftp"] as const;
export type FileEngine = (typeof FILE_ENGINES)[number];
export const FILE_ENGINE_LABEL: Record<FileEngine, string> = { ftp: "FTP", sftp: "SFTP" };
export const FILE_DEFAULT_PORT: Record<FileEngine, number> = { ftp: 21, sftp: 22 };

/**
 * A file feed's staging table: `stg_<name>`, lower case words joined by `_`, at most 63 characters (written by the user,
 * owner 1 Dec; a host feed's stays `stg_<biller>_host`). The billers' tables (`stg_kai_biller`) fit it.
 */
export const STG_FILE_TABLE_NAME = /^(?=.{1,63}$)stg_[a-z0-9]+(_[a-z0-9]+)*$/;

/** A column of a read file, as its header names it or the reader does (`col_01`); the mapping reads it as `row.<name>` or `row["<name>"]`. */
export const FILE_COLUMN_NAME = /^[^\u0000-\u001f"\\]{1,128}$/;
/** Columns a file's format may name. */
export const FILE_COLUMNS_MAX = 500;
/** The longest path template. */
export const FILE_PATH_MAX = 1024;
/**
 * A file feed's batch date is its File date: the date written in the file's name (owner, 1 Dec: no offset from another
 * date). It is due `due.days` days after it (0 to FILE_DUE_DAYS_MAX, default 1: the billers' file of D arrives on D + 1;
 * 0 = on D itself, owner 2 Dec: MERCHTXNR's file named 02122026 arrives on 2 Dec, holding 1 Dec's transactions).
 */
export const FILE_DUE_DAYS_MIN = 0;
export const FILE_DUE_DAYS_MAX = 7;
export const FILE_DUE_DAYS_DEFAULT = 1;

/** Whether a feed's batch date D is due on D itself: a file feed with `due.days` 0. A host feed's MIS date never is. */
export const dueOnItsDate = (spec: { kind: FeedKind; due: { time: string; days?: number } }): boolean => spec.kind === "file" && spec.due.days === 0;

/**
 * The newest batch date a feed has on `today` (YYYY-MM-DD, Asia/Jakarta): today for a feed due on its own date
 * (dueOnItsDate), else yesterday. Runs, the scheduler's pending dates, the calendar and Monitoring all stop at it.
 */
export function latestBatchDate(spec: { kind: FeedKind; due: { time: string; days?: number } }, today: string): string {
  if (dueOnItsDate(spec)) return today;
  return new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/** What a feed's batch date is called: a host feed's MIS date (the DWH's), a file feed's File date (the date in its file name). */
export type BatchDateTerm = { label: string; lower: string; plural: string };
export function batchDateTerm(kind: FeedKind | null | undefined): BatchDateTerm {
  return kind === "file" ? { label: "File date", lower: "file date", plural: "file dates" } : { label: "MIS date", lower: "MIS date", plural: "MIS dates" };
}
/** Seconds between the two looks at a file's size (it is ready when the size held); 0 = one look. */
export const FILE_READY_SECONDS = 60;
export const FILE_READY_SECONDS_MAX = 900;
/** A file name pattern's length and its `*`s at most (each `*` is matched in linear time, nameMatches). */
export const FILE_NAME_PATTERN_MAX = 255;
export const FILE_NAME_STARS_MAX = 4;
/** Files a folder listing answers at most (Test connection, the Location step). */
export const FILE_LIST_MAX = 200;

/** How a mapping reads a column of the file: `row.col_01`, or `row["Ref ID"]` for a name that isn't an identifier. */
export const rowRef = (column: string): string => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(column) ? `row.${column}` : `row[${JSON.stringify(column)}]`);

// ---- The location of a date's file (spec §5).

/** The date parts a token may hold, longest first (`yyyy` before `yy`). */
const PARTS = ["yyyy", "yy", "MM", "dd"] as const;
/** A token: date parts with `-`, `_` or `.` between them, e.g. {yyyyMMdd}, {ddMMyy}, {yyyy-MM-dd}. */
const TOKEN = /\{([^{}]*)\}/g;
const TOKEN_BODY = /^(yyyy|yy|MM|dd|[-_.])+$/;
const DATE_PART = /yyyy|yy|MM|dd/;

/** Why a path template can't be used, or null: tokens of date parts only, `*` only in the file name, no `..`, no control characters. */
export function locationProblem(path: string): string | null {
  const p = path.trim();
  if (!p) return "Enter the path of the file.";
  if (p.length > FILE_PATH_MAX) return `Keep the path under ${FILE_PATH_MAX} characters.`;
  if (/[\u0000-\u001f\\]/.test(p)) return "The path has a character a server path can't hold (a control character or a backslash).";
  if (p.endsWith("/")) return "End the path with the file's name.";
  const segments = p.split("/");
  if (segments.some((s) => s === "." || s === "..")) return "The path can't step out of a folder (.. or .).";
  for (const m of p.matchAll(TOKEN)) if (!TOKEN_BODY.test(m[1]!) || !DATE_PART.test(m[1]!)) return `{${m[1]}} isn't a date token. Use parts like {yyyyMMdd}, {ddMMyyyy}, {ddMMyy} or {yyMMdd}.`;
  if (/[{}]/.test(p.replace(TOKEN, ""))) return "A { or } isn't closed.";
  if (segments.slice(0, -1).some((s) => s.includes("*"))) return "A * may stand only in the file's name, not in a folder.";
  const name = segments.at(-1)!;
  if (name.length > FILE_NAME_PATTERN_MAX) return `Keep the file's name under ${FILE_NAME_PATTERN_MAX} characters.`;
  if ((name.match(/\*/g)?.length ?? 0) > FILE_NAME_STARS_MAX) return `Use at most ${FILE_NAME_STARS_MAX} * in the file's name.`;
  // a token's text next to a dot could still make a "." or ".." folder: checked on what a date resolves to
  if (resolveLocation(p, "2026-01-01").path.split("/").some((s) => s === "." || s === "..")) return "The path can't step out of a folder (.. or .).";
  return null;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
/** `date` (YYYY-MM-DD) moved by `days`. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** A token's text for `date` (YYYY-MM-DD). */
function tokenText(body: string, date: string): string {
  const [y, m, d] = date.split("-") as [string, string, string];
  let out = "";
  for (let i = 0; i < body.length;) {
    const part = PARTS.find((x) => body.startsWith(x, i));
    if (!part) { out += body[i]; i += 1; continue; }
    out += part === "yyyy" ? y : part === "yy" ? y.slice(2) : part === "MM" ? pad(Number(m)) : pad(Number(d));
    i += part.length;
  }
  return out;
}

/** A location resolved for one File date: that date, its folder, the file name (with any `*`) and the whole path. */
export type ResolvedLocation = { fileDate: string; folder: string; name: string; path: string };

/** The template's tokens filled with the File date. */
export function resolveLocation(template: string, fileDate: string): ResolvedLocation {
  const path = template.trim().replace(TOKEN, (_, body: string) => tokenText(body, fileDate));
  const cut = path.lastIndexOf("/");
  return { fileDate, folder: cut < 0 ? "." : cut === 0 ? "/" : path.slice(0, cut), name: path.slice(cut + 1), path };
}

/**
 * Whether a file name matches a name pattern whose `*` stands for any run of characters (letter case ignored, as
 * import-biller). Two pointers and the last `*` to fall back to, no regular expression: linear in the name's length times
 * the pattern's, whatever either holds (no pattern can make it backtrack).
 */
export function nameMatches(pattern: string, name: string): boolean {
  const p = pattern.toLowerCase(), n = name.toLowerCase();
  let i = 0, j = 0, star = -1, from = 0;
  while (j < n.length) {
    if (i < p.length && p[i] !== "*" && p[i] === n[j]) { i += 1; j += 1; continue; }
    if (i < p.length && p[i] === "*") { star = i; from = j; i += 1; continue; }
    if (star < 0) return false;
    i = star + 1;
    from += 1;
    j = from;
  }
  while (i < p.length && p[i] === "*") i += 1;
  return i === p.length;
}

// ---- Packages (spec §6, stage 3): one zip per File date at the location; each feed takes its members by a name pattern.

/** How many of the matching members a feed takes: exactly one (one file → one table) or every one (many files → one table). */
export const ZIP_TAKE = ["one", "all"] as const;
export type ZipTake = (typeof ZIP_TAKE)[number];
/** A zip's password at most (stored encrypted with the feed's server secret, never answered). */
export const ZIP_PASSWORD_MAX = 256;
/** Members a zip may list at most (more: refused before anything is read). */
export const ZIP_MEMBERS_MAX = 1000;
/** A member's uncompressed bytes over its compressed ones at most, past its first megabyte: more is a zip bomb. */
export const ZIP_RATIO_MAX = 500;
/** A member name a screen or a sample names at most (a longer one is refused by the reader). */
export const ZIP_MEMBER_NAME_MAX = 1024;
/** A check keeps the first this many members it read (their count beside them). */
export const ZIP_MEMBERS_KEPT = 200;
/** The system column a package feed's rows carry: the name of the member each row was read from. */
export const SOURCE_MEMBER = "source_member";
/** The history row's file name for a package's members at most (import_file_history.file_name); the check row lists them all. */
const PACKAGE_NAME_MAX = 1000;

/** Why a member name pattern can't be used, or null: date tokens as in a path, `*` for an unknown part, no control character or backslash, never a path out of the zip. */
export function memberPatternProblem(pattern: string): string | null {
  const p = pattern.trim();
  if (!p) return "Enter the name of the member the feed reads.";
  if (p.length > FILE_NAME_PATTERN_MAX) return `Keep the member's name under ${FILE_NAME_PATTERN_MAX} characters.`;
  if (/[\u0000-\u001f\\]/.test(p)) return "The member's name has a character a zip name can't hold (a control character or a backslash).";
  if (p.startsWith("/") || p.split("/").some((s) => s === "." || s === "..")) return "A member's name is a name inside the zip, never a path out of it (no leading /, no .. or .).";
  for (const m of p.matchAll(TOKEN)) if (!TOKEN_BODY.test(m[1]!) || !DATE_PART.test(m[1]!)) return `{${m[1]}} isn't a date token. Use parts like {yyyyMMdd}, {ddMMyyyy}, {ddMMyy} or {yyMMdd}.`;
  if (/[{}]/.test(p.replace(TOKEN, ""))) return "A { or } isn't closed.";
  if ((p.match(/\*/g)?.length ?? 0) > FILE_NAME_STARS_MAX) return `Use at most ${FILE_NAME_STARS_MAX} * in the member's name.`;
  return null;
}

/** A member name pattern's date tokens filled with the File date. */
export const resolveMember = (pattern: string, fileDate: string): string => pattern.trim().replace(TOKEN, (_, body: string) => tokenText(body, fileDate));

/** Whether a file name is a zip's (a nested zip is refused, and a sample picked on the computer is read as a package). */
export const isZipName = (name: string): boolean => /\.zip$/i.test(name.trim());

/**
 * The file name a package's version records in history (import_file_history.file_name, as the history rows of a plain
 * file name its file): the zip's name and the members read, "PKG.zip: A.TXT, B.TXT", cut with "(+N more)" past 1,000
 * characters (the date's check lists every member).
 */
export function packageFileName(zip: string, members: readonly string[]): string {
  const full = `${zip}: ${members.join(", ")}`;
  if (full.length <= PACKAGE_NAME_MAX) return full;
  const kept: string[] = [];
  for (const m of members) {
    const next = `${zip}: ${[...kept, m].join(", ")} (+${members.length - kept.length - 1} more)`;
    if (next.length > PACKAGE_NAME_MAX) break;
    kept.push(m);
  }
  return `${zip}: ${kept.join(", ")}${kept.length ? " " : ""}(+${members.length - kept.length} more)`;
}

/** The default history source of a file feed named `name`: its first word in upper case + _FILE ("BPJS files" → BPJS_FILE). */
export function defaultFileHistorySource(name: string): string {
  const w = (name.trim().split(/\s+/)[0] ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^[A-Z]/.test(w) ? `${w}_FILE` : "";
}

/**
 * What a file feed's mapping reads besides the row (owner, 2 Dec): `file.<key>`, each a text value like `row`'s, ""
 * (loaded as NULL) when the file has none. A host feed's mapping has no `file`. The list the API's compiler declares and
 * the Table and mapping screen offers, one line each.
 */
export const FILE_MAPPING_VALUES = [
  { key: "date", label: "File date", text: "The date the file is loaded for, as YYYY-MM-DD." },
  { key: "name", label: "File name", text: "The file's name on the server; for a zip, the zip's name." },
  { key: "member", label: "Zip member", text: "The name of the zip member the row was read from; empty when the file isn't a zip." },
  { key: "reportDate", label: "Report date", text: "The date printed in a print report's header (Report date under Read the file); empty when there is none." },
] as const;
export type FileMappingKey = (typeof FILE_MAPPING_VALUES)[number]["key"];
/** The expression that reads a file value (`file.date`). */
export const fileRef = (key: FileMappingKey): string => `file.${key}`;

/** A host key as OpenSSH prints it: SHA256:<base64 without padding>. */
export const HOST_KEY_FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/;

// ---- The three billers import-biller loads today (spec §12), as file feeds: the same history source and table, so the
// dates it loaded count as loaded. Each: its file (`;`-delimited, no header, no quoting), path, columns, table, dedupe
// key and mapping; the folder before the date is the server's and is set on the feed.

type TemplateColumn = { name: string; type: "varchar" | "date" | "time" | "numeric"; required: boolean; precision?: number; scale?: number };
const vc = (name: string, required = true): TemplateColumn => ({ name, type: "varchar", required });
const DATE_COL: TemplateColumn = { name: "date", type: "date", required: true };
const TIME_COL: TemplateColumn = { name: "time", type: "time", required: true };
const AMOUNT_COL: TemplateColumn = { name: "amount", type: "numeric", precision: 18, scale: 2, required: true };
/** date + time + upper(btrim(ref_id)) + amount: each biller's ux_stg_<biller>_biller_dedupe. */
export const BILLER_DEDUPE = [{ column: "date", normalize: false }, { column: "time", normalize: false }, { column: "ref_id", normalize: true }, { column: "amount", normalize: false }];
const cols = (n: number) => Array.from({ length: n }, (_, i) => `col_${pad(i + 1)}`);

/** KAI and INDOVISION: `20260810 13:30:10;KAI RTS 4.0;MEGA;1213675062778;500000`; date and time in the first field. */
const dateTimeLayout = (remark: string) => ({
  columns: cols(5),
  tableColumns: [DATE_COL, TIME_COL, vc("remark"), vc("issuer"), vc("ref_id"), AMOUNT_COL],
  mapping: [
    { column: "date", expr: 'parse_date(word_at(row.col_01, 1), "yyyyMMdd")' },
    { column: "time", expr: 'parse_time(last_word(row.col_01), "HH:mm:ss|HHmmss")' },
    { column: "remark", expr: "trimmed(row.col_02)" },
    { column: "issuer", expr: "trimmed(row.col_03)" },
    { column: "ref_id", expr: "upper(trimmed(row.col_04))" },
    { column: "amount", expr: "digits_amount(trimmed(row.col_05), 0)" },
  ],
  example: `20260810 13:30:10;${remark};MEGA;1213675062778;500000`,
});

export const BILLER_FILE_PRESETS = {
  kai: { label: "KAI", historySource: "KAI_BILLER", table: "stg_kai_biller", file: "MEGA_KAI_{yyyyMMdd}.txt", ...dateTimeLayout("KAI RTS 4.0") },
  indovision: { label: "INDOVISION", historySource: "INDOVISION_BILLER", table: "stg_indovision_biller", file: "MEGA_MNCVISION_{yyyyMMdd}.txt", ...dateTimeLayout("MNCVISION") },
  garuda: {
    label: "GARUDA", historySource: "GARUDA_BILLER", table: "stg_garuda_biller", file: "426_GARUDA_{yyyyMMdd}.txt",
    // six fields and a trailing `;`: a seventh, empty field
    columns: cols(7),
    tableColumns: [DATE_COL, TIME_COL, vc("ref_id"), vc("channel_id"), AMOUNT_COL, vc("approval_code", false)],
    mapping: [
      { column: "date", expr: 'parse_date(trimmed(row.col_01), "yyyyMMdd")' },
      { column: "time", expr: 'parse_time(trimmed(row.col_02), "HHmmss")' },
      { column: "ref_id", expr: "upper(trimmed(row.col_03))" },
      { column: "channel_id", expr: "trimmed(row.col_04)" },
      { column: "amount", expr: "digits_amount(trimmed(row.col_05), 0)" },
      { column: "approval_code", expr: "trimmed(row.col_06)" },
    ],
    example: "20261123;192856;1266058143528;6017;50000;611056;",
  },
} as const;
export type BillerKey = keyof typeof BILLER_FILE_PRESETS;

/**
 * A biller's file feed parts (import-biller's billers/<key>/biller.py): history source, location under `folder`, format,
 * table, mapping and schedule (its cron, 0 11-15 * * *; the file arrives the next day around 14:47 WIB).
 */
export function billerFileParts(key: BillerKey, folder = "") {
  const p = BILLER_FILE_PRESETS[key];
  const base = folder.trim().replace(/\/+$/, "");
  return {
    historySource: p.historySource,
    startDate: "2026-10-31",
    due: { time: "15:00", graceMinutes: 60, days: FILE_DUE_DAYS_DEFAULT },
    location: { path: `${base}/{yyyyMMdd}/${p.file}`, readySeconds: FILE_READY_SECONDS },
    read: {
      format: { kind: "delimited" as const, delimiter: ";", quote: null, header: false, encoding: "utf-8" as const },
      columns: [...p.columns],
    },
    table: { name: p.table, columns: p.tableColumns.map((c) => ({ ...c })) as TemplateColumn[], dedupe: BILLER_DEDUPE.map((d) => ({ ...d })) },
    mapping: p.mapping.map((m) => ({ ...m })),
    schedule: { crons: ["0 11-15 * * *"], maxMinutes: 30 },
  };
}

/**
 * Rows to leave out (owner, 8 Dec: MERCHTXNR's QR rows have no auth code, and only its card rows are reconciled): a file
 * feed's mapped row whose rule column is empty (NULL, or nothing but spaces) isn't loaded. It is left out before the
 * dedupe key is read, so rows the feed doesn't keep can't clash on it; a date read again marks such a row loaded
 * before as deleted, as any row the file no longer gives.
 */
export const LEAVE_OUT_MAX = 20;
export type LeaveOutRule = { column: string; when: "empty" };
/** Why a mapped row is left out ("auth_code is empty"), or null when it is loaded. */
export function leftOutBy(values: Readonly<Record<string, string | null | undefined>>, rules: readonly LeaveOutRule[] | undefined): string | null {
  for (const r of rules ?? []) if (r.when === "empty" && (values[r.column] ?? "").trim() === "") return `${r.column} is empty`;
  return null;
}
