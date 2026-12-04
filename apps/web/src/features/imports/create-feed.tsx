"use client";

import { useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type ChangeEvent, type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { BlockedButton, ErrorSummary, FormFooter, FormSection, Panel, RadioGroup, RequiredNote, StatusChip, useForm, Wizard, WizardReview } from "@starterkit/ui/ds";
import { APP_TIME_ZONE_LABEL } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { EditIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportAdoptDto, ImportDbFeedSpec, ImportFeedDto } from "@starterkit/shared/contracts/imports";
import { describeCrons } from "@starterkit/shared/cron";
import { BATCH_PREFIX, codeRulesFromQueries, defaultHistorySource, HISTORY_SOURCE, labelOf, RUN_TIME } from "@starterkit/shared/imports";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { PageHeader } from "@/components/shell/page-header";
import { api, errorText } from "@/lib/client/api";
import { useLeaveGuard } from "@/lib/client/use-leave-guard";
import { feedUrl } from "./feed-api";
import { DateFields, HistoryFields, HOST_BATCH_PREFIX, NameField, SETTINGS_LABELS, SETTINGS_SCHEMA, type SettingsValues, settingsOf, withSettings } from "./feed-settings";
import { useHostConnection } from "./host-connection";
import { FeedKindPick } from "./feed-kind";
import { feedHref, rulesChip } from "./import-model";
import { CodesLine, QueryCards } from "./query-cards";
import { type CardDraft, cardLabels, OVERLAP_REASON, overlapProblem, validateCards, withOneCard } from "./query-cards-model";
import { QueryField } from "./query-field";
import { QueryTest } from "./query-test";
import { RestoredNotice } from "./restored-notice";
import { ScheduleFields, scheduleProblem } from "./schedule-tab";
import { cardLabel, cardToFix, editRule, EMPTY_DRAFT, errorLabels, exprIn, specWith, type TableDraft, validateDraft, withCard, withoutCard } from "./table-model";
import { IMPORTS_KEY } from "./use-imports";
import { useWizardDraft } from "./wizard-draft";

// The Table and mapping step's editors load once the wizard mounts, outside the page's first load (bundle budget,
// DEC-040; as a new source's Fields step), with a block of their height until they arrive
const loadEditor = () => import("./table-columns-editor");
const TableMappingEditor = dynamic(() => loadEditor().then((m) => m.TableMappingEditor), { ssr: false, loading: () => <div className="h-64" /> });
const CardPick = dynamic(() => loadEditor().then((m) => m.CardPick), { ssr: false });
const CodeRulesEditor = dynamic(() => import("./table-code-rules").then((m) => m.CodeRulesEditor), { ssr: false, loading: () => <div className="h-24" /> });
// opened on a click only: the dialog loads then, not with the page (bundle budget, DEC-040)
const HostConnectionDialog = dynamic(() => import("./host-connection-dialog").then((m) => m.HostConnectionDialog), { ssr: false });
// a file feed's wizard (spec 2026-12-01 §11) loads when its kind is chosen, outside the page's first load
const CreateFileFeed = dynamic(() => import("./create-file-feed").then((m) => m.CreateFileFeed), { ssr: false, loading: () => <div className="h-96" /> });

const STEPS = ["Query", "Table and mapping", "Schedule", "Review and create"] as const;
const NEXT = ["Next: table and mapping", "Next: schedule", "Next: review", "Create feed"] as const;
const DESCRIPTION = [
  "Write the query that reads one MIS date from the DWH, as one query card or one per group of transaction codes that read alike, and test each on a date. Their columns are what the new table is mapped from.",
  "Name the new staging table, give it its columns and say where each value comes from: a column of the query or an expression.",
  "When the feed runs once its scheduler is on. It stays off until you turn it on, so nothing loads on its own yet.",
  "Check the feed, then create it. Its table is created in the staging database, or the existing one is used.",
] as const;
const READY = "SELECT TOP (1) 1 AS loaded FROM [dbo].[HISTORY_TLHIST] WHERE JULIAN_MIS_DATE = :julian_mis_date";
const DEFAULT_CRONS = ["30 6,8 * * *"];
type TableChoice = "create" | "adopt";
const ADVANCED: readonly (keyof SettingsValues & string)[] = ["historySource", "batchPrefix"];
/** The settings the Query step checks besides the name: the dates, and History under Advanced. */
const STEP0: readonly (keyof SettingsValues & string)[] = ["startDate", "dueTime", "graceMinutes", ...ADVANCED];
const STEP0_LABELS = { ...SETTINGS_LABELS, queries: "Query cards" };
const FIRST: CardDraft = { id: "q1", name: "Query 1", query: "" };

/** The staging table a new feed suggests: stg_<the name's first word>_host ("KAI host" → stg_kai_host). */
export function suggestedTable(name: string): string {
  const w = (name.trim().split(/\s+/)[0] ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return /^[a-z]/.test(w) ? `stg_${w}_host` : "";
}

/**
 * /imports/feeds/new (owner 27 Nov: the query first, then the fields of its new table), a wizard like a new source's:
 * Query (name, the query cards each with its Test query, first MIS date; history, readiness and due under Advanced),
 * Table and mapping (the sources per card, the code rules read from every card), Schedule, Review and create. Nothing is saved before Create feed: then
 * the feed is made, its table created or adopted, and the feed opens. The scheduler stays off.
 */
export function CreateFeed() {
  const params = useSearchParams();
  // Start over remounts the wizard empty (its kept copy forgotten first)
  const [round, setRound] = useState(0);
  const again = () => setRound((n) => n + 1);
  return params.get("kind") === "file" ? <CreateFileFeed key={round} onStartOver={again} /> : <CreateHostFeed key={round} onStartOver={again} />;
}

/** The host feed's wizard (reads the DWH). */
/** What the host wizard keeps in the tab (wizard-draft.ts): everything typed and the step; no secret is typed here. */
type HostKept = {
  step: number; values: SettingsValues; sourceEdited: boolean; cards: CardDraft[]; ready: string; columns: Record<string, string[]>; card: string;
  draft: TableDraft; crons: string[]; max: string; choice: TableChoice; advancedOpen: boolean;
};

function CreateHostFeed({ onStartOver }: { onStartOver: () => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const conn = useHostConnection();
  const [step, setStep] = useState(0);
  // preload the Table and mapping step while the Query step is filled in, so Next shows it without a wait
  useEffect(() => { void loadEditor(); void import("./table-code-rules"); }, []);
  const heading = useRef<HTMLHeadingElement>(null);
  const f = useForm<SettingsValues>({ initial: settingsOf(), schema: SETTINGS_SCHEMA, idPrefix: "nf" });
  const [sourceEdited, setSourceEdited] = useState(false);
  const [cards, setCards] = useState<CardDraft[]>([FIRST]);
  const [ready, setReady] = useState(READY);
  const [columns, setColumns] = useState<Record<string, string[]>>({});
  const [card, setCard] = useState(FIRST.id);
  const [draft, setDraft] = useState<TableDraft>(EMPTY_DRAFT);
  const [tableTried, setTableTried] = useState(false);
  const [reveal, setReveal] = useState(0);
  const [crons, setCrons] = useState<string[]>(DEFAULT_CRONS);
  const [max, setMax] = useState("30");
  const [choice, setChoice] = useState<TableChoice>("create");
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const creating = useRef(false);

  const values = f.values;
  const label = labelOf(values.historySource);
  const base = (v: SettingsValues): ImportDbFeedSpec => specWith(withSettings({
    kind: "db_host", historySource: "", batchPrefix: "", startDate: "", due: { time: "", graceMinutes: 0 },
    queries: cards.map((c, i) => ({ id: c.id, name: cardLabel(c, i), query: c.query.trim() })), readinessQuery: ready.trim() || READY, schedule: { crons: crons.map((c) => c.trim()), maxMinutes: Number(max) || 30 }, revision: "none",
  }, v), draft);
  const spec = () => base(values);
  /**
   * What Test query sends while the step is still being filled: the preview checks a whole spec, so a setting not valid
   * yet (no first MIS date, no name) takes a stand-in that changes nothing the query reads.
   */
  const previewSpec = () => base({
    ...values,
    historySource: HISTORY_SOURCE.test(values.historySource) ? values.historySource : "PREVIEW_TLHIST",
    batchPrefix: BATCH_PREFIX.test(values.batchPrefix) ? values.batchPrefix : HOST_BATCH_PREFIX,
    startDate: values.startDate || "2000-01-01",
    dueTime: RUN_TIME.test(values.dueTime) ? values.dueTime : "06:30",
    graceMinutes: /^\d{1,3}$/.test(values.graceMinutes) ? values.graceMinutes : "30",
  });
  const refs = cards.map((c, i) => ({ id: c.id, name: cardLabel(c, i) }));
  const multi = cards.length > 1;
  const shownCard = refs.find((r) => r.id === card)?.id ?? refs[0]!.id;
  const overlap = overlapProblem(cards);
  const cardErrors = tried ? validateCards(cards) : {};
  const tableErrors = tableTried ? validateDraft(draft, refs) : {};
  const queryErrors: Record<string, string> = tried ? Object.fromEntries([
    ...(["name", ...STEP0] as const).flatMap((k) => (f.errors[k] ? [[k, f.errors[k]!]] : [])),
    ...Object.entries(cardErrors),
    ...(overlap ? [["queries", overlap]] : []),
  ]) : {};
  const dirty = !done && !!(f.values.name || cards.some((c) => c.query.trim()) || f.values.startDate || draft.rows.length);
  const guard = useLeaveGuard(dirty && !busy);
  // kept in the tab while it is filled, so Back pressed by mistake loses nothing (owner, 4 Dec)
  const [restored, setRestored] = useState(false);
  const kept = useWizardDraft<HostKept>("imports.new-feed.host", 1,
    dirty ? { step, values, sourceEdited, cards, ready, columns, card, draft, crons, max, choice, advancedOpen } : null,
    (k) => {
      f.reset(k.values);
      setSourceEdited(k.sourceEdited); setCards(k.cards); setReady(k.ready); setColumns(k.columns); setCard(k.card); setDraft(k.draft);
      setCrons(k.crons); setMax(k.max); setChoice(k.choice); setAdvancedOpen(k.advancedOpen); setStep(Math.min(Math.max(k.step, 0), STEPS.length - 1));
      setRestored(true);
    });
  // the history source follows the name (its first word + _TLHIST) until it is typed in itself: one value, the form's
  const settingsForm = { ...f, text: (k: keyof SettingsValues & string) => {
    const t = f.text(k);
    if (k === "name") return { ...t, onChange: (ev: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { t.onChange(ev); if (!sourceEdited) f.set("historySource", defaultHistorySource(ev.target.value)); } };
    if (k === "historySource") return { ...t, onChange: (ev: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setSourceEdited(true); t.onChange(ev); } };
    return t;
  } } as typeof f;

  const go = (to: number) => {
    setStep(to);
    setRestored(false);
    setError(null);
    requestAnimationFrame(() => heading.current?.focus());
  };

  /** A card's query changed: the columns its test gave are no longer its own. The other cards' columns stay. */
  const changeCards = (next: CardDraft[]) => {
    setColumns((cols) => Object.fromEntries(Object.entries(cols).filter(([id]) => next.find((c) => c.id === id)?.query === cards.find((c) => c.id === id)?.query)));
    setCards(next);
  };

  /**
   * Query → Table: the settings and every query card pass, and no code is read by two cards; the code rules are read
   * from every card (flags already set stay).
   */
  function leaveQuery(): boolean {
    setTried(true);
    const cardProblems = Object.keys(validateCards(cards)).length > 0 || !!overlap;
    const ok = f.check(["name", ...STEP0]);
    if (ADVANCED.some((k) => f.errors[k])) setAdvancedOpen(true);
    // the settings' check moves focus to its first problem; a card's alone gets it here
    if (ok && cardProblems) {
      requestAnimationFrame(() => (document.querySelector<HTMLElement>('#nf-cards [aria-invalid="true"]') ?? document.getElementById("nf-queries"))?.focus());
    }
    if (!ok || cardProblems) return false;
    const rules = codeRulesFromQueries(cards, label, draft.rules).codeRules?.rules ?? [];
    setDraft((d) => ({ ...d, name: d.name || suggestedTable(values.name), rules }));
    return true;
  }

  async function create() {
    if (creating.current) return;
    creating.current = true;
    setBusy(true);
    setError(null);
    let feed: ImportFeedDto;
    try {
      feed = await api<ImportFeedDto>("/api/imports/feeds", { method: "POST", body: JSON.stringify({ name: values.name.trim(), spec: spec() }) });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
      creating.current = false;
      return;
    }
    // the feed exists from here on: a table step that fails leaves it to its Table and mapping tab, which says why
    setDone(true);
    try {
      if (choice === "create") {
        await api(feedUrl(feed.id, "table"), { method: "POST" });
        toast(`Created ${feed.name} and its table ${draft.name.trim()}. Turn its scheduler on in Schedule when you're ready.`);
      } else {
        const r = await api<ImportAdoptDto>(feedUrl(feed.id, "table/adopt"), { method: "POST" });
        if (!r.matches) {
          toast.error(`Created ${feed.name}, but the existing table differs from its columns. Fix them on Table and mapping.`);
          await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
          router.push(`${feedHref(feed.id)}?tab=table`);
          return;
        }
        toast(`Created ${feed.name} on the existing table ${draft.name.trim()}. Turn its scheduler on in Schedule when you're ready.`);
      }
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
      router.push(feedHref(feed.id));
    } catch (e) {
      toast.error(`Created ${feed.name}, but its table isn't ready: ${errorText(e)}`);
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
      router.push(`${feedHref(feed.id)}?tab=table`);
    }
  }

  function next(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (step === 0) { if (leaveQuery()) go(1); return; }
    if (step === 1) {
      setTableTried(true);
      if (Object.keys(validateDraft(draft, refs)).length) { setCard(cardToFix(draft, refs, shownCard) ?? shownCard); setReveal((n) => n + 1); return; }
      go(2);
      return;
    }
    if (step === 2) { if (!scheduleProblem(crons, max)) go(3); return; }
    void create();
  }

  const blocked = step === 0 && overlap ? OVERLAP_REASON : step === 2 ? scheduleProblem(crons, max) : null;
  const steps = STEPS.map((l, i) => ({ id: l, label: l, status: (i === step ? "current" : i < step ? "done" : "todo") as "current" | "done" | "todo" }));
  const chip = rulesChip(draft.rules);
  const edit = (to: number, what: string) => <Button type="button" variant="edit" size="sm" disabled={busy} aria-label={`Edit ${what}`} onClick={() => go(to)}><Icon icon={EditIcon} />Edit</Button>;

  return (
    <div className="grid gap-section">
      <PageHeader title="New feed" description={DESCRIPTION[step]} trail={[{ label: "Feeds", href: "/imports/feeds" }]} />
      {restored && kept.restoredAt !== null && <RestoredNotice at={kept.restoredAt} onStartOver={() => { kept.forget(); onStartOver(); }} />}
      <Wizard title="Setup progress" steps={steps}>
        <form noValidate aria-label="New feed" onSubmit={next} className="grid gap-section">
          <h2 ref={heading} tabIndex={-1} className="sr-only">Step {step + 1} of {STEPS.length} · {STEPS[step]}</h2>
          {step === 0 && (
            <Panel bodyClassName="md:p-6">
              {Object.keys(queryErrors).length > 0 && <div className="mb-6"><ErrorSummary errors={queryErrors} idPrefix="nf" labels={{ ...STEP0_LABELS, ...cardLabels(cards) }} /></div>}
              <RequiredNote className="mb-6" />
              <FeedKindPick kind="db_host" />
              <FormSection title="Feed" description="How the feed is named in Monitoring, the feed list and the activity log.">
                <NameField f={settingsForm} />
              </FormSection>
              <FormSection title="Queries"
                description={<>One SELECT per query card, reading one MIS date from the DWH; only a SELECT is ever sent to it. Filter on :julian_mis_date (the DWH&apos;s YYYYDDD) or :mis_date; each run fills it in. One card may read every code; add a card for a group of transaction codes whose fields read differently. Test each card on a date: its columns are what the table is mapped from.</>}>
                <div id="nf-cards">
                  <QueryCards cards={cards} onChange={changeCards} idPrefix="nf" errors={cardErrors} surface="card" headingLevel={4} until="create the feed"
                    hasMapping={(id) => draft.rows.some((r) => exprIn(r, id).trim() !== "")}
                    onAdded={(id, from) => setDraft((d) => withCard(d, from, id))}
                    onRemoved={(id) => setDraft((d) => withoutCard(d, id))}
                    test={(c, i) => (
                      <QueryTest id={`nf-${c.id}-test`} queryId={c.id} cardName={multi ? cardLabel(c, i) : undefined} spec={withOneCard(previewSpec(), c, i)}
                        onColumns={(cols) => setColumns((x) => ({ ...x, [c.id]: cols }))} onNoConnection={() => setConnecting(true)} />
                    )} />
                </div>
              </FormSection>
              <FormSection title="Dates" description="Which MIS dates the feed keeps complete, and when a date counts as late or missing.">
                <DateFields f={settingsForm} />
              </FormSection>
              <Advanced summary={`History ${values.historySource || "not set"} · readiness query`} open={advancedOpen} onToggle={setAdvancedOpen}>
                <HistoryFields f={settingsForm} />
                <QueryField id="nf-ready" label="Readiness query" rows={3} value={ready} onChange={setReady}
                  note="Any row means the DWH has loaded the date; none is Not ready, checked again at the next run." />
              </Advanced>
            </Panel>
          )}
          {step === 1 && (
            <>
              <Panel title="Table and mapping" description="The new table in the staging database: one line per column, and where its value comes from.">
                <div className="grid gap-4">
                  {tableTried && Object.keys(tableErrors).length > 0 && <ErrorSummary errors={tableErrors} idPrefix="nf-tm" labels={errorLabels(draft)} />}
                  <TableMappingEditor value={draft} onChange={setDraft} queryColumns={columns} cards={refs} card={shownCard} onCard={setCard}
                    errors={tableErrors} reveal={reveal} idPrefix="nf-tm" />
                </div>
              </Panel>
              <Panel title="Code rules" actions={chip ? <StatusChip {...chip} /> : undefined}
                description={`One rule per transaction code ${multi ? "the query cards read" : "the query reads"}. A code not verified yet fails its date: tick it once Test mapping shows its rows load as they should.`}>
                <CodeRulesEditor rules={draft.rules} idPrefix="nf-rule" onChange={(code, patch) => setDraft((d) => editRule(d, code, patch))} from={multi ? "the queries" : "the query"}
                  onReadAgain={() => setDraft((d) => ({ ...d, rules: codeRulesFromQueries(cards, label, d.rules).codeRules?.rules ?? [] }))} />
              </Panel>
              <Panel title="Test mapping" toolbar={multi ? <CardPick cards={refs} value={shownCard} onChange={setCard} /> : undefined}
                description={multi ? "A query card's rows for a MIS date as the table would get them through its sources, with each row's problems. Nothing is written." : "The query's rows for a MIS date as the table would get them, with each row's problems. Nothing is written."}>
                {refs.map((c) => (
                  <div key={c.id} hidden={c.id !== shownCard}>
                    <QueryTest id={`nf-mapped-${c.id}`} spec={previewSpec()} queryId={c.id} cardName={multi ? c.name : undefined} mapped onNoConnection={() => setConnecting(true)} />
                  </div>
                ))}
              </Panel>
            </>
          )}
          {step === 2 && (
            <Panel bodyClassName="md:p-6">
              <ScheduleFields crons={crons} onCrons={setCrons} max={max} onMax={setMax} schedulerOn={false} />
            </Panel>
          )}
          {step === 3 && (
            <>
              <WizardReview title="New feed" rows={[
                { id: "name", label: "Name", value: values.name.trim(), action: edit(0, "the name") },
                { id: "query", label: multi ? `Query cards (${cards.length})` : "Query", value: <ReviewCards cards={cards} />, action: edit(0, multi ? "the query cards" : "the query") },
                { id: "ready", label: "Readiness query", value: <pre className="scroll-quiet max-h-24 overflow-auto font-mono text-caption whitespace-pre-wrap">{(ready.trim() || READY)}</pre>, action: edit(0, "the readiness query") },
                { id: "dates", label: "Dates", value: `From ${values.startDate}; due at ${values.dueTime} (${APP_TIME_ZONE_LABEL}) the next day, plus ${values.graceMinutes} minutes`, action: edit(0, "the dates") },
                { id: "history", label: "History", value: <span className="font-mono">{values.historySource} · {values.batchPrefix}</span>, action: edit(0, "the history names") },
                { id: "table", label: "Table", value: <><span className="font-mono">{draft.name.trim()}</span>, {draft.rows.length} column{draft.rows.length === 1 ? "" : "s"}{draft.dedupe.length ? `, ${draft.dedupe.length} in the dedupe key` : ", no dedupe key"}{multi ? `; sources in each of the ${cards.length} query cards` : ""}</>, action: edit(1, "the table") },
                { id: "codes", label: "Code rules", value: chip ? <StatusChip {...chip} /> : "None: every row the query gives is loaded", action: edit(1, "the code rules") },
                { id: "schedule", label: "Schedule", value: `${describeCrons(crons).text} (${APP_TIME_ZONE_LABEL}); stuck after ${max} minutes. The scheduler stays off until you turn it on.`, action: edit(2, "the schedule") },
              ]} />
              <Panel title="Its table" description="Where the feed loads its rows in the staging database.">
                <RadioGroup legend={`Table ${draft.name.trim()}`} name="nf-table" variant="cards" value={choice} onChange={(v) => setChoice(v as TableChoice)} options={[
                  { value: "create", label: "Create a new table", description: "Made empty with the columns above." },
                  { value: "adopt", label: "Use the existing table", description: "For a table the earlier import job already loads. It is compared with the columns above; if they differ, nothing changes and the feed opens on Table and mapping to fix them." },
                ]} />
              </Panel>
            </>
          )}
          {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
          <FormFooter
            primary={<BlockedButton type="submit" variant={step === 3 ? "create-solid" : "default"} reason={blocked} disabled={busy} aria-busy={busy || undefined}
              onBlockedPress={step === 0 && overlap ? () => document.getElementById("nf-queries")?.focus() : undefined}>
              {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{NEXT[step]}
            </BlockedButton>}
            back={step > 0 && <Button type="button" variant="secondary" disabled={busy} onClick={() => go(step - 1)}>Back</Button>}
            close={busy ? <Button type="button" variant="ghost" disabled>Cancel</Button> : <Button asChild variant="ghost"><Link href="/imports/feeds">Cancel</Link></Button>} />
        </form>
      </Wizard>
      {connecting && <HostConnectionDialog connection={conn.data ?? null} onClose={() => setConnecting(false)} />}
      {guard.leaving && (
        <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) guard.stay(); }} auditFields={false} reasons={[]} destructive title="Leave without creating"
          onCloseAutoFocus={(e) => { e.preventDefault(); guard.restoreFocus(); }}
          description="This feed isn't created yet: nothing is saved." impact={["What you entered is discarded."]} actionLabel="Leave page" onConfirm={async () => { kept.forget(); guard.leave(); }} />
      )}
    </div>
  );
}

/** The query cards in the review: one card's query as it was; several, each one's name, the codes it reads and its query. */
function ReviewCards({ cards }: { cards: readonly CardDraft[] }) {
  if (cards.length === 1) return <pre className="scroll-quiet max-h-40 overflow-auto font-mono text-caption whitespace-pre-wrap">{cards[0]!.query.trim()}</pre>;
  return (
    <ol className="grid gap-3">
      {cards.map((c, i) => (
        <li key={c.id} className="grid gap-1">
          <span className="text-body-sm font-medium text-fg">{cardLabel(c, i)}</span>
          <CodesLine query={c.query} label={cardLabel(c, i)} />
          <pre className="scroll-quiet max-h-24 overflow-auto font-mono text-caption whitespace-pre-wrap">{c.query.trim()}</pre>
        </li>
      ))}
    </ol>
  );
}

/** Settings rarely changed, closed, with what they are now beside the title; opened when one holds an error (as a source's). */
// open only ever turns on from an error: fixing it doesn't snap it shut under the user's focus
export function Advanced({ summary, open, onToggle, children }: { summary: string; open: boolean; onToggle: (open: boolean) => void; children: ReactNode }) {
  return (
    <details className="group border-t border-line pt-6" open={open} onToggle={(e) => onToggle(e.currentTarget.open)}>
      <summary className="flex min-h-8 cursor-pointer list-none flex-wrap items-center gap-x-2 rounded-sm text-body text-fg outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="inline-block transition-transform duration-(--dur-fast) group-open:rotate-90">›</span>
        <span className="font-medium">Advanced</span>
        <span className="text-caption text-fg-3">{summary}</span>
      </summary>
      <div className="grid gap-4 pt-4">{children}</div>
    </details>
  );
}
