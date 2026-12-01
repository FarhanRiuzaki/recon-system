"use client";

// A file feed's own server (spec 2026-12-01 §4, owner 1 Dec: one connection per feed), one implementation for the New
// feed wizard and the feed's Connection tab: the fields (FTP or SFTP, a password or an SFTP private key, explicit TLS for
// FTP, said plainly when it is off), Test connection (the folder of the feed's location on a date, its matching files
// first) and, for SFTP, the server's host key: shown on the test and confirmed by the user, who pins it with the save;
// a key that changed is refused by every run until a new one is confirmed.
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { BlockedButton, Checkbox, ErrorSummary, Field, FormFooter, FormSection, Notice, Panel, RequiredNote, Segmented, Switch } from "@starterkit/ui/ds";
import { formatDateTime, formatNumber } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { PasswordInput } from "@starterkit/ui/ui/password-input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@starterkit/ui/ui/table";
import { Textarea } from "@starterkit/ui/ui/textarea";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportFileConnectionDto, ImportFileLocation, ImportFileTestDto } from "@starterkit/shared/contracts/imports";
import { FILE_ENGINE_LABEL, type FileEngine } from "@starterkit/shared/import-files";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { feedUrl, misDate } from "./feed-api";
import {
  connectionBody, type ConnectionDraft, connectionDraftOf, connectionDirty, type ConnectionErrors, connectionProblems, typedConnection, withEngine,
} from "./file-model";
import type { FileFeed } from "./import-model";
import { useFeedConnection } from "./file-connection-query";
import { LeaveGuard } from "./leave-guard";
import { IMPORTS_KEY } from "./use-imports";

const ENGINES = [{ value: "sftp", label: "SFTP" }, { value: "ftp", label: "FTP" }] as const;
const AUTHS = [{ value: "password", label: "Password" }, { value: "key", label: "Private key" }] as const;
export const CONNECTION_LABELS: Record<keyof ConnectionErrors, string> = {
  host: "Server", port: "Port", user: "User", password: "Password", privateKey: "Private key", timeout: "Connect timeout", hostKey: "Host key",
};

/** The server's fields. `stored`: a secret of this sign-in is saved, so its field may stay empty (it is kept). */
export function ServerFields({ d, onChange, errors, stored, idPrefix }: { d: ConnectionDraft; onChange: (d: ConnectionDraft) => void; errors: ConnectionErrors; stored: boolean; idPrefix: string }) {
  const id = (k: string) => `${idPrefix}-${k}`;
  const keep = stored ? "Leave it empty to keep the saved one." : undefined;
  return (
    <div className="grid gap-4">
      <Segmented label="Server kind" value={d.engine} options={ENGINES} onChange={(e) => onChange(withEngine(d, e as FileEngine))} />
      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_8rem]">
        <Field id={id("host")} label="Server" required error={errors.host} note="Its name or address, such as sftp.biller.co.id.">
          <Input id={id("host")} value={d.host} onChange={(e) => onChange({ ...d, host: e.target.value })} autoComplete="off" spellCheck={false} autoCapitalize="none" />
        </Field>
        <Field id={id("port")} label="Port" required error={errors.port}>
          <Input id={id("port")} value={d.port} inputMode="numeric" onChange={(e) => onChange({ ...d, port: e.target.value })} autoComplete="off" />
        </Field>
      </div>
      <Field id={id("user")} label="User" required error={errors.user}>
        <Input id={id("user")} value={d.user} onChange={(e) => onChange({ ...d, user: e.target.value })} autoComplete="off" spellCheck={false} autoCapitalize="none" className="md:w-72" />
      </Field>
      {d.engine === "sftp" && <Segmented label="Sign in with" value={d.auth} options={AUTHS} onChange={(a) => onChange({ ...d, auth: a as ConnectionDraft["auth"] })} />}
      {d.auth === "password" || d.engine === "ftp" ? (
        <Field id={id("password")} label="Password" required={!stored} error={errors.password} note={keep ?? "Stored encrypted; never shown again."}>
          <PasswordInput id={id("password")} value={d.password} onChange={(e) => onChange({ ...d, password: e.target.value })} autoComplete="off" className="md:w-72" />
        </Field>
      ) : (
        <>
          <Field id={id("key")} label="Private key" required={!stored} error={errors.privateKey} note={keep ?? "The whole key, from its BEGIN line to its END line. Stored encrypted; never shown again."}>
            <Textarea id={id("key")} value={d.privateKey} rows={5} onChange={(e) => onChange({ ...d, privateKey: e.target.value })} spellCheck={false} autoComplete="off" className="font-mono text-caption" />
          </Field>
          <Field id={id("passphrase")} label="Key passphrase" optional note="Only when the key has one.">
            <PasswordInput id={id("passphrase")} value={d.passphrase} onChange={(e) => onChange({ ...d, passphrase: e.target.value })} autoComplete="off" className="md:w-72" />
          </Field>
        </>
      )}
      {d.engine === "ftp" && (
        <div className="grid gap-2">
          <span className="inline-flex items-center gap-2">
            <Switch id={id("tls")} checked={d.tls} onChange={(e) => onChange({ ...d, tls: e.target.checked })} aria-label="Explicit TLS (FTPS)" />
            <label htmlFor={id("tls")} className="text-body text-fg">Explicit TLS (FTPS)</label>
          </span>
          {!d.tls && <Notice tone="warn">Plain FTP sends the password unencrypted. Turn on explicit TLS when the server offers it.</Notice>}
        </div>
      )}
      <Field id={id("timeout")} label="Connect timeout" required error={errors.timeout} note="Seconds to wait for the server to answer.">
        <Input id={id("timeout")} value={d.timeout} inputMode="numeric" onChange={(e) => onChange({ ...d, timeout: e.target.value })} autoComplete="off" className="md:w-28" />
      </Field>
    </div>
  );
}

