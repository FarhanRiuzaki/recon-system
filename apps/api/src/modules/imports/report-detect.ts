// Detect (spec 2026-12-01 §7.2): a sample of a print report (its first and last lines) to a proposed Report format,
// stored as data (packages/shared/src/import-report.ts reads it). Measured on the owner's eight samples (one shared rule
// set, no per-file code): the page start is the first worded line that repeats; the page header is the offsets after it
// whose line keys occur about once per page; record kinds are told apart by the header's skeleton (its labels, its words
// without values); label : value lines are context (in the header) or a labels layout (in the data); data lines are
// clustered by their token start / end positions, a cluster that almost always follows another is its continuation line;
// columns come from character occupancy, their read spans from their alignment, their names from the column titles in
// order; values are typed by what they all fit (numbers, dates against the report's own date, times, card numbers by
// Luhn); a total line whose figures match the rows uniquely is suggested as the totals check. Nothing here logs a line.
import type {
  ImportReportColumn, ImportReportContext, ImportReportFigure, ImportReportFormat, ImportReportKind, ImportReportKindProposal, ImportReportTotals,
} from "@starterkit/shared/contracts/import-report";
import {
  blockLabel, blockNumbers, cleanLine, fullKey, hkey, isColumnTitles, jaccard, nameOfLabel, parseLabels, readDate, readNumber, REPORT_COLUMNS_MAX,
  REPORT_CONTEXT_MAX, REPORT_DATE_FORMS, REPORT_FIGURES_MAX, REPORT_KINDS_MAX, type ReportDateForm, ReportReader, SEP, segments, shapeOf, skeleton, toMicro, TOTAL, totalsScope,
} from "@starterkit/shared/import-report";
import type { FILE_ENCODINGS } from "@starterkit/shared/sources";

/** A sample: its lines (the head, then the tail from `tailFrom`), and whether they are the whole file. */
export type ReportSample = { lines: string[]; tailFrom: number | null; complete: boolean };
export type ReportProposal = { format: ImportReportFormat | null; kinds: ImportReportKindProposal[]; context: ImportReportContext[]; notes: string[] };

const letters = (s: string) => (s.match(/[A-Za-z]/g) ?? []).length;
const PAGE_FREE = /^(PAGE|HALAMAN)\s*\d+$/i;
const PAGE_LABEL = /^(PAGE|HALAMAN|HAL|PG)\.?$/i;
const words = (line: string) => segments(line, /\S+/g);
const DAY = 86_400_000;
/** Bounds on detect's work, whatever the sample: line shapes clustered, columns per record line, total blocks and number columns compared. */
const CLUSTERS_MAX = 200, COLUMNS_MAX = 300, BLOCKS_MAX = 5000, SUM_COLUMNS_MAX = 40, LABELS_MAX = 20;
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? 0; };

/** Whether the first character of each line is ASA carriage control (`1` new page, `0` / `-` / `+` / ` ` spacing). */
export function detectAsa(lines: readonly string[]): boolean {
  const ne = lines.filter((l) => l.length);
  const ok = ne.filter((l) => " 01-+".includes(l[0]!)).length;
  const ones = ne.filter((l) => l[0] === "1").length, zeros = ne.filter((l) => l[0] === "0").length;
  return ne.length > 0 && ok >= 0.97 * ne.length && ones >= 1 && zeros + ones >= 0.005 * ne.length && ne.filter((l) => /^[01]\d/.test(l)).length <= 0.01 * (ones + zeros);
}

// ---- Value types

