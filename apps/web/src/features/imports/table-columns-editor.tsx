"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import { BlockedButton, Checkbox, Facts, Field, InfoTip, Notice, RequiredNote, Segmented } from "@starterkit/ui/ds";
import { plural } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, FailedIcon, RemoveIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Select } from "@starterkit/ui/ui/select";
import { Table, TableBody, TableCell, TableRow } from "@starterkit/ui/ui/table";
import { BILLER_FILE_PRESETS, type BillerKey, type FeedKind, FILE_MAPPING_VALUES, type FileMappingKey, fileRef } from "@starterkit/shared/import-files";
import { COLUMN_TYPES, type ColumnType } from "@starterkit/shared/imports";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { Cap, NameField, ROW_CARDS, ROW_TOP, type RowHead, RowHeads, STICK_CELL } from "./column-rows";
import {
  addRow, billerLayout, type CardRef, cardToFix, cleared, type ColumnRow, type DraftErrors, editRow, exprIn, fileValueOf, FIRST_CARD, fromQuery, hostLayout, queryColumnOf, readColumn,
  removeRow, sameSources, setSource, SIZE_LABEL, sizeKind, suggestedFileValue, SYSTEM_COLUMNS_TEXT, type TableDraft, toggleDedupe, toggleNormalize, typeText,
} from "./table-model";

const EXPR = "__expr";
/** A Source option that reads a file value (`\file:date` → file.date): a backslash no column name of a file has. */
const FILE_PICK = "\\file:";
const fileLabel = (key: FileMappingKey) => FILE_MAPPING_VALUES.find((v) => v.key === key)!.label;

/** What an expression can read, behind the ⓘ of the Expression label. */
const EXPRESSION_HELP = (
  <>
    <span className="font-mono">row.X</span> is a column of the query, as text; <span className="font-mono">code.source_type</span> and{" "}
    <span className="font-mono">code.transaction_type</span> come from the code rules; <span className="font-mono">out.x</span> is a column above this one. Such as{" "}
    <span className="font-mono">scale(row.AMOUNT, -2)</span> or <span className="font-mono">pad_left(row.CARD, &quot;0&quot;, 12)</span>. Empty: no value.
  </>
);

/**
 * The same help for a file feed: its columns, the file's own values (owner, 2 Dec), one line each, and the converters
 * its billers need (spec 2026-12-01 §9).
 */
const FILE_EXPRESSION_HELP = (
  <>
    <span><span className="font-mono">row.col_01</span> is a column of the file, as text (<span className="font-mono">row[&quot;Ref ID&quot;]</span> for a name with spaces); <span className="font-mono">out.x</span> is a column above this one.</span>
    <span>The file itself, as text:</span>
    <ul className="grid gap-1">
      {FILE_MAPPING_VALUES.map((v) => <li key={v.key}><span className="font-mono text-fg">{fileRef(v.key)}</span>: {v.text}</li>)}
    </ul>
    <span>
      Such as <span className="font-mono">parse_date(word_at(row.col_01, 1), &quot;yyyyMMdd&quot;)</span>, <span className="font-mono">parse_time(last_word(row.col_01), &quot;HH:mm:ss|HHmmss&quot;)</span>,{" "}
      <span className="font-mono">digits_amount(row.col_05, 2)</span> or <span className="font-mono">upper(trimmed(row.col_04))</span>. Empty: no value.
    </span>
  </>
);

/** Where a column's value comes from, in words. */
function SourceText({ expr }: { expr: string }) {
  const col = queryColumnOf(expr);
  const file = fileValueOf(expr);
  if (!expr.trim()) return <span className="text-fg-3">Empty</span>;
  if (col) return <>From <span className="font-mono text-mono text-fg">{col}</span></>;
  if (file) return <>{fileLabel(file)} <span className="font-mono text-mono text-fg">{fileRef(file)}</span></>;
  return <>Expression <span className="font-mono text-mono break-all text-fg">{expr}</span></>;
}

