// A print report's reading on screen (spec 2026-12-01 §7, §8), pure: the format detect proposed, edited (the record kind
// loaded; columns renamed, retyped, split, merged or left out; dates confirmed; fill-down; context values; the totals
// check) and read again on the sample in the browser with the same engine the run uses (@starterkit/shared/import-report),
// so the marked-up preview, the rows and the totals result follow every change at once. Loaded with the report editor
// only (next/dynamic), so its engine stays out of the wizard's first load.
import type {
  ImportReportColumn, ImportReportContext, ImportReportDetectDto, ImportReportFigure, ImportReportFormat, ImportReportKindProposal, ImportReportTotals,
} from "@starterkit/shared/contracts/import-report";
import type { ImportFileRead } from "@starterkit/shared/contracts/imports";
import { FILE_COLUMN_NAME } from "@starterkit/shared/import-files";
import {
  blockLabel, blockNumbers, type LineInfo, readReportLines, REPORT_CODES_MAX, REPORT_FIGURES_MAX, REPORT_LINE_ROLE_LABEL, REPORT_PICK_PARTS_MAX, REPORT_PICK_SEP_MAX, type ReportDateForm, ReportReader,
  type ReportLineRole, reportRowNames,
  totalsScope, unclassifiedAllowed,
} from "@starterkit/shared/import-report";
import type { CategorySlot } from "@starterkit/ui/ds";

type Report = Extract<ImportFileRead["format"], { kind: "report" }>;
export type ReportReadSpec = { format: ImportReportFormat; columns: string[] };

/** A format as the feed's `read` (its columns = the row's names). */
export const readOf = (format: ImportReportFormat): ReportReadSpec => ({ format, columns: reportRowNames(format) });
export const isReport = (r: ImportFileRead | null | undefined): r is ImportFileRead & { format: Report } => r?.format.kind === "report";

/** The proposal's format loading kind `id`: its columns and its suggested totals; the rest (context values, the threshold) kept. */
export function withKind(format: ImportReportFormat, kinds: readonly ImportReportKindProposal[], id: string): ImportReportFormat {
  const k = kinds.find((x) => x.id === id);
  if (!k) return format;
  return { ...format, load: id, columns: k.columns, totals: k.totals };
}

/** The kind the format loads. */
export const loadedKind = (f: ImportReportFormat) => f.kinds.find((k) => k.id === f.load)!;

// ---- Columns

/** Column `i` changed; a new name follows into the totals figures that read it (see `follow`). */
export function setColumn(f: ImportReportFormat, i: number, patch: Partial<ImportReportColumn>): ImportReportFormat {
  const was = f.columns[i]?.name;
  const next = { ...f, columns: f.columns.map((c, k) => (k === i ? cleanRule({ ...c, ...patch }) : c)) };
  const now = next.columns[i]?.name;
  return was === undefined || now === undefined ? next : follow(next, was, now);
}

/**
 * What reads row name `was` (a totals figure's column or code filter, the report date) moved to `now`, in `f` where
 * the rename is already made; left alone when moving would make it read another column: `was` still names one (two
 * columns shared it while a name was typed) or `now` names two. A reference left behind shows as a problem to fix,
 * never as a figure quietly reading the wrong column.
 */
function follow(f: ImportReportFormat, was: string, now: string): ImportReportFormat {
  const names = reportRowNames(f);
  if (was === now || names.includes(was) || names.filter((n) => n === now).length !== 1) return f;
  const totals = f.totals && { ...f.totals, figures: f.totals.figures.map((g) => ({
    ...g, ...(g.column === was ? { column: now } : {}), ...(g.where?.column === was ? { where: { ...g.where, column: now } } : {}),
  })) };
  return { ...f, totals, ...(f.reportDate === was ? { reportDate: now } : {}) };
}
/** A column's value rule without the parts its type doesn't use (a date form on a number, a split on text). */
function cleanRule<T extends ImportReportColumn | ImportReportContext>(c: T): T {
  const out = { ...c };
  if (out.type !== "date") delete out.date;
  if (out.type !== "number") { delete out.decimal; delete out.split; }
  return out;
}

/** A name not taken by the format's row (`base`, else `base_2` …). */
export function freeName(f: Pick<ImportReportFormat, "columns" | "context">, base: string): string {
  const taken = new Set(reportRowNames(f));
  let n = base, k = 2;
  while (taken.has(n)) n = `${base}_${k++}`;
  return n;
}