type Typed = { type: "text" | "number" | "date" | "time"; date?: ReportDateForm; decimal?: "." | ","; split?: boolean; card?: boolean; options?: ReportDateForm[]; why?: string };
const NUM_DOT = /^[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?-?$/;
const NUM_COMMA = /^[-+]?(\d{1,3}(\.\d{3})+|\d+)(,\d+)?-?$/;
const TIME = /^([01]\d|2[0-3]):?[0-5]\d:?[0-5]\d(\d\d)?$/;
const AMOUNT_NAME = /AMT|AMOUNT|NOMINAL|JUMLAH|TOTAL|FEE|SUM/i;
const luhn = (s: string) => { let sum = 0; for (let i = 0; i < s.length; i++) { let d = Number(s[s.length - 1 - i]); if (i % 2) { d *= 2; if (d > 9) d -= 9; } sum += d; } return sum % 10 === 0; };
const ts = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

/** What every value of a column fits: a date (its form, the forms it also fits near the report's date), a time, a number, else text. */
export function inferType(values: readonly string[], name: string, ref: number | null): Typed {
  const v = values.map((x) => x.trim()).filter(Boolean);
  if (!v.length) return { type: "text" };
  const all = (re: RegExp) => v.every((x) => re.test(x));
  const dateHint = /DATE|DTE|TGL|TANGGAL|DT\b/i.test(name), timeHint = /TIME|TME|JAM/i.test(name);
  const sample = v.slice(0, 2000);
  // each form tried on the values until one doesn't read (most forms stop at the first value)
  const dates = /^\d/.test(sample[0]!) ? REPORT_DATE_FORMS.flatMap((form) => {
    const t: string[] = [];
    for (const x of sample) { const d = readDate(form, x); if (d === null) return []; t.push(d); }
    return [{ form, dist: median(t.map((d) => (ref === null ? 0 : Math.abs(ts(d) - ref)))) }];
  }) : [];
  const isTime = all(TIME) && !v.every((x) => /^\d{4,5}$/.test(x)) && (timeHint || v.some((x) => x.includes(":")));
  if (dates.length && !(isTime && (timeHint || !dateHint))) {
    // a short run of digits is a code unless the column says it is a date
    if (!dateHint && /^\d+$/.test(v[0]!) && v[0]!.length <= 6) return { type: "text" };
    dates.sort((a, b) => a.dist - b.dist);
    const best = dates[0]!;
    const out: Typed = { type: "date", date: best.form };
    const orderOf = (f: string) => f.replace(/[^DMY]/g, "").replace(/Y+/, "Y").replace(/D+/, "D").replace(/M+/, "M");
    const alt = dates.filter((d) => orderOf(d.form) !== orderOf(best.form));
    if (ref === null && alt.length) out.why = "The report prints no date of its own to compare with: confirm how its dates are written.";
    else if (ref !== null && alt.some((d) => d.dist < 45 * DAY)) out.why = "Read either way, the dates are near the report's own date: confirm how they are written.";
    else if (ref !== null && best.dist > 400 * DAY) out.why = `The dates are ${Math.round(best.dist / DAY)} days from the report's own date: confirm how they are written.`;
    if (out.why) out.options = [best.form, ...alt.map((d) => d.form)].slice(0, 4);
    return out;
  }
  if (isTime) return { type: "time" };
  const digits = v.map((x) => x.replace(/[ -]/g, ""));
  if (digits.every((x) => /^\d{12,19}$/.test(x))) return { type: "text", card: digits.filter(luhn).length > 0.9 * v.length };
  if (v.some((x) => /^0\d/.test(x)) && all(/^\d+$/)) return { type: "text" };
  if (all(/^[-+]?\d+-?$/)) return AMOUNT_NAME.test(name) ? { type: "number", decimal: "." } : { type: "text" };
  if (all(NUM_DOT) && v.some((x) => /[.,]/.test(x))) return { type: "number", decimal: "." };
  if (all(NUM_COMMA) && v.some((x) => /[.,]/.test(x))) return { type: "number", decimal: "," };
  // a composite like "1,185,000.00-360 (2)": its number first, the rest apart
  if (v.every((x) => readNumber(x.replace(/^([-+]?[\d,]*\.?\d+-?).*$/, "$1")) !== null) && v.filter((x) => /^[\d,]*\.\d+|^\d{1,3}(,\d{3})+/.test(x)).length > 0.5 * v.length
    && v.some((x) => /^[-+]?[\d,]*\.?\d+-?\S/.test(x))) return { type: "number", decimal: ".", split: true };
  return { type: "text" };
}

// ---- Columns of a columns layout

type Span = [number, number];
type HW = { r: number; start: number; end: number; text: string };

/** Column spans of one record line: runs of occupied positions; a text run split where a left-aligned field always starts. */
function columnSpans(L: readonly string[]): Span[] {
  const w = Math.max(...L.map((l) => l.length));
  const occ = new Array<number>(w + 1).fill(0), alpha = new Array<number>(w + 1).fill(0);
  for (const l of L) for (let i = 0; i < l.length; i++) if (l[i] !== " ") { occ[i]!++; if (/[A-Za-z]/.test(l[i]!)) alpha[i]!++; }
  const n = L.length, thr = n >= 50 ? n * 0.005 : 0;
  const spans: Span[] = [];
  let s = -1;
  for (let i = 0; i <= w; i++) { const on = occ[i]! > thr; if (on && s < 0) s = i; if (!on && s >= 0) { spans.push([s, i]); s = -1; } }
  const out: Span[] = [];
  for (const [a0, b] of spans) {
    let a = a0;
    if (n >= 20) for (let p = a + 1; p < b - 1; p++) if (occ[p - 1]! <= 0.1 * n && occ[p]! >= 0.9 * n && alpha[p]! >= 0.6 * occ[p]!) { out.push([a, p - 1]); a = p; }
    out.push([a, b]);
  }
  return out;
}

/** Column titles to columns: words grouped (stacked lines overlapping), groups matched to columns in order, a group over several columns split by overlap. */
function nameColumns(spans: Span[], hl: readonly string[]): HW[][] {
  const ws: HW[] = hl.flatMap((h, r) => words(h).map((w) => ({ ...w, r })));
  const par = ws.map((_, i) => i);
  const f = (i: number): number => (par[i] === i ? i : (par[i] = f(par[i]!)));
  for (let i = 0; i < ws.length; i++) for (let j = i + 1; j < ws.length; j++) {
    const a = ws[i]!, b = ws[j]!;
    if (a.r !== b.r && Math.min(a.end, b.end) > Math.max(a.start, b.start)) par[f(i)] = f(j);
  }
  const gm = new Map<number, HW[]>();
  ws.forEach((w, i) => { const k = f(i); gm.set(k, [...(gm.get(k) ?? []), w]); });
  const groups = [...gm.values()].map((g) => ({ ws: g, a: Math.min(...g.map((w) => w.start)), b: Math.max(...g.map((w) => w.end)) })).sort((x, y) => x.a - y.a);
  const G = groups.length, C = spans.length, INF = 1e9;
  const cost = (g: { a: number; b: number }, [a, b]: Span) => (Math.min(b, g.b) > Math.max(a, g.a) ? 0 : Math.min(Math.abs(a - g.b), Math.abs(g.a - b)));
  const dp = Array.from({ length: G + 1 }, () => new Array<number>(C + 1).fill(INF));
  const bk = Array.from({ length: G + 1 }, () => new Array<number>(C + 1).fill(0));
  dp[0]![0] = 0;
  for (let i = 0; i <= G; i++) for (let j = 0; j <= C; j++) {
    const d = dp[i]![j]!;
    if (d >= INF) continue;
    if (j < C && d + 0.5 < dp[i]![j + 1]!) { dp[i]![j + 1] = d + 0.5; bk[i]![j + 1] = 1; }
    if (i < G && d + 25 < dp[i + 1]![j]!) { dp[i + 1]![j] = d + 25; bk[i + 1]![j] = 2; }
    if (i < G && j < C) { const c = d + cost(groups[i]!, spans[j]!); if (c < dp[i + 1]![j + 1]!) { dp[i + 1]![j + 1] = c; bk[i + 1]![j + 1] = 3; } }
  }
  const match = new Array<number>(C).fill(-1);
  for (let i = G, j = C; i > 0 || j > 0;) { const b = bk[i]![j]; if (b === 1) j--; else if (b === 2) i--; else { match[j - 1] = i - 1; i--; j--; } }
  const names: HW[][] = spans.map(() => []);
  const matched = new Set(match.filter((g) => g >= 0));
  // a group left out (the second word of "TRAN CDE") joins the column of the matched group beside it
  groups.forEach((g, gi) => {
    if (matched.has(gi)) return;
    let best = -1, bd = 4;
    match.forEach((mg, c) => { if (mg < 0) return; const o = groups[mg]!; const gap = Math.min(Math.abs(g.a - o.b), Math.abs(o.a - g.b)); if (gap < bd && cost(g, spans[c]!) <= 3) { bd = gap; best = c; } });
    if (best >= 0) names[best]!.push(...g.ws);
  });
  match.forEach((g, c) => {
    if (g < 0) return;
    const grp = groups[g]!;
    const near = [c - 1, c, c + 1].filter((k) => k >= 0 && k < C && (k === c || match[k] === -1) && cost(grp, spans[k]!) === 0);
    for (const w of grp.ws) {
      let best = c, bo = -1;
      if (near.length > 1) for (const k of near) { const o = Math.min(spans[k]![1], w.end) - Math.max(spans[k]![0], w.start); if (o > bo) { bo = o; best = k; } }
      names[best]!.push(w);
    }
  });
  return names;
}

type ColDraft = { title: string; named: boolean; line: number; start: number; end: number; rs: number; re: number | null; typed: Typed; fillDown?: boolean };
type KindDraft = { title: string; key: string; layout: "columns" | "labels"; shapes: number[][][]; columns: ColDraft[]; rows: number; titles: string[]; lead?: string };

function columnKinds(key: string, title: string, idx: number[], titlesRaw: string[], lines: string[], ref: number | null, notes: string[], ruler?: string): KindDraft[] {
  const rulerSpans = ruler ? segments(ruler, /[-=]+/g).map((g) => [g.start, g.end] as Span) : null;
  const cand = idx.filter((i) => /\d/.test(lines[i]!) && segments(lines[i]!).length >= 2);
  if (!cand.length) return [];
  const prof = new Map<number, Set<number>>();
  for (const i of cand) prof.set(i, shapeOf(lines[i]!));
  type Cl = { lines: number[]; profile: Set<number> };
  const bySig = new Map<string, number[]>();
  for (const i of cand) {
    const l = lines[i]!;
    const ind = l.length - l.trimStart().length;
    const t = l.trim().split(/\s+/)[0]!;
    const sig = `${ind}|${/^\d[\d,./:-]*$/.test(t) ? "N" : /\d/.test(t) ? "X" : "A"}`;
    bySig.set(sig, [...(bySig.get(sig) ?? []), i]);
  }
  const mkProfile = (ls: number[]) => { const c = new Map<number, number>(); for (const i of ls) for (const x of prof.get(i)!) c.set(x, (c.get(x) ?? 0) + 1); return new Set([...c].filter(([, n]) => n >= 0.4 * ls.length).map(([x]) => x)); };
  // the largest CLUSTERS_MAX line shapes only: a file of irregular lines can't make the merge below run long
  const groups = [...bySig.values()].sort((a, b) => b.length - a.length);
  if (groups.length > CLUSTERS_MAX) notes.push(`${title || "A table"}: its lines have too many shapes; the ${CLUSTERS_MAX} most common are read.`);
  let cls: Cl[] = groups.slice(0, CLUSTERS_MAX).map((ls) => ({ lines: ls, profile: mkProfile(ls) }));
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let a = 0; a < cls.length; a++) for (let b = a + 1; b < cls.length; b++) {
      if (jaccard(cls[a]!.profile, cls[b]!.profile) >= 0.5) {
        const ls = [...cls[a]!.lines, ...cls[b]!.lines].sort((x, y) => x - y);
        cls[a] = { lines: ls, profile: mkProfile(ls) };
        cls.splice(b, 1);
        merged = true;
        break outer;
      }
    }
  }
  const minSize = Math.max(1, Math.floor(cand.length * 0.01));
  const rare = cls.filter((c) => c.lines.length < minSize);
  cls = cls.filter((c) => c.lines.length >= minSize);
  if (rare.length) notes.push(`${title || "A table"}: ${rare.reduce((a, c) => a + c.lines.length, 0)} odd sample lines fit none of its record lines.`);
  const clusterOf = new Map<number, number>();
  cls.forEach((c, k) => c.lines.forEach((i) => clusterOf.set(i, k)));
  const isData = new Set(cand);
  const starts = new Map<number, number>();
  for (const i of cand) if (!isData.has(i - 1)) { const k = clusterOf.get(i); if (k !== undefined) starts.set(k, (starts.get(k) ?? 0) + 1); }
  const follow = cls.map(() => new Map<number, number>());
  for (const i of cand) {
    const k = clusterOf.get(i);
    const pk = isData.has(i - 1) ? clusterOf.get(i - 1) : undefined;
    if (k !== undefined) follow[k]!.set(pk ?? -1, (follow[k]!.get(pk ?? -1) ?? 0) + 1);
  }
  const leads: number[] = [];
  const slotsOf = new Map<number, { lead: number; slot: number }>();
  const order = cls.map((_, k) => k).sort((a, b) => (starts.get(b) ?? 0) - (starts.get(a) ?? 0) || cls[b]!.lines.length - cls[a]!.lines.length);
  for (const k of order) {
    // a continuation line: almost always right after a lead (or after a continuation of it)
    let best: { lead: number; slot: number } | null = null;
    for (const lead of leads) {
      const chain = [lead, ...[...slotsOf].filter(([, v]) => v.lead === lead).map(([c]) => c)];
      const after = chain.reduce((a, c) => a + (follow[k]!.get(c) ?? 0), 0);
      if (after >= 0.9 * cls[k]!.lines.length) {
        const pred = chain.reduce((b, c) => ((follow[k]!.get(c) ?? 0) > (follow[k]!.get(b) ?? 0) ? c : b), lead);
        best = { lead, slot: pred === lead ? 1 : slotsOf.get(pred)!.slot + 1 };
        break;
      }
    }
    if (best && best.slot < 4) slotsOf.set(k, best); else leads.push(k);
  }
  // a second lead whose characters sit inside the main lead's columns is the same record (a ditto row: its group key blank)
  const alts = new Map<number, number[]>();
  const main = leads[0];
  if (main !== undefined) {
    const sp = columnSpans(cls[main]!.lines.map((i) => lines[i]!));
    const inCol = new Uint8Array(Math.max(...sp.map((x) => x[1])) + 1);
    for (const [a, b] of sp) inCol.fill(1, a, b);
    for (const k of [...leads]) {
      if (k === main || [...slotsOf.values()].some((v) => v.lead === k)) continue;
      let inside = 0, total = 0;
      for (const i of cls[k]!.lines.slice(0, 500)) { const l = lines[i]!; for (let p = 0; p < l.length; p++) if (l[p] !== " ") { total++; if (inCol[p]) inside++; } }
      if (inside >= 0.95 * total) { alts.set(main, [...(alts.get(main) ?? []), k]); leads.splice(leads.indexOf(k), 1); }
    }
  }
  const out: KindDraft[] = [];
  for (const lead of leads) {
    const bySlot: number[][] = [[lead, ...(alts.get(lead) ?? [])]];
    for (const [c, v] of slotsOf) if (v.lead === lead) (bySlot[v.slot] ??= []).push(c);
    const slotCl = bySlot.filter(Boolean);
    const slotLines = slotCl.map((cs) => cs.flatMap((c) => cls[c]!.lines).sort((a, b) => a - b));
    const nSlots = slotLines.length;
    // column titles: one title line per record line, else all stacked over the lead line
    const hdr = titlesRaw.length === nSlots && nSlots > 1 ? titlesRaw.map((h, s) => ({ s, lines: [h] })) : [{ s: 0, lines: titlesRaw }];
    const columns: ColDraft[] = [];
    slotLines.forEach((ls, s) => {
      const L = ls.map((i) => lines[i]!);
      const hl = hdr.find((h) => h.s === s)?.lines ?? [];
      const spans = columnSpans(L).slice(0, COLUMNS_MAX);
      if (rulerSpans && s === 0) for (let c = spans.length - 1; c > 0; c--) {
        const g = rulerSpans.find(([a, b]) => spans[c - 1]![0] >= a && spans[c]![1] <= b + 1);
        if (g && spans[c]![0] - spans[c - 1]![1] <= 1) { spans[c - 1] = [spans[c - 1]![0], spans[c]![1]]; spans.splice(c, 1); }
      }
      for (let c = 1; c < spans.length;) {
        // digit groups one space apart: a spaced card number
        const digits = (k: number) => { const v = L.map((l) => l.slice(spans[k]![0], spans[k]![1])).filter((x) => x.trim()); return v.length > 0 && v.filter((x) => /^\d[\d ]*$/.test(x.trim()) && x.trim().length === spans[k]![1] - spans[k]![0]).length >= 0.95 * v.length; };
        if (spans[c]![0] - spans[c - 1]![1] === 1 && spans[c]![1] - spans[c]![0] <= 4 && spans[c - 1]![1] - spans[c - 1]![0] <= 24 && digits(c) && digits(c - 1)) { spans[c - 1] = [spans[c - 1]![0], spans[c]![1]]; spans.splice(c, 1); } else c++;
      }
      const names = nameColumns(spans, hl);
      // an unnamed text column one space after a named text column is part of it ("ISS INQ" under "TRAN TYPE")
      for (let c = spans.length - 1; c > 0; c--) {
        const txt = (k: number) => L.filter((l) => /[A-Za-z]/.test(l.slice(spans[k]![0], spans[k]![1]))).length >= 0.5 * L.length;
        if (!names[c]!.length && names[c - 1]!.length && spans[c]![0] - spans[c - 1]![1] <= 1 && txt(c) && txt(c - 1)) { spans[c - 1] = [spans[c - 1]![0], spans[c]![1]]; spans.splice(c, 1); names.splice(c, 1); }
      }
      const slotCols: ColDraft[] = spans.map(([a, b], c) => {
        const nm = names[c]!.sort((x, y) => x.r - y.r || x.start - y.start).map((x) => x.text).join(" ");
        const name = nm || `col ${s ? `${s + 1} ` : ""}${a + 1}`;
        return { title: name, named: !!nm, line: s, start: a, end: b, rs: a, re: b, typed: inferType(L.map((l) => l.slice(a, b).trim()), name, ref) };
      });
      // a column blank in many rows and set at a group's start: filled down
      if (s === 0) for (const c of slotCols) {
        const vals = L.map((l) => l.slice(c.start, c.end).trim());
        const blank = vals.filter((v) => !v).length;
        if (blank >= 0.2 * vals.length && blank < vals.length && c.start <= 20) c.fillDown = true;
      }
      // read spans: a right-aligned column reaches left to the previous one, a left-aligned one right to the next
      slotCols.forEach((c, i) => {
        let l = 0, r = 0;
        for (const x of L) { const v = x.slice(c.start, c.end); if (!v.trim()) continue; if (v[0] !== " ") l++; if (v.length === c.end - c.start && v[v.length - 1] !== " ") r++; }
        const right = r > l;
        c.rs = right ? (i ? slotCols[i - 1]!.end + 1 : 0) : c.start;
        c.re = !right ? (i + 1 < slotCols.length ? slotCols[i + 1]!.start - 1 : null) : c.end;
        if (i + 1 < slotCols.length && !right) {
          // two neighbours reaching into one gap: a right-aligned one wins it
          const n = slotCols[i + 1]!;
          let nl = 0, nr = 0;
          for (const x of L) { const v = x.slice(n.start, n.end); if (!v.trim()) continue; if (v[0] !== " ") nl++; if (v.length === n.end - n.start && v[v.length - 1] !== " ") nr++; }
          if (nr > nl) c.re = c.end;
        }
        if (c.re !== null && c.re <= c.rs) c.re = c.end;
      });
      // a sign printed right after a number ("241,998.00-" on a refund), too rare to count as occupied: the read span takes it
      slotCols.forEach((c, i) => {
        if (c.typed.type !== "number" || c.typed.split || c.re !== c.end) return;
        const n = slotCols[i + 1];
        if (n && n.rs <= c.end && (n.re === null || n.re > c.end)) return; // the next column reads that character
        if (L.some((l) => (l[c.end] === "-" || l[c.end] === "+") && /\d/.test(l[c.end - 1] ?? "") && (c.end + 1 >= l.length || l[c.end + 1] === " "))) c.re = c.end + 1;
      });
      columns.push(...slotCols);
    });
    out.push({
      title, key, layout: "columns", rows: slotLines[0]!.length, titles: titlesRaw.map(fullKey), columns,
      shapes: slotCl.map((cs) => cs.map((c) => [...cls[c]!.profile].sort((a, b) => a - b).slice(0, 400))),
    });
  }
  return out;
}

