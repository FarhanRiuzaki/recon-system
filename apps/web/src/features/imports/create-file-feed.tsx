"use client";

// /imports/feeds/new?kind=file (spec 2026-12-01 §11, stage 1): a file feed's wizard, as a host feed's: Server (its own
// FTP or SFTP server, tested, an SFTP host key confirmed), Location (where a File date's file is, its files listed for a
// date; the dates and the history source), Read the file (a date's file read as a sample, the reader's proposal, the
// columns), Table and mapping (from the file's columns or a biller's layout), Schedule, Review and create. Nothing is
// saved before Create feed: then the feed, its server, and its table (created or adopted); the scheduler stays off.
// A biller import-biller loads today starts from its parts (history source, path, reading, table, schedule) in one go.
import { useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Activity, type ChangeEvent, type FormEvent, useRef, useState } from "react";
import { BlockedButton, ErrorSummary, Field, FormFooter, FormSection, Panel, RadioGroup, RequiredNote, useForm, Wizard, WizardReview } from "@starterkit/ui/ds";
import { APP_TIME_ZONE_LABEL } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { EditIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Select } from "@starterkit/ui/ui/select";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportAdoptDto, ImportFeedDto, ImportFileFeedSpec, ImportFileRead } from "@starterkit/shared/contracts/imports";
import { describeCrons } from "@starterkit/shared/cron";
import { BILLER_FILE_PRESETS, type BillerKey, billerFileParts, defaultFileHistorySource, FILE_ENGINE_LABEL } from "@starterkit/shared/import-files";
import { HISTORY_SOURCE, RUN_TIME } from "@starterkit/shared/imports";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { PageHeader } from "@/components/shell/page-header";
import { api, errorText } from "@/lib/client/api";
import { useLeaveGuard } from "@/lib/client/use-leave-guard";
import { Advanced } from "./create-feed";
import { feedUrl } from "./feed-api";
import { FeedKindPick } from "./feed-kind";
import { DateFields, HistoryFields, NameField, SETTINGS_SCHEMA, settingsLabels, type SettingsValues, settingsOf, withSettings } from "./feed-settings";
import { CONNECTION_LABELS, ServerFields, ServerTest } from "./file-connection";
import {
  connectionBody, type ConnectionDraft, connectionDraftOf, dueDayText, connectionProblems, type LocationDraft, LOCATION_DEFAULT, locationOf, locationProblems, readProblems, readSummary, typedConnection,
  zipPasswordProblem,
} from "./file-model";
import { FilePreview } from "./file-preview";
import { LOCATION_LABELS, LocationFields, ReadTheFile } from "./file-source";
import { feedHref } from "./import-model";
import { RestoredNotice } from "./restored-notice";
import { ScheduleFields, scheduleProblem } from "./schedule-tab";
import { billerLayout, EMPTY_DRAFT, errorLabels, FILE_CARD, fileSpecWithDraft, readTypes, type TableDraft, validateDraft, withRenamedSource } from "./table-model";
import { IMPORTS_KEY } from "./use-imports";
import { useWizardDraft } from "./wizard-draft";

const TableMappingEditor = dynamic(() => import("./table-columns-editor").then((m) => m.TableMappingEditor), { ssr: false, loading: () => <div className="h-64" /> });

const STEPS = ["Server", "Location", "Read the file", "Table and mapping", "Schedule", "Review and create"] as const;
const NEXT = ["Next: location", "Next: read the file", "Next: table and mapping", "Next: schedule", "Next: review", "Create feed"] as const;
const DESCRIPTION = [
  "The feed's own FTP or SFTP server, where its file arrives. Test it: an SFTP server's host key is confirmed here.",
  "Where one File date's file is on the server, and which dates the feed keeps complete.",
  "A date's file read as a sample: check how it is read and name its columns. They are what the table is mapped from.",
  "Name the staging table, give it its columns and say which column of the file, or which expression, fills each.",
  "When the feed runs once its scheduler is on. It stays off until you turn it on, so nothing loads on its own yet.",
  "Check the feed, then create it. Its table is created in the staging database, or the existing one is used.",
] as const;
type TableChoice = "create" | "adopt";
const STEP1: readonly (keyof SettingsValues & string)[] = ["startDate", "dueDays", "dueTime", "graceMinutes", "historySource"];
const SETTINGS_LABELS = settingsLabels("file");
const STEP1_LABELS = { ...SETTINGS_LABELS, ...LOCATION_LABELS };

