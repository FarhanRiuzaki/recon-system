"use client";

import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { activeElement, BlockedButton, ErrorSummary, Facts, Field, focusBack, FormFooter, Notice, Panel, StatusChip } from "@starterkit/ui/ds";
import { plural } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Select } from "@starterkit/ui/ui/select";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportAdoptDto, ImportFeedDto, ImportTableDdlDto } from "@starterkit/shared/contracts/imports";
import { canonicalJson, codeRulesFromQueries, COLUMN_TYPES, type ColumnType, labelOf } from "@starterkit/shared/imports";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { statusChips } from "@/lib/shared/categories";
import { feedUrl } from "./feed-api";
import { LeaveGuard } from "./leave-guard";
import { QueryTest } from "./query-test";
import { CodeRulesEditor, rulesChip } from "./table-code-rules";
import { TableRevisions } from "./table-revisions";
import { CardPick, TableMappingEditor } from "./table-columns-editor";
import {
  cardRefs, cardToFix, columnNameProblem, columnOf, draftOf, draftValue, editRule, errorLabels, hasTable, sameSize, savedValue, SIZE_LABEL, sizeKind, sizeProblem, specWith,
  SYSTEM_COLUMNS_TEXT, type TableDraft, validateDraft, valueOf,
} from "./table-model";
import type { HostFeed } from "./import-model";
import { IMPORTS_KEY } from "./use-imports";

const tableChip = statusChips<ImportFeedDto["tableState"]>({ missing: ["check", "Not created or adopted"], created: ["ready", "Created"], adopted: ["ready", "Adopted"] });
const SAVE_FIRST = "Save the table and mapping first.";
const SAVE_CHANGES = "Save your changes first: this works on the saved table.";
const NO_CARDS = "Write the query on the Query tab first: each query card keeps its own sources.";
const busyIcon = (on: boolean) => on && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />;

/** The draft read from the feed: its code rules, or the ones its query cards name when it has none yet. */
const initialDraft = (feed: HostFeed): TableDraft =>
  draftOf(feed.spec, codeRulesFromQueries(feed.spec.queries ?? [], labelOf(feed.spec.historySource)).codeRules?.rules ?? []);


/**
 * Table and mapping (owner 27 Nov: query first, then the fields of the new table): test the query for its columns;
 * define the new staging table, one row per column with its settings and source in place (TableMappingEditor); the code rules that gate a
 * date (CodeRulesEditor); Save; Test mapping on what is on screen; then the table itself: Create it, or Adopt one that
 * exists, and once it exists Add a column. The tab remounts when the feed or its table changes (feed-page.tsx key).
 * Query cards: each card has its own tested columns, sources and Test mapping; the tab shows one card at a time, the
 * same one in every panel (a "Query card" switch with two or more cards).
 */