/** Splits a columns layout's column at character `at` (inside it): the left part keeps its name and rule, the right one is new text. */
export function splitColumn(f: ImportReportFormat, i: number, at: number): ImportReportFormat {
  const c = f.columns[i]!;
  const start = c.start ?? 0;
  const end = c.end ?? Infinity;
  if (at <= start || at >= end) return f;
  const left: ImportReportColumn = { ...c, end: at };
  const right: ImportReportColumn = { name: freeName(f, `${c.name}_2`), line: c.line ?? 0, start: at, end: c.end ?? null, type: "text" };
  return { ...f, columns: [...f.columns.slice(0, i), left, right, ...f.columns.slice(i + 1)] };
}

/**
 * A labels layout's column `i` split by `sep` (owner, 4 Dec): it keeps what is before the separator's first appearance
 * in its value (its name and rule), a new text column takes what is after it. A column split before is split again by
 * the same separator only (`splitByProblem`).
 */
export function splitColumnBy(f: ImportReportFormat, i: number, sep: string): ImportReportFormat {
  const c = f.columns[i];
  if (!c || c.label === undefined || splitByProblem(c, sep) !== null) return f;
  const from = c.pick?.from ?? 0;
  const left: ImportReportColumn = { ...c, pick: { sep, from, to: from + 1 } };
  const right: ImportReportColumn = { name: freeName(f, `${c.name}_2`), label: c.label, pick: { sep, from: from + 1, to: c.pick?.to ?? null }, type: "text" };
  return { ...f, columns: [...f.columns.slice(0, i), left, right, ...f.columns.slice(i + 1)] };
}

/** Why column `c` can't be split by `sep`, or null (its sample value, when known, must hold the separator). */
export function splitByProblem(c: ImportReportColumn, sep: string, sampleValue?: string | null): string | null {
  if (!sep) return "Type the separator, such as -.";
  if (sep.length > REPORT_PICK_SEP_MAX) return `A separator is ${REPORT_PICK_SEP_MAX} characters at most.`;
  if (c.pick && c.pick.sep !== sep) return `It is split by \u201c${c.pick.sep}\u201d already: split it by that again, or remove the part.`;
  if (c.pick && c.pick.to !== null && c.pick.to - c.pick.from < 2) return "It is one part already.";
  if ((c.pick?.from ?? 0) + 1 >= REPORT_PICK_PARTS_MAX) return `A value splits into ${REPORT_PICK_PARTS_MAX} parts at most.`;
  if (sampleValue && !sampleValue.includes(sep)) return `The sample's value has no \u201c${sep}\u201d.`;
  return null;
}

/** The column after `i` on the same line, or -1. */
export function nextOnLine(f: ImportReportFormat, i: number): number {
  const c = f.columns[i]!;
  const after = f.columns.map((x, k) => ({ x, k })).filter(({ x, k }) => k !== i && (x.line ?? 0) === (c.line ?? 0) && (x.start ?? 0) > (c.start ?? 0));
  return after.sort((a, b) => (a.x.start ?? 0) - (b.x.start ?? 0))[0]?.k ?? -1;
}
/** Merges column `i` with the next one on its line: one column over both, its name and rule kept. */
export function mergeWithNext(f: ImportReportFormat, i: number): ImportReportFormat {
  const n = nextOnLine(f, i);
  if (n < 0) return f;
  const c = f.columns[i]!;
  const merged: ImportReportColumn = { ...c, end: f.columns[n]!.end ?? null };
  return { ...f, columns: f.columns.flatMap((x, k) => (k === n ? [] : k === i ? [merged] : [x])), totals: dropColumn(f.totals, f.columns[n]!.name) };
}
/** Leaves column `i` out of the row (and out of the totals figures that read it). */
export function removeColumn(f: ImportReportFormat, i: number): ImportReportFormat {
  if (f.columns.length <= 1) return f;
  return { ...f, columns: f.columns.filter((_, k) => k !== i), totals: dropColumn(f.totals, f.columns[i]!.name) };
}
function dropColumn(t: ImportReportTotals | null, name: string): ImportReportTotals | null {
  if (!t) return t;
  const figures = t.figures.filter((g) => g.column !== name && g.where?.column !== name);
  return figures.length ? { ...t, figures } : null;
}

