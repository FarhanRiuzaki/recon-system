// A print report's file (spec 2026-12-01 §7): its bytes as lines, streamed (constant memory whatever the file's size:
// one chunk and one line at a time, the event loop given back every few thousand lines), its sample for detect (the
// first REPORT_SAMPLE_HEAD and last REPORT_SAMPLE_TAIL lines, the whole of it up to REPORT_SAMPLE_WHOLE lines), and
// its rows read through the feed's format with the totals and every-day checks (packages/shared/src/import-report.ts).
import type { ImportReportCheckDto, ImportReportFormat } from "@starterkit/shared/contracts/import-report";
import { REPORT_SAMPLE_HEAD, REPORT_SAMPLE_TAIL, REPORT_SAMPLE_WHOLE, REPORT_WIDTH_MAX, type ReportOutcome, ReportRun } from "@starterkit/shared/import-report";
import type { FILE_ENCODINGS } from "@starterkit/shared/sources";
import { decodeStream, type Row } from "../ingest";
import type { ReportSample } from "./report-detect";

type Encoding = (typeof FILE_ENCODINGS)[number];
const nextTurn = () => new Promise<void>((r) => setImmediate(r));

/** A byte stream's lines (a `\r` before the line feed dropped; a line past REPORT_WIDTH_MAX × 4 characters cut, so a file without line feeds can't fill memory). */
export async function* linesOf(bytes: AsyncIterable<Uint8Array>, encoding: Encoding): AsyncGenerator<string> {
  const cap = REPORT_WIDTH_MAX * 4;
  let rest = "";
  let n = 0;
  for await (const chunk of decodeStream(bytes, encoding)) {
    let text = rest + chunk;
    let from = 0;
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", from)) {
      const l = text.slice(from, i);
      yield l.endsWith("\r") ? l.slice(0, -1) : l;
      from = i + 1;
      if (++n % 5000 === 0) await nextTurn();
    }
    text = text.slice(from);
    rest = text.length > cap ? text.slice(0, cap) : text;
  }
  if (rest.length) yield rest.endsWith("\r") ? rest.slice(0, -1) : rest;
}

/** A sample of a file's lines: its first lines, and its last ones when it has more than REPORT_SAMPLE_WHOLE (`reachedEnd` false: the stream stopped before the file's end). */
export async function sampleOfLines(lines: AsyncIterable<string>, reachedEnd = true): Promise<ReportSample & { lineCount: number | null; tailLine: number | null }> {
  const head: string[] = [];
  const ring: string[] = [];
  let n = 0;
  for await (const l of lines) {
    n++;
    const cut = l.length > REPORT_WIDTH_MAX ? l.slice(0, REPORT_WIDTH_MAX) : l;
    if (head.length < REPORT_SAMPLE_WHOLE) { head.push(cut); continue; }
    ring.push(cut);
    if (ring.length > REPORT_SAMPLE_TAIL) ring.shift();
  }
  if (n <= REPORT_SAMPLE_WHOLE) return { lines: head, tailFrom: null, complete: reachedEnd, lineCount: reachedEnd ? n : null, tailLine: null };
  // more than the whole-file limit: the head and, when the end was read, the tail
  const first = head.slice(0, REPORT_SAMPLE_HEAD);
  if (!reachedEnd) return { lines: first, tailFrom: null, complete: false, lineCount: null, tailLine: null };
  const tail = [...head.slice(REPORT_SAMPLE_HEAD), ...ring].slice(-REPORT_SAMPLE_TAIL);
  return { lines: [...first, ...tail], tailFrom: first.length, complete: false, lineCount: n, tailLine: n - tail.length + 1 };
}

/** A report's rows of its loaded kind (every name a string, as the mapping reads them) and what its checks found. */
export type ReportRead = { rows: Row[]; outcome: ReportOutcome };

/** Every row of `bytes` through `format` (stops keeping rows past `cap`, still checking the rest); one line at a time. */
export async function readReport(bytes: AsyncIterable<Uint8Array>, format: ImportReportFormat, o: { cap?: number; partial?: boolean } = {}): Promise<ReportRead & { capped: boolean }> {
  const rows: Row[] = [];
  const cap = o.cap ?? Infinity;
  let capped = false;
  const run = new ReportRun(format, { partial: o.partial, row: (row) => { if (rows.length < cap) rows.push(row); else capped = true; } });
  for await (const l of linesOf(bytes, format.encoding)) run.push(l);
  return { rows, outcome: run.finish(), capped };
}

/** The checks a screen shows (a preview's, a check's). */
export const checkOf = (o: ReportOutcome): ImportReportCheckDto => ({ totals: o.totals, reportDate: o.reportDate, problems: o.problems, lines: o.lines, unclassified: o.roles.unclassified });

/** The sentence a date fails with when a report doesn't read like its format or its totals don't match (nothing loaded). */
export const reportProblemMessage = (o: ReportOutcome): string | null => {
  if (!o.problems.length) return null;
  const totals = o.problems.find((p) => p.startsWith("Total doesn't match"));
  if (totals) return totals;
  return `${o.problems.join(" ")} Nothing was loaded: read a sample under Read the file, compare, and confirm the change.`;
};

/** A file's encoding for a report: its byte order mark's, else UTF-8 when its head is valid UTF-8, else Windows-1252 (a mainframe export's). */
export function guessEncoding(head: Uint8Array): Encoding {
  if (head[0] === 0xff && head[1] === 0xfe) return "utf-16le";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head.subarray(0, Math.min(head.length, 1024 * 1024)), { stream: true });
    return "utf-8";
  } catch {
    return "windows-1252";
  }
}

async function* once(b: Uint8Array): AsyncGenerator<Uint8Array> {
  yield b;
}
/** Lines of a part of a file: without its first line when that may be cut (`cutStart`), without its last when that may be (`cutEnd`). */
async function partLines(b: Uint8Array, encoding: Encoding, cutStart: boolean, cutEnd: boolean): Promise<string[]> {
  const out: string[] = [];
  for await (const l of linesOf(once(b), encoding)) out.push(l.length > REPORT_WIDTH_MAX ? l.slice(0, REPORT_WIDTH_MAX) : l);
  if (cutStart) out.shift();
  if (cutEnd && b.length && b[b.length - 1] !== 10) out.pop();
  return out;
}

/**
 * A detect sample from a file's bytes: the whole file (`tail` null, `complete`), its head only, or its head and its tail
 * (a big file's first and last bytes: the lines cut at either edge dropped).
 */
export async function sampleOfBytes(head: Uint8Array, tail: Uint8Array | null, complete: boolean, encoding: Encoding): Promise<ReportSample & { tailLine: number | null }> {
  if (complete) return sampleOfLines(linesOf(once(head), encoding));
  const first = (await partLines(head, encoding, false, true)).slice(0, REPORT_SAMPLE_HEAD);
  if (!tail) return { lines: first, tailFrom: null, complete: false, tailLine: null };
  const last = (await partLines(tail, encoding, true, false)).slice(-REPORT_SAMPLE_TAIL);
  return { lines: [...first, ...last], tailFrom: first.length, complete: false, tailLine: null };
}
