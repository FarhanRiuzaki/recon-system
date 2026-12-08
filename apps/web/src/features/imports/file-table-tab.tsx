"use client";

// A file feed's Table and mapping tab (spec 2026-12-01 §9): the same table editor as a host feed's, with one source, the
// file (its columns as the sources a column can take, or an expression with the billers' converters), a start from the
// file's columns or a biller's layout (import-biller's table, mapping and dedupe key), Save, Test mapping on the table as
// edited, and the staging table itself (Create, Adopt, revisions, Add a column), shared with host feeds.
import { useQueryClient } from "@tanstack/react-query";
import type { ImportFileFeedSpec } from "@starterkit/shared/contracts/imports";
import { ruleKindOf } from "@starterkit/shared/import-row-rules";
import { type FormEvent, useState } from "react";
import { BlockedButton, ErrorSummary, FormFooter, Notice, Panel } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import { canonicalJson } from "@starterkit/shared/imports";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { feedUrl } from "./feed-api";
import { type RuleColumn, type RuleDraft, ruleDraftOf, ruleDraftProblem, rowRulesOf, savedRowRules } from "./file-model";
import { FilePreview } from "./file-preview";
import type { FileFeed } from "./import-model";
import { LeaveGuard } from "./leave-guard";
import { RowsToLoadEditor } from "./rows-to-load";
import { TableMappingEditor } from "./table-columns-editor";
import { StagingTable } from "./table-mapping-tab";
import { errorLabels, FILE_CARD, fileDraftOf, fileDrafted, fileSaved, fileSpecWithDraft, readTypes, type TableDraft, validateDraft } from "./table-model";
import { IMPORTS_KEY } from "./use-imports";

export function FileTableTab({ feed }: { feed: FileFeed }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const manage = can("import.manage");
  const fixed = feed.tableState !== "missing";
  const [initial] = useState<TableDraft>(() => fileDraftOf(feed.spec));
  const [draft, setDraft] = useState<TableDraft>(initial);
  const [checked, setChecked] = useState(false);
  const [reveal, setReveal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // rows to load: keep only / leave out, as typed
  const [initialRules] = useState(() => ({ keep: (feed.spec.keepOnly ?? []).map(ruleDraftOf), out: (feed.spec.leaveOut ?? []).map(ruleDraftOf) }));
  const [keep, setKeep] = useState<RuleDraft[]>(initialRules.keep);
  const [out, setOut] = useState<RuleDraft[]>(initialRules.out);
  const columns = feed.spec.read?.columns ?? [];
  const ruleColumns: RuleColumn[] = draft.rows.filter((r) => r.name.trim()).map((r) => ({ name: r.name.trim(), kind: ruleKindOf(r.type) }));
  const rules = canonicalJson(rowRulesOf(keep, out));
  const dirty = canonicalJson(fileDrafted(draft)) !== canonicalJson(fileSaved(feed.spec)) || rules !== canonicalJson(savedRowRules(feed.spec));
  const edited = canonicalJson(fileDrafted(draft)) !== canonicalJson(fileDrafted(initial)) || rules !== canonicalJson(rowRulesOf(initialRules.keep, initialRules.out));
  const problems = validateDraft(draft, [FILE_CARD], "file");
  const rulesProblem = [...keep, ...out].some((r) => ruleDraftProblem(r, ruleColumns) !== null);
  const shown = checked ? problems : {};
  /** The spec as edited: the table and mapping of the draft, and the rows to load. */
  const edit = (): ImportFileFeedSpec => {
    const { keepOnly: _k, leaveOut: _l, ...spec } = fileSpecWithDraft(feed.spec, draft);
    return { ...spec, ...rowRulesOf(keep, out) };
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (e.target !== e.currentTarget || !dirty || busy) return;
    if (Object.keys(problems).length || rulesProblem) { setChecked(true); setReveal((n) => n + 1); return; }
    setBusy(true);
    setError(null);
    try {
      await api(feedUrl(feed.id), { method: "PATCH", body: JSON.stringify({ spec: edit() }) });
      toast(feed.tableState === "missing" ? "Saved. Next: test the mapping, then create the table or adopt the one that exists." : "Saved the table and mapping.");
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-section">
      <form noValidate onSubmit={(e) => void save(e)} aria-label="Table and mapping" className="grid gap-section">
        <Panel title="Table and mapping" description="The table in the staging database: one line per column, and which column of the file, or which expression, fills it.">
          <div className="grid gap-4">
            {checked && <ErrorSummary errors={shown} idPrefix="ftm" labels={errorLabels(draft)} />}
            {fixed && <Notice>The table is {feed.tableState}, so its name and columns stay as they are. A column&apos;s source can still change; under Staging table you can add an optional column and change the dedupe key.</Notice>}
            {!columns.length && <Notice>Read a sample of the file on the File tab: its columns are the sources a column can take.</Notice>}
            <TableMappingEditor value={draft} onChange={setDraft} queryColumns={{ [FILE_CARD.id]: columns }} columnTypes={readTypes(feed.spec.read)} cards={[FILE_CARD]} errors={shown} reveal={reveal}
              fixed={fixed} readOnly={!manage} idPrefix="ftm" kind="file" />
          </div>
        </Panel>
        <Panel title="Rows to load" description="Which mapped rows the table gets, by rules on its columns: a code list, BINs, an amount range. A row left out isn't loaded and isn't read for the dedupe key; a date read again marks such a row loaded before as deleted.">
          <RowsToLoadEditor keep={keep} out={out} columns={ruleColumns} onChange={(k, o) => { setKeep(k); setOut(o); }} readOnly={!manage} checked={checked} idPrefix="ftm-rows" />
        </Panel>
        {manage && (
          <div className="grid gap-3">
            {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
            <FormFooter sticky={false}
              primary={<BlockedButton type="submit" reason={dirty ? null : "Nothing changed yet."} disabled={busy} aria-busy={busy || undefined}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save table and mapping</BlockedButton>}
              cancel={edited ? <Button type="button" variant="ghost" disabled={busy} onClick={() => { setDraft(initial); setKeep(initialRules.keep); setOut(initialRules.out); setChecked(false); setError(null); }}>Discard changes</Button> : undefined} />
          </div>
        )}
      </form>
      <Panel title="Preview a date" description="A File date's file read and mapped as a run would, through the mapping on screen: each row's problems, the report's checks. Nothing is written.">
        <FilePreview id="ftm-mapped" feedId={feed.id} spec={dirty && !Object.keys(problems).length && !rulesProblem ? edit() : undefined} mapped
          blocked={!feed.spec.location || !feed.spec.read ? "Save where the file is and how it is read first (File tab)." : null} />
      </Panel>
      <StagingTable feed={feed} manage={manage} dirty={manage && dirty} />
      <LeaveGuard dirty={manage && edited && !busy} what="the table and mapping" />
    </div>
  );
}
