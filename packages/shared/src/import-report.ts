// Import file feeds: the Report format (docs/superpowers/specs/2026-12-01-import-file-feeds-design.md §7, §8), zod-free
// so the API and the browser run the same engine. A mainframe print report (repeated page headers, column titles, records
// of one or more lines, label : value blocks, values printed once above their rows, total lines) is read through a
// format stored as data (page keys, line shapes, column spans, labels, value rules), never code:
// - ReportReader: one line at a time, constant memory (only the record in progress, the page header in progress, the
//   context values and the fill-down values are held), each line's role for the marked-up preview, the loaded kind's rows.
// - ReportRun: a reader plus the file's own totals (§8: per section or per file, a ×100 scale, a code filter) and the
//   every-day check (§7.3: the page header there, lines that fit no layout under a small threshold, the total line there).
// The detection that proposes a format from a sample is the API's (apps/api/src/modules/imports/report-detect.ts).
import type {
  ImportReportColumn, ImportReportContext, ImportReportFigure, ImportReportFormat, ImportReportKind, ImportReportTotals, ImportReportTotalsResult,
} from "./contracts/import-report";

// ---- Limits

/** Characters of a line the reader looks at (a longer line is cut). */
export const REPORT_WIDTH_MAX = 2000;
/** A labels column's split (`pick`): its separator's characters at most, and the parts a value splits into at most. */
export const REPORT_PICK_SEP_MAX = 5;
export const REPORT_PICK_PARTS_MAX = 50;
/** Lines one record may span (a lead line and its continuations). */
export const REPORT_LINES_MAX = 4;
/** Record kinds a format tells apart, columns a kind's row has, figures a totals check compares. */
export const REPORT_KINDS_MAX = 16;
export const REPORT_COLUMNS_MAX = 200;
export const REPORT_CONTEXT_MAX = 60;
export const REPORT_FIGURES_MAX = 6;
/** Token positions a line shape keeps. */
export const REPORT_SHAPE_MAX = 400;
/** A detect sample: the first and the last lines of a big file (the whole of it up to REPORT_SAMPLE_WHOLE lines). */
export const REPORT_SAMPLE_HEAD = 5000;
export const REPORT_SAMPLE_TAIL = 1000;
export const REPORT_SAMPLE_WHOLE = 10_000;
/** A sample's bytes: read from the server's file at most, and an upload from the computer at most (head + tail parts). */
export const REPORT_SAMPLE_BYTES = 8 * 1024 * 1024;
export const REPORT_UPLOAD_MAX = 10 * 1024 * 1024;
/** A file over REPORT_UPLOAD_MAX is sent as its first REPORT_UPLOAD_HEAD and last REPORT_UPLOAD_TAIL bytes. */
export const REPORT_UPLOAD_HEAD = 8 * 1024 * 1024;
export const REPORT_UPLOAD_TAIL = 1024 * 1024;
/**
 * Lines that may fit no layout before the every-day check fails a file, when the format sets no number: one in a
 * thousand of its non-blank lines, at most REPORT_UNCLASSIFIED_CAP; none when the file has no totals check (nothing else
 * would catch rows read wrong). A number set on the format (up to REPORT_UNCLASSIFIED_MAX) is used as it is.
 */
export const REPORT_UNCLASSIFIED_CAP = 50;
export const REPORT_UNCLASSIFIED_MAX = 10_000;
export const unclassifiedAllowed = (set: number | null, nonBlank: number, totals: boolean): number =>
  (set !== null ? set : totals ? Math.min(REPORT_UNCLASSIFIED_CAP, Math.ceil(nonBlank / 1000)) : 0);
/** Values a code filter lists. */
export const REPORT_CODES_MAX = 200;

/** How a column's text is read. */
export const REPORT_VALUE_TYPES = ["text", "number", "date", "time"] as const;
export type ReportValueType = (typeof REPORT_VALUE_TYPES)[number];
export const REPORT_VALUE_TYPE_LABEL: Record<ReportValueType, string> = { text: "Text", number: "Number", date: "Date", time: "Time" };

/** The date forms reports print (a 2-digit year is 20yy below 70, else 19yy). */
export const REPORT_DATE_FORMS = [
  "DD/MM/YYYY", "MM/DD/YYYY", "YYYY/MM/DD", "DD/MM/YY", "MM/DD/YY", "YY/MM/DD",
  "DD-MM-YYYY", "MM-DD-YYYY", "YYYY-MM-DD", "DD-MM-YY", "MM-DD-YY", "YY-MM-DD",
  "DD.MM.YYYY", "MM.DD.YYYY", "YYYY.MM.DD", "DD.MM.YY", "MM.DD.YY", "YY.MM.DD",
  "DDMMYYYY", "MMDDYYYY", "YYYYMMDD", "DDMMYY", "MMDDYY", "YYMMDD",
] as const;
export type ReportDateForm = (typeof REPORT_DATE_FORMS)[number];

/** A line's role in the marked-up preview. */
export const REPORT_LINE_ROLES = ["page", "titles", "record", "context", "total", "skipped", "unclassified", "blank"] as const;
export type ReportLineRole = (typeof REPORT_LINE_ROLES)[number];
export const REPORT_LINE_ROLE_LABEL: Record<ReportLineRole, string> = {
  page: "Page header", titles: "Column titles", record: "Record", context: "Context", total: "Total", skipped: "Skipped", unclassified: "Fits no layout", blank: "Blank",
};

// ---- Lines

/**
 * A separator line: only dashes, equals, underscores, stars, spaces and + or | corners, with a run of 8 or more rule
 * characters. A plain scan (no regular expression that could backtrack on a long line).
 */
