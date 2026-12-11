"use client";

// An FTP / SFTP server's fields (FTP or SFTP, a password or an SFTP private key, explicit TLS for FTP, said plainly
// when it is off) and the box that shows an SFTP server's host key for the user to confirm. One implementation for an
// Import file feed's server and a report's delivery connection.
import { Checkbox, Field, Notice, Segmented, Switch } from "@starterkit/ui/ds";
import { Input } from "@starterkit/ui/ui/input";
import { PasswordInput } from "@starterkit/ui/ui/password-input";
import { Textarea } from "@starterkit/ui/ui/textarea";
import type { FileEngine } from "@starterkit/shared/import-files";
import { type ConnectionDraft, type ConnectionErrors, withEngine } from "./server-model";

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
 * The host key a test showed: one not confirmed yet is confirmed here (a tick), one that differs from the confirmed
 * key is said loudly and can be confirmed again only on purpose. `what` = what the save pins it with ("the server").
 */
export function HostKeyBox({ d, onChange, shown, changed, what }: { d: ConnectionDraft; onChange?: (d: ConnectionDraft) => void; shown: string; changed: boolean; what: string }) {
  const confirmed = d.hostKey === shown;
  return (
    <div className="grid gap-2 rounded-md border border-line p-3">
      <p className="text-body-sm text-fg-2">
        {changed ? "The server now shows another host key:" : "The server's host key:"} <span className="font-mono text-mono break-all text-fg">{shown}</span>
      </p>
      {onChange && (
        <Checkbox checked={confirmed} onToggle={() => onChange({ ...d, hostKey: confirmed ? null : shown })}
          label={changed ? "The key was replaced on purpose: trust the new key" : "I checked this key with the server's administrator: trust it"} />
      )}
      {onChange && confirmed && <p className="text-caption text-fg-3">The key is pinned when you save {what}.</p>}
    </div>
  );
}