export function TableMappingTab({ feed }: { feed: HostFeed }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const manage = can("import.manage");
  const t = feed.spec.table;
  const fixed = feed.tableState !== "missing";
  const [initial] = useState<TableDraft>(() => initialDraft(feed));
  const [draft, setDraft] = useState<TableDraft>(initial);
  const cards = cardRefs(feed.spec);
  const hasCards = !!feed.spec.queries?.length;
  const multi = cards.length > 1;
  const [card, setCard] = useState(cards[0]!.id);
  const [queryColumns, setQueryColumns] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [reveal, setReveal] = useState(0);
  const value = valueOf(draft, cards);
  // jsonb reorders keys: compare without key order, else a saved definition still reads as changed (and Create/Adopt stay blocked)
  const dirty = canonicalJson(draftValue(feed.spec, draft)) !== canonicalJson(savedValue(feed.spec));
  // edited here (not only the code rules read from the query, or a card's sources taken from the first card, on
  // opening): what Discard and the leave guard are about
  const edited = canonicalJson(draftValue(feed.spec, draft)) !== canonicalJson(draftValue(feed.spec, initial));
  // a viewer edits nothing: the codes read from the query on opening are no change of theirs
  const unsaved = manage && dirty;
  const problems = validateDraft(draft, cards);
  const shown = checked ? problems : {};
  const hasProblems = Object.keys(problems).length > 0;

  async function save(e: FormEvent) {
    e.preventDefault();
    // a dialog inside the form (Start again from) submits its own form: React bubbles that submit through the portal
    if (e.target !== e.currentTarget || !dirty || noCards || busy) return;
    if (hasProblems) {
      setChecked(true);
      setCard((c) => cardToFix(draft, cards, c) ?? c);
      setReveal((n) => n + 1);
      return;
    }
    setBusy("save");
    setError(null);
    try {
      await api(feedUrl(feed.id), { method: "PATCH", body: JSON.stringify({ spec: specWith(feed.spec, draft) }) });
      toast(value.table && feed.tableState === "missing" ? "Saved. Next: test the mapping, then create the table or adopt the one that exists." : "Saved the table and mapping.");
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(null);
    }
  }
  const readCodes = () => setDraft((d) => ({ ...d, rules: codeRulesFromQueries(feed.spec.queries ?? [], labelOf(feed.spec.historySource), d.rules).codeRules?.rules ?? [] }));
  // without a query card the sources have nowhere to go: the table waits for the query
  const noCards = !hasCards && hasTable(draft) ? NO_CARDS : null;
  const toolbar = multi ? <CardPick cards={cards} value={card} onChange={setCard} /> : undefined;
  const chip = rulesChip(manage ? draft.rules : feed.spec.codeRules?.rules ?? []);

  return (
    <div className="grid gap-section">
      <Panel title="Query columns" toolbar={toolbar}
        description={multi ? "Test a saved query card on a MIS date: its columns become the sources a column can take in that card." : "Test the saved query on a MIS date: its columns become the sources a column can take."}>
        {/* one test per card, the others kept (not shown) so each card's result stays while another is looked at */}
        {cards.map((c) => (
          <div key={c.id} hidden={c.id !== card}>
            <QueryTest id={`tm-query-${c.id}`} feedId={feed.id} queryId={hasCards ? c.id : undefined} cardName={multi ? c.name : undefined}
              onColumns={(cols) => setQueryColumns((q) => ({ ...q, [c.id]: cols }))} />
          </div>
        ))}
      </Panel>

      <form noValidate onSubmit={(e) => void save(e)} aria-label="Table and mapping" className="grid gap-section">
        <Panel title="Table and mapping"
          description="The new table in the staging database: one line per column, and where its value comes from.">
          <div className="grid gap-4">
            {checked && <ErrorSummary errors={shown} idPrefix="tm" labels={errorLabels(draft)} />}
            {fixed && <Notice>The table is {feed.tableState}, so its name and columns stay as they are. A column&apos;s source can still change; under Staging table you can add an optional column and change the dedupe key.</Notice>}
            {manage && noCards && <Notice tone="warn">{NO_CARDS}</Notice>}
            <TableMappingEditor value={draft} onChange={setDraft} queryColumns={queryColumns} cards={cards} card={card} onCard={setCard}
              errors={shown} reveal={reveal} fixed={fixed} readOnly={!manage} idPrefix="tm" />
          </div>
        </Panel>

        <Panel title="Code rules" actions={chip ? <StatusChip {...chip} /> : undefined}
          description="One per transaction code the query reads: where its rows come from and their transaction type. A date with a code not verified yet fails: tick Verified once Test mapping shows the code's rows come out right.">
          {manage && !feed.spec.codeRules && draft.rules.length > 0 && <div className="mb-4"><Notice>Read from {multi ? "the queries" : "the query"} and not saved yet: they are saved with the table and mapping.</Notice></div>}
          <CodeRulesEditor rules={manage ? draft.rules : feed.spec.codeRules?.rules ?? []} readOnly={!manage} onChange={(code, patch) => setDraft((d) => editRule(d, code, patch))}
            onReadAgain={hasCards ? readCodes : null} from={multi ? "the queries" : "the query"} />
        </Panel>

        {manage && (
          <div className="grid gap-3">
            {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
            <FormFooter sticky={false}
              primary={
                <BlockedButton type="submit" reason={!dirty ? "Nothing changed yet." : noCards} disabled={!!busy} aria-busy={busy === "save" || undefined}>
                  {busyIcon(busy === "save")}Save table and mapping
                </BlockedButton>
              }
              cancel={edited ? (
                <Button type="button" variant="ghost" disabled={!!busy} onClick={() => { setDraft(initial); setChecked(false); setError(null); }}>Discard changes</Button>
              ) : undefined} />
          </div>
        )}
      </form>

      {(t || (manage && value.table)) && (
        <Panel title="Test mapping" toolbar={toolbar}
          description={multi ? "A query card's rows for a MIS date as the table would get them through its sources, with each row's problems. Nothing is written." : "The query's rows for a MIS date as the table would get them, with each row's problems. Nothing is written."}>
          {cards.map((c) => (
            <div key={c.id} hidden={c.id !== card}>
              <QueryTest id={`tm-mapped-${c.id}`} spec={unsaved ? specWith(feed.spec, draft) : undefined} feedId={unsaved ? undefined : feed.id}
                queryId={hasCards ? c.id : undefined} cardName={multi ? c.name : undefined} mapped />
            </div>
          ))}
        </Panel>
      )}

      <StagingTable feed={feed} manage={manage} dirty={unsaved} />

      <LeaveGuard dirty={manage && edited && !busy} what="the table and mapping" />
    </div>
  );
}

/**
 * The table in the staging database: its state; Show create statements; while it doesn't exist, Create table (asked
 * first, with what it makes) or Adopt existing table (compared first, nothing changes when it differs); once it
 * exists, its revisions (Prepare for revisions, Change dedupe key: table-revisions.tsx) and Add a column. Each works on
 * the saved definition, so it waits while edits aren't saved.
 */
export function StagingTable({ feed, manage, dirty }: { feed: ImportFeedDto; manage: boolean; dirty: boolean }) {
  const qc = useQueryClient();
  const t = feed.spec.table;
  const fixed = feed.tableState !== "missing";
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adopt, setAdopt] = useState<ImportAdoptDto | null>(null);
  const [ddl, setDdl] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const blocked = !t ? SAVE_FIRST : dirty ? SAVE_CHANGES : null;

  async function run(kind: string, fn: () => Promise<void>) {
    opener.current = activeElement();
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(null);
    }
  }
  const showDdl = () => run("ddl", async () => setDdl((await api<ImportTableDdlDto>(feedUrl(feed.id, "table/ddl"))).sql));
  const doAdopt = () => run("adopt", async () => {
    const r = await api<ImportAdoptDto>(feedUrl(feed.id, "table/adopt"), { method: "POST" });
    setAdopt(r.matches ? null : r);
    if (!r.matches) return;
    toast(`Adopted ${t?.name}.`);
    await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
  });

  return (
    <Panel title="Staging table" actions={<StatusChip {...tableChip(feed.tableState)} />}
      description={fixed ? "The table this feed loads into." : "Create the table from the saved definition, or adopt one that already exists: it is compared first, and nothing changes when it differs."}>
      <div className="grid gap-4">
        <Facts items={[
          ["Table", t ? <span className="font-mono text-mono">{t.name}</span> : <span className="text-fg-3">Not defined yet</span>],
          ["Columns", t ? `${plural(t.columns.length, "column", "columns")}, plus ${SYSTEM_COLUMNS_TEXT}` : null],
        ]} />
        {adopt && (
          <Notice tone="warn" live lines={adopt.differences.map((d) => ({ key: d, text: d }))}>
            The existing table differs from this definition, so nothing changed. Change the definition or the table, then adopt it again.
          </Notice>
        )}
        {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
        <div className="flex flex-wrap gap-2">
          {manage && !fixed && <>
            <BlockedButton type="button" variant="create" reason={blocked} disabled={!!busy} onClick={() => { opener.current = activeElement(); setError(null); setCreating(true); }}>
              <Icon icon={AddIcon} />Create table
            </BlockedButton>
            <BlockedButton type="button" variant="secondary" reason={blocked} disabled={!!busy} aria-busy={busy === "adopt" || undefined} onClick={() => void doAdopt()}>
              {busyIcon(busy === "adopt")}Adopt existing table
            </BlockedButton>
          </>}
          {(manage || t) && (
            <BlockedButton type="button" variant="secondary" reason={blocked} disabled={!!busy} aria-busy={busy === "ddl" || undefined} onClick={() => void showDdl()}>
              {busyIcon(busy === "ddl")}Show create statements
            </BlockedButton>
          )}
        </div>
        {fixed && t && <TableRevisions feed={feed} manage={manage} dirty={dirty} />}
        {manage && fixed && t && <AddColumn feed={feed} dirty={dirty} />}
      </div>

      {creating && t && (
        <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setCreating(false); }} auditFields={false} reasons={[]}
          title={`Create ${t.name}`} description="The table is made in the staging database from the saved definition, in one transaction."
          impact={[
            `${plural(t.columns.length, "column", "columns")}, plus ${SYSTEM_COLUMNS_TEXT}.`,
            `A unique index on the dedupe key: ${t.dedupe.map((k) => k.column).join(", ")}.`,
            "Once it exists, its columns stay as they are: you can add optional columns and change sources.",
          ]}
          actionLabel="Create table"
          onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(opener.current); }}
          onConfirm={async () => {
            try {
              await api(feedUrl(feed.id, "table"), { method: "POST" });
            } catch (x) {
              throw new Error(errorText(x)); // shown in the dialog
            }
            toast(`Created ${t.name} in the staging database.`);
            await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
          }} />
      )}
      {ddl && (
        <Dialog open onOpenChange={(o) => { if (!o) setDdl(null); }}>
          <DialogContent className="md:max-w-160" onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(opener.current); }}>
            <DialogHeader>
              <DialogTitle>Create statements</DialogTitle>
              <DialogDescription>What Create table runs in the staging database, in one transaction.</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <pre tabIndex={0} aria-label="Create statements" className="scroll-quiet max-h-[60dvh] overflow-auto rounded-md bg-tray p-3 font-mono text-caption whitespace-pre text-fg">{ddl}</pre>
            </DialogBody>
          </DialogContent>
        </Dialog>
      )}
    </Panel>
  );
}