function isSep(line: string): boolean {
  let run = 0, best = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "-" || c === "=" || c === "_" || c === "*") { run++; if (run > best) best = run; continue; }
    if (c !== " " && c !== "\t" && c !== "+" && c !== "|") return false;
    run = 0;
  }
  return best >= 8;
}
export const SEP = { test: isSep };
/** A total line: TOTAL / TOT / FREK near its start, COUNT=, HASH TOTAL, GRAND TOTAL. */
export const TOTAL = /^[\s*|=-]*(?:[A-Za-z]+\s+){0,2}(?:TOT|TOTAL|TOTALS|FREK)\b|COUNT\s*=|HASH\s+TOTAL|GRAND\s+TOTAL/i;
const PAGE_LABEL = /^(PAGE|HALAMAN|HAL|PG)\.?$/i;
const PAGE_FREE = /^(PAGE|HALAMAN)\s*\d+$/i;
const PAGE_TOKEN = /\b(PAGE|HALAMAN|HAL)\s*[:.]?\s*\d+/gi;
const letters = (s: string) => { let n = 0; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i) | 32; if (c >= 97 && c <= 122) n++; } return n; };
export const maskDigits = (s: string): string => s.replace(/\d+/g, "#");
/** A line's shape without its values: digits masked, the page number dropped, no spaces (column titles, skipped lines). */
export const fullKey = (s: string): string => maskDigits(s).replace(/\b(PAGE|HALAMAN|HAL)\b\s*[:.]?\s*#?/gi, "PAGE").replace(/\s+/g, "");

/** A raw line as the reader sees it: the carriage-control character dropped (`asa`), no trailing space, no control character, cut at REPORT_WIDTH_MAX. */
export function cleanLine(raw: string, asa: boolean): string {
  let l = asa ? raw.slice(1) : raw;
  if (l.length > REPORT_WIDTH_MAX) l = l.slice(0, REPORT_WIDTH_MAX);
  if (/[\u0000-\u0008\u000b-\u001f]/.test(l)) l = l.replace(/[\u0000-\u0008\u000b-\u001f]/g, " ");
  return l.replace(/\s+$/, "");
}

/** Page-structure key: the first segment when it is worded and labelled, else the whole line's shape. */
export function hkey(line: string): string {
  if (!line.trim()) return "BLANK";
  if (SEP.test(line)) return "SEP";
  const segs = line.trim().split(/\s{2,}/);
  const first = (segs[0] ?? "").split(/\s*[:=]\s*/)[0] ?? "";
  const labelled = /[A-Za-z)]\s{0,8}[:=]/.test(line) || /\d/.test(segs[1] ?? "");
  return letters(first) >= 3 && labelled ? maskDigits(first) : fullKey(line);
}

export type Seg = { text: string; start: number; end: number };
/** Runs of text separated by two spaces or more (`re`: another tokenizer). */
export function segments(line: string, re = /\S+(?: \S+)*/g): Seg[] {
  const out: Seg[] = [];
  re.lastIndex = 0;
  for (let m = re.exec(line); m; m = re.exec(line)) out.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  return out;
}

export type LabelPair = { label: string; value: string; start: number };
export type LabelLine = { pairs: LabelPair[]; free: Seg[] };
/**
 * A line's `LABEL : value` pairs (a colon or `=` after a word), else its `LABEL  value` pairs (a worded segment then a
 * segment with digits, and a worded description after it); what isn't a pair is free text.
 */
export function parseLabels(line: string): LabelLine {
  const labels: { ls: number; c: number; label: string }[] = [];
  for (let c = 0; c < line.length; c++) {
    const ch = line[c];
    if (ch !== ":" && ch !== "=") continue;
    let j = c - 1;
    while (j >= 0 && line[j] === " ") j--;
    if (j < 0 || !/[A-Za-z).]/.test(line[j]!) || c - j > 8) continue;
    const prevC = labels.length ? labels[labels.length - 1]!.c : -1;
    let ls = j;
    while (ls - 1 > prevC && !(line[ls - 1] === " " && line[ls - 2] === " ") && ls - 1 >= 0) ls--;
    if (ls <= prevC + 1 && prevC >= 0) {
      // ran into the previous label's value: the label is its trailing worded words, the value keeps its first word
      const ws = segments(line.slice(prevC + 1, j + 1), /\S+/g);
      let k = ws.length - 1;
      while (k > 1 && /^[A-Za-z][A-Za-z./-]*$/.test(ws[k - 1]!.text)) k--;
      ls = prevC + 1 + ws[Math.max(k, Math.min(1, ws.length - 1))]!.start;
    }
    {
      // leading words of the label that are values (digits, no letters) belong to the value before
      const ws = segments(line.slice(ls, j + 1), /\S+/g);
      let k = 0;
      while (k < ws.length - 1 && !letters(ws[k]!.text)) k++;
      ls += ws[k]?.start ?? 0;
    }
    let label = line.slice(ls, j + 1).trim();
    if (label.startsWith("(")) {
      // "APP CRYPTO      (9F26) :": the words before the bracket are the label's
      let k = ls - 1;
      while (k >= 0 && line[k] === " ") k--;
      let s = k;
      while (s - 1 > prevC && !(line[s - 1] === " " && line[s - 2] === " ") && s - 1 >= 0) s--;
      if (k > prevC) { label = `${line.slice(s, k + 1).trim()} ${label}`; ls = s; }
    }
    label = label.replace(/^[*.\s]+/, "").replace(/\s+/g, " ");
    if (!letters(label) || label.length > 40) continue;
    labels.push({ ls, c, label });
  }
  const out: LabelLine = { pairs: [], free: [] };
  if (labels.length) {
    out.free.push(...segments(line.slice(0, labels[0]!.ls)));
    labels.forEach((l, i) => {
      const end = i + 1 < labels.length ? labels[i + 1]!.ls : line.length;
      const segs = segments(line.slice(l.c + 1, end));
      out.pairs.push({ label: l.label, value: segs[0]?.text ?? "", start: l.ls });
      segs.slice(1).forEach((s, k) => out.pairs.push({ label: `${l.label} +${k + 1}`, value: s.text, start: l.c + 1 + s.start }));
    });
    return out;
  }
  const segs = segments(line);
  const worded = /^[A-Za-z][A-Za-z ./&-]*$/;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!, n = segs[i + 1];
    if (worded.test(s.text) && n && /\d/.test(n.text) && !PAGE_FREE.test(n.text)) {
      out.pairs.push({ label: s.text, value: n.text, start: s.start });
      i++;
      const d = segs[i + 1];
      if (d && letters(d.text) >= 3 && !(segs[i + 2] && /\d/.test(segs[i + 2]!.text) && worded.test(d.text))) { out.pairs.push({ label: `${s.text} DESC`, value: d.text, start: d.start }); i++; }
    } else out.free.push(s);
  }
  return out;
}

