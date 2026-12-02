"use client";

// Where a file feed's file is and how it is read (spec 2026-12-01 §5, §7), one implementation for the New feed wizard and
// the feed's File tab: the location (a path whose date tokens are the File date, the readiness wait, with what a
// File date resolves to), and Read the file: a date's file read as a sample (the server's, or the kept copy), how the
// Sources file reader proposes to read a table (the shared FileRead: delimited or fixed width) or the report editor a print
// report (report-read.tsx, stage 2), and the columns' names the mapping reads.
import { useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { BlockedButton, ErrorSummary, Field, FormFooter, FormSection, InputAffix, Notice, Panel, RequiredNote, Segmented } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportFileConnectionTyped, ImportFileDetectDto, ImportFileLocation, ImportFileRead } from "@starterkit/shared/contracts/imports";
import { canonicalJson } from "@starterkit/shared/imports";
import { type Detected, FileRead } from "@/components/file-read/file-read";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { APP_TIME_ZONE_LABEL } from "@starterkit/ui/lib/format";
import { feedUrl, misDate } from "./feed-api";
import {
  connectionBody, connectionDraftOf, columnsFromDetect, fileSpecWith, keepsReading, type LocationDraft, type LocationErrors, locationDraftOf, locationExample, locationOf, locationProblems, dueDayText,
  invalidNames, lookAt, namesAfter, READ_DEFAULT, type ReadErrors, readProblems, totalsState, zipPasswordProblem,
} from "./file-model";
import { ServerTest } from "./file-connection";
import { useFeedConnection } from "./file-connection-query";
import type { FileFeed } from "./import-model";
import { LeaveGuard } from "./leave-guard";
import { IMPORTS_KEY } from "./use-imports";

// the report editor carries the report engine: loaded when a print report is read, outside the wizard's first load
const ReportRead = dynamic(() => import("./report-read").then((m) => m.ReportRead), { ssr: false, loading: () => <div className="h-64" /> });
// a zip package's settings and members (stage 3): loaded once a location is shown
const PackageFields = dynamic(() => import("./package-fields").then((m) => m.PackageFields), { ssr: false, loading: () => <div className="h-8" /> });
const SampleMember = dynamic(() => import("./package-fields").then((m) => m.SampleMember), { ssr: false });

export const LOCATION_LABELS: Record<keyof LocationErrors, string> = { path: "Path", ready: "Ready after", member: "Members to read", zipPassword: "Zip password" };

/** A zip package's password field and where its members are listed from (LocationFields' `zip`). */
export type ZipProps = { password: string; onPassword: (p: string) => void; stored: boolean; feedId?: string; connection?: ImportFileConnectionTyped | null };
export const READ_LABELS: Record<keyof ReadErrors, string> = { format: "How the file is read", columns: "Column names" };

/** The location's fields and the path yesterday's File date resolves to. */
export function LocationFields({ d, onChange, errors, idPrefix, zip }: { d: LocationDraft; onChange: (d: LocationDraft) => void; errors: LocationErrors; idPrefix: string; zip: ZipProps }) {
  const id = (k: string) => `${idPrefix}-${k}`;
  const example = locationExample(d, misDate());
  return (
    <div className="grid gap-4">
      <Field id={id("path")} label="Path" required error={errors.path}
        note="The folder and the file's name, with its File date in tokens: {yyyyMMdd}, {ddMMyyyy}, {ddMMyy}, {yyMMdd}, {yyyy-MM-dd}. A * in the name stands for an unknown part, such as a sequence number.">
        <Input id={id("path")} value={d.path} placeholder="/{yyyyMMdd}/MEGA_KAI_{yyyyMMdd}.txt" onChange={(e) => onChange({ ...d, path: e.target.value })} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" />
      </Field>
      {example && <p className="-mt-2 text-caption text-fg-2">For example, <span className="font-mono">{example}</span></p>}
      <Field id={id("ready")} label="Ready after" required error={errors.ready} note="A file is read once its size held this long, so a file still being uploaded is never read half. 0: read at once.">
        <InputAffix id={id("ready")} value={d.ready} inputMode="numeric" suffix="seconds" onChange={(e) => onChange({ ...d, ready: e.target.value })} className="md:w-36" />
      </Field>
      <PackageFields d={d} onChange={onChange} errors={errors} idPrefix={idPrefix} {...zip} location={Object.keys(locationProblems(d)).length ? null : locationOf(d)} />
    </div>
  );
}