/** What the file wizard keeps in the tab (wizard-draft.ts): everything typed and the step, never the password, key or zip password. */
type FileKept = {
  step: number; values: SettingsValues; sourceEdited: boolean; conn: ConnectionDraft; loc: LocationDraft; read: ImportFileRead | null; draft: TableDraft;
  crons: string[]; max: string; choice: TableChoice; advancedOpen: boolean; biller: BillerKey | "";
};
const NO_SECRET = { password: "", privateKey: "", passphrase: "", zipPassword: "" } as const;

export function CreateFileFeed({ onStartOver }: { onStartOver: () => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState(0);
  // Read the file stays mounted (hidden) once opened, so Back finds its sample, columns and totals as they were left
  const [readOpened, setReadOpened] = useState(false);
  const f = useForm<SettingsValues>({ initial: { ...settingsOf(), dueTime: "15:00", graceMinutes: "60" }, schema: SETTINGS_SCHEMA, idPrefix: "nff" });
  const [sourceEdited, setSourceEdited] = useState(false);
  const [conn, setConn] = useState<ConnectionDraft>(() => connectionDraftOf());
  const [loc, setLoc] = useState<LocationDraft>(LOCATION_DEFAULT);
  const [read, setRead] = useState<ImportFileRead | null>(null);
  const [draft, setDraft] = useState<TableDraft>(EMPTY_DRAFT);
  const [crons, setCrons] = useState<string[]>(["0 11-15 * * *"]);
  const [max, setMax] = useState("30");
  const [choice, setChoice] = useState<TableChoice>("create");
  const [tried, setTried] = useState<boolean[]>([false, false, false, false]);
  const [reveal, setReveal] = useState(0);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [biller, setBiller] = useState<BillerKey | "">("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const creating = useRef(false);

  const values = f.values;
  const connErrors = tried[0] ? connectionProblems(conn, { stored: false }) : {};
  const zipWhy = zipPasswordProblem(loc, conn.zipPassword, false);
  const locAll = { ...locationProblems(loc), ...(zipWhy ? { zipPassword: zipWhy } : {}) };
  const locErrors = tried[1] ? locAll : {};
  const readErrors = tried[2] ? readProblems(read) : {};
  const tableErrors = tried[3] ? validateDraft(draft, [FILE_CARD], "file") : {};
  const location = Object.keys(locationProblems(loc)).length ? null : locationOf(loc);
  const typed = Object.keys(connectionProblems(conn, { stored: false, test: true })).length ? null : typedConnection(conn);
  const schedule = { crons: crons.map((c) => c.trim()), maxMinutes: Number(max) || 30 };
  const base = (v: SettingsValues): ImportFileFeedSpec => fileSpecWithDraft(withSettings<ImportFileFeedSpec>({
    kind: "file", historySource: "", startDate: "", due: { time: "", graceMinutes: 0, days: 1 }, ...(location ? { location } : {}), ...(read ? { read } : {}), schedule,
  }, v), draft);
  const spec = () => base(values);
  /** What a preview sends while settings aren't valid yet: stand-ins that change nothing the file read. */
  const previewSpec = () => base({
    ...values, historySource: HISTORY_SOURCE.test(values.historySource) ? values.historySource : "PREVIEW_FILE", startDate: values.startDate || "2000-01-01",
    dueTime: RUN_TIME.test(values.dueTime) ? values.dueTime : "15:00", graceMinutes: /^\d{1,3}$/.test(values.graceMinutes) ? values.graceMinutes : "60", dueDays: /^[0-7]$/.test(values.dueDays) ? values.dueDays : "1",
  });
  const dirty = !done && !!(values.name || conn.host || loc.path || read || draft.rows.length);
  const guard = useLeaveGuard(dirty && !busy);
  // kept in the tab while it is filled, so Back pressed by mistake loses nothing (owner, 4 Dec); the secrets aren't
  // kept, so it comes back on Server, where they are typed again, every other step as it was left
  const [restored, setRestored] = useState(false);
  const kept = useWizardDraft<FileKept>("imports.new-feed.file", 1,
    dirty ? { step, values, sourceEdited, conn: { ...conn, ...NO_SECRET }, loc, read, draft, crons, max, choice, advancedOpen, biller } : null,
    (k) => {
      f.reset(k.values);
      setSourceEdited(k.sourceEdited); setConn({ ...connectionDraftOf(), ...k.conn, ...NO_SECRET }); setLoc(k.loc); setRead(k.read); setDraft(k.draft);
      setCrons(k.crons); setMax(k.max); setChoice(k.choice); setAdvancedOpen(k.advancedOpen); setBiller(k.biller);
      setStep(0);
      setRestored(true);
    });
  // the history source follows the name (its first word + _FILE) until it is typed in itself
  const settingsForm = { ...f, text: (k: keyof SettingsValues & string) => {
    const t = f.text(k);
    if (k === "name") return { ...t, onChange: (ev: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { t.onChange(ev); if (!sourceEdited) f.set("historySource", defaultFileHistorySource(ev.target.value)); } };
    if (k === "historySource") return { ...t, onChange: (ev: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setSourceEdited(true); t.onChange(ev); } };
    return t;
  } } as typeof f;

  /** A biller import-biller loads today: its history source, location under the folder typed, reading, dates, schedule and table. */
  function applyBiller(key: BillerKey) {
    const folder = loc.path.includes("/{") ? loc.path.slice(0, loc.path.indexOf("/{")) : "";
    const p = billerFileParts(key, folder);
    setBiller(key);
    setSourceEdited(true);
    f.set("historySource", p.historySource);
    f.set("startDate", p.startDate);
    f.set("dueTime", p.due.time);
    f.set("graceMinutes", String(p.due.graceMinutes));
    f.set("dueDays", String(p.due.days));
    if (!values.name.trim()) f.set("name", `${BILLER_FILE_PRESETS[key].label} biller`);
    setLoc({ ...LOCATION_DEFAULT, path: p.location.path, ready: String(p.location.readySeconds) });
    setRead(p.read);
    setCrons([...p.schedule.crons]);
    setDraft((d) => billerLayout({ ...d, name: "" }, key));
    setChoice("adopt");
  }

  /** A new reading; a column renamed in it takes the mapping's sources that read it along (the Table and mapping step). */
  const onRead = (r: ImportFileRead | null) => {
    setDraft((d) => withRenamedSource(d, read?.columns ?? [], r?.columns ?? []));
    setRead(r);
  };

  const go = (to: number) => {
    setStep(to);
    setRestored(false);
    if (to === 2) setReadOpened(true);
    setError(null);
    requestAnimationFrame(() => heading.current?.focus());
  };
  const tryStep = (i: number) => setTried((t) => t.map((x, k) => (k === i ? true : x)));
  const focusFirst = () => requestAnimationFrame(() => document.querySelector<HTMLElement>('form [aria-invalid="true"], form [data-invalid]')?.focus());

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
    // the feed exists from here on: a step that fails leaves it to its tab, which says why
    setDone(true);
    try {
      // the zip's password goes with the server only when the file is a password-protected zip
      await api(feedUrl(feed.id, "connection"), { method: "PUT", body: JSON.stringify(connectionBody(loc.zip && loc.encrypted ? conn : { ...conn, zipPassword: "" })) });
    } catch (e) {
      toast.error(`Created ${feed.name}, but its server isn't saved: ${errorText(e)}`);
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
      router.push(`${feedHref(feed.id)}?tab=connection`);
      return;
    }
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
    if (step === 0) {
      tryStep(0);
      const ok = f.check(["name"]);
      if (!ok) return;
      if (Object.keys(connectionProblems(conn, { stored: false })).length) { focusFirst(); return; }
      go(1);
      return;
    }
    if (step === 1) {
      tryStep(1);
      const ok = f.check([...STEP1]);
      if (f.errors.historySource) setAdvancedOpen(true);
      if (!ok) return;
      if (Object.keys(locAll).length) { focusFirst(); return; }
      go(2);
      return;
    }
    if (step === 2) {
      tryStep(2);
      if (Object.keys(readProblems(read)).length) { requestAnimationFrame(() => document.getElementById("nff-read-columns")?.focus()); return; }
      go(3);
      return;
    }
    if (step === 3) {
      tryStep(3);
      if (Object.keys(validateDraft(draft, [FILE_CARD], "file")).length) { setReveal((n) => n + 1); return; }
      go(4);
      return;
    }
    if (step === 4) { if (!scheduleProblem(crons, max)) go(5); return; }
    void create();
  }

  const blocked = step === 4 ? scheduleProblem(crons, max) : null;
  const steps = STEPS.map((l, i) => ({ id: l, label: l, status: (i === step ? "current" : i < step ? "done" : "todo") as "current" | "done" | "todo" }));
  const edit = (to: number, what: string) => <Button type="button" variant="edit" size="sm" disabled={busy} aria-label={`Edit ${what}`} onClick={() => go(to)}><Icon icon={EditIcon} />Edit</Button>;
  const step0Errors = tried[0] ? { ...(f.errors.name ? { name: f.errors.name } : {}), ...connErrors } : {};
  const step1Errors = tried[1] ? { ...Object.fromEntries(STEP1.flatMap((k) => (f.errors[k] ? [[k, f.errors[k]!]] : []))), ...locErrors } : {};

  return (
    <div className="grid gap-section">
      <PageHeader title="New feed" description={DESCRIPTION[step]} trail={[{ label: "Feeds", href: "/imports/feeds" }]} />
      {restored && kept.restoredAt !== null && <RestoredNotice at={kept.restoredAt} extra="Type the server's password or key again; Next takes you through the steps you filled." onStartOver={() => { kept.forget(); onStartOver(); }} />}
      <Wizard title="Setup progress" steps={steps}>
        <form noValidate aria-label="New feed" onSubmit={next} className="grid gap-section">
          <h2 ref={heading} tabIndex={-1} className="sr-only">Step {step + 1} of {STEPS.length} · {STEPS[step]}</h2>
          {step === 0 && (
            <Panel bodyClassName="md:p-6">
              {Object.keys(step0Errors).length > 0 && <div className="mb-6"><ErrorSummary errors={step0Errors} idPrefix="nff" labels={{ ...SETTINGS_LABELS, ...CONNECTION_LABELS }} /></div>}
              <RequiredNote className="mb-6" />
              <FeedKindPick kind="file" />
              <FormSection title="Feed" description="How the feed is named in Monitoring, the feed list and the activity log.">
                <NameField f={settingsForm} />
              </FormSection>
              <FormSection title="Server" description="This feed's own server: one connection per feed. Its password or key is stored encrypted and never shown again.">
                <ServerFields d={conn} onChange={setConn} errors={connErrors} stored={false} idPrefix="nff" />
              </FormSection>
              <FormSection title="Test" description="Connects as typed and lists the home folder. An SFTP server's host key is confirmed here before the feed is created.">
                <div id="nff-hostKey" tabIndex={-1} data-invalid={connErrors.hostKey ? true : undefined} className="grid gap-2 outline-none">
                  <ServerTest d={conn} onChange={setConn} idPrefix="nff" />
                  {connErrors.hostKey && <p className="text-body-sm text-down-ink">{connErrors.hostKey}</p>}
                </div>
              </FormSection>
            </Panel>
          )}
          {step === 1 && (
            <Panel bodyClassName="md:p-6">
              {Object.keys(step1Errors).length > 0 && <div className="mb-6"><ErrorSummary errors={step1Errors} idPrefix="nff" labels={STEP1_LABELS} /></div>}
              <RequiredNote className="mb-6" />
              <FormSection title="A biller of import-biller" description="KAI, INDOVISION and GARUDA are loaded by the earlier import job today. Starting from one fills its history source, path, reading, dates, schedule and table, so the dates it loaded count as loaded. Type the server's folder in the path first.">
                <Field id="nff-biller" label="Start from" optional>
                  <Select id="nff-biller" value={biller} onChange={(e) => { if (e.target.value) applyBiller(e.target.value as BillerKey); }} className="md:w-72">
                    <option value="">None: a file of its own</option>
                    {(Object.keys(BILLER_FILE_PRESETS) as BillerKey[]).map((k) => <option key={k} value={k}>{BILLER_FILE_PRESETS[k].label} ({BILLER_FILE_PRESETS[k].historySource})</option>)}
                  </Select>
                </Field>
              </FormSection>
              <FormSection title="Location" description="Where one File date's file is on the server. One file per date: several matching files fail the date, naming them.">
                <LocationFields d={loc} onChange={setLoc} errors={locErrors} idPrefix="nff"
                  zip={{ password: conn.zipPassword, onPassword: (p) => setConn((c) => ({ ...c, zipPassword: p })), stored: false, connection: typed }} />
                {location && <ServerTest d={conn} onChange={setConn} location={location} idPrefix="nff-loc" />}
              </FormSection>
              <FormSection title="Dates" description="Which File dates the feed keeps complete, and when a date counts as late or missing.">
                <DateFields f={settingsForm} kind="file" />
              </FormSection>
              <Advanced summary={`History ${values.historySource || "not set"}`} open={advancedOpen} onToggle={setAdvancedOpen}>
                <HistoryFields f={settingsForm} kind="file" />
              </Advanced>
            </Panel>
          )}
          {(step === 2 || readOpened) && (
            <Activity mode={step === 2 ? "visible" : "hidden"}>
              <ReadTheFile read={read} onRead={onRead} location={location} connection={typed} idPrefix="nff-read" errors={readErrors} />
            </Activity>
          )}
          {step === 3 && (
            <>
              <Panel title="Table and mapping" description="The table in the staging database: one line per column, and which column of the file, or which expression, fills it.">
                <div className="grid gap-4">
                  {tried[3] && Object.keys(tableErrors).length > 0 && <ErrorSummary errors={tableErrors} idPrefix="nff-tm" labels={errorLabels(draft)} />}
                  <TableMappingEditor value={draft} onChange={setDraft} queryColumns={{ [FILE_CARD.id]: read?.columns ?? [] }} columnTypes={readTypes(read)} cards={[FILE_CARD]} errors={tableErrors} reveal={reveal} idPrefix="nff-tm" kind="file" />
                </div>
              </Panel>
              <Panel title="Preview a date" description="A File date's file read and mapped as a run would: each row's problems, the report's checks. Nothing is written.">
                <FilePreview id="nff-mapped" spec={previewSpec()} connection={typed ?? undefined} mapped blocked={Object.keys(validateDraft(draft, [FILE_CARD], "file")).length ? "Finish the table and mapping first." : null} />
              </Panel>
            </>
          )}
          {step === 4 && (
            <Panel bodyClassName="md:p-6">
              <ScheduleFields crons={crons} onCrons={setCrons} max={max} onMax={setMax} schedulerOn={false} kind="file" sameDay={values.dueDays.trim() === "0"} />
            </Panel>
          )}
          {step === 5 && (
            <>
              <WizardReview title="New feed" rows={[
                { id: "name", label: "Name", value: values.name.trim(), action: edit(0, "the name") },
                { id: "server", label: "Server", value: <>{FILE_ENGINE_LABEL[conn.engine]} <span className="font-mono">{conn.user.trim()}@{conn.host.trim()}:{conn.port}</span>{conn.engine === "sftp" ? `, signs in with ${conn.auth === "key" ? "a private key" : "a password"}` : conn.tls ? ", explicit TLS" : ", plain FTP"}</>, action: edit(0, "the server") },
                { id: "location", label: "Location", value: <><span className="font-mono">{loc.path.trim()}</span>{loc.zip && <>, a zip: {loc.take === "one" ? "its member" : "every member matching"} <span className="font-mono">{loc.member.trim()}</span>{loc.encrypted ? ", with a password" : ""}</>}</>, action: edit(1, "the location") },
                { id: "dates", label: "Dates", value: `File dates from ${values.startDate}; due ${dueDayText(Number(values.dueDays))} at ${values.dueTime} (${APP_TIME_ZONE_LABEL}), plus ${values.graceMinutes} minutes`, action: edit(1, "the dates") },
                { id: "history", label: "History", value: <span className="font-mono">{values.historySource}</span>, action: edit(1, "the history source") },
                { id: "read", label: "Reading", value: readSummary(read), action: edit(2, "how the file is read") },
                { id: "table", label: "Table", value: <><span className="font-mono">{draft.name.trim()}</span>, {draft.rows.length} column{draft.rows.length === 1 ? "" : "s"}{draft.dedupe.length ? `, ${draft.dedupe.length} in the dedupe key` : ""}</>, action: edit(3, "the table") },
                { id: "schedule", label: "Schedule", value: `${describeCrons(crons).text} (${APP_TIME_ZONE_LABEL}); stuck after ${max} minutes. The scheduler stays off until you turn it on.`, action: edit(4, "the schedule") },
              ]} />
              <Panel title="Its table" description="Where the feed loads its rows in the staging database.">
                <RadioGroup legend={`Table ${draft.name.trim()}`} name="nff-table" variant="cards" value={choice} onChange={(v) => setChoice(v as TableChoice)} options={[
                  { value: "create", label: "Create a new table", description: "Made empty with the columns above." },
                  { value: "adopt", label: "Use the existing table", description: "For a table the earlier import job already loads, such as stg_kai_biller. It is compared with the columns above; if they differ, nothing changes and the feed opens on Table and mapping to fix them." },
                ]} />
              </Panel>
            </>
          )}
          {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
          <FormFooter
            primary={<BlockedButton type="submit" variant={step === 5 ? "create-solid" : "default"} reason={blocked} disabled={busy} aria-busy={busy || undefined}>
              {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{NEXT[step]}
            </BlockedButton>}
            back={step > 0 && <Button type="button" variant="secondary" disabled={busy} onClick={() => go(step - 1)}>Back</Button>}
            close={busy ? <Button type="button" variant="ghost" disabled>Cancel</Button> : <Button asChild variant="ghost"><Link href="/imports/feeds">Cancel</Link></Button>} />
        </form>
      </Wizard>
      {guard.leaving && (
        <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) guard.stay(); }} auditFields={false} reasons={[]} destructive title="Leave without creating"
          onCloseAutoFocus={(e) => { e.preventDefault(); guard.restoreFocus(); }}
          description="This feed isn't created yet: nothing is saved." impact={["What you entered is discarded."]} actionLabel="Leave page" onConfirm={async () => { kept.forget(); guard.leave(); }} />
      )}
    </div>
  );
}

