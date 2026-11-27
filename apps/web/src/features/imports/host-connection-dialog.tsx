"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { activeElement, BlockedButton, ErrorSummary, Field, focusBack, NumberInput, RequiredNote, Switch, useForm } from "@starterkit/ui/ds";
import { rules, type Rule, type Schema } from "@starterkit/ui/lib/validate";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { CheckIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { PasswordInput } from "@starterkit/ui/ui/password-input";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportConnectionBody, ImportConnectionDto, ImportConnectionTestDto } from "@starterkit/shared/contracts/imports";
import { isLocalHost } from "@starterkit/shared/sources";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { api, errorText } from "@/lib/client/api";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { hostConnection } from "@/lib/shared/queries-imports";

export type HostValues = {
  host: string; port: number | ""; database: string; user: string; password: string; tls: boolean;
  connectTimeoutSeconds: number | ""; statementTimeoutSeconds: number | "";
};

/** The form's values for a stored connection, or a new one's: SQL Server's port, TLS on, the API's default timeouts. */
export const hostValuesOf = (c: ImportConnectionDto | null): HostValues => ({
  host: c?.host ?? "", port: c?.port ?? 1433, database: c?.database ?? "", user: c?.user ?? "", password: "", tls: c?.tls ?? true,
  connectTimeoutSeconds: c?.connectTimeoutSeconds ?? 30, statementTimeoutSeconds: c?.statementTimeoutSeconds ?? 300,
});

const whole = (min: number, max: number, message: string): Rule => (v) => (v === "" || v == null ? message : Number.isInteger(v) && Number(v) >= min && Number(v) <= max ? null : message);

/** The checks the API's contract makes, as messages; a stored connection keeps its password when none is typed. */
export function hostSchema(stored: boolean): Schema<HostValues> {
  return {
    host: [rules.required("Enter the host."), rules.maxLength(255)],
    port: [whole(1, 65535, "Enter a port from 1 to 65535.")],
    database: [rules.required("Enter the database."), rules.maxLength(128)],
    user: [rules.required("Enter the username."), rules.maxLength(128)],
    password: stored ? [rules.maxLength(512)] : [rules.required("Enter the password."), rules.maxLength(512)],
    connectTimeoutSeconds: [whole(1, 120, "Enter 1 to 120 seconds.")],
    statementTimeoutSeconds: [whole(1, 3600, "Enter 1 to 3600 seconds.")],
  };
}
const LABELS = { host: "Host", port: "Port", database: "Database", user: "Username", password: "Password", connectTimeoutSeconds: "Connect timeout", statementTimeoutSeconds: "Statement timeout" };
const FIELDS = Object.keys(LABELS) as (keyof typeof LABELS)[];
const STORED = "Stored. Enter a new value to replace it.";

/** The PUT and test body: what is typed, the password only when one is typed (left out, the stored one is used). */
export const hostBody = (v: HostValues): ImportConnectionBody => ({
  engine: "mssql", host: v.host.trim(), port: Number(v.port), database: v.database.trim(), user: v.user.trim(), tls: v.tls,
  connectTimeoutSeconds: Number(v.connectTimeoutSeconds), statementTimeoutSeconds: Number(v.statementTimeoutSeconds), ...(v.password ? { password: v.password } : {}),
});

/**
 * The one DWH connection every host feed reads through (spec §4.1), for `import.manage`. The password is required the
 * first time and kept when left empty later; it is never shown. Test tries what is typed (the stored password when none
 * is typed); its answer shows while the values are the ones tested. TLS starts on (off only for a local host until set)
 * and turning it off for another host asks first, as a source's connection does. Closing returns focus to the opener.
 */
