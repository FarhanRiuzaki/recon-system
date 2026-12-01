"use client";

// Where a file feed's file is and how it is read (spec 2026-12-01 §5, §7), one implementation for the New feed wizard and
// the feed's File tab: the location (a path with date tokens, the file's date offset, the readiness wait, with what a
// MIS date resolves to), and Read the file: a date's file read as a sample from the server, how the Sources file reader
// proposes to read it (the shared FileRead: delimited or fixed width in stage 1) and the columns' names the mapping reads.
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { BlockedButton, ErrorSummary, Field, FormFooter, FormSection, InputAffix, Notice, Panel, RequiredNote } from "@starterkit/ui/ds";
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
import { feedUrl, misDate } from "./feed-api";
import { connectionDraftOf, columnsFromDetect, fileSpecWith, type LocationDraft, type LocationErrors, locationDraftOf, locationExample, locationOf, locationProblems, lookAt, READ_DEFAULT, type ReadErrors, readProblems } from "./file-model";
import { ServerTest } from "./file-connection";
import { useFeedConnection } from "./file-connection-query";
import { FilePreview } from "./file-preview";
import type { FileFeed } from "./import-model";
import { LeaveGuard } from "./leave-guard";
import { IMPORTS_KEY } from "./use-imports";

export const LOCATION_LABELS: Record<keyof LocationErrors, string> = { path: "Path", offset: "File date", ready: "Ready after" };
export const READ_LABELS: Record<keyof ReadErrors, string> = { format: "How the file is read", columns: "Columns" };

/** The location's fields and what yesterday's MIS date resolves to. */
export function LocationFields({ d, onChange, errors, idPrefix }: { d: LocationDraft; onChange: (d: LocationDraft) => void; errors: LocationErrors; idPrefix: string }) {
  const id = (k: string) => `${idPrefix}-${k}`;
  const example = locationExample(d, misDate());
  return (
    <div className="grid gap-4">
      <Field id={id("path")} label="Path" required error={errors.path}
        note="The folder and the file's name, with the date in tokens: {yyyyMMdd}, {ddMMyyyy}, {ddMMyy}, {yyMMdd}, {yyyy-MM-dd}. A * in the name stands for an unknown part, such as a sequence number.">
        <Input id={id("path")} value={d.path} placeholder="/{yyyyMMdd}/MEGA_KAI_{yyyyMMdd}.txt" onChange={(e) => onChange({ ...d, path: e.target.value })} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" />
      </Field>
      {example && <p className="-mt-2 text-caption text-fg-2">For example, <span className="font-mono">{example}</span></p>}
      <div className="grid gap-4 md:grid-cols-2">
        <Field id={id("offset")} label="File date" required error={errors.offset} note="Days after the MIS date the file is named for: 0 when the file of D carries D, 1 when it carries D + 1.">
          <InputAffix id={id("offset")} value={d.offset} inputMode="numeric" suffix="days" onChange={(e) => onChange({ ...d, offset: e.target.value })} className="md:w-36" />
        </Field>
        <Field id={id("ready")} label="Ready after" required error={errors.ready} note="A file is read once its size held this long, so a file still being uploaded is never read half. 0: read at once.">
          <InputAffix id={id("ready")} value={d.ready} inputMode="numeric" suffix="seconds" onChange={(e) => onChange({ ...d, ready: e.target.value })} className="md:w-36" />
        </Field>
      </div>
    </div>
  );
}

/**
 * Read the file: a MIS date's file read as a sample (from the saved feed's server, or a new feed's as typed), what the
 * file reader proposes and the columns' names, which the user may change. `onRead` gets the reading to keep.
 */
