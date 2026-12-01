"use client";

// A file feed's zip package (spec 2026-12-01 §6, stage 3), one implementation for the New feed wizard and the feed's File
// tab: "The file is a zip", the members it reads (a name pattern whose date tokens are the File date, one member or every
// matching one), its password (stored encrypted with the server's secret, never shown again), and the zip's members of a
// File date listed with the ones the pattern picks; and, for Read the file, the member a sample was read from with a pick
// of another. Loaded with next/dynamic (ssr: false): it stays out of the wizard's first load.
import { useState } from "react";
import { BlockedButton, Field, Notice, Segmented, Switch } from "@starterkit/ui/ds";
import { APP_UTC_OFFSET_SEC, formatBytes, formatDateTime, formatNumber } from "@starterkit/ui/lib/format";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { PasswordInput } from "@starterkit/ui/ui/password-input";
import { Select } from "@starterkit/ui/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@starterkit/ui/ui/table";
import type { ImportZipDto, ImportZipMemberDto } from "@starterkit/shared/contracts/import-zip";
import type { ImportFileConnectionTyped, ImportFileLocation } from "@starterkit/shared/contracts/imports";
import type { ZipTake } from "@starterkit/shared/import-files";
import { api, errorText } from "@/lib/client/api";
import { feedUrl, misDate } from "./feed-api";
import { type LocationDraft, type LocationErrors, lookAt, memberExample } from "./file-model";

const TAKE_OPTIONS = [{ value: "one", label: "One member" }, { value: "all", label: "Every matching member" }] as const;
const ENCRYPTION_LABEL: Record<ImportZipMemberDto["encryption"], string> = { none: "None", zipcrypto: "ZipCrypto", aes: "AES" };

/** A zip member's time as the zip stores it (the sender's clock, no time zone), read as the app's wall clock and said through format.ts. */
const memberTime = (t: string | null) => (t ? formatDateTime(Date.parse(`${t}Z`) - APP_UTC_OFFSET_SEC * 1000) : "–");

type Props = {
  d: LocationDraft; onChange: (d: LocationDraft) => void; errors: LocationErrors; idPrefix: string;
  /** The zip's password as typed, and whether the feed's server has one stored (empty keeps it). */
  password: string; onPassword: (p: string) => void; stored: boolean;
  /** Where the members are listed from: a saved feed (its server or kept copy), or a new feed's server as typed; null location = not valid yet. */
  feedId?: string; connection?: ImportFileConnectionTyped | null; location: ImportFileLocation | null;
};

/** The zip's settings under the location, and its members listed for a File date. */
export function PackageFields({ d, onChange, errors, idPrefix, password, onPassword, stored, feedId, connection, location }: Props) {
  const id = (k: string) => `${idPrefix}-${k}`;
  const example = d.zip ? memberExample(d, misDate()) : null;
  return (
    <div className="grid gap-4">
      <div className="flex items-center gap-2">
        <Switch id={id("zip")} checked={d.zip} onChange={(e) => onChange({ ...d, zip: e.target.checked })} aria-describedby={id("zip-note")} />
        <label htmlFor={id("zip")} className="text-body-sm text-fg">The file is a zip</label>
      </div>
      <p id={id("zip-note")} className="-mt-3 text-caption text-fg-3">The path then names the zip. It is downloaded once a date and shared with the other feeds that read the same zip from the same server and user.</p>
      {d.zip && (
        <div className="grid gap-4 border-l-2 border-line pl-4">
          <Field id={id("member")} label="Members to read" required error={errors.member}
            note="The name of the file inside the zip, with its File date in tokens as in the path. A * stands for an unknown part.">
            <Input id={id("member")} value={d.member} placeholder="BPJS_{ddMMyyyy}.RTG" onChange={(e) => onChange({ ...d, member: e.target.value })} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" />
          </Field>
          {example && <p className="-mt-2 text-caption text-fg-2">For example, <span className="font-mono">{example}</span></p>}
          <div className="grid gap-1">
            <Segmented label="How many members" value={d.take} onChange={(v: ZipTake) => onChange({ ...d, take: v })} options={TAKE_OPTIONS} />
            <p className="text-caption text-fg-3">{d.take === "one"
              ? "Exactly one member matches. Several matching members fail the date, naming them."
              : "Each matching member is read on its own and checked against its own totals; its rows say which member they came from (source_member). One that doesn't read fails the whole date."}</p>
          </div>
          <div className="flex items-center gap-2">
            <Switch id={id("encrypted")} checked={d.encrypted} onChange={(e) => onChange({ ...d, encrypted: e.target.checked })} />
            <label htmlFor={id("encrypted")} className="text-body-sm text-fg">The zip has a password</label>
          </div>
          {d.encrypted && (
            <Field id={id("zipPassword")} label="Zip password" required={!stored} optional={stored} error={errors.zipPassword}
              note={stored ? "A password is saved. Leave this empty to keep it; type one to replace it. It is never shown again." : "Stored encrypted with the server's password, never shown again, and used only for this feed's files from its own server."}>
              <PasswordInput id={id("zipPassword")} value={password} onChange={(e) => onPassword(e.target.value)} autoComplete="off" className="md:w-72" />
            </Field>
          )}
          <ZipMembers feedId={feedId} connection={connection} location={location} idPrefix={idPrefix} />
        </div>
      )}
    </div>
  );
}