/** The dedupe key in its order, read back (also where a dedupe key error points). */
function DedupeLine({ d, idPrefix, error }: { d: TableDraft; idPrefix: string; error?: string }) {
  const parts = d.dedupe.map((k) => {
    const r = d.rows.find((x) => x.id === k.id);
    return `${r?.name.trim() || "unnamed column"}${k.normalize ? " (trimmed, any case)" : ""}`;
  });
  return (
    <div id={`${idPrefix}-dedupe`} tabIndex={-1} data-invalid={error ? true : undefined} className="grid gap-1 rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-primary">
      <p className="text-body-sm text-fg-2">
        <span className="text-fg">Dedupe key: </span>
        {parts.length ? <span className="font-mono text-mono text-fg">{parts.join(", ")}</span> : <span className="text-fg-3">none yet</span>}
        <span className="text-fg-3">. A row whose key is already in the table isn&apos;t loaded again.</span>
      </p>
      {error && <p className="flex items-start gap-1.5 text-body-sm text-down-ink"><Icon icon={FailedIcon} className="mt-0.5 size-3.5 shrink-0" />{error}</p>}
    </div>
  );
}

type Start = "query" | "host" | "empty" | `biller:${BillerKey}`;
const billerOf = (k: Start): BillerKey | null => (k.startsWith("biller:") ? (k.slice(7) as BillerKey) : null);

/**
 * Which query card a part of the screen shows (2+ cards): a Segmented of the cards' names that scrolls inside its box
 * on a narrow screen (never the page). The Table and mapping tab and the wizard show the same card in every panel.
 */
export function CardPick({ cards, value, onChange, label = "Query card" }: { cards: readonly CardRef[]; value: string; onChange: (id: string) => void; label?: string }) {
  return (
    <div className="scroll-quiet max-w-full overflow-x-auto py-1">
      <Segmented label={label} value={value} onChange={onChange} options={cards.map((c) => ({ value: c.id, label: c.name }))} />
    </div>
  );
}

/** The editor's card switch: "Sources from" and the cards. */
function CardSwitch({ cards, value, onChange }: { cards: readonly CardRef[]; value: string; onChange: (id: string) => void }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3">
      <span aria-hidden="true" className="text-body-sm text-fg-2">Sources from</span>
      <CardPick cards={cards} value={value} onChange={onChange} label="Sources from" />
    </div>
  );
}

export type TableMappingEditorProps = {
  /** The draft (table-model.ts `draftOf`); every edit comes back through `onChange` as the next draft. */
  value: TableDraft;
  onChange: (next: TableDraft) => void;
  /** Each card's tested query columns, by card id: the sources a column can take there, and a start. None = not tested yet. */
  queryColumns: Readonly<Record<string, readonly string[]>>;
  /** The type a column takes when the table starts from those columns (a print report's value rules: readTypes); else varchar. */
  columnTypes?: Readonly<Record<string, ColumnType>>;
  /** The feed's query cards (left out: one). With two or more, "Sources from" picks the card whose sources show. */
  cards?: readonly CardRef[];
  /** The card shown, when the caller keeps it (Test mapping shows the same one); else the editor keeps it. */
  card?: string;
  onCard?: (id: string) => void;
  /** Problems to show (`validateDraft`), once a save was tried, each under its control. */
  errors?: DraftErrors;
  /** Raise to move focus to the first problem (a blocked save), showing the query card it is in. */
  reveal?: number;
  /** The table exists (created or adopted): its name and columns stay; only each column's source changes. */
  fixed?: boolean;
  /** Read back as text: no controls (a viewer without import.manage). */
  readOnly?: boolean;
  /** Prefix of every control id; ErrorSummary links to `#<idPrefix>-<error key>`. */
  idPrefix?: string;
  /** What the feed reads: a file feed's sources are its file's columns, and it starts from them or a biller's layout. */
  kind?: FeedKind;
};

/** A problem under a cell's control: `<control id>-error`, which the control names in its `aria-describedby`. */
function CellError({ id, error }: { id: string; error?: string }) {
  if (!error) return null;
  return <p id={`${id}-error`} className="flex max-w-80 animate-enter items-start gap-1.5 text-body-sm text-down-ink"><Icon icon={FailedIcon} className="mt-0.5 size-3.5 shrink-0" />{error}</p>;
}
const describedBy = (...ids: (string | false | null | undefined)[]) => ids.filter(Boolean).join(" ") || undefined;