/** What a file is: a table (delimited or fixed width, the Sources file reader) or a print report (stage 2). */
type ReadMode = "table" | "report";
const READ_MODES = [{ value: "table", label: "Delimited or fixed width" }, { value: "report", label: "Print report" }] as const;

/**
 * Read the file: what the file is (a table or a print report); a File date's file read as a sample (from the saved feed's
 * server, or a new feed's as typed), what detect proposes and the columns' names, which the user may change. `onRead`
 * gets the reading to keep (null: none yet, after switching what the file is).
 */
export function ReadTheFile({ read, onRead, location, feedId, connection, idPrefix, errors = {}, canChange = true, zipPassword }: {
  read: ImportFileRead | null; onRead: (r: ImportFileRead | null) => void; location: Pick<ImportFileLocation, "path" | "package"> | null;
  feedId?: string; connection?: ImportFileConnectionTyped | null; idPrefix: string; errors?: ReadErrors; canChange?: boolean;
  /** A saved feed's zip password typed on the form and not saved yet: used for this read only. */
  zipPassword?: string;
}) {
  const [mode, setMode] = useState<ReadMode>(read?.format.kind === "report" ? "report" : "table");
  const [date, setDate] = useState(misDate());
  const pick = (m: ReadMode) => {
    setMode(m);
    if (read && (read.format.kind === "report") !== (m === "report")) onRead(null);
  };
  return (
    <div className="grid gap-4">
      {canChange && <Segmented label="What the file is" value={mode} onChange={pick} options={READ_MODES} />}
      {mode === "report"
        ? <ReportRead read={read} onRead={onRead} location={location} feedId={feedId} connection={connection} idPrefix={idPrefix} canChange={canChange} date={date} onDate={setDate} zipPassword={zipPassword} />
        : <TableRead read={read} onRead={onRead} location={location} feedId={feedId} connection={connection} idPrefix={idPrefix} canChange={canChange} date={date} onDate={setDate} zipPassword={zipPassword} />}
      {(errors.format || errors.columns) && <div id={`${idPrefix}-columns`} tabIndex={-1} className="grid gap-1 outline-none">
        {errors.format && <p className="text-body-sm text-down-ink">{errors.format}</p>}
        {errors.columns && <p className="text-body-sm text-down-ink">{errors.columns}</p>}
      </div>}
    </div>
  );
}