export function ReadTheFile({ read, onRead, location, feedId, connection, idPrefix, errors = {}, canChange = true }: {
  read: ImportFileRead | null; onRead: (r: ImportFileRead) => void; location: Pick<ImportFileLocation, "path" | "offsetDays"> | null;
  feedId?: string; connection?: ImportFileConnectionTyped | null; idPrefix: string; errors?: ReadErrors; canChange?: boolean;
}) {
  const [date, setDate] = useState(misDate());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<ImportFileDetectDto | null>(null);
  const blocked = !location ? "Set where the file is first." : !feedId && !connection ? "Set the server first." : null;

  async function detect() {
    if (!location) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<ImportFileDetectDto>(feedId ? feedUrl(feedId, "detect") : "/api/imports/file-detect", { method: "POST", body: JSON.stringify({ ...(connection ? { connection } : {}), location: lookAt(location), date }) });
      setFound(r);
      if (r.detect.supported && r.detect.format.kind !== "excel") onRead({ format: r.detect.format, columns: columnsFromDetect(r.detect.columns) });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const result: Detected | null = found?.detect ?? null;
  const format = read?.format ?? READ_DEFAULT.format;
  const actions = canChange ? (
    <div className="flex flex-wrap items-end gap-2">
      <Field id={`${idPrefix}-sample-date`} label="MIS date"><Input id={`${idPrefix}-sample-date`} type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-8 md:w-40" /></Field>
      <BlockedButton type="button" variant="secondary" size="sm" reason={blocked} disabled={busy} aria-busy={busy || undefined} onClick={() => void detect()}>
        {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Read a sample
      </BlockedButton>
    </div>
  ) : undefined;
  return (
    <div className="grid gap-4">
      <FileRead title="Read the file" result={result} busy={busy} error={error} format={format} canChange={canChange} kinds={["delimited", "fixed_width"]} actions={actions}
        onChange={(f) => { if (f.kind !== "excel") onRead({ format: f, columns: read?.columns ?? [] }); }} />
      {found && <p className="text-caption text-fg-3">Sample: <span className="font-mono">{found.file.path}</span>, {found.file.size.toLocaleString("en-US")} bytes.</p>}
      {errors.format && <p className="text-body-sm text-down-ink">{errors.format}</p>}
      <div id={`${idPrefix}-columns`} tabIndex={-1} className="grid gap-2 outline-none">
        <h3 className="text-label text-fg">Columns <span className="font-normal text-fg-3 tabular">{read?.columns.length ?? 0}</span></h3>
        <p className="text-caption text-fg-3">The names a mapping reads, in the file&apos;s order: <span className="font-mono">row.col_01</span>, or <span className="font-mono">row[&quot;Ref ID&quot;]</span> for a name with spaces. With a header row, they are its names.</p>
        {errors.columns && <p className="text-body-sm text-down-ink">{errors.columns}</p>}
        {read && read.columns.length > 0 && (
          <ol className="grid gap-2 md:grid-cols-3">
            {read.columns.map((c, i) => (
              <li key={i}>
                <Input aria-label={`Column ${i + 1} name`} value={c} readOnly={!canChange} onChange={(e) => onRead({ ...read, columns: read.columns.map((x, k) => (k === i ? e.target.value : x)) })}
                  autoComplete="off" spellCheck={false} className="font-mono" />
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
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
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locErrors = locationProblems(loc);
  const readErrors = readProblems(read);
  const problems = { ...locErrors, ...readErrors };
  const shown = tried ? problems : {};
  const location = Object.keys(locErrors).length ? null : locationOf(loc);
  const dirty = canonicalJson({ location: location ?? loc, read }) !== canonicalJson({ location: feed.spec.location ?? locationDraftOf(), read: feed.spec.read ?? null });
  const hasServer = !!conn.data;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || !dirty) return;
    setTried(true);
    if (Object.keys(problems).length) return;
    setBusy(true);
    setError(null);
    try {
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
            <FormSection title="Location" description="Where one MIS date's file is on the feed's server. One file per date: several matching files fail the date, naming them.">
              <LocationFields d={loc} onChange={setLoc} errors={shown} idPrefix="fs" />
              {!hasServer && !conn.isPending && <Notice>Save the feed&apos;s server on the Connection tab to list its files.</Notice>}
              {hasServer && location && <ServerTest d={connectionDraftOf(conn.data)} feedId={feed.id} location={location} idPrefix="fs" />}
            </FormSection>
          </fieldset>
        </Panel>
        <ReadTheFile read={read} onRead={setRead} location={location} feedId={hasServer ? feed.id : undefined} idPrefix="fs" errors={shown} canChange={manage} />
        {manage && <>
          {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
          <FormFooter sticky={false}
            primary={<BlockedButton type="submit" reason={dirty ? null : "Nothing changed yet."} disabled={busy} aria-busy={busy || undefined}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save location and reading</BlockedButton>}
            cancel={dirty ? <Button type="button" variant="ghost" disabled={busy} onClick={() => { setLoc(locationDraftOf(feed.spec.location)); setRead(feed.spec.read ?? null); setTried(false); }}>Discard changes</Button> : undefined} />
        </>}
      </form>
      <Panel title="Rows of a date" description="A MIS date's file read as a run reads it, with the saved location and reading. Nothing is written.">
        <FilePreview id="fs-preview" feedId={feed.id}
          blocked={!feed.spec.location || !feed.spec.read ? "Save where the file is and how it is read first." : dirty ? "Save your changes first: this reads with the saved settings." : !hasServer ? "Save the feed's server first." : null} />
      </Panel>
      <LeaveGuard dirty={manage && dirty && !busy} what="the location and reading" />
    </div>
  );
}