export function HostConnectionDialog({ connection, onClose }: { connection: ImportConnectionDto | null; onClose: () => void }) {
  const qc = useQueryClient();
  const stored = !!connection;
  const schema = useMemo(() => hostSchema(stored), [stored]);
  const f = useForm<HostValues>({ initial: hostValuesOf(connection), schema, idPrefix: "hc" });
  const v = f.values;
  const [opener] = useState(activeElement);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<{ key: string; result: ImportConnectionTestDto } | null>(null);
  const [offFor, setOffFor] = useState<string | null>(null);
  // TLS follows the host (off only for this machine) until the user sets it; a stored connection's TLS is the user's
  const tlsChosen = useRef(stored);
  const key = JSON.stringify(hostBody(v));
  const tested = test?.key === key ? test.result : null;
  const unchanged = stored && !v.password && JSON.stringify(hostBody(hostValuesOf(connection))) === key;

  const setHost = (host: string) => {
    f.set("host", host);
    if (!tlsChosen.current) f.set("tls", !isLocalHost(host));
  };

  const save = f.submit(async (values) => {
    if (unchanged) return;
    setBusy("save");
    setError(null);
    try {
      await api<ImportConnectionDto>(hostConnection.url, { method: "PUT", body: JSON.stringify(hostBody(values)) });
      toast("Saved the host connection.");
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(null);
    }
  });

  async function runTest() {
    if (!f.check(FIELDS)) return;
    const k = key;
    setBusy("test");
    setError(null);
    setTest(null);
    try {
      setTest({ key: k, result: await api<ImportConnectionTestDto>("/api/imports/connections/test", { method: "POST", body: JSON.stringify(hostBody(v)) }) });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent phone="top" onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(opener); }}>
        <form noValidate onSubmit={save} aria-label="Host connection">
          <DialogHeader>
            <DialogTitle>{stored ? "Edit host connection" : "Set host connection"}</DialogTitle>
            <DialogDescription>
              The DWH every host feed reads{connection ? `: ${connection.usedBy} host ${connection.usedBy === 1 ? "feed uses" : "feeds use"} it` : ""}. Only plain SELECT statements are ever sent through it.
            </DialogDescription>
          </DialogHeader>
          {/* no gap of its own: the answers under the fields take room only when there is one */}
          <DialogBody className="gap-0">
            <fieldset disabled={!!busy} className="grid min-w-0 gap-4">
              {f.submitted && <ErrorSummary errors={f.shown} idPrefix="hc" labels={LABELS} />}
              <RequiredNote />
              <div className="grid grid-cols-[minmax(0,1fr)_9rem] gap-4 md:grid-cols-[minmax(0,1fr)_10rem]">
                <Field id={f.id("host")} label="Host" required error={f.error("host")}>
                  <Input {...f.text("host")} onChange={(e) => setHost(e.target.value)} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" />
                </Field>
                <Field id={f.id("port")} label="Port" required error={f.error("port")}>
                  <NumberInput id={f.id("port")} label="Port" value={v.port} min={1} max={65535} onValueChange={(x) => f.set("port", x)} onBlur={() => f.blur("port")} />
                </Field>
              </div>
              <Field id={f.id("database")} label="Database" required error={f.error("database")}>
                <Input {...f.text("database")} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" />
              </Field>
              <div className="grid gap-4 md:grid-cols-2">
                <Field id={f.id("user")} label="Username" required note="Use a read-only account." error={f.error("user")}>
                  <Input {...f.text("user")} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" />
                </Field>
                <Field id={f.id("password")} label="Password" required={!stored} note={stored ? STORED : undefined} error={f.error("password")}>
                  <PasswordInput {...f.text("password")} autoComplete="off" />
                </Field>
              </div>
              <span className="inline-flex items-center gap-2">
                <Switch id="hc-tls" checked={v.tls} aria-label="Encrypt the connection (TLS)" onChange={(e) => {
                  if (!e.target.checked && !isLocalHost(v.host)) { setOffFor(v.host.trim() || "this host"); return; }
                  tlsChosen.current = true;
                  f.set("tls", e.target.checked);
                }} />
                <label htmlFor="hc-tls" className="text-body text-fg">Encrypt the connection (TLS)</label>
              </span>
              <div className="grid gap-4 md:grid-cols-2">
                <Field id={f.id("connectTimeoutSeconds")} label="Connect timeout" note="In seconds, 1 to 120. A test here waits 8 s at most." error={f.error("connectTimeoutSeconds")}>
                  <NumberInput id={f.id("connectTimeoutSeconds")} label="Connect timeout" value={v.connectTimeoutSeconds} min={1} max={120}
                    onValueChange={(x) => f.set("connectTimeoutSeconds", x)} onBlur={() => f.blur("connectTimeoutSeconds")} />
                </Field>
                <Field id={f.id("statementTimeoutSeconds")} label="Statement timeout" note="In seconds, 1 to 3600: how long one query may run." error={f.error("statementTimeoutSeconds")}>
                  <NumberInput id={f.id("statementTimeoutSeconds")} label="Statement timeout" value={v.statementTimeoutSeconds} min={1} max={3600} step={60}
                    onValueChange={(x) => f.set("statementTimeoutSeconds", x)} onBlur={() => f.blur("statementTimeoutSeconds")} />
                </Field>
              </div>
            </fieldset>
            {/* always in the DOM, so a test's answer is announced; empty, it takes no room */}
            <div role="status" className="[&:not(:empty)]:mt-4">
              {tested?.ok && (
                <p className="flex items-start gap-1.5 text-body-sm text-healthy-ink">
                  <Icon icon={CheckIcon} className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 break-words">{tested.message}{tested.version ? ` SQL Server ${tested.version}.` : ""}</span>
                </p>
              )}
            </div>
            {tested && !tested.ok && (
              <p role="alert" className="mt-4 text-body-sm text-down-ink">{tested.message}{tested.code && <> <span className="font-mono">({tested.code})</span></>}</p>
            )}
            {error && <p role="alert" className="mt-4 text-body-sm text-down-ink">{error}</p>}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={!!busy} onClick={onClose}>Cancel</Button>
            <Button type="button" variant="secondary" disabled={!!busy} aria-busy={busy === "test" || undefined} onClick={() => void runTest()}>
              {busy === "test" && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Test connection
            </Button>
            <BlockedButton type="submit" reason={unchanged ? "Change a field to save." : null} disabled={!!busy} aria-busy={busy === "save" || undefined}>
              {busy === "save" && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save connection
            </BlockedButton>
          </DialogFooter>
        </form>
        {offFor && (
          <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setOffFor(null); }} auditFields={false} reasons={[]} impact={[]} destructive
            title={`Turn off TLS for ${offFor}?`} description="The password and the data travel unencrypted. This is recorded in the activity log."
            actionLabel="Turn off TLS" cancelLabel="Keep TLS" alert onCloseAutoFocus={(e) => { e.preventDefault(); document.getElementById("hc-tls")?.focus(); }}
            onConfirm={async () => { tlsChosen.current = true; f.set("tls", false); setOffFor(null); }} />
        )}
      </DialogContent>
    </Dialog>
  );
}
