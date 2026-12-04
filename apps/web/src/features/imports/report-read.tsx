"use client";

// Read the file, as a print report (spec 2026-12-01 §7, §8, §11 step 3–4): a date's file (from the server, or the kept
// copy of a date already imported) or a file picked on the computer read as a sample; detect's proposal applied; the
// sample marked up line by line (page header, column titles, record lines, context, totals, skipped, lines that fit no
// layout: a coloured chip with its words, never colour alone); the record kind; the columns, one row each with its
// characters as printed on a record's line (rename, retype, split, merge, leave out, fill down, dates confirmed); the values printed above the rows; the
// rows as read; the totals check with its result on the sample; the every-day threshold. Every change reads the sample
// again in the browser with the run's own engine. Card numbers show in full (owner, 1 Dec: import.manage only).
// Loaded with next/dynamic (ssr: false) so the engine and this editor stay out of the wizard's first load.
import dynamic from "next/dynamic";
import { type KeyboardEvent, useDeferredValue, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { BlockedButton, CategoryChip, Checkbox, Field, Notice, Panel, RadioGroup, Segmented, Switch } from "@starterkit/ui/ds";
import { formatNumber } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, RemoveIcon, SpinnerIcon, UploadIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Select } from "@starterkit/ui/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@starterkit/ui/ui/table";
import type { ImportReportColumn, ImportReportDetectDto, ImportReportFormat, ImportReportTotals } from "@starterkit/shared/contracts/import-report";
import type { ImportFileConnectionTyped, ImportFileLocation, ImportFileRead } from "@starterkit/shared/contracts/imports";
import { REPORT_DATE_FORMS, REPORT_UNCLASSIFIED_MAX, REPORT_UPLOAD_HEAD, REPORT_UPLOAD_MAX, REPORT_UPLOAD_TAIL, REPORT_VALUE_TYPE_LABEL, REPORT_PICK_SEP_MAX, REPORT_VALUE_TYPES, type ReportDateForm, type ReportValueType, reportRowNames } from "@starterkit/shared/import-report";
import { isZipName, resolveMember } from "@starterkit/shared/import-files";
import { HeaderName } from "@/components/file-read/file-read";
import { Cap, NameField, ROW_CARDS, ROW_TOP, RowHeads, type RowHead, STICK_CELL } from "./column-rows";
import { api, errorText } from "@/lib/client/api";
import { feedUrl } from "./feed-api";
import { invalidNames, lookAt, unclassifiedNote } from "./file-model";
import {
  addFigure, codesOf, codesText, columnPlace, dateOptions, isReport, LINE_FILTER_LABEL, LINE_FILTERS, type LineFilter, lineNumber, loadedKind, mergeWithNext, newTotals, nextOnLine, numberColumns, readOf,
  readSample, readsLike, removeColumn, removeFigure, renameRowName, reportProblems, ROLE_SLOT, rowNameIndex, roleLabel, scopedTotals, scopeNote, setColumn, setContext, setFigure, splitByProblem, splitColumn, splitColumnBy, summaryOf,
  totalLines, withKind, withScope,
} from "./report-model";

// the member a zip's sample came from, and a pick of another (stage 3)
const SampleMember = dynamic(() => import("./package-fields").then((m) => m.SampleMember), { ssr: false });

type Props = {
  read: ImportFileRead | null; onRead: (r: ImportFileRead) => void; location: Pick<ImportFileLocation, "path" | "package"> | null;
  feedId?: string; connection?: ImportFileConnectionTyped | null; idPrefix: string; canChange: boolean; date: string; onDate: (d: string) => void;
  /** A zip password typed on the form and not saved yet: used for this read only. */
  zipPassword?: string;
};

const PAGE = 100;