/** The zip of a File date and its members: which the pattern picks, sizes, times, passwords; why the feed couldn't read it as set. */
function ZipMembers({ feedId, connection, location, idPrefix }: { feedId?: string; connection?: ImportFileConnectionTyped | null; location: ImportFileLocation | null; idPrefix: string }) {
  const [date, setDate] = useState(misDate());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zip, setZip] = useState<ImportZipDto | null>(null);
  const blocked = !location?.package ? "Set the path and the members to read first." : !feedId && !connection ? "Set the server first." : null;

  async function list() {
    if (!location) return;
    setBusy(true);
    setError(null);
    try {
      setZip(await api<ImportZipDto>(feedId && !connection ? feedUrl(feedId, "members") : "/api/imports/file-members", {
        method: "POST", body: JSON.stringify({ ...(connection ? { connection } : {}), location: lookAt(location), date }),
      }));
    } catch (e) {
      setZip(null);
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field id={`${idPrefix}-zip-date`} label="File date"><Input id={`${idPrefix}-zip-date`} type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-8 md:w-40" /></Field>
        <BlockedButton type="button" variant="secondary" size="sm" reason={blocked} disabled={busy} aria-busy={busy || undefined} onClick={() => void list()}>
          {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}List the zip&apos;s members
        </BlockedButton>
      </div>
      <div role="status" className="grid gap-2 empty:hidden">
        {error && <Notice tone="warn">{error}</Notice>}
        {zip && (
          <p className="text-caption text-fg-3">
            <span className="font-mono">{zip.file.path ?? zip.file.name}</span>, {formatBytes(zip.file.size)}{zip.file.from === "kept" ? ", the copy kept from its run" : ""}: {formatNumber(zip.total)} {zip.total === 1 ? "member" : "members"}
            {zip.pattern ? <>, those matching <span className="font-mono">{zip.pattern}</span> first</> : null}{zip.truncated ? ` (the first ${formatNumber(zip.members.length)} shown)` : ""}.
          </p>
        )}
        {zip?.problem && <Notice tone="warn">{zip.problem}</Notice>}
      </div>
      {zip && zip.members.length > 0 && (
        <div className="scroll-quiet max-h-80 overflow-auto rounded-md border border-line">
          <Table aria-label={`Members of ${zip.file.name}`}>
            <TableHeader><TableRow><TableHead>Member</TableHead><TableHead className="text-right">Size</TableHead><TableHead>Time in the zip</TableHead><TableHead>Password</TableHead><TableHead>Matches</TableHead></TableRow></TableHeader>
            <TableBody>
              {zip.members.map((m) => (
                <TableRow key={m.name}>
                  <TableCell className="font-mono text-body-sm">{m.name}{m.problem && <span className="block font-sans text-caption text-down-ink">This member {m.problem}.</span>}</TableCell>
                  <TableCell className="text-right tabular">{formatBytes(m.size)}</TableCell>
                  <TableCell>{memberTime(m.modifiedAt)}</TableCell>
                  <TableCell>{ENCRYPTION_LABEL[m.encryption]}</TableCell>
                  <TableCell>{m.matches ? <span className="font-medium text-fg">Yes</span> : <span className="text-fg-3">No</span>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

/** The member a sample was read from, and a pick of another (Read the file on a zip). */
export function SampleMember({ zip, busy, onPick, idPrefix }: { zip: ImportZipDto; busy: boolean; onPick: (member: string) => void; idPrefix: string }) {
  const [next, setNext] = useState(zip.member ?? "");
  const readable = zip.members.filter((m) => !m.problem);
  return (
    <div className="grid gap-2">
      <p className="text-caption text-fg-3">
        Read from the member <span className="font-mono">{zip.member}</span> of <span className="font-mono">{zip.file.name}</span>{zip.total > 1 ? `, one of its ${formatNumber(zip.total)} members` : ""}.
      </p>
      {zip.problem && <Notice tone="warn">{zip.problem}</Notice>}
      {readable.length > 1 && (
        <div className="flex flex-wrap items-end gap-2">
          <Field id={`${idPrefix}-member-pick`} label="Read another member">
            <Select id={`${idPrefix}-member-pick`} value={next} onChange={(e) => setNext(e.target.value)} className="h-8 font-mono md:w-80">
              {readable.map((m) => <option key={m.name} value={m.name}>{m.name}{m.matches ? "" : " (doesn't match)"}</option>)}
            </Select>
          </Field>
          <BlockedButton type="button" variant="secondary" size="sm" reason={next === zip.member ? "This member is the one read: pick another." : null} disabled={busy} aria-busy={busy || undefined} onClick={() => onPick(next)}>
            {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Read this member
          </BlockedButton>
        </div>
      )}
    </div>
  );
}

/** A package's members a run or a preview read, in one list: name, rows, its own totals. */
export function MembersRead({ members }: { members: readonly { name: string; size: number; rows: number; totals: string | null }[] }) {
  return (
    <ul className="grid gap-1 text-caption text-fg-2" aria-label="Members read">
      {members.map((m) => (
        <li key={m.name}><span className="font-mono text-fg">{m.name}</span>, {formatBytes(m.size)}: {formatNumber(m.rows)} {m.rows === 1 ? "row" : "rows"}{m.totals ? `. ${m.totals}` : ""}</li>
      ))}
    </ul>
  );
}