function labelKind(key: string, title: string, idx: number[], lines: string[], ref: number | null): KindDraft {
  // the label a record starts with: the most common first label after a ruler
  const firsts = new Map<string, number>();
  let prev = -2;
  for (const i of idx) {
    if (i !== prev + 1 && lines.slice(prev + 1, i).some((l) => SEP.test(l))) {
      const first = parseLabels(lines[i]!).pairs[0]?.label;
      if (first) firsts.set(first, (firsts.get(first) ?? 0) + 1);
    }
    prev = i;
  }
  // no ruler between blocks in the sample: a block starts at the first label of the kind's first line
  const lead = [...firsts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? (idx.length ? parseLabels(lines[idx[0]!]!).pairs[0]?.label : undefined);
  const values = new Map<string, string[]>();
  const order: string[] = [];
  const seen = new Map<string, number>();
  let rec = 0;
  for (const i of idx) {
    const pairs = parseLabels(lines[i]!).pairs;
    if (lead && pairs[0]?.label === lead) { rec++; seen.clear(); }
    for (const p of pairs) {
      const n = (seen.get(p.label) ?? 0) + 1;
      seen.set(p.label, n);
      const name = n > 1 ? `${p.label} #${n}` : p.label;
      if (!values.has(name)) { values.set(name, []); order.push(name); }
      values.get(name)!.push(p.value);
    }
  }
  const columns: ColDraft[] = order.map((n) => ({ title: n, named: true, line: 0, start: 0, end: 0, rs: 0, re: null, typed: inferType(values.get(n)!, n, ref) }));
  return { title, key, layout: "labels", shapes: [], columns, rows: Math.max(rec, 1), titles: [], ...(lead ? { lead } : {}) };
}

// ---- The whole sample

type Page = { start: number; zoneEnd: number; key: string; title: string };

/** Proposes how to read the report in `sample` (its lines as read, `encoding` kept for the format). */
export function detectReport(sample: ReportSample, encoding: (typeof FILE_ENCODINGS)[number]): ReportProposal {
  const notes: string[] = [];
  const asa = detectAsa(sample.lines.slice(0, 5000));
  const lines = sample.lines.map((l) => cleanLine(l, asa));
  const hk = lines.map(hkey);
  const hkCount = new Map<string, number>();
  for (const k of hk) hkCount.set(k, (hkCount.get(k) ?? 0) + 1);
  if (!lines.some((l) => l.trim())) return { format: null, kinds: [], context: [], notes: ["The file is empty: there is nothing to read."] };

  // the page start: the first worded line whose key repeats
  let pageStart: string | null = null;
  for (let i = 0; i < lines.length && i < 400; i++) {
    const k = hk[i]!;
    if (k === "BLANK" || k === "SEP") continue;
    if ((hkCount.get(k) ?? 0) >= 2 && letters(k) >= 3 && !TOTAL.test(lines[i]!)) { pageStart = k; break; }
  }
  let starts = pageStart ? hk.flatMap((k, i) => (k === pageStart ? [i] : [])) : [];
  const header: string[][] = [];
  if (starts.length >= 2) {
    // the header: offsets whose lines are header-only (their key occurs about once per page, at that offset)
    for (let off = 1; off < 30; off++) {
      const at = new Map<string, number>();
      let n = 0;
      for (const s of starts) { const k = hk[s + off]; if (k !== undefined) { at.set(k, (at.get(k) ?? 0) + 1); n++; } }
      const allowed = [...at].filter(([k, c]) => k === "SEP" || k === "BLANK" || (c >= 2 && (hkCount.get(k) ?? 0) <= 1.3 * c + 2)).map(([k]) => k);
      const cover = [...at].filter(([k]) => allowed.includes(k)).reduce((a, [, c]) => a + c, 0);
      const real = [...at].filter(([k]) => allowed.includes(k) && k !== "SEP" && k !== "BLANK").reduce((a, [, c]) => a + c, 0);
      if (cover < 0.8 * n) break;
      header.push(allowed);
      if (real === 0) {
        // a separator or blank offset stays only when a header offset follows it
        const nextAt = new Map<string, number>();
        for (const s of starts) { const k = hk[s + off + 1]; if (k) nextAt.set(k, (nextAt.get(k) ?? 0) + 1); }
        const ok = [...nextAt].filter(([k, c]) => k !== "SEP" && k !== "BLANK" && c >= 2 && (hkCount.get(k) ?? 0) <= 1.3 * c + 2).reduce((a, [, c]) => a + c, 0);
        if (ok < 0.8 * starts.length) { header.pop(); break; }
      }
    }
  } else {
    // one page: the header runs to the last separator above the first line of numbers, else to the column titles
    pageStart = null;
    starts = [0];
    let end = -1;
    for (let i = 0; i < Math.min(lines.length, 60); i++) if (SEP.test(lines[i]!) && lines.slice(i + 1, i + 4).some((l) => /\d/.test(l) && !SEP.test(l))) { end = i; break; }
    if (end < 0) for (let i = 0; i < Math.min(lines.length, 60); i++) if (isColumnTitles(lines[i]!)) end = i;
    for (let off = 1; off <= end; off++) header.push([hk[off]!]);
    notes.push("No page header repeats: the file is read as one page.");
  }

  // page zones, context and boilerplate
  const pages: Page[] = [];
  const freeVals = new Map<string, Set<string>>();
  const contextKeys = new Set<string>();
  const boiler = new Set<string>();
  for (const s of starts) {
    let e = s + 1;
    for (let off = 1; off <= header.length; off++) { if (header[off - 1]!.includes(hk[s + off] ?? "")) e = s + off + 1; else break; }
    const zone = lines.slice(s, e);
    zone.forEach((l, off) => {
      if (!l.trim() || SEP.test(l)) return;
      if (isColumnTitles(l)) { boiler.add(fullKey(l)); return; }
      const kv = parseLabels(l);
      if (kv.pairs.length && letters(hk[s + off]!) >= 3 && off > 0) contextKeys.add(hk[s + off]!);
      kv.free.forEach((fr, j) => { if (PAGE_FREE.test(fr.text)) return; const n = `hdr${off}_${j}`; freeVals.set(n, (freeVals.get(n) ?? new Set()).add(fr.text)); });
      if (!kv.pairs.length) boiler.add(fullKey(l));
    });
    pages.push({ start: s, zoneEnd: e, key: zone.map(skeleton).filter((x) => x && x !== "SEP").join(" / "), title: "" });
  }
  const headerFree = [...freeVals].filter(([, v]) => v.size > 1).map(([n]) => n);
  for (const pg of pages) {
    const t: string[] = [], first: string[] = [];
    for (let i = pg.start; i < pg.zoneEnd; i++) {
      if (isColumnTitles(lines[i]!)) continue;
      parseLabels(lines[i]!).free.forEach((fr, j) => {
        if (PAGE_FREE.test(fr.text) || SEP.test(fr.text)) return;
        first.push(fr.text);
        if (headerFree.includes(`hdr${i - pg.start}_${j}`) && letters(fr.text) >= 3) t.push(fr.text);
      });
    }
    pg.title = (t.length ? t : first.filter((x) => letters(x) >= 3).slice(0, 2)).join(" / ").slice(0, 200);
  }
  if (pageStart && pages[0] && pages[0].start > 0) notes.push(`The ${pages[0].start} lines before the first page header are skipped (a cover page).`);

  // data lines per table, totals and separators out; the column titles stay with their page. Pages with the same title
  // that print the same column titles are one table whatever else their header prints (owner, 7 Dec: SCM5420H_01 prints
  // PRODT CODE with or without its description, two page keys, and only the first kind's half of the rows was loaded);
  // the kind lists each page key. Another title is another table (a terminal and a cardholder report under one header
  // of titles); pages without column titles are told apart by their key alone
  const byKey = new Map<string, { title: string; idx: number[]; titles: string[]; page: Page; keys: string[] }>();
  for (let p = 0; p < pages.length; p++) {
    const pg = pages[p]!;
    const stop = p + 1 < pages.length ? pages[p + 1]!.start : lines.length;
    const titles = lines.slice(pg.start, pg.zoneEnd).filter(isColumnTitles);
    const table = titles.length ? `titles:${pg.title}\n${titles.map(fullKey).join("\n")}` : `page:${pg.key}`;
    if (!byKey.has(table)) byKey.set(table, { title: pg.title, idx: [], titles, page: pg, keys: [] });
    const g = byKey.get(table)!;
    if (!g.keys.includes(pg.key)) g.keys.push(pg.key);
    let inTotal = 0;
    for (let i = pg.zoneEnd; i < stop; i++) {
      if (sample.tailFrom !== null && i === sample.tailFrom && pageStart) break; // the page in progress at the cut is unknown
      const l = lines[i]!;
      if (!l.trim() || SEP.test(l)) { inTotal = 0; continue; }
      if (TOTAL.test(l)) { inTotal = 4; continue; }
      if (inTotal > 0 && !/^\d/.test(l.trim())) { inTotal--; continue; }
      inTotal = 0;
      if (contextKeys.has(hk[i]!) || boiler.has(fullKey(l))) continue;
      g.idx.push(i);
    }
  }

  // the report's own date (a DATE label in its first page headers): what the dates of its rows are compared with
  let ref: number | null = null;
  for (const pg of pages.slice(0, 3)) for (let i = pg.start; i < pg.zoneEnd && ref === null; i++) for (const p of parseLabels(lines[i]!).pairs) {
    if (ref !== null || !/DATE|TANGGAL|TGL/i.test(p.label)) continue;
    const forms = [...REPORT_DATE_FORMS.filter((f) => f.includes("YYYY")), ...REPORT_DATE_FORMS.filter((f) => !f.includes("YYYY") && f.startsWith("DD")), ...REPORT_DATE_FORMS.filter((f) => !f.includes("YYYY") && !f.startsWith("DD"))];
    for (const f of forms) { const d = readDate(f, p.value); if (d) { ref = ts(d); break; } }
  }

  const drafts: KindDraft[] = [];
  /** A draft's page keys by its own key (the first page's): every page of its table. */
  const keysOf = new Map<string, string[]>();
  for (const g of byKey.values()) {
    if (!g.idx.length) continue;
    const key = g.page.key;
    keysOf.set(key, g.keys);
    const dl = g.idx.map((i) => lines[i]!);
    const kvShare = dl.filter((l) => parseLabels(l).pairs.length >= 1 && /[A-Za-z)]\s*[:=]/.test(l)).length / dl.length;
    if (kvShare >= 0.5) { drafts.push(labelKind(key, g.title, g.idx, lines, ref)); continue; }
    const ruler = lines.slice(g.page.start, g.page.zoneEnd).find((l) => SEP.test(l) && segments(l, /[-=]+/g).length >= 3);
    drafts.push(...columnKinds(key, g.title, g.idx, g.titles, lines, ref, notes, ruler));
  }
  if (!drafts.length) return { format: null, kinds: [], context: [], notes: [...notes, "No records were found: the file doesn't read as a report. Read it as delimited or fixed-width text instead."] };
  drafts.sort((a, b) => b.rows - a.rows);
  if (drafts.length > REPORT_KINDS_MAX) { notes.push(`The sample prints ${drafts.length} tables; the ${REPORT_KINDS_MAX} largest are kept.`); drafts.length = REPORT_KINDS_MAX; }

  // context values: labels printed in the page header or on context lines, and header text that changes
  const ctxValues = new Map<string, string[]>();
  const ctxOrder: string[] = [];
  const addCtx = (label: string, value: string) => { if (!ctxValues.has(label)) { ctxValues.set(label, []); ctxOrder.push(label); } ctxValues.get(label)!.push(value); };
  for (const pg of pages) for (let i = pg.start; i < pg.zoneEnd; i++) {
    const kv = parseLabels(lines[i]!);
    for (const p of kv.pairs) if (!PAGE_LABEL.test(p.label)) addCtx(p.label.toUpperCase(), p.value);
    kv.free.forEach((fr, j) => { const n = `hdr${i - pg.start}_${j}`; if (headerFree.includes(n)) addCtx(n, fr.text); });
  }
  lines.forEach((l, i) => { if (contextKeys.has(hk[i]!) && !pages.some((p) => i >= p.start && i < p.zoneEnd)) for (const p of parseLabels(l).pairs) addCtx(p.label.toUpperCase(), p.value); });
  const used = new Set<string>();
  const unique = (base: string) => { let n = base, k = 2; while (used.has(n)) n = `${base}_${k++}`; used.add(n); return n; };

  const kindIds = drafts.map((_, i) => `k${i + 1}`);
  const kinds: ImportReportKind[] = drafts.map((d, i) => ({
    id: kindIds[i]!, title: d.title || `Table ${i + 1}`, layout: d.layout, pages: (keysOf.get(d.key) ?? [d.key]).slice(0, 20), titles: d.titles.slice(0, 10),
    lines: d.layout === "columns" ? d.shapes.map((s) => ({ shapes: s.slice(0, 4) })) : [], ...(d.lead ? { lead: d.lead } : {}),
  }));
  // kinds that share a page key read their lines together (the reader finds a page's kind by its first key)
  const proposals: ImportReportKindProposal[] = drafts.map((d, i) => {
    used.clear();
    const confirm: ImportReportKindProposal["confirm"] = [];
    const cards: string[] = [];
    const columns: ImportReportColumn[] = d.columns.slice(0, REPORT_COLUMNS_MAX).map((c, n) => {
      const name = unique(nameOfLabel(c.title, `col_${n + 1}`));
      if (c.typed.card) cards.push(name);
      if (c.typed.options) confirm.push({ name, options: c.typed.options, why: c.typed.why ?? "" });
      const base: ImportReportColumn = d.layout === "labels"
        ? { name, label: c.title, type: c.typed.type }
        : { name, line: c.line, start: c.rs, end: c.re, type: c.typed.type };
      if (c.typed.date) base.date = c.typed.date;
      if (c.typed.decimal) base.decimal = c.typed.decimal;
      if (c.typed.split) base.split = { name: unique(`${name}_rest`) };
      if (c.fillDown) base.fillDown = true;
      return base;
    });
    return { id: kindIds[i]!, title: kinds[i]!.title, layout: d.layout, rows: d.rows, columns, totals: null, totalsNote: "", confirm, cards };
  });
  const context: ImportReportContext[] = ctxOrder.slice(0, REPORT_CONTEXT_MAX).map((label, n) => {
    const t = inferType(ctxValues.get(label)!, label, ref);
    const c: ImportReportContext = { from: label, name: /^hdr\d+_\d+$/.test(label) ? `page_text_${n + 1}` : nameOfLabel(label, `context_${n + 1}`), type: t.type === "date" ? "date" : "text" };
    if (t.type === "date" && t.date) c.date = t.date;
    return c;
  });
  // context names stay clear of every kind's column names
  const taken = new Set(proposals.flatMap((p) => p.columns.flatMap((c) => [c.name, ...(c.split ? [c.split.name] : [])])));
  const ctxUsed = new Set<string>();
  for (const c of context) { let n = `${c.name}`; if (taken.has(n)) n = `ctx_${n}`; let k = 2; const base = n; while (ctxUsed.has(n) || taken.has(n)) n = `${base}_${k++}`; ctxUsed.add(n); c.name = n; }

  // the report's decimal mark: "," when most of its number columns print it so
  const marks = proposals.flatMap((p) => p.columns.filter((c) => c.type === "number").map((c) => c.decimal ?? "."));
  const decimal: "." | "," = marks.filter((m) => m === ",").length > marks.length / 2 ? "," : ".";
  // the report's own date: the first date context value named like one (information on each check, owner 1 Dec)
  const REPORT_DATE = [/^REP(ORT)? DATE$/, /^TANGGAL LAPORAN$/, /^TANGGAL$/, /^(REP(ORT)?|TGL) DATE?$/, /^SYS(TEM)? DATE$/, /^DATE$/];
  const reportDate = REPORT_DATE.map((re) => context.find((c) => c.type === "date" && re.test(c.from))).find(Boolean)?.name;
  const base = {
    kind: "report" as const, encoding, asa, ...(reportDate ? { reportDate } : {}), page: { start: pageStart, header: header.map((h) => h.slice(0, 40)) }, skip: [...boiler].slice(0, 300),
    contextLines: [...contextKeys].slice(0, REPORT_CONTEXT_MAX), headerFree: headerFree.slice(0, REPORT_CONTEXT_MAX), kinds, context, totals: null, unclassified: null,
    ...(decimal === "," ? { decimal } : {}),
  };
  for (const p of proposals) {
    if (!p.columns.length) continue;
    const s = suggestTotals({ ...base, load: p.id, columns: p.columns }, sample);
    p.totals = s.totals;
    p.totalsNote = s.note;
  }
  const load = proposals.find((p) => p.columns.length) ?? proposals[0]!;
  const format: ImportReportFormat = { ...base, load: load.id, columns: load.columns, totals: load.totals };
  return { format, kinds: proposals, context, notes };
}