/** Where column `ci` sits among the row's names (reportRowNames' order: a split column's rest right after it). */
export function rowNameIndex(f: Pick<ImportReportFormat, "columns">, ci: number): number {
  let k = 0;
  for (const c of f.columns.slice(0, ci)) k += c.split ? 2 : 1;
  return k;
}

/**
 * Where column `ci` sits on the record, for its row in the Columns card: its characters (and record line, when a record
 * has more than one), or its label on a labels layout.
 */
export function columnPlace(f: ImportReportFormat, ci: number): string {
  const c = f.columns[ci];
  if (!c) return "";
  const kind = loadedKind(f);
  return kind.layout === "labels" ? `Label ${c.label ?? c.name}${c.pick ? `, ${partText(c.pick)} of its value split by \u201c${c.pick.sep}\u201d` : ""}`
    : `Characters ${(c.start ?? 0) + 1} to ${c.end ?? "the end"}${kind.lines.length > 1 ? ` of record line ${(c.line ?? 0) + 1}` : ""}`;
}

/** Which parts a pick keeps, in words: "part 1", "parts 2 to 3", "parts 2 on". */
function partText(p: { from: number; to: number | null }): string {
  if (p.to === p.from + 1) return `part ${p.from + 1}`;
  return p.to === null ? `parts ${p.from + 1} on` : `parts ${p.from + 1} to ${p.to}`;
}

/**
 * The row's name at `i` (reportRowNames' order: each column and its split part, then the context values) renamed; the
 * totals figures and the report date that read it follow (see `follow`).
 */
export function renameRowName(f: ImportReportFormat, i: number, name: string): ImportReportFormat {
  const was = reportRowNames(f)[i];
  if (was === undefined) return f;
  let k = 0;
  for (const [ci, c] of f.columns.entries()) {
    if (k++ === i) return follow({ ...f, columns: f.columns.map((x, j) => (j === ci ? { ...x, name } : x)) }, was, name);
    if (c.split && k++ === i) return follow({ ...f, columns: f.columns.map((x, j) => (j === ci ? { ...x, split: { name } } : x)) }, was, name);
  }
  const ctx = f.context[i - k]!;
  return follow({ ...f, context: f.context.map((c) => (c === ctx ? { ...c, name } : c)) }, was, name);
}

/** Context values: each one carried (with its name), or left out. */
export function setContext(f: ImportReportFormat, all: readonly ImportReportContext[], from: string, patch: Partial<ImportReportContext> | null): ImportReportFormat {
  const current = f.context.find((c) => c.from === from);
  if (patch === null) {
    const { reportDate, ...rest } = f;
    return { ...rest, context: f.context.filter((c) => c.from !== from), ...(reportDate && reportDate !== current?.name ? { reportDate } : {}) };
  }
  const base = current ?? all.find((c) => c.from === from);
  if (!base) return f;
  const next = cleanRule({ ...base, ...patch });
  const order = all.map((c) => c.from);
  const list = [...f.context.filter((c) => c.from !== from), next].sort((a, b) => order.indexOf(a.from) - order.indexOf(b.from));
  return { ...f, context: list };
}

/** What keeps the reading from saving, in the API's words (a name, a date form, a figure's column). */
export function reportProblems(f: ImportReportFormat): string[] {
  const out: string[] = [];
  const names = reportRowNames(f);
  const bad = names.find((n) => !FILE_COLUMN_NAME.test(n) || !n.trim());
  if (bad !== undefined) out.push(`"${bad}" can't be a name: give it letters or digits, without a quote or a backslash.`);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) out.push(`Two columns are named ${twice}: give each its own name.`);
  for (const c of [...f.columns, ...f.context]) if (c.type === "date" && !c.date) out.push(`${c.name}: confirm how its dates are written.`);
  f.totals?.figures.forEach((g) => {
    if (g.measure === "sum" && (!g.column || !names.includes(g.column))) out.push(`${g.name}: pick the column it adds up.`);
    if (g.where && (!g.where.values.length || !names.includes(g.where.column))) out.push(`${g.name}: name the codes its filter keeps.`);
    if (!g.name.trim()) out.push("Name each totals figure.");
  });
  return out;
}

