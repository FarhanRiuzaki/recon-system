// One MIS date's file of a file feed (spec 2026-12-01 §5): its location resolved for the date, the folder looked at, the
// one file matching it (several = refused, stage 1), whether it is ready (its size held between two looks), and its
// rows read through the Sources file reader (ingest's readRows: delimited and fixed-width text), every column as text.
import { FILE_LIST_MAX, nameMatches, resolveLocation } from "@starterkit/shared/import-files";
import type { ImportFileLocation, ImportFileRead, ImportRemoteFileDto } from "@starterkit/shared/contracts/imports";
import { type ParsedLine, readRows, type Row } from "../ingest";
import { type FileServer, FileServerError, type RemoteFile } from "./file-server";
import { readReport } from "./report-file";
import type { ReportOutcome } from "@starterkit/shared/import-report";

/** What a look at a date's location found: the path resolved, its folder and file name pattern, the files matching it. */
export type Look = { path: string; folder: string; pattern: string; matches: RemoteFile[]; files: RemoteFile[] };

/** The date's location looked at: the folder listed (a folder not there yet = no file), the files matching the name. */
export async function look(srv: FileServer, location: Pick<ImportFileLocation, "path">, date: string): Promise<Look> {
  const r = resolveLocation(location.path, date);
  let files: RemoteFile[];
  try {
    files = await srv.list(r.folder);
  } catch (e) {
    if (e instanceof FileServerError && e.kind === "not_found") files = [];
    else throw e;
  }
  const matches = files.filter((f) => nameMatches(r.name, f.name)).sort((a, b) => (a.name < b.name ? -1 : 1));
  // an FTP listing (LIST) gives no reliable time: the one match's size and time are asked of the file itself (SIZE, MDTM)
  if (matches.length === 1 && !matches[0]!.modifiedAt) {
    const st = await srv.stat(remotePath(r.folder, matches[0]!.name));
    matches[0] = { ...matches[0]!, size: st.size, modifiedAt: st.modifiedAt };
  }
  return { path: r.path, folder: r.folder, pattern: r.name, matches, files };
}

/** A file's path on the server: its folder and name. */
export const remotePath = (folder: string, name: string): string => (folder === "." ? name : folder === "/" ? `/${name}` : `${folder}/${name}`);

/** The folder's files for a screen: matching ones first, then by name, at most FILE_LIST_MAX. */
export function listing(l: Look): { files: ImportRemoteFileDto[]; truncated: boolean } {
  const m = new Set(l.matches.map((f) => f.name));
  const all = [...l.files].sort((a, b) => Number(m.has(b.name)) - Number(m.has(a.name)) || (a.name < b.name ? -1 : 1));
  return {
    files: all.slice(0, FILE_LIST_MAX).map((f) => ({ name: f.name, size: f.size, modifiedAt: f.modifiedAt?.toISOString() ?? null, matches: m.has(f.name) })),
    truncated: all.length > FILE_LIST_MAX,
  };
}

/** Why a look can't be loaded: no file, or several (one per date in stage 1). */
export function lookProblem(l: Look): { kind: "missing" | "several"; message: string } | null {
  if (!l.matches.length) return { kind: "missing", message: `The file isn't on the server yet: nothing in ${l.folder} matches ${l.pattern}.` };
  if (l.matches.length > 1) {
    const names = l.matches.slice(0, 5).map((f) => f.name).join(", ");
    return { kind: "several", message: `${l.matches.length} files in ${l.folder} match ${l.pattern} (${names}${l.matches.length > 5 ? ", …" : ""}), and the feed takes one file per date. Make the file name pattern match one file.` };
  }
  return null;
}

/**
 * A file's rows as the format reads them; `bad` = lines it can't read (the first reason, and how many); `report` = a print
 * report's checks (its totals and whether it still reads like its format, spec 2026-12-01 §7.3, §8).
 */
export type FileRows = { columns: string[]; rows: Row[]; bad: { count: number; first: string } | null; report?: ReportOutcome };

/**
 * Every row of `bytes` (a stream of the file) under `read`; stops keeping rows past `cap` (`capped`). Both readers stream
 * (one chunk, one line at a time); the rows are kept, as a DB feed's are, for the load's dedupe and revision compare. A
 * report read to its end still checks every line (`partial`: the bytes are only the file's head, a preview's).
 */
export async function readFileRows(bytes: AsyncIterable<Uint8Array>, read: ImportFileRead, cap = Infinity, partial = false): Promise<FileRows & { capped: boolean }> {
  if (read.format.kind === "report") {
    const r = await readReport(bytes, read.format, { cap, partial });
    return { columns: read.columns, rows: r.rows, bad: null, report: r.outcome, capped: r.capped };
  }
  const format = read.format;
  const rows: Row[] = [];
  let bad: FileRows["bad"] = null;
  let capped = false;
  for await (const l of readRows(bytes, format, read.columns) as AsyncGenerator<ParsedLine>) {
    if (l.ok) {
      rows.push(l.raw);
      if (rows.length > cap) { rows.length = cap; capped = true; break; }
      continue;
    }
    const why = Object.values(l.reasons)[0] ?? "Unreadable line";
    if (bad) bad.count += 1;
    else bad = { count: 1, first: why.includes("(line") ? why : `${why} (line ${l.line})` };
    if (l.fatal) break;
  }
  return { columns: read.columns, rows, bad, capped };
}

/** The sentence a date fails with when lines don't read as the feed's format. */
export const unreadableMessage = (bad: NonNullable<FileRows["bad"]>): string =>
  `The file doesn't read as the feed's format, so nothing was loaded: ${bad.count === 1 ? "1 line" : `${bad.count} lines`} can't be read. First: ${bad.first}. Detect the format again under Read the file, or ask the sender.`;

/** Bytes held in memory as a one-chunk stream (a preview's file). */
export async function* bytesOf(b: Uint8Array): AsyncGenerator<Uint8Array> {
  yield b;
}