/** Why a setting can't change once the table exists, beside its check box. */
const FIXED_REQUIRED = "Fixed once the table is created or adopted.";
const FIXED_KEY = "Fixed once the table is created or adopted: change it with Change dedupe key under Staging table.";

/**
 * What each setting of a column is, behind its header's ⓘ (and the card's label below 1280 px), as the Sources wizard's
 * Columns headers. The source's header names the card shown when there are two or more.
 */
function headsOf(source: string, file: boolean, actions: boolean): RowHead[] {
  return [
    ["Column", "The column's name in the staging table: lower case letters, digits and _. Fixed once the table is created or adopted.", "xl:w-56 xl:min-w-56"],
    ["Type", "The column's type in the table, with its size: a varchar's length (empty for any), a char's length (such as 1), a numeric's digits and decimals (such as 18,2; empty for any number)."],
    [source, file
      ? "Where the value comes from: a column of the file, a value of the file itself (its date, its name …) or an expression. Empty: no value."
      : "Where the value comes from: a column of the query or an expression. Empty: no value.", "xl:min-w-64"],
    ["Allowed values", "The values the column may hold, separated by commas, such as D, C. Empty: any value."],
    ["Required", "A required column needs a source in every query card."],
    ["Dedupe key", "The columns that together name one row: a row whose key is already in the table isn't loaded again. Trimmed, any case compares a value without the spaces around it and in any letter case."],
    ...(actions ? [["", "Remove"] as const] : []),
  ];
}

/**
 * The new staging table and where each column's value comes from (owner 27 Nov: the query first, then the fields of
 * the new table). The table name; a start (the query's columns, the host-biller layout, or none; asked first when it
 * replaces columns); one row per column with every setting in place, as the Sources wizard lists a source's columns
 * (column-rows.tsx; owner 2 Dec: no Edit, nothing hidden): name, type and size, source (and its expression), allowed
 * values, required, dedupe key; the dedupe key in its order under it. Nothing opens or closes. Controlled. Focus
 * follows: an added row's name, the row now in a removed one's place, the first problem on `reveal`.
 * Query cards: the columns are one list, each column's source is per card; with two or more cards "Sources from" picks
 * the card whose sources show and change (its own tested columns feed the picker), a card after the first says where
 * it differs from the first, and a card with every source the first card's says so. One card looks as it always did.
 * A table that exists (`fixed`) keeps its name and columns: only each source changes, the rest reads back, its check
 * boxes saying why; a reader (`readOnly`) sees the same rows read back.
 */