// ---- The sample read

/** A sample line's number in the file (null for a big file's tail when the file's length isn't known). */
export function lineNumber(s: ImportReportDetectDto["sample"], i: number): number | null {
  if (s.tailFrom === null || i < s.tailFrom) return i + 1;
  return s.tailLine === null ? null : s.tailLine + (i - s.tailFrom);
}

/** The sample read through `f`: each line's role, the first `keep` rows, and what the checks found. */
export function readSample(s: ImportReportDetectDto["sample"], f: ImportReportFormat, keep = 50) {
  return readReportLines(s.lines, f, { gapAt: s.tailFrom, partial: !s.complete, keep });
}

/** A role's colour slot and label in the marked-up preview (colour and text, never colour alone). */
export const ROLE_SLOT: Record<ReportLineRole, CategorySlot> = { page: 1, titles: 2, record: 3, context: 4, total: 5, unclassified: 6, skipped: "neutral", blank: "neutral" };
export function roleLabel(info: LineInfo, lines: number): string {
  if (info.role === "record" && lines > 1) return `Record line ${(info.slot ?? 0) + 1}`;
  return REPORT_LINE_ROLE_LABEL[info.role];
}

/** Which lines a preview shows. */
export const LINE_FILTERS = ["all", "record", "total", "unclassified"] as const;
export type LineFilter = (typeof LINE_FILTERS)[number];
export const LINE_FILTER_LABEL: Record<LineFilter, string> = { all: "All lines", record: "Records", total: "Totals", unclassified: "Fits no layout" };

/**
 * A total line of the loaded kind's pages in the sample: its label, the numbers of its first block, how often it is
 * printed, whether records follow its last block, and so what it totals (totalsScope, as detect proposes it).
 */
export type TotalLine = { label: string; numbers: string[]; count: number; rowsAfter: boolean; scope: "section" | "file" };

/** The total lines of the loaded kind's pages in the sample, each label once. */
export function totalLines(s: ImportReportDetectDto["sample"], f: ImportReportFormat): TotalLine[] {
  const found = new Map<string, { label: string; numbers: string[]; count: number; last: number }>();
  let lastRow = -1;
  const reader = new ReportReader({ ...f, totals: null }, {
    row: (_row, line) => { lastRow = line; },
    total: (lines, line, kinds) => {
      if (!kinds?.includes(f.load)) return;
      const label = blockLabel(lines);
      if (!label) return;
      const had = found.get(label);
      if (had) { had.count++; had.last = line; }
      else found.set(label, { label, numbers: blockNumbers(lines).map((n) => n.text), count: 1, last: line });
    },
  });
  s.lines.forEach((l, i) => { if (s.tailFrom !== null && i === s.tailFrom) reader.gap(); reader.push(l); });
  reader.end();
  return [...found.values()].map(({ last, ...x }) => {
    const rowsAfter = lastRow > last;
    return { ...x, rowsAfter, scope: totalsScope({ printed: x.count, rowsAfter, complete: s.complete }) };
  });
}

/** What the chosen total line totals, in one sentence under its select (spec §8: the scope follows from where it is printed; `stored`: the reading's, said when the sample doesn't print the line). */
export function scopeNote(l: TotalLine | undefined, stored: "section" | "file"): string {
  if (!l) return `It isn't printed on this kind's pages in the sample, so it keeps totalling ${stored === "file" ? "the whole file" : "each section above it"}. Read a sample that prints it to check.`;
  if (l.scope === "file") return "Totals the whole file: printed once, after the last record.";
  if (l.count > 1) return `Totals each section above it (${l.count.toLocaleString("en-US")} in the sample).`;
  if (l.rowsAfter) return "Totals the rows above it. The sample prints rows after it, which have no total of their own.";
  return "Totals each section above it: the sample skips the middle of the file, where it may be printed again.";
}

/** Totals with the scope where its line is printed gives (`lines`: totalLines of the sample); kept when the sample doesn't print it. */
export function scopedTotals(t: ImportReportTotals, lines: readonly TotalLine[]): ImportReportTotals {
  const l = lines.find((x) => x.label === t.match);
  return l && l.scope !== t.scope ? { ...t, scope: l.scope } : t;
}
/** A format whose totals take the scope the sample gives (scopedTotals). */
export const withScope = (f: ImportReportFormat, s: ImportReportDetectDto["sample"]): ImportReportFormat =>
  (f.totals ? { ...f, totals: scopedTotals(f.totals, totalLines(s, f)) } : f);