/** A delimited or fixed-width file: the Sources file reader's proposal for a sample, and its settings. */
function TableRead({ read, onRead, location, feedId, connection, idPrefix, canChange, date, onDate, zipPassword }: {
  read: ImportFileRead | null; onRead: (r: ImportFileRead | null) => void; location: Pick<ImportFileLocation, "path" | "package"> | null;
  feedId?: string; connection?: ImportFileConnectionTyped | null; idPrefix: string; canChange: boolean; date: string; onDate: (d: string) => void; zipPassword?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<ImportFileDetectDto | null>(null);
  // another sample read over a reading: kept (detection reads it alike) or replaced by the sample's proposal
  const [again, setAgain] = useState<"kept" | "replaced" | null>(null);
  // the reading as it stands when a read answers (it may have changed while the read was on its way)
  const latest = useRef(read);
  useEffect(() => { latest.current = read; });
  const blocked = !location ? "Set where the file is first." : !feedId && !connection ? "Set the server first." : null;

  async function detect(member?: string) {
    if (!location) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<ImportFileDetectDto>(feedId ? feedUrl(feedId, "detect") : "/api/imports/file-detect", {
        method: "POST", body: JSON.stringify({ ...(connection ? { connection } : {}), location: lookAt(location), date, ...(member ? { member } : {}), ...(zipPassword ? { zipPassword } : {}) }),
      });
      setFound(r);
      const was = latest.current && latest.current.format.kind !== "report" ? latest.current : null;
      if (r.detect.supported && r.detect.format.kind !== "excel") {
        // a reading already there (changed on this page, or the saved feed's) stays, names and all, when this sample reads alike
        const keep = keepsReading(was, r.detect.format, r.detect.columns.length);
        setAgain(was ? (keep ? "kept" : "replaced") : null);
        if (!keep) onRead({ format: r.detect.format, columns: columnsFromDetect(r.detect.columns) });
      } else setAgain(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const result: Detected | null = found?.detect ?? null;
  const format = read && read.format.kind !== "report" ? read.format : READ_DEFAULT.format;
  const actions = canChange ? (
    <div className="flex flex-wrap items-end gap-2">
      <Field id={`${idPrefix}-sample-date`} label="File date"><Input id={`${idPrefix}-sample-date`} type="date" value={date} onChange={(e) => onDate(e.target.value)} className="h-8 md:w-40" /></Field>
      <BlockedButton type="button" variant="secondary" size="sm" reason={blocked} disabled={busy} aria-busy={busy || undefined} onClick={() => void detect()}>
        {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Read a sample
      </BlockedButton>
    </div>
  ) : undefined;
  const columns = read && read.format.kind !== "report" ? read.columns : [];
  const names = {
    values: columns, idPrefix, invalid: invalidNames(columns), note: <>These names are what the mapping reads (<span className="font-mono">row.&lt;name&gt;</span>). Select a column&apos;s name in the table&apos;s header to rename it.</>,
    ...(canChange && read && read.format.kind !== "report" ? { onChange: (i: number, name: string) => onRead({ ...read, columns: columns.map((x, k) => (k === i ? name : x)) }) } : {}),
  };
  return (
    <>
      <FileRead title="Read the file" result={result} busy={busy} error={error} format={format} canChange={canChange} kinds={["delimited", "fixed_width"]} actions={actions} names={names}
        onChange={(f) => { if (f.kind !== "excel") onRead({ format: f, columns: namesAfter(format, columns, f) }); }} />
      {again === "kept" && <Notice live>This sample reads like the reading above, so its column names are kept.</Notice>}
      {again === "replaced" && <Notice live>This sample doesn&apos;t read like the reading before, so its own proposal replaces it. Check the columns and their names above.</Notice>}
      {found && <p className="text-caption text-fg-3">Sample: <span className="font-mono">{found.file.path}</span>, {found.file.size.toLocaleString("en-US")} bytes{found.zip ? ` once uncompressed` : ""}.</p>}
      {found?.zip && <SampleMember key={found.zip.member} zip={found.zip} busy={busy} onPick={(m) => void detect(m)} idPrefix={idPrefix} />}
    </>
  );
}

/** The feed page's File tab: the location and the reading, saved together; the saved feed's date read as a run would. */
export function FileSourceTab({ feed }: { feed: FileFeed }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const manage = can("import.manage");
  const conn = useFeedConnection(feed.id);
  const [loc, setLoc] = useState<LocationDraft>(() => locationDraftOf(feed.spec.location));
  const [read, setRead] = useState<ImportFileRead | null>(feed.spec.read ?? null);
  const [zipPassword, setZipPassword] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const storedZip = !!conn.data?.zipPassword;
  const zipWhy = zipPasswordProblem(loc, zipPassword, storedZip);
  const locErrors = { ...locationProblems(loc), ...(zipWhy ? { zipPassword: zipWhy } : {}) };
  const readErrors = readProblems(read);
  const problems = { ...locErrors, ...readErrors };
  const shown = tried ? problems : {};
  const location = Object.keys(locationProblems(loc)).length ? null : locationOf(loc);
  // a stored zip password goes when the file is no longer a password-protected zip
  const dropZip = storedZip && !(loc.zip && loc.encrypted);
  const dirty = canonicalJson({ location: location ?? loc, read }) !== canonicalJson({ location: feed.spec.location ?? locationDraftOf(), read: feed.spec.read ?? null }) || !!zipPassword || dropZip;
  // the zip's password is kept with the server's secret: without a saved server there is nowhere to keep it
  const zipBlocked = !!zipPassword && !conn.data ? "Save the feed's server on the Connection tab first: the zip's password is kept with it." : null;
  const hasServer = !!conn.data;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || !dirty || zipBlocked) return;
    setTried(true);
    if (Object.keys(problems).length) return;
    setBusy(true);
    setError(null);
    try {
      // the zip's password first (kept with the server's secret: the saved server sent back unchanged, with it), so a
      // spec saved as password-protected never runs without the password it was saved with
      if (conn.data && (zipPassword || dropZip)) {
        await api(feedUrl(feed.id, "connection"), { method: "PUT", body: JSON.stringify({ ...connectionBody(connectionDraftOf(conn.data)), zipPassword: zipPassword && !dropZip ? zipPassword : null }) });
        setZipPassword("");
      }
      await api(feedUrl(feed.id), { method: "PATCH", body: JSON.stringify({ spec: fileSpecWith(feed.spec, { location, read }) }) });
      toast(`Saved where ${feed.name}'s file is and how it is read.`);
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-section">
      <form noValidate onSubmit={(e) => void save(e)} aria-label="File" className="grid gap-section">
        <Panel bodyClassName="md:p-6">
          {tried && Object.keys(shown).length > 0 && <div className="mb-6"><ErrorSummary errors={shown} idPrefix="fs" labels={{ ...LOCATION_LABELS, ...READ_LABELS }} /></div>}
          {manage && <RequiredNote className="mb-6" />}
          <fieldset disabled={busy || !manage} className="contents">
            <FormSection title="Location" description="Where one File date's file is on the feed's server. One file per date: several matching files fail the date, naming them.">
              <LocationFields d={loc} onChange={setLoc} errors={shown} idPrefix="fs" zip={{ password: zipPassword, onPassword: setZipPassword, stored: storedZip, feedId: hasServer ? feed.id : undefined }} />
              <p className="text-body-sm text-fg-2">Due {dueDayText(feed.spec.due.days)} at {feed.spec.due.time} ({APP_TIME_ZONE_LABEL}), plus {feed.spec.due.graceMinutes} minutes. Change it under Settings.</p>
              {!hasServer && !conn.isPending && <Notice>Save the feed&apos;s server on the Connection tab to list its files.</Notice>}
              {hasServer && location && <ServerTest d={connectionDraftOf(conn.data)} feedId={feed.id} location={location} idPrefix="fs" />}
            </FormSection>
          </fieldset>
        </Panel>
        <ReadTheFile read={read} onRead={setRead} location={location} feedId={hasServer ? feed.id : undefined} idPrefix="fs" errors={shown} canChange={manage} zipPassword={zipPassword || undefined} />
        {manage && <>
          {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
          <FormFooter sticky={false}
            primary={<BlockedButton type="submit" reason={!dirty ? "Nothing changed yet." : zipBlocked} disabled={busy} aria-busy={busy || undefined}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save location and reading</BlockedButton>}
            cancel={dirty ? <Button type="button" variant="ghost" disabled={busy} onClick={() => { setLoc(locationDraftOf(feed.spec.location)); setRead(feed.spec.read ?? null); setZipPassword(""); setTried(false); }}>Discard changes</Button> : undefined} />
        </>}
      </form>
      <p className="text-body-sm text-fg-2"><span className="text-label text-fg">Totals check.</span> {totalsState(feed.spec.read)} Preview a date&apos;s rows under Table and mapping.</p>
      <LeaveGuard dirty={manage && dirty && !busy} what="the location and reading" />
    </div>
  );
}