export function TableMappingEditor({ value: d, onChange, queryColumns, columnTypes, cards: given, card: shownCard, onCard, errors = {}, reveal = 0, fixed = false, readOnly = false, idPrefix = "tm", kind = "db_host" }: TableMappingEditorProps) {
  const file = kind === "file";
  const cards = given?.length ? given : [FIRST_CARD];
  const first = cards[0]!;
  const [ownCard, setOwnCard] = useState(first.id);
  const card = cards.find((c) => c.id === (shownCard ?? ownCard)) ?? first;
  const setCard = onCard ?? setOwnCard;
  const multi = cards.length > 1;
  const columnsOf = queryColumns[card.id] ?? [];
  const editable = !readOnly;
  const shape = editable && !fixed; // the columns themselves change (not only their sources)
  const sourceHead = multi ? `Source in ${card.name}` : "Source";
  const heads = headsOf(sourceHead, file, shape);
  const [replacing, setReplacing] = useState<Start | null>(null);
  const replaced = useRef(false);
  const listRef = useRef<HTMLTableSectionElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // where focus goes once the change is on screen (a new object each time, so the same target again counts)
  const [want, focus] = useReducer((_: { row?: number; on: string } | null, next: { row?: number; on: string }) => next, null);
  useEffect(() => {
    if (!want) return;
    const id = setTimeout(() => {
      if (want.row === undefined) { rootRef.current?.querySelector<HTMLElement>(want.on)?.focus(); return; }
      const rows = listRef.current?.children;
      const row = rows?.[want.row] ?? rows?.[want.row - 1];
      (row?.querySelector<HTMLElement>(want.on) ?? addRef.current ?? rootRef.current?.querySelector<HTMLElement>("[data-start] button"))?.focus();
    }, 0); // a task later: a closing dialog puts focus back on its trigger first
    return () => clearTimeout(id);
  }, [want]);

  const [seen, setSeen] = useState(reveal);
  if (reveal !== seen) {
    setSeen(reveal);
    // a required column without a source in a card other than the one shown: show that card (its error names it); a
    // caller that keeps the card does this itself when it raises `reveal` (cardToFix)
    const to = onCard ? null : cardToFix(d, cards, card.id);
    if (to) setOwnCard(to);
    focus({ on: '[aria-invalid="true"], [data-invalid]' });
  }

  const apply = (k: Start) => {
    const ids = cards.map((c) => c.id);
    const biller = billerOf(k);
    onChange(k === "query" ? fromQuery(d, columnsOf, ids, columnTypes) : k === "host" ? hostLayout(d, ids) : biller ? billerLayout(d, biller) : cleared(d));
    focus({ row: 0, on: '[data-focus="name"]' });
  };
  const start = (k: Start) => (d.rows.length ? setReplacing(k) : apply(k));
  const edit = (id: string, patch: Partial<Omit<ColumnRow, "id">>) => onChange(editRow(d, id, patch));
  const remove = (id: string, i: number) => {
    onChange(removeRow(d, id));
    focus({ row: i, on: '[data-focus="name"]' });
  };
  const add = () => {
    onChange(addRow(d));
    focus({ row: d.rows.length, on: '[data-focus="name"]' });
  };
  const pickNote = columnsOf.length ? null : file ? "Read a sample of the file to pick from its columns." : multi ? `Test ${card.name} above to pick from its columns.` : "Test the query above to pick from its columns.";

  return (
    <div ref={rootRef} className="grid gap-4">
      {shape && <RequiredNote />}
      {editable ? (
        <Field id={`${idPrefix}-name`} label="Table name" required={!fixed} error={errors.name}
          note={fixed ? "Fixed once the table is created or adopted." : file ? "stg_ and a name, in lower case, such as stg_kai_biller." : "stg_, the biller and _host, in lower case, such as stg_kai_host."}>
          <Input id={`${idPrefix}-name`} value={d.name} readOnly={fixed} onChange={(e) => onChange({ ...d, name: e.target.value })}
            autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono md:max-w-96" />
        </Field>
      ) : <Facts items={[["Table name", d.name ? <span className="font-mono text-mono">{d.name}</span> : <span className="text-fg-3">Not named yet</span>]]} />}

      {shape && (
        <div data-start role="group" aria-labelledby={`${idPrefix}-start`} className="flex flex-wrap items-center gap-2">
          <span id={`${idPrefix}-start`} className="text-body-sm text-fg-2">{d.rows.length ? "Start again from" : "Start from"}</span>
          <BlockedButton type="button" variant="secondary"
            reason={columnsOf.length ? null : file ? "Read a sample of the file first: its columns are the starting point." : multi ? `Test ${card.name} above first: its columns are the starting point.` : "Test the query above first: its columns are the starting point."}
            onClick={() => start("query")}>{file ? <>The file&apos;s columns</> : multi ? `${card.name}'s columns` : <>The query&apos;s columns</>}</BlockedButton>
          {file ? (
            <Select aria-label="A biller's layout" value="" className="h-8 w-auto" onChange={(e) => { if (e.target.value) start(`biller:${e.target.value as BillerKey}`); }}>
              <option value="">A biller&apos;s layout…</option>
              {(Object.keys(BILLER_FILE_PRESETS) as BillerKey[]).map((k) => <option key={k} value={k}>{BILLER_FILE_PRESETS[k].label} (import-biller)</option>)}
            </Select>
          ) : <Button type="button" variant="secondary" onClick={() => start("host")}>The host-biller layout</Button>}
          {d.rows.length > 0 && <Button type="button" variant="caution" onClick={() => start("empty")}>Clear all columns</Button>}
        </div>
      )}

      {editable && (
        <div id={`${idPrefix}-columns`} tabIndex={-1} data-invalid={errors.columns ? true : undefined} className="grid gap-2 rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-primary">
          <h3 className="text-label text-fg">Columns <span className="font-normal text-fg-3 tabular">{d.rows.length}</span></h3>
          <p className="text-caption text-fg-3">Every table also gets {SYSTEM_COLUMNS_TEXT} on its own.{d.rows.length > 0 && pickNote ? ` ${pickNote}` : ""}</p>
          {errors.columns && <p className="flex items-start gap-1.5 text-body-sm text-down-ink"><Icon icon={FailedIcon} className="mt-0.5 size-3.5 shrink-0" />{errors.columns}</p>}
        </div>
      )}

      {multi && d.rows.length > 0 && (
        <div className="grid gap-2">
          <CardSwitch cards={cards} value={card.id} onChange={setCard} />
          {editable && card.id !== first.id && sameSources(d, card.id, first.id) && (
            <Notice>{card.name} has the same source as {first.name} for every column: change only the ones its rows read differently.</Notice>
          )}
        </div>
      )}

      {d.rows.length > 0 ? (
        <div className="min-w-0 rounded-md border border-line">
          <Table aria-label="Columns and their sources" className={`${ROW_CARDS} ${ROW_TOP}`}>
            <RowHeads heads={heads} />
            <TableBody ref={listRef}>
              {d.rows.map((r, i) => {
                const keyAt = d.dedupe.findIndex((k) => k.id === r.id);
                const key = d.dedupe[keyAt];
                const id = `${idPrefix}-${r.id}`;
                const err = (f: string) => errors[`${r.id}-${f}`];
                const label = r.name.trim() || `column ${i + 1}`;
                const expr = exprIn(r, card.id);
                const differs = multi && card.id !== first.id && expr.trim() !== exprIn(r, first.id).trim() ? first.name : null;
                const col = queryColumnOf(expr);
                const fileValue = file ? fileValueOf(expr) : null;
                const pick = col !== null && (columnsOf.includes(col) || !columnsOf.length) ? col : fileValue ? `${FILE_PICK}${fileValue}` : expr.trim() === "" ? "" : EXPR;
                // a file feed's column named like a file value (file_date) without a source yet: offer that value
                const suggest = file && editable && expr.trim() === "" ? suggestedFileValue(r.name) : null;
                const sources = columnsOf.length ? columnsOf : col ? [col] : [];
                const size = sizeKind(r.type);
                const allowed = r.allowed.split(",").map((x) => x.trim()).filter(Boolean);
                return (
                  <TableRow key={r.id} data-row={r.id}>
                    <TableCell className={`max-xl:col-span-2 ${STICK_CELL}`}>
                      {shape ? (
                        <span className="grid gap-1">
                          <NameField id={`${id}-name`} data-focus="name" aria-label={`Name of column ${i + 1}`} value={r.name} onValue={(v) => edit(r.id, { name: v })}
                            aria-required aria-invalid={!!err("name") || undefined} aria-describedby={describedBy(!!err("name") && `${id}-name-error`)} />
                          <CellError id={`${id}-name`} error={err("name")} />
                        </span>
                      ) : r.name.trim()
                        ? <span className="font-mono text-mono break-all text-fg max-xl:text-label">{r.name}</span>
                        : <span className="text-body-sm text-fg-3">Unnamed column</span>}
                    </TableCell>
                    <TableCell className="max-xl:col-span-2">
                      <Cap heads={heads}>Type</Cap>
                      {shape ? (
                        <span className="grid gap-1">
                          <span className="flex items-center gap-2">
                            <Select id={`${id}-type`} aria-label={`Type of ${label}`} value={r.type} className="w-32 shrink-0" onChange={(e) => edit(r.id, { type: e.target.value as ColumnType })}>
                              {COLUMN_TYPES.map((x) => <option key={x} value={x}>{x}</option>)}
                            </Select>
                            {size && (
                              <Input id={`${id}-size`} aria-label={`${SIZE_LABEL[size]} of ${label}`} value={r.size} inputMode={size === "digits" ? "text" : "numeric"} placeholder={size === "digits" ? "18,2" : undefined}
                                aria-required={size === "required-length" || undefined} aria-invalid={!!err("size") || undefined} aria-describedby={describedBy(!!err("size") && `${id}-size-error`)}
                                onChange={(e) => edit(r.id, { size: e.target.value })} autoComplete="off" className="w-20" />
                            )}
                          </span>
                          <CellError id={`${id}-size`} error={err("size")} />
                        </span>
                      ) : <span className="font-mono text-mono text-fg">{typeText(r)}</span>}
                    </TableCell>
                    <TableCell className="max-xl:col-span-2">
                      <Cap heads={heads}>{sourceHead}</Cap>
                      {editable ? (
                        <span className="grid gap-1.5">
                          <Select id={`${id}-source`} aria-label={`${sourceHead} of ${label}`} value={pick} className="w-full xl:min-w-56" aria-required={r.required || undefined}
                            aria-invalid={!!err("source") || undefined} aria-describedby={describedBy(!!err("source") && `${id}-source-error`, !!suggest && `${id}-source-note`)}
                            onChange={(e) => {
                              const v = e.target.value;
                              onChange(setSource(d, r.id, card.id, v === EXPR ? (expr || readColumn(columnsOf[0] ?? "X")) : v.startsWith(FILE_PICK) ? fileRef(v.slice(FILE_PICK.length) as FileMappingKey) : v ? readColumn(v) : ""));
                            }}>
                            <option value="">Empty</option>
                            {file && sources.length > 0 ? <optgroup label="The file's columns">{sources.map((c) => <option key={c} value={c}>{c}</option>)}</optgroup> : sources.map((c) => <option key={c} value={c}>{c}</option>)}
                            {file && (
                              <optgroup label="The file itself">
                                {FILE_MAPPING_VALUES.map((v) => <option key={v.key} value={`${FILE_PICK}${v.key}`}>{v.label} ({fileRef(v.key)})</option>)}
                              </optgroup>
                            )}
                            <option value={EXPR}>An expression</option>
                          </Select>
                          {pick === EXPR && (
                            <span className="flex items-center gap-1">
                              <Input id={`${id}-expr`} aria-label={`Expression of ${label}`} value={expr} onChange={(e) => onChange(setSource(d, r.id, card.id, e.target.value))} maxLength={1000}
                                autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" />
                              <InfoTip label="Expression">{file ? FILE_EXPRESSION_HELP : EXPRESSION_HELP}</InfoTip>
                            </span>
                          )}
                          <CellError id={`${id}-source`} error={err("source")} />
                          {suggest && (
                            <span id={`${id}-source-note`} className="text-caption text-fg-3">
                              Its name reads like a value of the file itself:{" "}
                              <Button type="button" variant="link" className="h-auto p-0 text-caption" onClick={() => onChange(setSource(d, r.id, card.id, fileRef(suggest)))}>
                                Use {fileLabel(suggest)} (<span className="font-mono">{fileRef(suggest)}</span>)
                              </Button>
                            </span>
                          )}
                          {differs && <span className="text-caption text-fg-3">Differs from {differs}</span>}
                        </span>
                      ) : (
                        <span className="text-body-sm text-fg-2"><SourceText expr={expr} />{differs && <span className="text-fg-3"> · differs from {differs}</span>}</span>
                      )}
                    </TableCell>
                    <TableCell className="max-xl:col-span-2">
                      <Cap heads={heads}>Allowed values</Cap>
                      {shape ? (
                        <span className="grid gap-1">
                          <Input id={`${id}-allowed`} aria-label={`Allowed values of ${label}`} value={r.allowed} onChange={(e) => edit(r.id, { allowed: e.target.value })} autoComplete="off" spellCheck={false}
                            aria-invalid={!!err("allowed") || undefined} aria-describedby={describedBy(!!err("allowed") && `${id}-allowed-error`)} className="xl:min-w-36" />
                          <CellError id={`${id}-allowed`} error={err("allowed")} />
                        </span>
                      ) : <span className="text-body-sm text-fg-2">{allowed.length ? <span className="font-mono text-mono">{allowed.join(", ")}</span> : <span className="text-fg-3">Any value</span>}</span>}
                    </TableCell>
                    <TableCell>
                      <span className="inline-flex min-h-8 items-center gap-2">
                        <Checkbox id={`${id}-required`} checked={r.required} label={`${label} is required`} readOnly={readOnly} reason={editable && fixed ? FIXED_REQUIRED : undefined}
                          onToggle={() => edit(r.id, { required: !r.required })} />
                        <Cap heads={heads} inline>Required</Cap>
                      </span>
                    </TableCell>
                    <TableCell className={key ? "max-xl:col-span-2" : undefined}>
                      <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <span className="inline-flex min-h-8 items-center gap-2">
                          <Checkbox id={`${id}-key`} checked={keyAt >= 0} label={`${label} in the dedupe key`} readOnly={readOnly} reason={editable && fixed ? FIXED_KEY : undefined}
                            onToggle={() => onChange(toggleDedupe(d, r.id))} />
                          <Cap heads={heads} inline>Dedupe key</Cap>
                          {keyAt >= 0 && <span className="text-caption text-fg-3 tabular"><span className="sr-only">Position </span>{keyAt + 1}</span>}
                        </span>
                        {key && (
                          <span className="inline-flex min-h-8 items-center gap-2">
                            <Checkbox id={`${id}-normalize`} checked={key.normalize} label={`Compare ${label} trimmed, in any case`} readOnly={readOnly} reason={editable && fixed ? FIXED_KEY : undefined}
                              onToggle={() => onChange(toggleNormalize(d, r.id))} />
                            <label htmlFor={`${id}-normalize`} className="cursor-pointer text-body-sm whitespace-nowrap text-fg">Trimmed, any case</label>
                          </span>
                        )}
                      </span>
                    </TableCell>
                    {shape && (
                      <TableCell className="max-xl:col-span-2 xl:w-0">
                        <span className="flex justify-end">
                          <Button type="button" size="icon" variant="remove" aria-label={`Remove ${label}`} onClick={() => remove(r.id, i)}><Icon icon={RemoveIcon} /></Button>
                        </span>
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : readOnly ? <p className="text-body-sm text-fg-3">No columns yet. They show here once someone who manages imports defines the table.</p> : null}

      {shape && (
        <div><Button ref={addRef} type="button" variant="create" onClick={add}><Icon icon={AddIcon} />Add column</Button></div>
      )}
      {d.rows.length > 0 && <DedupeLine d={d} idPrefix={idPrefix} error={editable ? errors.dedupe : undefined} />}

      {replacing && (
        <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setReplacing(null); }} auditFields={false} reasons={[]} destructive
          title={replacing === "empty" ? "Clear all columns" : replacing === "host" ? "Start again from the host-biller layout"
            : billerOf(replacing) ? `Start again from the ${BILLER_FILE_PRESETS[billerOf(replacing)!].label} layout` : `Start again from ${file ? "the file's" : multi ? `${card.name}'s` : "the query's"} columns`}
          description={`The ${plural(d.rows.length, "column", "columns")}, their sources${multi ? " in every query card" : ""} and the dedupe key are replaced${replacing === "empty" ? " by none" : ""}. Nothing is saved until you save the table and mapping.`}
          impact={["Edits to the columns are lost.", file ? "The table name stays as it is." : "The table name and the code rules stay as they are."]}
          actionLabel={replacing === "empty" ? "Clear columns" : "Replace columns"}
          onCloseAutoFocus={(e) => {
            // replaced: the first new column's name (or Add column when none); kept: the start buttons
            e.preventDefault();
            focus(replaced.current ? { row: 0, on: '[data-focus="name"]' } : { on: "[data-start] button" });
            replaced.current = false;
          }}
          onConfirm={async () => { replaced.current = true; apply(replacing); setReplacing(null); }} />
      )}
    </div>
  );
}