/**
 * Whether `f` still reads sample `s` as every day's check would (its page header found, no more lines fitting no layout
 * than it allows, or than the sample's own proposal leaves) and knows the same record kinds as `proposed`: another
 * sample (a date, a zip member) then keeps the reading as it was changed; else the sample's proposal replaces it.
 */
export function readsLike(s: ImportReportDetectDto["sample"], f: ImportReportFormat, proposed: ImportReportFormat): boolean {
  const kinds = (x: ImportReportFormat) => x.kinds.map((k) => `${k.id}\u0000${k.title}\u0000${k.layout}`).join("\n");
  if (kinds(f) !== kinds(proposed)) return false;
  const o = readSample(s, { ...f, totals: null }, 0).outcome;
  const nonBlank = o.lines - o.roles.blank;
  if (f.page.start && nonBlank > 0 && o.pages === 0) return false;
  if (o.roles.unclassified <= unclassifiedAllowed(f.unclassified, nonBlank, !!f.totals)) return true;
  return o.roles.unclassified <= readSample(s, { ...proposed, totals: null }, 0).outcome.roles.unclassified;
}

/** The number columns a sum may add up, and every column a code filter may read. */
export const numberColumns = (f: ImportReportFormat): string[] => f.columns.filter((c) => c.type === "number").map((c) => c.name);

/** A first totals check on the total line `label`: the rows counted at its first number. */
export function newTotals(label: string, scope: "section" | "file"): ImportReportTotals {
  return { match: label, scope, figures: [{ name: "Rows", at: [1], measure: "count", scale: 1 }] };
}
export function setFigure(t: ImportReportTotals, i: number, patch: Partial<ImportReportFigure>): ImportReportTotals {
  return {
    ...t,
    figures: t.figures.map((g, k) => {
      if (k !== i) return g;
      const next = { ...g, ...patch };
      if (next.measure === "count") delete next.column;
      if (!next.where) delete next.where;
      return next;
    }),
  };
}
export const addFigure = (t: ImportReportTotals, columns: readonly string[]): ImportReportTotals =>
  (t.figures.length >= REPORT_FIGURES_MAX ? t : { ...t, figures: [...t.figures, { name: columns[0] ?? "Amount", at: [Math.min(60, t.figures.length + 1)], measure: columns.length ? "sum" : "count", ...(columns[0] ? { column: columns[0] } : {}), scale: 1 }] });
export const removeFigure = (t: ImportReportTotals, i: number): ImportReportTotals | null => {
  const figures = t.figures.filter((_, k) => k !== i);
  return figures.length ? { ...t, figures } : null;
};

/** Codes typed as a list ("3102, 3300 3500") to a filter's values: each once, trimmed. */
export const codesOf = (text: string): string[] => [...new Set(text.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))].slice(0, REPORT_CODES_MAX);
/** The codes field's text: as typed while it still says `values` (its separators and a trailing comma kept), else the values themselves. */
export const codesText = (typed: string, values: readonly string[]): string => (codesOf(typed).join("\u0000") === values.join("\u0000") ? typed : values.join(", "));

/** One line summing up a reading: "Print report: Table 1, 804 rows in the sample, 14 columns, totals check on". */
export function summaryOf(f: ImportReportFormat, rows: number | null): string {
  const k = loadedKind(f);
  const per = k.layout === "labels" ? "label blocks" : k.lines.length > 1 ? `${k.lines.length} lines per record` : "one line per record";
  return `Print report: ${k.title}, ${per}${rows === null ? "" : `, ${rows.toLocaleString("en-US")} row${rows === 1 ? "" : "s"} in the sample`}, ${reportRowNames(f).length} columns, totals check ${f.totals ? "on" : "off"}.`;
}

/** The date forms a column may be confirmed in (the detected ones first). */
export const dateOptions = (confirm: readonly { name: string; options: readonly ReportDateForm[] }[], name: string, all: readonly ReportDateForm[]): ReportDateForm[] => {
  const first = confirm.find((c) => c.name === name)?.options ?? [];
  return [...first, ...all.filter((x) => !first.includes(x))];
};