type Extra = { name: string; type: ColumnType; size: string };
const NO_EXTRA: Extra = { name: "", type: "varchar", size: "" };

/** One optional column added to the existing table and to the definition; its source is picked above after. */
function AddColumn({ feed, dirty }: { feed: ImportFeedDto; dirty: boolean }) {
  const qc = useQueryClient();
  const [extra, setExtra] = useState<Extra>(NO_EXTRA);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const names = feed.spec.table?.columns.map((c) => c.name) ?? [];
  const kind = sizeKind(extra.type);
  const nameError = checked ? columnNameProblem(extra.name, names) : null;
  const sizeError = checked ? sizeProblem(extra.type, extra.size) : null;
  const reason = dirty ? "Save the table and mapping first: adding a column reloads them." : !extra.name.trim() ? "Name the column first." : null;

  async function add(e: FormEvent) {
    e.preventDefault();
    if (reason || busy) return;
    setChecked(true);
    if (columnNameProblem(extra.name, names) || sizeProblem(extra.type, extra.size)) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>('#tm-add [aria-invalid="true"]')?.focus());
      return;
    }
    setBusy(true);
    setError(null);
    const column = columnOf({ id: "new", ...extra, required: false, allowed: "", exprs: {} });
    try {
      await api(feedUrl(feed.id, "table/columns"), { method: "POST", body: JSON.stringify({ column }) });
      toast(`Added ${column.name}. Pick its source under Table and mapping.`);
      setExtra(NO_EXTRA);
      setChecked(false);
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form id="tm-add" noValidate onSubmit={(e) => void add(e)} aria-labelledby="tm-add-title" className="grid gap-4 border-t border-line pt-4">
      <div className="grid gap-0.5">
        <h3 id="tm-add-title" className="text-title-3 text-fg">Add a column</h3>
        <p className="text-body-sm text-fg-3">One optional column, added to the table and to this definition; the table may already have rows.</p>
      </div>
      <div className="grid gap-4 md:grid-cols-[minmax(0,16rem)_minmax(0,10rem)_minmax(0,10rem)]">
        <Field id="tm-add-name" label="Column name" required error={nameError} note="Lower case letters, digits and _.">
          <Input id="tm-add-name" value={extra.name} onChange={(e) => setExtra({ ...extra, name: e.target.value })} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" />
        </Field>
        <Field id="tm-add-type" label="Type">
          <Select id="tm-add-type" value={extra.type} onChange={(e) => setExtra({ ...extra, type: e.target.value as ColumnType, size: sameSize(e.target.value as ColumnType, extra.type) ? extra.size : "" })}>
            {COLUMN_TYPES.map((x) => <option key={x} value={x}>{x}</option>)}
          </Select>
        </Field>
        {kind && (
          <Field id="tm-add-size" label={SIZE_LABEL[kind]} required={kind === "required-length"} optional={kind !== "required-length"} error={sizeError}>
            <Input id="tm-add-size" value={extra.size} placeholder={kind === "digits" ? "18,2" : undefined} onChange={(e) => setExtra({ ...extra, size: e.target.value })} autoComplete="off" />
          </Field>
        )}
      </div>
      {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
      <div>
        <BlockedButton type="submit" variant="create" reason={reason} disabled={busy} aria-busy={busy || undefined}>
          {busy ? <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" /> : <Icon icon={AddIcon} />}Add column
        </BlockedButton>
      </div>
    </form>
  );
}