/** A header line's shape with its values dropped: what tells one page layout from another. */
export function skeleton(line: string): string {
  if (SEP.test(line)) return "SEP";
  const l = line.replace(PAGE_TOKEN, "PAGE");
  const kv = parseLabels(l);
  return [...kv.free.filter((f) => !PAGE_FREE.test(f.text)).map((f) => maskDigits(f.text)), ...kv.pairs.map((p) => `${p.label}=`)].join("|");
}

/** A line of column titles: three or more worded segments, no label : value pair, few digits. */
export function isColumnTitles(line: string): boolean {
  if (SEP.test(line) || !line.trim()) return false;
  if (parseLabels(line).pairs.length) return false;
  const chars = line.replace(/\s/g, "");
  let digits = 0;
  for (let i = 0; i < chars.length; i++) { const c = chars.charCodeAt(i); if (c >= 48 && c <= 57) digits++; }
  return segments(line).length >= 3 && letters(chars) >= 0.5 * chars.length && digits <= 0.1 * chars.length;
}

/** Token start and end positions (start = 2i, end = 2i + 1): the shape a line of one record slot keeps. */
export function shapeOf(line: string): Set<number> {
  const p = new Set<number>();
  for (let i = 0; i < line.length; i++) {
    if (line[i] === " ") continue;
    if (i === 0 || line[i - 1] === " ") p.add(2 * i);
    if (i === line.length - 1 || line[i + 1] === " ") p.add(2 * i + 1);
  }
  return p;
}
export const jaccard = (a: ReadonlySet<number>, b: ReadonlySet<number>): number => {
  let i = 0;
  for (const x of a) if (b.has(x)) i++;
  return i / (a.size + b.size - i || 1);
};

// ---- Values

/** A number as canonical decimal text ("1,295,276.00" → "1295276.00", "1,234-" → "-1234", ".00" → "0.00"), or null. */
export function readNumber(s: string, decimal: "." | "," = "."): string | null {
  let t = s.trim();
  if (!t) return null;
  let neg = false;
  if (t[0] === "-" || t[0] === "+") { neg = t[0] === "-"; t = t.slice(1).trimStart(); }
  if (t.endsWith("-")) { if (neg) return null; neg = true; t = t.slice(0, -1).trimEnd(); }
  const re = decimal === "." ? /^(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d+))?$/ : /^(\d{1,3}(?:\.\d{3})+|\d+)?(?:,(\d+))?$/;
  const m = re.exec(t);
  if (!m || (!m[1] && !m[2])) return null;
  const int = (m[1] ?? "0").replace(/[.,]/g, "").replace(/^0+(?=\d)/, "");
  const out = m[2] !== undefined ? `${int}.${m[2]}` : int;
  return neg && /[1-9]/.test(out) ? `-${out}` : out;
}