/**
 * Test connection: connects as typed (a secret left empty = the feed's saved one) and lists the folder of `location` on
 * a MIS date, its matching files first. An SFTP server's host key is shown; one not confirmed yet is confirmed here (a
 * tick), one that differs from the confirmed key is said loudly and can be confirmed again only on purpose.
 */
export function ServerTest({ d, onChange, feedId, location, idPrefix, canTest = true }: {
  d: ConnectionDraft; onChange?: (d: ConnectionDraft) => void; feedId?: string; location?: Pick<ImportFileLocation, "path" | "offsetDays"> | null; idPrefix: string; canTest?: boolean;
}) {
  const [date, setDate] = useState(misDate());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [r, setR] = useState<ImportFileTestDto | null>(null);
  const problems = connectionProblems(d, { stored: !!feedId, test: true });
  const blocked = !canTest ? "Save the feed's server first." : Object.values(problems)[0] ?? null;

  async function test() {
    setBusy(true);
    setError(null);
    try {
      const body = JSON.stringify({ connection: typedConnection(d), ...(location ? { location, date } : {}) });
      setR(await api<ImportFileTestDto>(feedId ? feedUrl(feedId, "connection/test") : "/api/imports/file-connections/test", { method: "POST", body }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const shownKey = r?.hostKey ?? null;
  const confirmed = !!shownKey && d.hostKey === shownKey;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-end gap-3">
        {location && <Field id={`${idPrefix}-test-date`} label="MIS date"><Input id={`${idPrefix}-test-date`} type="date" value={date} onChange={(e) => setDate(e.target.value)} className="md:w-44" /></Field>}
        <BlockedButton type="button" variant="secondary" reason={blocked} disabled={busy} aria-busy={busy || undefined} onClick={() => void test()}>
          {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Test connection
        </BlockedButton>
      </div>
      {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
      <div role="status" className="grid gap-3 empty:hidden">
        {r && <Notice tone={r.ok ? "info" : "warn"}>{r.message}{r.code ? ` (${r.code})` : ""}</Notice>}
        {shownKey && d.engine === "sftp" && (
          <div className="grid gap-2 rounded-md border border-line p-3">
            <p className="text-body-sm text-fg-2">
              {r?.hostKeyChanged ? "The server now shows another host key:" : "The server's host key:"} <span className="font-mono text-mono break-all text-fg">{shownKey}</span>
            </p>
            {onChange && (
              <Checkbox checked={confirmed} onToggle={() => onChange({ ...d, hostKey: confirmed ? null : shownKey })}
                label={r?.hostKeyChanged ? "The key was replaced on purpose: trust the new key" : "I checked this key with the server's administrator: trust it"} />
            )}
            {onChange && confirmed && <p className="text-caption text-fg-3">The key is pinned when you save the server.</p>}
          </div>
        )}
      </div>
      {r?.ok && r.folder !== null && (
        <div className="grid gap-2">
          <p className="text-body-sm text-fg-2">
            {r.path ? <>On {date}: <span className="font-mono text-mono text-fg">{r.path}</span>. </> : null}
            {r.files.filter((f) => f.matches).length === 1 ? "One file matches." : r.pattern ? `${r.files.filter((f) => f.matches).length} files match.` : null}
            {" "}{formatNumber(r.files.length)}{r.truncated ? "+" : ""} {r.files.length === 1 ? "file" : "files"} in {r.folder}.
          </p>
          {r.files.length > 0 && (
            <div className="scroll-quiet max-h-72 overflow-auto rounded-md border border-line">
              <Table aria-label={`Files in ${r.folder}`}>
                <TableHeader><TableRow><TableHead>File</TableHead><TableHead className="text-right">Size</TableHead><TableHead>Changed</TableHead>{r.pattern && <TableHead>Matches</TableHead>}</TableRow></TableHeader>
                <TableBody>
                  {r.files.map((f) => (
                    <TableRow key={f.name}>
                      <TableCell className="font-mono text-body-sm">{f.name}</TableCell>
                      <TableCell className="text-right tabular">{formatNumber(f.size)}</TableCell>
                      <TableCell>{f.modifiedAt ? formatDateTime(Date.parse(f.modifiedAt)) : "–"}</TableCell>
                      {r.pattern && <TableCell>{f.matches ? <span className="font-medium text-fg">Yes</span> : <span className="text-fg-3">No</span>}</TableCell>}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The feed page's Connection tab: the saved server read back (import.view) or edited, tested and saved (import.manage). */
export function FileConnectionTab({ feed }: { feed: FileFeed }) {
  const q = useFeedConnection(feed.id);
  if (q.isPending) return <Panel title="Server"><div className="h-64" /></Panel>;
  if (q.error) return <Panel title="Server"><Notice tone="warn">Couldn&apos;t load the server: {errorText(q.error)}</Notice></Panel>;
  return <ConnectionForm key={q.data?.updatedAt ?? "new"} feed={feed} saved={q.data ?? null} />;
}

function ConnectionForm({ feed, saved }: { feed: FileFeed; saved: ImportFileConnectionDto | null }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const manage = can("import.manage");
  const [d, setD] = useState<ConnectionDraft>(() => connectionDraftOf(saved));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stored = !!saved && saved.auth === d.auth && (saved.engine === "sftp" || d.engine === "ftp");
  const problems = connectionProblems(d, { stored });
  const shown = tried ? problems : {};
  const dirty = connectionDirty(d, saved);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || !dirty) return;
    setTried(true);
    if (Object.keys(problems).length) return;
    setBusy(true);
    setError(null);
    try {
      await api(feedUrl(feed.id, "connection"), { method: "PUT", body: JSON.stringify(connectionBody(d)) });
      toast(`Saved the server of ${feed.name}.`);
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  }

  if (!manage) {
    return (
      <Panel title="Server" description="Where the feed's file is read from. Its password or key is never shown.">
        {saved ? (
          <dl className="grid gap-2 text-body-sm md:grid-cols-[10rem_1fr]">
            <dt className="text-fg-3">Server</dt><dd>{FILE_ENGINE_LABEL[saved.engine]} <span className="font-mono">{saved.host}:{saved.port}</span>{saved.engine === "ftp" ? (saved.tls ? ", explicit TLS" : ", plain FTP") : ""}</dd>
            <dt className="text-fg-3">User</dt><dd className="font-mono">{saved.user}</dd>
            <dt className="text-fg-3">Sign-in</dt><dd>{saved.auth === "key" ? "Private key" : "Password"}</dd>
            {saved.hostKey && <><dt className="text-fg-3">Host key</dt><dd className="font-mono break-all">{saved.hostKey}</dd></>}
          </dl>
        ) : <p className="text-body-sm text-fg-3">No server saved yet. Someone who manages imports sets it.</p>}
      </Panel>
    );
  }
  return (
    <form noValidate onSubmit={(e) => void save(e)} aria-label="Server" className="grid gap-section">
      <Panel bodyClassName="md:p-6">
        {tried && Object.keys(shown).length > 0 && <div className="mb-6"><ErrorSummary errors={shown} idPrefix="fc" labels={CONNECTION_LABELS} /></div>}
        <RequiredNote className="mb-6" />
        <fieldset disabled={busy} className="contents">
          <FormSection title="Server" description="This feed's own FTP or SFTP server: one connection per feed. Its password or key is stored encrypted and never shown again.">
            <ServerFields d={d} onChange={setD} errors={shown} stored={stored} idPrefix="fc" />
          </FormSection>
          <FormSection title="Test" description="Connects as typed and lists the folder of the feed's location on a MIS date.">
            <div id="fc-hostKey" tabIndex={-1} className="grid gap-2 outline-none">
              <ServerTest d={d} onChange={setD} feedId={feed.id} location={feed.spec.location ?? null} idPrefix="fc" />
              {shown.hostKey && <p className="text-body-sm text-down-ink">{shown.hostKey}</p>}
            </div>
          </FormSection>
        </fieldset>
      </Panel>
      {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
      <FormFooter sticky={false}
        primary={<BlockedButton type="submit" reason={dirty ? null : "Nothing changed yet."} disabled={busy} aria-busy={busy || undefined}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save server</BlockedButton>}
        cancel={dirty ? <Button type="button" variant="ghost" disabled={busy} onClick={() => { setD(connectionDraftOf(saved)); setTried(false); setError(null); }}>Discard changes</Button> : undefined} />
      <LeaveGuard dirty={dirty && !busy} what="the server" />
    </form>
  );
}