// ---- The totals check suggested

type Block = { label: string; line: number; numbers: ReturnType<typeof blockNumbers>; cut: boolean; count: bigint; sums: Map<string, bigint> };

/**
 * The total line whose figures match the rows of the kind `f.load` in every section of the sample, uniquely (one
 * position for the row count, one column at one position and scale for an amount); otherwise none, and why.
 */
export function suggestTotals(f: ImportReportFormat, sample: ReportSample): { totals: ImportReportTotals | null; note: string } {
  const numeric = f.columns.filter((c) => c.type === "number").map((c) => c.name).slice(0, SUM_COLUMNS_MAX);
  // the file's running count and sums; a label's section = the running ones now less the ones at its last block
  type Snap = { count: bigint; sums: Map<string, bigint>; gaps: number };
  const run: Snap = { count: 0n, sums: new Map(), gaps: 0 };
  const at = new Map<string, Snap>();
  const blocks: Block[] = [];
  let lastRow = -1;
  const reader = new ReportReader(f, {
    row: (row, line) => {
      run.count++;
      lastRow = line;
      for (const c of numeric) run.sums.set(c, (run.sums.get(c) ?? 0n) + (toMicro(row[c] ?? "") ?? 0n));
    },
    total: (lines, line, kinds) => {
      if (!kinds?.includes(f.load)) return;
      const label = blockLabel(lines);
      if (!label || blocks.length >= BLOCKS_MAX) return;
      const prev = at.get(label) ?? { count: 0n, sums: new Map<string, bigint>(), gaps: 0 };
      const sums = new Map(numeric.map((c) => [c, (run.sums.get(c) ?? 0n) - (prev.sums.get(c) ?? 0n)]));
      blocks.push({ label, line, numbers: blockNumbers(lines, f.decimal ?? "."), cut: run.gaps > prev.gaps, count: run.count - prev.count, sums });
      at.set(label, { count: run.count, sums: new Map(run.sums), gaps: run.gaps });
    },
  });
  sample.lines.forEach((l, i) => {
    if (sample.tailFrom !== null && i === sample.tailFrom) { reader.gap(); run.gaps++; }
    reader.push(l);
  });
  reader.end();
  if (!blocks.length) return { totals: null, note: "No total line was found in the sample: the totals check stays off unless you set one." };
  const labels = [...new Set(blocks.map((b) => b.label))].slice(0, LABELS_MAX);
  type Fit = { label: string; n: number; count: number[] | null; sums: { column: string; at: number[]; scale: 1 | 100 }[]; ambiguous: boolean };
  const fits: Fit[] = [];
  const eq = (b: Block, at: number[], want: bigint) => {
    const vals = at.map((p) => b.numbers[p - 1]);
    if (vals.some((v) => !v)) return want === 0n && b.count === 0n;
    return vals.reduce((s, v) => s + v!.value, 0n) === want;
  };
  for (const label of labels) {
    const bs = blocks.filter((b) => b.label === label && !b.cut);
    const filled = bs.filter((b) => b.count > 0n);
    if (!filled.length) continue;
    const width = Math.min(30, Math.max(...bs.map((b) => b.numbers.length)));
    const positions: number[][] = [];
    for (let p = 1; p <= width; p++) positions.push([p]);
    for (let p = 1; p <= width; p++) for (let q = p + 1; q <= width; q++) positions.push([p, q]);
    const countFits = positions.filter((at) => bs.every((b) => eq(b, at, b.count * 1_000_000n)));
    const sumFits: { column: string; at: number[]; scale: 1 | 100 }[] = [];
    for (const column of numeric) {
      if (filled.every((b) => (b.sums.get(column) ?? 0n) === 0n)) continue;
      for (const scale of [1, 100] as const) for (const at of positions) {
        if (bs.every((b) => eq(b, at, (b.sums.get(column) ?? 0n) * BigInt(scale)))) sumFits.push({ column, at, scale });
      }
    }
    const pick = <T extends { at: number[] }>(xs: T[], rank: (x: T) => number): { one: T | null; ambiguous: boolean } => {
      if (!xs.length) return { one: null, ambiguous: false };
      const best = Math.min(...xs.map(rank));
      const top = xs.filter((x) => rank(x) === best);
      const at = new Set(top.map((x) => x.at.join(",")));
      return at.size === 1 ? { one: top[0]!, ambiguous: false } : { one: null, ambiguous: true };
    };
    const c = pick(countFits.map((at) => ({ at })), (x) => x.at.length);
    // each amount column at its one position (several columns may each match their own: tran, disc, nett amounts)
    const sums: { column: string; at: number[]; scale: 1 | 100 }[] = [];
    let ambiguous = c.ambiguous;
    for (const column of numeric) {
      const s = pick(sumFits.filter((x) => x.column === column), (x) => x.at.length * 10 + (x.scale === 1 ? 0 : 1));
      if (s.one && !sums.some((x) => x.at.join() === s.one!.at.join())) sums.push(s.one);
      if (s.ambiguous) ambiguous = true;
    }
    if (c.one || sums.length || ambiguous) fits.push({ label, n: bs.length, count: c.one?.at ?? null, sums: sums.slice(0, REPORT_FIGURES_MAX - 1), ambiguous });
  }
  const best = fits.filter((x) => x.count || x.sums.length).sort((a, b) => Number(!!b.count) + Math.min(1, b.sums.length) - Number(!!a.count) - Math.min(1, a.sums.length) || b.n - a.n)[0];
  if (!best) {
    const ambiguous = fits.find((x) => x.ambiguous);
    const shown = labels.slice(0, 2).map((l) => `"${l}"`).join(", ");
    return {
      totals: null,
      note: ambiguous ? `The total line "${ambiguous.label}" matches the rows in more than one way: pick its figures yourself.`
        : `The sample's total lines (${shown}) match no count or sum of the rows as they stand: set the figures yourself, with a code filter when the total leaves some codes out, or a ×100 scale.`,
    };
  }
  const relevant = blocks.filter((b) => b.label === best.label);
  // the scope the report editor derives the same way from the same sample (totalsScope), so the two never disagree
  const scope = totalsScope({ printed: relevant.length, rowsAfter: lastRow > relevant.at(-1)!.line, complete: sample.complete });
  const figures: ImportReportFigure[] = [];
  if (best.count) figures.push({ name: "Rows", at: best.count, measure: "count", scale: 1 });
  for (const x of best.sums) figures.push({ name: x.column, at: x.at, measure: "sum", column: x.column, scale: x.scale });
  const checked = relevant.filter((b) => !b.cut).length;
  const note = scope === "file"
    ? `Suggested: the total line "${best.label}" matches the file's rows.`
    : `Suggested: the total line "${best.label}" matches ${checked} of ${checked} sections in the sample.`;
  return { totals: { match: best.label, scope, figures }, note: best.ambiguous ? `${note} A figure that matched in more than one way is left out.` : note };
}