type DateParts = { re: RegExp; order: ("d" | "m" | "y")[]; y2: boolean };
const DATE_PARTS = new Map<string, DateParts>();
function datePartsOf(form: ReportDateForm): DateParts {
  let p = DATE_PARTS.get(form);
  if (p) return p;
  const order: ("d" | "m" | "y")[] = [];
  let re = "^";
  let y2 = false;
  for (let i = 0; i < form.length;) {
    if (form.startsWith("YYYY", i)) { order.push("y"); re += "(\\d{4})"; i += 4; continue; }
    if (form.startsWith("YY", i)) { order.push("y"); y2 = true; re += "(\\d{2})"; i += 2; continue; }
    const part = form.slice(i, i + 2);
    if (part === "DD" || part === "MM") {
      order.push(part === "DD" ? "d" : "m");
      // a compact form (DDMMYYYY) needs two digits each; a form with separators takes one or two
      re += /^[DMY]+$/.test(form) ? "(\\d{2})" : "(\\d{1,2})";
      i += 2;
      continue;
    }
    re += `\\${form[i]}`;
    i += 1;
  }
  p = { re: new RegExp(`${re}$`), order, y2 };
  DATE_PARTS.set(form, p);
  return p;
}
/** A date in `form` as YYYY-MM-DD, or null when it isn't one (or isn't a real day from 1900 to 2099). */
export function readDate(form: ReportDateForm, s: string): string | null {
  const p = datePartsOf(form);
  const m = p.re.exec(s.trim());
  if (!m) return null;
  const v: Record<string, number> = {};
  p.order.forEach((k, i) => { v[k] = Number(m[i + 1]); });
  const y = p.y2 ? (v.y! < 70 ? 2000 + v.y! : 1900 + v.y!) : v.y!;
  const mo = v.m!, d = v.d!;
  if (y < 1900 || y > 2099 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCDate() !== d || t.getUTCMonth() !== mo - 1) return null;
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
const TIME = /^([01]\d|2[0-3]):?([0-5]\d)(?::?([0-5]\d)(?:[.:]?\d{1,6})?)?$/;
/** A time of day as HH:MM:SS ("10:52:45", "002746", "22:03:3900" with its hundredths dropped), or null. */
export function readTime(s: string): string | null {
  const m = TIME.exec(s.trim());
  if (!m) return null;
  if (m[3] === undefined && !s.includes(":")) return null; // "1430" alone is a number, not a time
  return `${m[1]}:${m[2]}:${m[3] ?? "00"}`;
}
/**
 * A labels layout's value cut by its column's `pick`: parts [from, to) of it split at `sep`, joined by `sep` again and
 * trimmed; a part the value doesn't have is blank. No pick: the value as printed.
 */
export function pickOf(value: string, pick: { sep: string; from: number; to: number | null } | undefined): string {
  if (!pick) return value;
  return value.split(pick.sep).slice(pick.from, pick.to ?? undefined).join(pick.sep).trim();
}

/** A composite value split into its number and the rest ("1,185,000.00-360 (2)" → "1,185,000.00", "360 (2)"; "0.00-" → "0.00-", ""). */
export function splitComposite(s: string): [string, string] {
  const m = /^\s*([-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:[.,]\d+)?)(-?)(.*)$/.exec(s);
  if (!m || !/\d/.test(m[1]!)) return [s.trim(), ""];
  const rest = m[3]!.trim();
  if (!rest) return [`${m[1]}${m[2]}`, ""];
  // "1,234.00- CR": the minus, then a space, is the number's sign; "1,185,000.00-360": a separator before a code
  if (m[2] && /^\s/.test(m[3]!)) return [`${m[1]}-`, rest];
  return [m[1]!, rest];
}

/**
 * A number column's text with the sign printed right beside its span: a refund's "241,998.00-" where the span (cut by
 * character occupancy, which too few signed rows reach) stops before the "-". A `-` or `+` on the character just after
 * the span's end, then a space or the line's end, or on the character just before its start, after a space or the
 * line's start; touching the number (no space between), on a character no other column of the line reads (`others`:
 * their spans). Anything else is left alone: a "-" inside a date ("26-11-18"), a "-" then text ("100.00-ABC"), a value
 * that has a sign of its own or doesn't read as a number. Only for number columns read whole (not split).
 */
export function signedNumber(line: string, start: number, end: number | null, others: readonly (readonly [number, number | null])[], decimal: "." | "," = "."): string {
  const raw = line.slice(start, end ?? undefined);
  const v = raw.trim();
  if (!v || v[0] === "-" || v[0] === "+" || v.endsWith("-") || readNumber(v, decimal) === null) return v;
  const sign = (p: number) => (line[p] === "-" || line[p] === "+") && !others.some(([a, b]) => p >= a && (b === null || p < b));
  const gap = (p: number) => p < 0 || p >= line.length || line[p] === " ";
  const digit = (c: string | undefined) => c !== undefined && /\d/.test(c);
  if (end !== null && raw.length === end - start && digit(raw[raw.length - 1]) && sign(end) && gap(end + 1)) return line[end] === "-" ? `${v}-` : v;
  if (start > 0 && (digit(raw[0]) || (raw[0] === decimal && digit(raw[1]))) && sign(start - 1) && gap(start - 2)) return line[start - 1] === "-" ? `-${v}` : v;
  return v;
}

type ValueRule = { type: ReportValueType; date?: ReportDateForm; decimal?: "." | "," };
/** A printed value as the row gives it: a number as canonical decimal text, a date as YYYY-MM-DD, a time as HH:MM:SS, text trimmed; a value that doesn't read stays as printed (its column's check then refuses it). */
export function valueOf(raw: string, r: ValueRule): string {
  const v = raw.trim();
  if (!v) return "";
  if (r.type === "number") return readNumber(v, r.decimal ?? ".") ?? v;
  if (r.type === "date") return (r.date ? readDate(r.date, v) : null) ?? v;
  if (r.type === "time") return readTime(v) ?? v;
  return v;
}

/** A canonical decimal as an integer of millionths (exact sums, no float). */
const MICRO = 1_000_000n;
export function toMicro(s: string): bigint | null {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return null;
  const frac = (m[3] ?? "").slice(0, 6).padEnd(6, "0");
  const v = BigInt(m[2]!) * MICRO + BigInt(frac);
  return m[1] ? -v : v;
}
/** Millionths as text with thousands separators and `decimals` decimals. */
export function formatMicro(v: bigint, decimals: number): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const int = (a / MICRO).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (a % MICRO).toString().padStart(6, "0").slice(0, Math.min(6, decimals));
  return `${neg ? "-" : ""}${int}${decimals > 0 ? `.${frac}` : ""}`;
}

// ---- A format's names

/** The names a report's row has, in order: each column (and its split part), then the context fields. */
export function reportRowNames(f: Pick<ImportReportFormat, "columns" | "context">): string[] {
  return [...f.columns.flatMap((c) => (c.split ? [c.name, c.split.name] : [c.name])), ...f.context.map((c) => c.name)];
}