export function ReportRead({ read, onRead, location, feedId, connection, idPrefix, canChange, date, onDate, zipPassword }: Props) {
  const [busy, setBusy] = useState<"server" | "upload" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<ImportReportDetectDto | null>(null);
  // another sample read over a reading: whether that reading was kept (it reads the sample too) or replaced by the sample's proposal
  const [again, setAgain] = useState<"kept" | "replaced" | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  // the reading as it stands when a read answers (it may have changed while the read was on its way)
  const latest = useRef(read);
  useEffect(() => { latest.current = read; });
  // a zip picked on the computer, kept on this page only so another member can be read from it
  const picked = useRef<File | null>(null);
  const format = isReport(read) ? read.format : null;
  const deferred = useDeferredValue(format);
  const result = useMemo(() => (found && deferred ? readSample(found.sample, deferred) : null), [found, deferred]);
  const blocked = !location ? "Set where the file is first." : !feedId && !connection ? "Set the server first." : null;
  const set = (f: ImportReportFormat) => onRead(readOf(f));
  const id = (k: string) => `${idPrefix}-${k}`;

  /**
   * A sample read: detect's proposal applied, unless a reading is already there (changed on this page, or the saved
   * feed's) and reads this sample too: then it stays, with every change made to it.
   */
  function apply(r: ImportReportDetectDto) {
    const was = isReport(latest.current) ? latest.current.format : null;
    const keep = !!was && !!r.format && readsLike(r.sample, was, r.format);
    setFound(r);
    setAgain(was && r.format ? (keep ? "kept" : "replaced") : null);
    if (keep && was) onRead(readOf(withScope(was, r.sample)));
    else if (r.format) onRead(readOf(r.format));
  }
  function takeProposal() {
    if (!found?.format) return;
    setAgain(null);
    onRead(readOf(found.format));
  }
  async function fromServer(member?: string) {
    if (!location) return;
    setBusy("server");
    setError(null);
    try {
      apply(await api<ImportReportDetectDto>(feedId ? feedUrl(feedId, "detect/report") : "/api/imports/file-detect/report", {
        method: "POST", body: JSON.stringify({ ...(connection ? { connection } : {}), location: lookAt(location), date, ...(member ? { member } : {}), ...(zipPassword ? { zipPassword } : {}) }),
      }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }
  async function fromFile(file: File, member?: string) {
    setBusy("upload");
    setError(null);
    try {
      // a zip is read whole (its directory is at its end); a big file goes as its first and last part: detect reads the head and the tail only
      const zip = isZipName(file.name);
      if (zip && file.size > REPORT_UPLOAD_MAX) throw new Error(`A zip sample is read whole: this one is over ${REPORT_UPLOAD_MAX / 1024 / 1024} MB. Read the sample from the server instead.`);
      const cut = file.size > REPORT_UPLOAD_MAX;
      const body = cut ? new Blob([file.slice(0, REPORT_UPLOAD_HEAD), file.slice(file.size - REPORT_UPLOAD_TAIL)]) : file;
      const pattern = zip && location?.package ? resolveMember(location.package.member, date) : null;
      const q = new URLSearchParams({ size: String(file.size), ...(cut ? { head: String(REPORT_UPLOAD_HEAD) } : {}), ...(member ? { member } : {}), ...(pattern ? { pattern } : {}) });
      picked.current = file;
      apply(await api<ImportReportDetectDto>(`/api/imports/report-sample?${q}`, { method: "POST", body, headers: { "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(file.name) } }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const actions = canChange ? (
    <div className="flex flex-wrap items-end gap-2">
      <Field id={id("date")} label="File date"><Input id={id("date")} type="date" value={date} onChange={(e) => onDate(e.target.value)} className="h-8 md:w-40" /></Field>
      <BlockedButton type="button" variant="secondary" size="sm" reason={blocked} disabled={!!busy} aria-busy={busy === "server" || undefined} onClick={() => void fromServer()}>
        {busy === "server" && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Read a sample
      </BlockedButton>
      <input ref={picker} type="file" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { const f = e.target.files?.[0]; if (f) void fromFile(f); e.target.value = ""; }} />
      <Button type="button" variant="secondary" size="sm" disabled={!!busy} aria-busy={busy === "upload" || undefined} onClick={() => picker.current?.click()}>
        {busy === "upload" ? <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" /> : <Icon icon={UploadIcon} />}Use a file from this computer
      </Button>
    </div>
  ) : undefined;
  const problems = format ? reportProblems(format) : [];
  // each column's value in the sample's first row (read with the deferred reading, as Rows read's cells)
  const examples = useMemo(() => {
    if (!result || !deferred) return [];
    const names = reportRowNames(deferred);
    const first = result.rows[0]?.row;
    return deferred.columns.map((_, i) => first?.[names[rowNameIndex(deferred, i)] ?? ""]);
  }, [result, deferred]);
  const invalid = invalidNames(format ? reportRowNames(format) : []);

  return (
    <div className="grid gap-section">
      <Panel title="Read the report" description="A date's file read as a sample: the app finds its page header, record lines, columns and totals. Check them below and change what it got wrong." actions={actions} bodyClassName="grid gap-3">
        {busy && <p role="status" className="flex items-center gap-2 text-body text-fg-2"><Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />Reading the sample…</p>}
        {error && <Notice tone="warn" live>{error}</Notice>}
        {found && (
          <p className="text-caption text-fg-3">
            Sample: <span className="font-mono">{found.file.path ?? found.file.name}</span>, {formatNumber(found.file.size)} bytes
            {found.file.from === "kept" ? ", the copy kept from its run" : found.file.from === "upload" ? ", picked on this computer and kept only on this page" : ""}
            {found.sample.complete ? "." : `: its first ${formatNumber(found.sample.tailFrom ?? found.sample.lines.length)} lines${found.sample.tailFrom !== null ? ` and last ${formatNumber(found.sample.lines.length - found.sample.tailFrom)}` : ""}.`}
          </p>
        )}
        {found?.zip && <SampleMember key={found.zip.member} zip={found.zip} busy={!!busy} idPrefix={idPrefix}
          onPick={(m) => { if (found.zip?.file.from === "upload") { if (picked.current) void fromFile(picked.current, m); } else void fromServer(m); }} />}
        {again === "kept" && format && (
          <Notice live>
            This sample reads like the reading below, so your changes to it are kept.{" "}
            {canChange && <Button type="button" variant="link" onClick={takeProposal}>Use this sample&apos;s proposal instead</Button>}
          </Notice>
        )}
        {again === "replaced" && format && <Notice live>This sample doesn&apos;t read like the reading before, so its own proposal replaces it. Check the columns and their names below.</Notice>}
        {found?.notes.map((n) => <Notice key={n}>{n}</Notice>)}
        {found && !found.format && <Notice tone="warn" live>The file doesn&apos;t read as a print report. Read it as delimited or fixed-width text instead.</Notice>}
        {format && <p className="text-body text-fg">{summaryOf(format, result ? result.outcome.rows : null)}</p>}
        {format && !found && <Notice>Read a sample to see the file line by line and change how it is read.</Notice>}
        {problems.map((p, i) => <p key={i} className="text-body-sm text-down-ink">{p}</p>)}
        <p className="text-caption text-fg-3">The sample shows card numbers in full: only someone who manages imports reads it, and it isn&apos;t kept.</p>
      </Panel>

      {format && found && found.kinds.length > 1 && (
        <Panel title="Record kind" description="The tables this report prints. The feed loads one of them; the lines of the others are known and skipped.">
          <RadioGroup name={id("kind")} legend="The feed loads" variant="cards" value={format.load}
            onChange={(k) => { if (canChange) set(withKind(format, found.kinds, k)); }}
            options={found.kinds.map((k) => ({
              value: k.id, label: k.title,
              description: `${formatNumber(k.rows)} record${k.rows === 1 ? "" : "s"} in the sample; ${k.layout === "labels" ? "label : value blocks" : `${format.kinds.find((x) => x.id === k.id)?.lines.length ?? 1} line${(format.kinds.find((x) => x.id === k.id)?.lines.length ?? 1) === 1 ? "" : "s"} per record`}, ${k.columns.length} columns`,
              disabled: !canChange,
            }))} />
        </Panel>
      )}

      {format && found && (
        <ColumnsPanel format={format} found={found} examples={examples} onChange={set} canChange={canChange} invalid={invalid} idPrefix={idPrefix} />
      )}

      {format && found && found.context.length > 0 && (
        <Panel title="Values printed above the rows" description="Printed once in the page header or above a group (an issuer, a product, the report's date) and carried onto every row below it until they change.">
          <ul className="grid gap-2">
            {found.context.map((c) => {
              const on = format.context.find((x) => x.from === c.from);
              const sampleValue = result?.rows[0]?.row[on?.name ?? ""] ?? "";
              return (
                <li key={c.from} className="grid items-center gap-2 md:grid-cols-[auto_12rem_14rem_1fr]">
                  <span className="inline-flex items-center gap-2">
                    <Switch id={id(`ctx-${c.from}`)} checked={!!on} disabled={!canChange} onChange={(e) => set(setContext(format, found.context, c.from, e.target.checked ? {} : null))} aria-label={`Carry ${c.from} onto the rows`} />
                    <label htmlFor={id(`ctx-${c.from}`)} className="font-mono text-body-sm">{/^hdr\d+_\d+$/.test(c.from) ? "Page text" : c.from}</label>
                  </span>
                  <span className="font-mono text-body-sm text-fg-2">{on ? `row.${on.name}` : ""}</span>
                  {on?.type === "date" ? (
                    <Select aria-label={`How ${c.from} is written`} value={on.date ?? ""} disabled={!canChange} onChange={(e) => set(setContext(format, found.context, c.from, { date: e.target.value as ReportDateForm }))} className="h-8">
                      {REPORT_DATE_FORMS.map((d) => <option key={d} value={d}>Date {d}</option>)}
                    </Select>
                  ) : <span className="text-caption text-fg-3">Text</span>}
                  <span className="truncate font-mono text-caption text-fg-3" title={sampleValue}>{on ? sampleValue : ""}</span>
                </li>
              );
            })}
          </ul>
          <div className="mt-4 md:w-80">
            <Field id={id("report-date")} label="Report date" optional note="The report's own date, printed in its header: kept on each date's check as information and shown in its details.">
              <Select id={id("report-date")} value={format.reportDate ?? ""} disabled={!canChange}
                onChange={(e) => { const { reportDate: _r, ...rest } = format; set(e.target.value ? { ...rest, reportDate: e.target.value } : rest); }}>
                <option value="">None</option>
                {format.context.filter((c) => c.type === "date").map((c) => <option key={c.from} value={c.name}>{c.from} ({c.name})</option>)}
              </Select>
            </Field>
          </div>
        </Panel>
      )}

      {format && found && result && (
        <SampleLines found={found} roles={result.roles} lines={loadedKind(format).lines.length || 1} idPrefix={idPrefix} />
      )}

      {format && found && result && (
        <RowsRead format={format} rowsFormat={deferred ?? format} rows={result.rows} sample={found.sample} invalid={invalid} canChange={canChange} idPrefix={idPrefix}
          onRename={(i, name) => set(renameRowName(format, i, name))} />
      )}

      {format && found && result && (
        <TotalsPanel format={format} found={found} result={result.outcome} onChange={set} canChange={canChange} idPrefix={idPrefix} />
      )}

      {format && (
        <Panel title="Every day" description="Each date's file is checked against this reading before anything loads: its page header there, its total line there, and few lines that fit no layout. A file that no longer reads like this fails with what didn't match.">
          <div className="flex flex-wrap items-end gap-4">
            <Field id={id("unclassified")} label="Lines that may fit no layout" optional note={unclassifiedNote(format)}>
              <Input id={id("unclassified")} inputMode="numeric" value={format.unclassified === null ? "" : String(format.unclassified)} disabled={!canChange} className="md:w-28"
                placeholder={format.totals ? "Default" : "0"}
                onChange={(e) => { const v = e.target.value.replace(/\D/g, ""); set({ ...format, unclassified: v === "" ? null : Math.min(REPORT_UNCLASSIFIED_MAX, Number(v)) }); }} />
            </Field>
            {result && (
              <p className="text-body-sm text-fg-2">
                The sample: {formatNumber(result.outcome.lines)} lines, {formatNumber(result.outcome.roles.unclassified)} fitting no layout
                {result.outcome.firstUnclassified !== null ? ` (the first on line ${formatNumber(lineNumber(found!.sample, result.outcome.firstUnclassified - 1) ?? 0)})` : ""}.
              </p>
            )}
          </div>
          {result?.outcome.problems.filter((p) => !p.startsWith("Total doesn't match")).map((p) => <Notice key={p} tone="warn">{p}</Notice>)}
        </Panel>
      )}
    </div>
  );
}

/**
 * The rows read from the sample under the row's names, each renamed in the table's header (what the mapping reads as
 * `row.<name>`). The header stays when the sample has no row of the kind, so a name can still be changed.
 */
function RowsRead({ format, rowsFormat, rows, sample, invalid, canChange, idPrefix, onRename }: {
  format: ImportReportFormat; rowsFormat: ImportReportFormat; rows: ReturnType<typeof readSample>["rows"]; sample: ImportReportDetectDto["sample"];
  invalid: ReadonlySet<number>; canChange: boolean; idPrefix: string; onRename: (i: number, name: string) => void;
}) {
  const names = reportRowNames(format);
  // the rows were read with `rowsFormat` (a change is read again a moment later): each cell by its place there, so a
  // name being typed never blanks its column, and two columns briefly sharing a name stay two columns
  const read = reportRowNames(rowsFormat);
  return (
    <Panel title="Rows read" description={`The first rows of ${loadedKind(format).title}: numbers without separators, dates as YYYY-MM-DD.`}>
      <p className="mb-2 text-caption text-fg-3">These names are what the mapping reads (<span className="font-mono">row.&lt;name&gt;</span>). Select a column&apos;s name in the table&apos;s header to rename it.</p>
      <div className="scroll-quiet max-h-96 overflow-auto rounded-md border border-line">
        <Table aria-label="Rows read from the sample">
          <TableHeader className="sticky top-0 z-10 bg-card"><TableRow><TableHead>Line</TableHead>{names.map((n, i) => (
            <TableHead key={i} className="px-1">
              <HeaderName id={`${idPrefix}-row-name-${i}`} index={i} value={n} invalid={invalid.has(i)} onChange={canChange ? onRename : undefined} />
            </TableHead>
          ))}</TableRow></TableHeader>
          <TableBody>
            {rows.length ? rows.map((r, i) => (
              <TableRow key={i}>
                <TableCell className="text-fg-3 tabular">{lineNumber(sample, r.line - 1) ?? "…"}</TableCell>
                {names.map((_, k) => <TableCell key={k} className="font-mono text-body-sm whitespace-pre">{read[k] === undefined ? "" : (r.row[read[k]] ?? "")}</TableCell>)}
              </TableRow>
            )) : (
              <TableRow>
                <TableCell colSpan={names.length + 1} className="text-caption whitespace-normal text-fg-3">No row of this kind in the sample. Pick another record kind, or read a sample of a date with transactions.</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </Panel>
  );
}

/**
 * What each setting of a column is, behind its header's ⓘ (and the card's label below 1280 px), as Sources' Columns.
 * Fill down and Split at are a columns layout's only; a labels layout splits a value by a separator instead (Split by,
 * owner 4 Dec) and has no fill down.
 */
const COLUMN_HEADS: readonly RowHead[] = [
  ["Column", "The column's name, its place on the record, its value in the sample's first row and its characters as printed there, boxed, with the one either side of the box. The mapping reads it as row.<name>; Rows read below shows the same name in its header.", "xl:w-64 xl:min-w-64"],
  ["Read as", "How its value is read: text, a number, a date or a time. Dates come out as YYYY-MM-DD and numbers without separators."],
  ["Format", "How a date or a number is printed: the order of the date's parts (a two-digit year is 20yy below 70), or the number's decimal mark."],
  ["Rest apart", "For a number with more printed after it (1,185,000.00-360): the number is read, and the rest is kept apart under its own name."],
  ["Fill down", "A blank takes the value above it: for a value printed once over a group of rows."],
  ["Split at", "The character where a new column starts, counted from the line's first: type it, or press that character in the column's printed text. Split makes the new column."],
  ["", "Merge or remove"],
];
const SPLIT_BY_HEAD: RowHead = ["Split by", "A separator in the value, such as - in 5-07: the column keeps what is before it, a new column takes what is after it. Split again to cut the rest."];
/** A labels layout's settings: Split by in the place of Fill down and Split at. */
const LABEL_HEADS: readonly RowHead[] = [...COLUMN_HEADS.filter(([h]) => h !== "Fill down" && h !== "Split at" && h !== ""), SPLIT_BY_HEAD, COLUMN_HEADS.at(-1)!];

/**
 * The loaded kind's columns, one row per column with every setting in place, as the Sources wizard lists a source's
 * columns (column-rows.tsx): its name (never cut), its characters as printed on the sample's first record (boxed, with
 * the one either side, so a sign or a digit left just outside shows), how it is read and its format, the rest of a
 * number kept apart, fill down, split, merge and remove; a setting that doesn't apply to the column isn't offered.
 * Nothing opens or closes. Nothing grows sideways on a phone: each column is a card whose settings wrap under its name.
 */
function ColumnsPanel({ format, found, examples, onChange, canChange, invalid, idPrefix }: {
  format: ImportReportFormat; found: ImportReportDetectDto; examples: readonly (string | undefined)[]; onChange: (f: ImportReportFormat) => void;
  canChange: boolean; invalid: ReadonlySet<number>; idPrefix: string;
}) {
  const kind = loadedKind(format);
  const proposal = found.kinds.find((k) => k.id === format.load);
  const record = useMemo(() => (kind.layout === "columns" ? recordLines(found, format) : []), [found, format, kind.layout]);
  const heads = kind.layout === "columns" ? COLUMN_HEADS : LABEL_HEADS;
  // where focus goes once the rows changed (a column removed: the name of the one now in its place, or the one before
  // when it was the last; merged: its Merge, which may have become blocked); a new object each time, so the same again counts
  const [want, focusTo] = useReducer((_: { ids: string[] } | null, next: { ids: string[] }) => next, null);
  useEffect(() => {
    if (!want) return;
    for (const x of want.ids) { const el = document.getElementById(x); if (el) { el.focus(); return; } }
  }, [want]);
  const colId = (i: number, k: string) => `${idPrefix}-col-${i}-${k}`;
  // a key that stays with the column while others come and go (its place on its line), so a row's typed split stays its own
  const keys = format.columns.map((x, i) => (kind.layout === "columns" ? `${x.line ?? 0}:${x.start ?? 0}` : x.label !== undefined ? `${x.label}:${x.pick?.from ?? 0}` : `${i}`));
  return (
    <Panel flush title="Columns" description={kind.layout === "labels"
      ? "Each label of a record's block is a column: name it, say how its value is read, split its value by a separator into more columns, or leave it out."
      : `Each row is a column of the record's line${kind.lines.length > 1 ? "s" : ""}, its characters boxed as the sample's first record prints them. Name each column, say how it is read, split it where a character starts the next, merge it with the next, or leave it out.`}>
        <fieldset disabled={!canChange} className="min-w-0">
          <legend className="sr-only">Columns</legend>
          <Table aria-label="Columns" className={`${ROW_CARDS} ${ROW_TOP}`}>
            <RowHeads heads={canChange ? heads : heads.slice(0, -1)} />
            <TableBody>
              {format.columns.map((x, i) => (
                <ColumnRow key={keys.indexOf(keys[i]!) === i ? keys[i] : `${keys[i]}-${i}`} format={format} index={i} column={x} example={examples[i]} heads={heads}
                  printed={kind.layout === "columns" ? (record[x.line ?? 0] ?? null) : null}
                  confirm={proposal?.confirm ?? []} card={proposal?.cards.includes(x.name) ?? false}
                  onChange={onChange} canChange={canChange} invalid={invalid} id={(k) => colId(i, k)}
                  onRemove={() => { onChange(removeColumn(format, i)); focusTo({ ids: [colId(i, "name"), colId(i - 1, "name")] }); }}
                  onMerge={() => { onChange(mergeWithNext(format, i)); focusTo({ ids: [colId(i, "merge"), colId(i, "name")] }); }} />
              ))}
            </TableBody>
          </Table>
        </fieldset>
    </Panel>
  );
}

/** The first record of the loaded kind in the sample: its lines, each column's characters shown from them. */
function recordLines(found: ImportReportDetectDto, f: ImportReportFormat): string[] {
  const r = readSample(found.sample, { ...f, totals: null }, 0);
  const lines: string[] = [];
  const asa = f.asa;
  for (let i = 0; i < r.roles.length; i++) {
    const info = r.roles[i]!;
    if (info.role !== "record" || info.kind !== f.load) continue;
    const slot = info.slot ?? 0;
    if (slot === 0 && lines.length) break;
    lines[slot] = asa ? found.sample.lines[i]!.slice(1) : found.sample.lines[i]!;
  }
  return lines;
}

/**
 * A column's characters as the sample prints them: boxed (its spaces too), with the one character before and after it
 * outside the box, so a sign or a digit the column leaves out shows. A split typed or picked shows as two boxes, the new
 * column's tinted. With `onPick`, pressing a character inside it (not its first) picks it as where the new column starts;
 * the Split at field is the keyboard's way, so the characters stay out of the tab order and screen readers read the text.
 */
function PrintedSpan({ text, start, end, cut, onPick }: { text: string; start: number; end: number | null; cut: number | null; onPick?: (at: number) => void }) {
  const stop = Math.min(end ?? text.length, text.length);
  const inside = text.slice(start, stop);
  const before = start > 0 && start <= text.length ? text[start - 1]! : null;
  const after = end !== null && end < text.length ? text[end]! : null;
  const quoted = (t: string) => (t.trim() ? `\u201c${t}\u201d` : "a space");
  const ch = (p: number) => {
    const c = text[p]!;
    return onPick && p > start
      ? <button key={p} type="button" tabIndex={-1} title={`Split here: a new column from character ${p + 1}`} onClick={() => onPick(p)}
          className="w-[1ch] cursor-col-resize rounded-tick hover:bg-edit-soft">{c}</button>
      : <span key={p} className="w-[1ch]">{c}</span>;
  };
  const box = (from: number, to: number, fresh: boolean) => (
    <span className={`inline-flex flex-wrap rounded-xs border px-0.5 ${fresh ? "border-edit-ink bg-edit-soft" : "border-line-strong bg-inset"}`}>
      {Array.from({ length: to - from }, (_, k) => ch(from + k))}
    </span>
  );
  const split = cut !== null && cut > start && cut < stop;
  return (
    <span className="block">
      <span className="sr-only">
        {inside.trim() ? `Printed in the sample: ${quoted(inside)}` : "Blank in the sample"}
        {before !== null ? `, after ${quoted(before)}` : ""}{after !== null ? `, before ${quoted(after)}` : ""}.
      </span>
      <span aria-hidden="true" className="flex flex-wrap items-start gap-x-0.5 gap-y-1 font-mono text-mono whitespace-pre">
        {before !== null && <span className="w-[1ch] py-px text-fg-3">{before}</span>}
        {inside.length === 0 ? <span className="rounded-xs border border-line-strong bg-inset px-0.5 font-sans text-caption text-fg-3">Past the line&apos;s end</span>
          : split ? <>{box(start, cut, false)}{box(cut, stop, true)}</> : box(start, stop, false)}
        {after !== null && <span className="w-[1ch] py-px text-fg-3">{after}</span>}
      </span>
    </span>
  );
}

/**
 * One column's row: every setting in place, only those that apply to it (a date's form, a number's decimal mark and its
 * rest; fill down on a record's first line, split and merge on a columns layout; split by a separator on a labels layout). Its names are Rows read's header's
 * (what the mapping reads as `row.<name>`), renamed the same way.
 */
function ColumnRow({ format, index: i, column: c, example, heads, printed, confirm, card, onChange, onRemove, onMerge, canChange, invalid, id }: {
  format: ImportReportFormat; index: number; column: ImportReportColumn; example: string | undefined; heads: readonly RowHead[];
  /** The line of the sample's first record this column reads (a columns layout), or null. */
  printed: string | null; confirm: { name: string; options: ReportDateForm[]; why: string }[]; card: boolean;
  onChange: (f: ImportReportFormat) => void; onRemove: () => void; onMerge: () => void; canChange: boolean; invalid: ReadonlySet<number>; id: (k: string) => string;
}) {
  const [splitAt, setSplitAt] = useState("");
  const [splitBy, setSplitBy] = useState(c.pick?.sep ?? "");
  const asks = c.type === "date" ? confirm.find((x) => x.name === c.name) : undefined;
  const kind = loadedKind(format);
  const columns = kind.layout === "columns";
  const next = columns ? nextOnLine(format, i) : -1;
  const at = Number(splitAt) - 1;
  const canSplit = columns && splitAt !== "" && at > (c.start ?? 0) && at < (c.end ?? Infinity);
  const split = () => { onChange(splitColumn(format, i, at)); setSplitAt(""); };
  const byWhy = columns ? null : splitByProblem(c, splitBy, example);
  const splitBySep = () => { if (!byWhy) onChange(splitColumnBy(format, i, splitBy)); };
  const nameAt = rowNameIndex(format, i);
  const rename = (k: number, name: string) => onChange(renameRowName(format, k, name));
  const called = c.name || `column ${i + 1}`;
  const where = columnPlace(format, i);
  // a setting that doesn't apply to this column: a dash on the table, left out of the card
  const none = <TableCell className="text-fg-3 max-xl:hidden"><span aria-hidden="true">—</span><span className="sr-only">Doesn&apos;t apply</span></TableCell>;
  return (
    <TableRow>
      <TableCell className={`max-xl:col-span-2 ${STICK_CELL}`}>
        <span className="flex items-start gap-2">
          <span aria-hidden="true" className="min-w-5 pt-1.5 text-right text-body-sm text-fg-3 tabular">{i + 1}</span>
          <span className="grid min-w-0 flex-1 gap-1">
            <NameField id={id("name")} aria-label={`Name of column ${i + 1}`} value={c.name} onValue={(v) => rename(nameAt, v)} aria-invalid={invalid.has(nameAt) || undefined}
              aria-describedby={id("where")} />
            <span id={id("where")} className="text-caption text-fg-3">
              {where}{example ? <>: <span className="font-mono break-all text-fg-2">{example}</span></> : ""}
            </span>
            {printed !== null && (
              <PrintedSpan text={printed} start={c.start ?? 0} end={c.end ?? null} cut={canSplit ? at : null}
                onPick={canChange ? (p) => { setSplitAt(String(p + 1)); document.getElementById(id("at"))?.focus(); } : undefined} />
            )}
          </span>
        </span>
      </TableCell>
      <TableCell className={c.type === "text" ? "max-xl:col-span-2" : undefined}>
        <Cap heads={heads}>Read as</Cap>
        <span className="grid gap-1">
          <Select id={id("type")} aria-label={`How ${called} is read`} value={c.type} className="w-full min-w-32" onChange={(e) => {
            const type = e.target.value as ReportValueType;
            onChange(setColumn(format, i, { type, ...(type === "date" && !c.date ? { date: confirm.find((x) => x.name === c.name)?.options[0] ?? "DD/MM/YYYY" } : {}) }));
          }}>
            {REPORT_VALUE_TYPES.map((t) => <option key={t} value={t}>{REPORT_VALUE_TYPE_LABEL[t]}</option>)}
          </Select>
          {card && <span className="max-w-56 text-caption text-fg-3">Card numbers (they pass the Luhn check): loaded in full, masked in every log line.</span>}
        </span>
      </TableCell>
      {c.type === "date" ? (
        <TableCell>
          <Cap heads={heads}>Format</Cap>
          <span className="grid gap-1">
            <Select id={id("date")} aria-label={`Dates of ${called} written as`} value={c.date ?? ""} className="w-full min-w-36" aria-describedby={asks ? id("date-why") : undefined}
              onChange={(e) => onChange(setColumn(format, i, { date: e.target.value as ReportDateForm }))}>
              {dateOptions(confirm, c.name, REPORT_DATE_FORMS).map((d) => <option key={d} value={d}>{d}</option>)}
            </Select>
            {asks && <span id={id("date-why")} className="max-w-56 text-caption text-degraded-ink">{asks.why}</span>}
          </span>
        </TableCell>
      ) : c.type === "number" ? (
        <TableCell>
          <Cap heads={heads}>Format</Cap>
          <Select id={id("decimal")} aria-label={`Decimal mark of ${called}`} value={c.decimal ?? "."} className="w-full min-w-36" onChange={(e) => onChange(setColumn(format, i, { decimal: e.target.value as "." | "," }))}>
            <option value=".">Point: 1,234.56</option><option value=",">Comma: 1.234,56</option>
          </Select>
        </TableCell>
      ) : none}
      {c.type === "number" ? (
        <TableCell className="max-xl:col-span-2">
          <Cap heads={heads}>Rest apart</Cap>
          <span className="flex items-start gap-2">
            <span className="pt-0.5"><Checkbox id={id("split")} label={`Keep the rest of ${called} apart`} checked={!!c.split} readOnly={!canChange}
              onToggle={() => onChange(setColumn(format, i, { split: c.split ? undefined : { name: `${c.name}_rest` } }))} /></span>
            <NameField id={id("rest")} aria-label={`Name of the rest of ${called}`} value={c.split?.name ?? ""} placeholder="Not kept apart" disabled={!c.split}
              onValue={(v) => { if (c.split) rename(nameAt + 1, v); }} aria-invalid={(!!c.split && invalid.has(nameAt + 1)) || undefined} className="xl:min-w-40" />
          </span>
        </TableCell>
      ) : none}
      {columns && ((c.line ?? 0) === 0 ? (
        <TableCell>
          <span className="inline-flex min-h-8 items-center gap-2">
            <Checkbox id={id("fill")} label={`Fill down ${called}`} checked={!!c.fillDown} readOnly={!canChange} onToggle={() => onChange(setColumn(format, i, { fillDown: !c.fillDown }))} />
            <Cap heads={heads} inline>Fill down</Cap>
          </span>
        </TableCell>
      ) : none)}
      {columns && (
        <TableCell className="max-xl:col-span-2">
          <Cap heads={heads}>Split at</Cap>
          <span className="flex items-center gap-2">
            {/* Enter splits here: in a form (the New feed wizard's) it would otherwise submit the step */}
            <Input id={id("at")} aria-label={`Split ${called} at character`} inputMode="numeric" value={splitAt} className="w-20" autoComplete="off"
              onChange={(e) => setSplitAt(e.target.value.replace(/\D/g, ""))}
              onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") { e.preventDefault(); if (canSplit) split(); } }} />
            <BlockedButton type="button" variant="secondary" size="sm" caption={false} reason={canSplit ? null : `Type a character from ${(c.start ?? 0) + 2} to ${c.end ?? "the line's end"}.`}
              onClick={split}>Split<span className="sr-only"> {called}</span></BlockedButton>
          </span>
        </TableCell>
      )}
      {!columns && (
        <TableCell className="max-xl:col-span-2">
          <Cap heads={heads}>Split by</Cap>
          <span className="flex items-center gap-2">
            {/* Enter splits here: in a form (the New feed wizard's) it would otherwise submit the step */}
            <Input id={id("by")} aria-label={`Split ${called} by separator`} value={splitBy} className="w-20 font-mono" autoComplete="off" spellCheck={false}
              placeholder="-" maxLength={REPORT_PICK_SEP_MAX} onChange={(e) => setSplitBy(e.target.value)}
              onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") { e.preventDefault(); splitBySep(); } }} />
            <BlockedButton type="button" variant="secondary" size="sm" caption={false} reason={byWhy} onClick={splitBySep}>Split<span className="sr-only"> {called}</span></BlockedButton>
          </span>
        </TableCell>
      )}
      {canChange && (
        <TableCell className="max-xl:col-span-2 xl:w-0">
          <span className="flex items-center justify-end gap-1 whitespace-nowrap">
            {columns && (
              <BlockedButton id={id("merge")} type="button" variant="secondary" size="sm" caption={false} reason={next < 0 ? "It is the last column on its line." : null}
                onClick={onMerge}>Merge with next<span className="sr-only">: {called} and the column after it</span></BlockedButton>
            )}
            <BlockedButton id={id("remove")} type="button" variant="remove" size="icon" caption={false} aria-label={`Remove column ${c.name}`}
              reason={format.columns.length <= 1 ? "A row needs one column at least." : null} onClick={onRemove}><Icon icon={RemoveIcon} /></BlockedButton>
          </span>
        </TableCell>
      )}
    </TableRow>
  );
}

/** The sample line by line, each with its role (chip: colour and words), a page of lines at a time, filtered by role. */
function SampleLines({ found, roles, lines, idPrefix }: { found: ImportReportDetectDto; roles: ReturnType<typeof readSample>["roles"]; lines: number; idPrefix: string }) {
  const [filter, setFilter] = useState<LineFilter>("all");
  const [page, setPage] = useState(0);
  const shown = useMemo(() => roles.map((info, i) => ({ info, i })).filter(({ info }) => filter === "all" || info.role === filter), [roles, filter]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const p = Math.min(page, pages - 1);
  const counts = useMemo(() => Object.fromEntries(LINE_FILTERS.map((f) => [f, f === "all" ? roles.length : roles.filter((r) => r.role === f).length])), [roles]);
  return (
    <Panel title="The sample, line by line" description="How each line was read. A line that fits no layout fails the file once there are more than the threshold below.">
      <div className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Segmented label="Show" value={filter} onChange={(v) => { setFilter(v); setPage(0); }} options={LINE_FILTERS.map((f) => ({ value: f, label: LINE_FILTER_LABEL[f], count: counts[f] }))} />
          <span className="flex items-center gap-2 text-body-sm text-fg-2">
            <Button type="button" variant="secondary" size="sm" disabled={p === 0} onClick={() => setPage(p - 1)}>Previous lines</Button>
            <span aria-live="polite" className="tabular">{shown.length ? `${formatNumber(p * PAGE + 1)}–${formatNumber(Math.min(shown.length, (p + 1) * PAGE))} of ${formatNumber(shown.length)}` : "None"}</span>
            <Button type="button" variant="secondary" size="sm" disabled={p >= pages - 1} onClick={() => setPage(p + 1)}>Next lines</Button>
          </span>
        </div>
        <div className="scroll-quiet max-h-[32rem] overflow-auto rounded-md border border-line">
          <table aria-label="Sample lines and how each was read" id={`${idPrefix}-lines`} className="w-full border-separate border-spacing-0 text-body-sm">
            <thead className="sticky top-0 bg-card">
              <tr><th scope="col" className="border-b border-line px-2 py-1 text-right font-normal text-fg-3">Line</th><th scope="col" className="border-b border-line px-2 py-1 text-left font-normal text-fg-3">Read as</th><th scope="col" className="border-b border-line px-2 py-1 text-left font-normal text-fg-3">Text</th></tr>
            </thead>
            <tbody>
              {shown.slice(p * PAGE, (p + 1) * PAGE).map(({ info, i }) => {
                const gap = found.sample.tailFrom !== null && i === found.sample.tailFrom;
                return (
                  <tr key={i} className={gap ? "[&>td]:border-t-2 [&>td]:border-t-line-strong" : ""}>
                    <td className="border-b border-line px-2 py-0.5 text-right align-top text-fg-3 tabular">{lineNumber(found.sample, i) ?? "…"}</td>
                    <td className="border-b border-line px-2 py-0.5 align-top">{info.role === "blank" ? <span className="text-caption text-fg-3">Blank</span> : <CategoryChip slot={ROLE_SLOT[info.role]} label={roleLabel(info, lines)} />}</td>
                    <td className="border-b border-line px-2 py-0.5 font-mono whitespace-pre text-fg">{found.sample.lines[i]}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {found.sample.tailFrom !== null && <p className="text-caption text-fg-3">The line across the table marks where the sample skips to the file&apos;s last lines.</p>}
      </div>
    </Panel>
  );
}

function TotalsPanel({ format, found, result, onChange, canChange, idPrefix }: {
  format: ImportReportFormat; found: ImportReportDetectDto; result: ReturnType<typeof readSample>["outcome"]; onChange: (f: ImportReportFormat) => void; canChange: boolean; idPrefix: string;
}) {
  const id = (k: string) => `${idPrefix}-totals-${k}`;
  const t = format.totals;
  const candidates = useMemo(() => totalLines(found.sample, format), [found, format]);
  const proposal = found.kinds.find((k) => k.id === format.load);
  const numbers = candidates.find((x) => x.label === t?.match)?.numbers ?? [];
  const names = reportRowNames(format);
  const sums = numberColumns(format);
  // the scope follows from where the chosen line is printed (spec §8, as detect proposes it): never set by hand
  const setTotals = (next: ImportReportTotals | null) => onChange({ ...format, totals: next && scopedTotals(next, candidates) });
  const line = candidates.find((x) => x.label === t?.match);
  const positions = Array.from({ length: Math.max(numbers.length, ...(t?.figures.flatMap((g) => g.at) ?? [1])) }, (_, i) => i + 1);
  const numberLabel = (n: number) => `Number ${n}${numbers[n - 1] ? `: ${numbers[n - 1]}` : ""}`;
  return (
    <Panel title="Totals check" description="The file's own total line, compared with the rows read before anything loads. A date whose total doesn't match fails, and nothing of it loads.">
      <fieldset disabled={!canChange} className="grid gap-4">
        <span className="inline-flex items-center gap-2">
          <Switch id={id("on")} checked={!!t} onChange={(e) => setTotals(e.target.checked ? (proposal?.totals ?? newTotals(candidates[0]?.label ?? "TOTAL", "section")) : null)} />
          <label htmlFor={id("on")} className="text-body text-fg">Check the file&apos;s own totals</label>
        </span>
        {proposal?.totalsNote && <p className="text-body-sm text-fg-2">{proposal.totalsNote}</p>}
        {!t && <p className="text-body-sm text-fg-2">Off: the rows load without comparing a total. Turn it on when the report prints a total line.</p>}
        {t && (
          <>
            <div className="grid gap-4 md:grid-cols-2">
              <Field id={id("line")} label="Total line" note={scopeNote(line, t.scope)}>
                <Select id={id("line")} value={t.match} onChange={(e) => setTotals({ ...t, match: e.target.value })}>
                  {[...new Set([t.match, ...candidates.map((x) => x.label)])].map((l) => <option key={l} value={l}>{l}{candidates.find((x) => x.label === l) ? ` (${formatNumber(candidates.find((x) => x.label === l)!.count)} in the sample)` : ""}</option>)}
                </Select>
              </Field>
            </div>
            {numbers.length > 0 && <p className="text-body-sm text-fg-2">Numbers on its first line in the sample: {numbers.map((n, i) => <span key={i} className="mr-3 inline-block"><span className="text-fg-3">{i + 1}.</span> <span className="font-mono">{n}</span></span>)}</p>}
            <ol className="grid gap-3">
              {t.figures.map((g, i) => (
                <li key={i} className="grid gap-3 rounded-md border border-line p-3">
                  <div className="grid gap-3 md:grid-cols-4">
                    <Field id={id(`${i}-name`)} label="Figure"><Input id={id(`${i}-name`)} value={g.name} onChange={(e) => setTotals(setFigure(t, i, { name: e.target.value }))} /></Field>
                    <Field id={id(`${i}-measure`)} label="Compares">
                      <Select id={id(`${i}-measure`)} value={g.measure === "count" ? "count" : `sum:${g.column ?? ""}`}
                        onChange={(e) => setTotals(setFigure(t, i, e.target.value === "count" ? { measure: "count" } : { measure: "sum", column: e.target.value.slice(4) }))}>
                        <option value="count">The number of rows</option>
                        {sums.map((s, k) => <option key={k} value={`sum:${s}`}>The sum of {s}</option>)}
                      </Select>
                    </Field>
                    <Field id={id(`${i}-at`)} label="With the line's">
                      <Select id={id(`${i}-at`)} value={g.at.join("+")} onChange={(e) => setTotals(setFigure(t, i, { at: e.target.value.split("+").map(Number) }))}>
                        {positions.map((n) => <option key={n} value={String(n)}>{numberLabel(n)}</option>)}
                        {positions.flatMap((n) => positions.filter((m) => m > n).map((m) => <option key={`${n}+${m}`} value={`${n}+${m}`}>Numbers {n} and {m} added</option>))}
                      </Select>
                    </Field>
                    <Field id={id(`${i}-scale`)} label="Printed in">
                      <Select id={id(`${i}-scale`)} value={String(g.scale)} onChange={(e) => setTotals(setFigure(t, i, { scale: Number(e.target.value) as 1 | 100 }))}>
                        <option value="1">The rows&apos; units</option><option value="100">Minor units (×100)</option>
                      </Select>
                    </Field>
                  </div>
                  {/* the same four columns as the line above: the filter's column, its codes over two, remove at the end on the inputs' line */}
                  <div className="grid items-start gap-3 md:grid-cols-4">
                    <Field id={id(`${i}-where`)} label="Only rows whose" optional>
                      <Select id={id(`${i}-where`)} value={g.where?.column ?? ""} onChange={(e) => setTotals(setFigure(t, i, { where: e.target.value ? { column: e.target.value, values: g.where?.values ?? [] } : undefined }))}>
                        <option value="">Every row</option>
                        {names.map((n, k) => <option key={k} value={n}>{n} is one of</option>)}
                      </Select>
                    </Field>
                    {g.where && (
                      <div className="md:col-span-2">
                        <CodesField id={id(`${i}-codes`)} values={g.where.values} onChange={(values) => setTotals(setFigure(t, i, { where: { column: g.where!.column, values } }))} />
                      </div>
                    )}
                    <Button type="button" variant="remove" size="icon" aria-label={`Remove figure ${g.name}`} className="justify-self-end md:col-start-4 md:mt-6" onClick={() => setTotals(removeFigure(t, i))}><Icon icon={RemoveIcon} /></Button>
                  </div>
                </li>
              ))}
            </ol>
            <div><Button type="button" variant="create" size="sm" onClick={() => setTotals(addFigure(t, sums))}><Icon icon={AddIcon} />Add figure</Button></div>
            {result.totals && <Notice tone={result.totals.mismatch ? "warn" : "info"} live>On the sample: {result.totals.message}</Notice>}
          </>
        )}
      </fieldset>
    </Panel>
  );
}

/**
 * A code filter's codes, typed as a list: kept as typed (separators, a trailing comma) while it still says the figure's
 * codes, and each change handed up at once, so the check on the sample follows the typing and nothing waits on a blur.
 * A figure removed above it or a filter cleared shows its own codes, never the ones typed for another.
 */
function CodesField({ id, values, onChange }: { id: string; values: readonly string[]; onChange: (values: string[]) => void }) {
  const [typed, setTyped] = useState(values.join(", "));
  return (
    <Field id={id} label="Codes" note="Separated by commas or spaces, such as 3102, 3300. The total counts only rows with one of them.">
      <Input id={id} value={codesText(typed, values)} autoComplete="off" spellCheck={false} className="font-mono"
        onChange={(e) => { setTyped(e.target.value); onChange(codesOf(e.target.value)); }} />
    </Field>
  );
}