/** A label or a column title as a name a mapping reads as `row.<name>`: lower case words joined by `_`. */
export function nameOfLabel(label: string, fallback: string): string {
  const n = label.toLowerCase().replace(/#/g, " ").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
  return !n ? fallback : /^\d/.test(n) ? `c_${n}` : n;
}

// ---- The total block

/**
 * What a total line totals (§8), from where a sample prints it: printed once, after the loaded kind's last record, in a
 * whole sample: the whole file; printed more than once, with rows after it, or in a sample that skips the file's middle
 * (it may print again there): each section above it. Detect proposes this scope and the report editor saves it, so a
 * reading never says one thing and checks another.
 */
export function totalsScope(o: { printed: number; rowsAfter: boolean; complete: boolean }): "section" | "file" {
  return o.printed === 1 && !o.rowsAfter && o.complete ? "file" : "section";
}

/** A total block's label: its first line up to the first digit, spaces collapsed, upper case ("TOTAL FREK. JUMLAH IDR"). */
export function blockLabel(lines: readonly string[]): string {
  const first = (lines[0] ?? "").trim().replace(/\s+/g, " ");
  const cut = first.search(/\d/);
  return (cut < 0 ? first : first.slice(0, cut)).replace(/[\s:=|(-]+$/, "").trim().toUpperCase().slice(0, 120);
}
export type BlockNumber = { text: string; value: bigint; decimals: number };
/**
 * The numbers of a total block, in reading order ("1,295,276.00", ".00", "001829", a trailing `-` a sign; with
 * `decimal` ",", "1.295.276,00"): each run between spaces, `:`, `=`, `|` and brackets that reads as a number, or a
 * number followed by `-` and more ("5411-…": its number). A plain scan, linear in the line's length.
 */
export function blockNumbers(lines: readonly string[], decimal: "." | "," = "."): BlockNumber[] {
  const out: BlockNumber[] = [];
  const cut = (c: string) => c === " " || c === "\t" || c === ":" || c === "=" || c === "|" || c === "(" || c === ")";
  for (const l of lines) {
    let i = 0;
    while (i < l.length) {
      while (i < l.length && cut(l[i]!)) i++;
      let j = i;
      while (j < l.length && !cut(l[j]!)) j++;
      if (j > i) {
        const token = l.slice(i, j);
        let n = readNumber(token, decimal);
        if (n === null) {
          // a number, then "-" and more: the number
          const dash = token.indexOf("-", 1);
          if (dash > 0) n = readNumber(token.slice(0, dash), decimal);
        }
        const v = n === null ? null : toMicro(n);
        if (v !== null) out.push({ text: token, value: v, decimals: (n!.split(".")[1] ?? "").length });
      }
      i = j;
    }
  }
  return out;
}

// ---- The reader

/** A row of the loaded kind: its names (reportRowNames) to their values. */
export type ReportRow = Record<string, string>;
/** A line's role, its record line (0 = the lead) and kind for a record line. */
export type LineInfo = { role: ReportLineRole; slot?: number; kind?: string };
export type ReaderHooks = {
  /** A row of the loaded kind, with the line its record starts on. */
  row?: (row: ReportRow, line: number) => void;
  /** A record of another kind. */
  other?: (kind: string, line: number) => void;
  /** A total block: its lines, the line it starts on, the kinds of the page it closes (null before any page). */
  total?: (lines: string[], line: number, kinds: readonly string[] | null) => void;
  /** A page header read: the context values as they now stand. */
  page?: (ctx: Readonly<Record<string, string>>) => void;
};

/** A record in progress, with the context values as they stood where it started (a page break inside it doesn't change them). */
type Rec = { kind: ImportReportKind; lines: string[]; slot: number; line: number; ctx: Record<string, string>; kv?: Record<string, string>; seen?: Map<string, number> };

/**
 * One report read line by line (push), constant memory: the page header in progress, the record in progress, the total
 * block in progress, the context values and the fill-down values. `gap()` says lines were left out (a sample's middle).
 */
export class ReportReader {
  private readonly f: ImportReportFormat;
  private readonly h: ReaderHooks;
  private lineNo = 0;
  private ctx: Record<string, string> = {};
  /** The context keys the last page header set: cleared at the next one, so a value it no longer prints doesn't carry over. */
  private zoneKeys = new Set<string>();
  private zoneOff = -1;
  private zone: string[] = [];
  private kind: ImportReportKind | null = null;
  private rec: Rec | null = null;
  private total: { lines: string[]; left: number; line: number } | null = null;
  private fill = new Map<string, string>();
  /** The line before was a page header's last: a ruler or a blank line here belongs to the page break, not the record. */
  private afterZone = false;
  private readonly byPage = new Map<string, ImportReportKind[]>();
  private readonly byTitles = new Map<string, ImportReportKind>();
  private readonly shapes = new Map<ImportReportKind, Set<number>[][]>();
  private readonly header: Set<string>[];
  private readonly skip: Set<string>;
  private readonly contextLines: Set<string>;
  private readonly headerFree: Set<string>;
  private readonly load: ImportReportKind | null;
  /** A number column read whole: the other columns' spans on its record line, for the sign printed beside its own (signedNumber). */
  private readonly beside = new Map<ImportReportColumn, [number, number | null][]>();
  /** Page headers seen; pages whose header matched no kind's but whose column titles did. */
  pages = 0;
  fallbacks = 0;

  constructor(f: ImportReportFormat, hooks: ReaderHooks = {}) {
    this.f = f;
    this.h = hooks;
    for (const k of f.kinds) {
      for (const p of k.pages) { const l = this.byPage.get(p) ?? []; l.push(k); this.byPage.set(p, l); }
      if (k.titles.length && !this.byTitles.has(k.titles.join("\n"))) this.byTitles.set(k.titles.join("\n"), k);
      this.shapes.set(k, k.lines.map((l) => l.shapes.map((s) => new Set(s))));
    }
    this.header = f.page.header.map((h) => new Set(h));
    this.skip = new Set(f.skip);
    this.contextLines = new Set(f.contextLines);
    this.headerFree = new Set(f.headerFree);
    this.load = f.kinds.find((k) => k.id === f.load) ?? null;
    for (const c of f.columns) {
      if (c.type !== "number" || c.split || c.label !== undefined) continue;
      this.beside.set(c, f.columns.filter((o) => o !== c && o.label === undefined && (o.line ?? 0) === (c.line ?? 0)).map((o) => [o.start ?? 0, o.end ?? null]));
    }
    if (!f.page.start) this.zoneOff = 0;
  }

  /** The line number of the last line pushed. */
  get line(): number { return this.lineNo; }

  /** The next line of the file; its role. */
  push(raw: string): LineInfo {
    this.lineNo++;
    const line = cleanLine(raw, this.f.asa);
    const k = hkey(line);
    const start = this.f.page.start;
    if (start && k === start) {
      this.endTotal();
      this.pages++;
      this.zoneOff = 0;
      this.zone = [line];
      return { role: "page" };
    }
    if (this.zoneOff >= 0) {
      const inZone = !start ? this.lineNo <= this.f.page.header.length + 1 : this.header[this.zoneOff]?.has(k);
      if (inZone) {
        if (!start && this.lineNo === 1) this.pages++;
        this.zoneOff++;
        this.zone.push(line);
        return { role: isColumnTitles(line) ? "titles" : !line.trim() ? "blank" : "page" };
      }
      this.closeZone();
    }
    if (start && this.pages === 0) return { role: line.trim() ? "skipped" : "blank" }; // a cover page before the first page header
    const afterZone = this.afterZone;
    this.afterZone = false;
    // a record cut by a page break goes on after the page header's ruler or blank line (stitched back)
    if (afterZone && (!line.trim() || SEP.test(line))) { this.afterZone = true; return { role: line.trim() ? "skipped" : "blank" }; }
    if (!line.trim()) {
      this.endTotal();
      if (this.rec?.kind.layout !== "labels") this.flush();
      return { role: "blank" };
    }
    if (SEP.test(line)) { this.endTotal(); this.flush(); return { role: "skipped" }; }
    if (this.total) {
      if (TOTAL.test(line) || (this.total.left > 0 && !this.matchSlot(line) && !this.leadOf(line))) { this.total.lines.push(line); this.total.left--; return { role: "total" }; }
      this.endTotal();
    }
    if (TOTAL.test(line)) { this.flush(); this.total = { lines: [line], left: 4, line: this.lineNo }; return { role: "total" }; }
    if (this.contextLines.has(k)) {
      this.flush();
      for (const p of parseLabels(line).pairs) this.ctx[p.label.toUpperCase()] = p.value;
      return { role: "context" };
    }
    if (this.skip.has(fullKey(line))) return { role: isColumnTitles(line) ? "titles" : "skipped" };
    const kind = this.kind;
    if (!kind) return { role: "unclassified" };
    if (kind.layout === "labels") {
      const pairs = parseLabels(line).pairs;
      if (!pairs.length) return { role: "unclassified" };
      if (!this.rec || this.rec.kind !== kind || (kind.lead && pairs[0]!.label === kind.lead && Object.keys(this.rec.kv!).length)) {
        this.flush();
        this.rec = { kind, lines: [], slot: 0, line: this.lineNo, ctx: { ...this.ctx }, kv: {}, seen: new Map() };
      }
      const r = this.rec;
      for (const p of pairs) {
        const n = (r.seen!.get(p.label) ?? 0) + 1;
        r.seen!.set(p.label, n);
        r.kv![n > 1 ? `${p.label} #${n}` : p.label] = p.value;
      }
      return { role: "record", slot: 0, kind: kind.id };
    }
    const m = this.matchSlot(line);
    if (!m) return { role: "unclassified" };
    if (m.slot === 0) {
      this.flush();
      this.rec = { kind: m.kind, lines: [line], slot: 0, line: this.lineNo, ctx: { ...this.ctx } };
      return { role: "record", slot: 0, kind: m.kind.id };
    }
    if (this.rec && this.rec.kind === m.kind && m.slot > this.rec.slot) {
      this.rec.lines[m.slot] = line;
      this.rec.slot = m.slot;
      return { role: "record", slot: m.slot, kind: m.kind.id };
    }
    return { role: "unclassified" };
  }

  /** Lines were left out here (a sample's head and tail): what is in progress ends, the page is unknown until the next header. */
  gap(): void {
    if (this.zoneOff >= 0 && this.f.page.start) this.closeZone();
    this.endTotal();
    this.flush();
    if (this.f.page.start) this.kind = null;
  }

  /** The end of the file: what is in progress ends. */
  end(): void {
    if (this.zoneOff >= 0) this.closeZone();
    this.endTotal();
    this.flush();
  }

  /** The kinds sharing the current page, or null before any page. */
  pageKinds(): readonly string[] | null {
    if (!this.kind) return null;
    const p = this.kind.pages[0];
    return p !== undefined ? (this.byPage.get(p) ?? [this.kind]).map((k) => k.id) : [this.kind.id];
  }

  /** Whether `line` starts a record of the page's labels kind (its first label is the kind's lead). */
  private leadOf(line: string): boolean {
    const k = this.kind;
    if (!k || k.layout !== "labels" || !k.lead) return false;
    return parseLabels(line).pairs[0]?.label === k.lead;
  }

  private matchSlot(line: string): { kind: ImportReportKind; slot: number } | null {
    if (!this.kind || !/\d/.test(line)) return null;
    const p = this.kind.pages[0];
    const cands = p !== undefined ? (this.byPage.get(p) ?? [this.kind]) : [this.kind];
    const shape = shapeOf(line);
    let best: { kind: ImportReportKind; slot: number } | null = null;
    let score = 0;
    for (const kd of cands) {
      if (kd.layout !== "columns") continue;
      const slots = this.shapes.get(kd)!;
      for (let s = 0; s < slots.length; s++) {
        for (const P of slots[s]!) { const j = jaccard(shape, P); if (j > score) { score = j; best = { kind: kd, slot: s }; } }
      }
    }
    return score >= 0.3 ? best : null;
  }

  private closeZone(): void {
    const key = this.zone.map(skeleton).filter((x) => x && x !== "SEP").join(" / ");
    let next = this.byPage.get(key)?.[0] ?? null;
    if (!next) {
      // a header not seen in the sample (a new product's name): the kind printed under the same column titles
      const titles = this.zone.filter(isColumnTitles).map(fullKey).join("\n");
      next = titles ? (this.byTitles.get(titles) ?? null) : null;
      if (next) this.fallbacks++;
    }
    if (next !== this.kind) this.flush();
    if (next) this.kind = next;
    else if (this.f.page.start) this.kind = null;
    for (const k of this.zoneKeys) delete this.ctx[k];
    this.zoneKeys.clear();
    this.zone.forEach((l, off) => {
      const kv = parseLabels(l);
      for (const p of kv.pairs) if (!PAGE_LABEL.test(p.label)) { const k = p.label.toUpperCase(); this.ctx[k] = p.value; this.zoneKeys.add(k); }
      kv.free.forEach((fr, j) => { const n = `hdr${off}_${j}`; if (this.headerFree.has(n)) { this.ctx[n] = fr.text; this.zoneKeys.add(n); } });
    });
    this.h.page?.(this.ctx);
    this.zoneOff = -1;
    this.zone = [];
    this.afterZone = true;
  }

  private endTotal(): void {
    if (!this.total) return;
    const t = this.total;
    this.total = null;
    this.fill.clear();
    this.h.total?.(t.lines, t.line, this.pageKinds());
  }

  private flush(): void {
    const r = this.rec;
    if (!r) return;
    this.rec = null;
    if (r.kind !== this.load) { this.h.other?.(r.kind.id, r.line); return; }
    if (!this.h.row) return;
    if (r.kind.layout === "labels" && !Object.keys(r.kv!).length) return;
    const row: ReportRow = {};
    for (const c of this.f.columns) this.put(row, c, this.rawOf(r, c));
    for (const c of this.f.context) this.putContext(row, c, r.ctx);
    this.h.row(row, r.line);
  }

  private rawOf(r: Rec, c: ImportReportColumn): string {
    let v: string;
    if (r.kind.layout === "labels") v = pickOf((c.label !== undefined ? r.kv![c.label] : undefined) ?? "", c.pick);
    else {
      const line = r.lines[c.line ?? 0] ?? "";
      const others = this.beside.get(c);
      v = others ? signedNumber(line, c.start ?? 0, c.end ?? null, others, this.rule(c).decimal ?? ".") : line.slice(c.start ?? 0, c.end ?? undefined).trim();
    }
    if (c.fillDown) {
      if (v) this.fill.set(c.name, v);
      else v = this.fill.get(c.name) ?? "";
    }
    return v;
  }

  private put(row: ReportRow, c: ImportReportColumn, raw: string): void {
    if (c.split) {
      const [a, b] = splitComposite(raw);
      row[c.name] = valueOf(a, this.rule(c));
      row[c.split.name] = b;
      return;
    }
    row[c.name] = valueOf(raw, this.rule(c));
  }

  /** A value's rule, its decimal mark the format's when the column names none. */
  private rule<T extends { type: ReportValueType; date?: ReportDateForm; decimal?: "." | "," }>(c: T): T {
    return c.decimal || !this.f.decimal ? c : { ...c, decimal: this.f.decimal };
  }

  private putContext(row: ReportRow, c: ImportReportContext, ctx: Record<string, string>): void {
    const raw = ctx[c.from] ?? "";
    if (c.split) {
      const [a, b] = splitComposite(raw);
      row[c.name] = valueOf(a, c);
      row[c.split.name] = b;
      return;
    }
    row[c.name] = valueOf(raw, c);
  }
}

// ---- Totals and the every-day check

type Acc = { count: bigint; sum: bigint }[];
const newAcc = (n: number): Acc => Array.from({ length: n }, () => ({ count: 0n, sum: 0n }));

/** What a run of a report found: its lines and rows, each role's lines, the totals check and what the every-day check refused. */
export type ReportOutcome = {
  lines: number;
  rows: number;
  /** Records of each kind (the loaded one's rows included). */
  kinds: Record<string, number>;
  roles: Record<ReportLineRole, number>;
  /** The first line that fit no layout (its number only: a line may hold a card number). */
  firstUnclassified: number | null;
  pages: number;
  totals: ImportReportTotalsResult | null;
  /** The report's own date (the context value `reportDate` names, on its first page), YYYY-MM-DD; null without one. Information only. */
  reportDate: string | null;
  /** Why the file doesn't read like its format (§7.3) or its totals don't match (§8); empty = it may load. */
  problems: string[];
};

export type ReportRunOptions = {
  /** A row of the loaded kind. */
  row?: (row: ReportRow, line: number) => void;
  /** Each line's role (the marked-up preview). */
  line?: (info: LineInfo, line: number) => void;
  /** The lines aren't the whole file (a sample): what needs all of it (file totals, a missing total line, rows after the last total) isn't judged. */
  partial?: boolean;
};

const fmtInt = (n: number) => n.toLocaleString("en-US");

/** A report read through `f` with its totals and every-day checks: push every line, then finish. */
export class ReportRun {
  private readonly f: ImportReportFormat;
  private readonly o: ReportRunOptions;
  private readonly reader: ReportReader;
  private readonly totals: ImportReportTotals | null;
  private readonly figures: { fig: ImportReportFigure; codes: Set<string> | null }[];
  private section: Acc;
  private file: Acc;
  /** The current section misses lines (a sample's gap or start): its total isn't compared. */
  private cut = false;
  private sinceBlock = 0;
  private lastFile: { numbers: BlockNumber[]; line: number } | null = null;
  private blocks = 0;
  private checked = 0;
  private matched = 0;
  private skipped = 0;
  private mismatch: ImportReportTotalsResult["mismatch"] = null;
  private reportDate: string | null = null;
  private out: Omit<ReportOutcome, "totals" | "problems" | "pages" | "reportDate"> = {
    lines: 0, rows: 0, kinds: {}, roles: Object.fromEntries(REPORT_LINE_ROLES.map((r) => [r, 0])) as Record<ReportLineRole, number>, firstUnclassified: null,
  };

  constructor(f: ImportReportFormat, o: ReportRunOptions = {}) {
    this.f = f;
    this.o = o;
    this.totals = f.totals;
    this.figures = (f.totals?.figures ?? []).map((fig) => ({ fig, codes: fig.where ? new Set(fig.where.values.map((v) => v.trim())) : null }));
    this.section = newAcc(this.figures.length);
    this.file = newAcc(this.figures.length);
    this.reader = new ReportReader(f, {
      row: (row, line) => this.onRow(row, line),
      other: (kind) => { this.out.kinds[kind] = (this.out.kinds[kind] ?? 0) + 1; },
      total: (lines, line, kinds) => this.onTotal(lines, line, kinds),
      page: (ctx) => {
        const c = this.reportDate === null && f.reportDate ? f.context.find((x) => x.name === f.reportDate) : undefined;
        if (!c?.date) return;
        const raw = (ctx[c.from] ?? "").trim();
        if (raw) this.reportDate = readDate(c.date, raw);
      },
    });
  }

  push(raw: string): LineInfo {
    const info = this.reader.push(raw);
    this.out.lines++;
    this.out.roles[info.role]++;
    if (info.role === "unclassified" && this.out.firstUnclassified === null) this.out.firstUnclassified = this.reader.line;
    this.o.line?.(info, this.reader.line);
    return info;
  }

  /** Lines were left out here (a sample's head and tail). */
  gap(): void {
    this.reader.gap();
    this.cut = true;
  }

  finish(): ReportOutcome {
    this.reader.end();
    const problems: string[] = [];
    const nonBlank = this.out.lines - this.out.roles.blank;
    const partial = !!this.o.partial;
    if (this.f.page.start && nonBlank > 0 && this.reader.pages === 0) problems.push("The report's page header isn't in the file: it no longer reads like the confirmed format.");
    const allowed = unclassifiedAllowed(this.f.unclassified, nonBlank, !!this.f.totals);
    if (this.out.roles.unclassified > allowed) {
      problems.push(`${fmtInt(this.out.roles.unclassified)} lines fit none of the report's layouts (${fmtInt(allowed)} allowed), the first on line ${fmtInt(this.out.firstUnclassified ?? 0)}: the file no longer reads like the confirmed format.`);
    }
    const t = this.totals;
    let totals: ImportReportTotalsResult | null = null;
    if (t) {
      if (t.scope === "file") {
        if (this.lastFile) {
          if (partial || this.cut) this.skipped++;
          else this.compare(this.file, this.lastFile.numbers, this.lastFile.line);
        }
      }
      if (!partial && this.out.rows > 0 && this.blocks === 0) problems.push(`The total line "${t.match}" isn't in the file: its totals can't be checked.`);
      if (!partial && t.scope === "section" && this.blocks > 0 && this.sinceBlock > 0) {
        problems.push(`${fmtInt(this.sinceBlock)} rows after the last total line "${t.match}" have no total of their own: the file no longer reads like the confirmed format.`);
      }
      if (this.mismatch) problems.push(this.mismatch.message);
      totals = { match: t.match, scope: t.scope, checked: this.checked, matched: this.matched, skipped: this.skipped, mismatch: this.mismatch, message: totalsMessage(t, this.checked, this.matched, this.skipped, this.mismatch) };
    }
    return { ...this.out, pages: this.reader.pages, totals, reportDate: this.reportDate, problems };
  }

  private onRow(row: ReportRow, line: number): void {
    this.out.rows++;
    this.out.kinds[this.f.load] = (this.out.kinds[this.f.load] ?? 0) + 1;
    this.sinceBlock++;
    for (let i = 0; i < this.figures.length; i++) {
      const { fig, codes } = this.figures[i]!;
      if (codes && !codes.has((row[fig.where!.column] ?? "").trim())) continue;
      const add = fig.measure === "count" ? 0n : (toMicro(row[fig.column ?? ""] ?? "") ?? 0n);
      this.section[i]!.count++;
      this.section[i]!.sum += add;
      this.file[i]!.count++;
      this.file[i]!.sum += add;
    }
    this.o.row?.(row, line);
  }

  private onTotal(lines: string[], line: number, kinds: readonly string[] | null): void {
    const t = this.totals;
    if (!t || !kinds?.includes(this.f.load) || blockLabel(lines) !== t.match) return;
    this.blocks++;
    const numbers = blockNumbers(lines, this.f.decimal ?? ".");
    if (t.scope === "file") { this.lastFile = { numbers, line }; return; }
    if (this.cut) this.skipped++;
    else this.compare(this.section, numbers, line);
    this.section = newAcc(this.figures.length);
    this.sinceBlock = 0;
    this.cut = false;
  }

  private compare(acc: Acc, numbers: BlockNumber[], line: number): void {
    this.checked++;
    const file: string[] = [], read: string[] = [], names: string[] = [];
    let ok = true;
    const empty = acc.every((a) => a.count === 0n);
    this.figures.forEach(({ fig }, i) => {
      const at = fig.at.map((p) => numbers[p - 1]);
      const decimals = Math.max(0, ...at.map((n) => n?.decimals ?? 0));
      const got = (fig.measure === "count" ? acc[i]!.count * MICRO : acc[i]!.sum) * BigInt(fig.scale);
      names.push(fig.name);
      read.push(formatMicro(got, fig.measure === "count" && fig.scale === 1 ? 0 : decimals));
      if (at.some((n) => !n)) {
        file.push("(none)");
        // an empty section may print no figure at all
        if (!(empty && at.every((n) => !n || n.value === 0n))) ok = false;
        return;
      }
      const want = at.reduce((s, n) => s + n!.value, 0n);
      file.push(formatMicro(want, decimals));
      if (want !== got) ok = false;
    });
    if (ok) { this.matched++; return; }
    if (this.mismatch) return;
    const where = this.totals!.scope === "section" ? ` (the total on line ${fmtInt(line)})` : "";
    const message = `Total doesn't match${where}: the file says ${names.map((n, i) => `${n} ${file[i]}`).join(", ")}; read ${names.map((n, i) => `${n} ${read[i]}`).join(", ")}. Nothing was loaded.`;
    this.mismatch = { line, names, file, read, message };
  }
}

function totalsMessage(t: ImportReportTotals, checked: number, matched: number, skipped: number, mismatch: ImportReportTotalsResult["mismatch"]): string {
  if (mismatch) return mismatch.message;
  const what = t.scope === "section" ? "section totals" : "file total";
  if (!checked) return skipped ? `The ${what} weren't compared: the sample holds only part of the file.` : `No total line "${t.match}" was read.`;
  const base = t.scope === "section" ? `${fmtInt(matched)} of ${fmtInt(checked)} ${what} match.` : "The file's total matches.";
  return skipped ? `${base} ${fmtInt(skipped)} not compared: the sample holds only part of their rows.` : base;
}

/** A report's text lines read through `f` (a sample in memory): the outcome, every line's role and the loaded kind's first `keep` rows. */
export function readReportLines(lines: readonly string[], f: ImportReportFormat, o: { gapAt?: number | null; partial?: boolean; keep?: number } = {}): {
  outcome: ReportOutcome; roles: LineInfo[]; rows: { line: number; row: ReportRow }[];
} {
  const roles: LineInfo[] = [];
  const rows: { line: number; row: ReportRow }[] = [];
  const keep = o.keep ?? Infinity;
  const run = new ReportRun(f, { partial: o.partial, row: (row, line) => { if (rows.length < keep) rows.push({ line, row }); } });
  lines.forEach((l, i) => {
    if (o.gapAt !== null && o.gapAt !== undefined && i === o.gapAt) run.gap();
    roles.push(run.push(l));
  });
  return { outcome: run.finish(), roles, rows };
}

/** Cuts card-like digit runs (12 to 19 digits) to their first 6 and last 4 for a log line. */
export const maskCards = (s: string): string => s.replace(/\d{12,19}/g, (d) => `${d.slice(0, 6)}…${d.slice(-4)}`);
