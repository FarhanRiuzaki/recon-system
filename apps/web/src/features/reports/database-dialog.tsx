"use client";

// Add or edit a report database (DEC-072 stage 4): a PostgreSQL or SQL Server database the space's report designs
// look values up in, read with checked SELECTs only. Test connection tries what is typed (SELECT 1). The password is
// typed once, stored encrypted and never shown; a change keeps it while the server, database and user stay the same.
import { useState } from "react";
import type { ReportDatabaseDto } from "@starterkit/shared/contracts/reports";
import type { ConnectionTestDto } from "@starterkit/shared/contracts/sources";
import { LOOKUP_ENGINES, type LookupEngine } from "@starterkit/shared/lookups";
import { REPORT_NAME_MAX } from "@starterkit/shared/reports";
import { BlockedButton, ErrorSummary, Field, Notice, SwitchRow } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { PasswordInput } from "@starterkit/ui/ui/password-input";
import { Select } from "@starterkit/ui/ui/select";
import { toast } from "@starterkit/ui/ui/toast";
import { errorText } from "@/lib/client/api";
import { databaseBody, type DatabaseDraft, databaseDraftOf, databaseProblems, databaseTestBody, DB_ENGINE_LABEL, passwordKept, withEngine } from "./database-model";
import { useDatabaseActions } from "./use-reports";

const LABELS = { name: "Name", host: "Server", port: "Port", database: "Database", user: "User", password: "Password", connectTimeoutSeconds: "Connect timeout" };

export function DatabaseDialog({ spaceId, saved, onClose }: { spaceId: string; saved: ReportDatabaseDto | null; onClose: (made?: ReportDatabaseDto) => void }) {
  const act = useDatabaseActions(spaceId);
  const [d, setD] = useState<DatabaseDraft>(() => databaseDraftOf(saved));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<{ key: string; result: ConnectionTestDto } | null>(null);
  const stored = passwordKept(d, saved);
  const problems = databaseProblems(d, { stored });
  const shown = tried ? problems : {};
  const testBlocked = Object.values(databaseProblems(d, { stored, test: true }))[0] ?? null;
  const key = JSON.stringify(databaseTestBody(d, undefined));
  const tested = test?.key === key ? test.result : null;
  const set = (patch: Partial<DatabaseDraft>) => setD((x) => ({ ...x, ...patch }));
  const runTest = async () => {
    setBusy("test"); setError(null);
    try { setTest({ key, result: await act.test(databaseTestBody(d, stored ? saved?.id : undefined)) }); } catch (e) { setError(errorText(e)); }
    setBusy(null);
  };
  const save = async () => {
    if (busy) return;
    setTried(true);
    if (Object.keys(problems).length) return;
    setBusy("save"); setError(null);
    try {
      const out = saved ? await act.update(saved.id, databaseBody(d)) : await act.add(databaseBody(d));
      toast(saved ? `Saved “${out.name}”.` : `Added “${out.name}”.`);
      onClose(out);
    } catch (e) { setError(errorText(e)); setBusy(null); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-160">
        <form onSubmit={(e) => { e.preventDefault(); void save(); }} noValidate>
          <DialogHeader>
            <DialogTitle>{saved ? "Edit database" : "Add database"}</DialogTitle>
            <DialogDescription>A database this space&apos;s report designs look values up in. Only SELECT is ever sent to it; use a read-only user. Its password is stored encrypted and never shown again.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <fieldset disabled={!!busy} className="grid min-w-0 gap-4">
              {tried && Object.keys(shown).length > 0 && <ErrorSummary errors={shown} idPrefix="rd" labels={LABELS} />}
              <Field id="rd-name" label="Name" required error={shown.name} note="What a designer picks it by, such as DWH or Core banking.">
                <Input id="rd-name" value={d.name} maxLength={REPORT_NAME_MAX} autoComplete="off" onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_7rem]">
                <Field id="rd-engine" label="Engine" required>
                  <Select id="rd-engine" value={d.engine} onChange={(e) => setD(withEngine(d, e.target.value as LookupEngine))}>
                    {LOOKUP_ENGINES.map((x) => <option key={x} value={x}>{DB_ENGINE_LABEL[x]}</option>)}
                  </Select>
                </Field>
                <Field id="rd-host" label="Server" required error={shown.host}>
                  <Input id="rd-host" value={d.host} maxLength={255} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" onChange={(e) => set({ host: e.target.value })} />
                </Field>
                <Field id="rd-port" label="Port" required error={shown.port}>
                  <Input id="rd-port" value={d.port} inputMode="numeric" maxLength={5} autoComplete="off" className="font-mono" onChange={(e) => set({ port: e.target.value })} />
                </Field>
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <Field id="rd-database" label="Database" required error={shown.database}>
                  <Input id="rd-database" value={d.database} maxLength={128} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" onChange={(e) => set({ database: e.target.value })} />
                </Field>
                <Field id="rd-user" label="User" required error={shown.user} note="A user that may only read.">
                  <Input id="rd-user" value={d.user} maxLength={128} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" onChange={(e) => set({ user: e.target.value })} />
                </Field>
              </div>
              <Field id="rd-password" label="Password" required={!stored} error={shown.password} note={stored ? "Stored. Enter a new value to replace it." : saved ? "Type it again: the saved one goes only to the server, database and user it was saved for." : undefined}>
                <PasswordInput id="rd-password" value={d.password} maxLength={1024} autoComplete="off" onChange={(e) => set({ password: e.target.value })} />
              </Field>
              <SwitchRow label="Encrypt the connection (TLS)" description="Off only for a server that doesn't offer it: the password and the data then cross the network in the clear." checked={d.tls} onChange={(tls) => set({ tls })} />
              <Field id="rd-connectTimeoutSeconds" label="Connect timeout (seconds)" error={shown.connectTimeoutSeconds}>
                <Input id="rd-connectTimeoutSeconds" value={d.connectTimeoutSeconds} inputMode="numeric" maxLength={2} autoComplete="off" className="md:w-28" onChange={(e) => set({ connectTimeoutSeconds: e.target.value })} />
              </Field>
              <div className="grid gap-3">
                <div>
                  <BlockedButton type="button" variant="secondary" reason={testBlocked} disabled={!!busy} aria-busy={busy === "test" || undefined} onClick={() => void runTest()}>
                    {busy === "test" && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Test connection
                  </BlockedButton>
                </div>
                <div role="status" className="grid gap-3 empty:hidden">
                  {tested && <Notice tone={tested.ok ? "info" : "warn"}>{tested.message}{tested.code ? ` (${tested.code})` : ""}</Notice>}
                </div>
              </div>
              {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
            </fieldset>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onClose()} disabled={!!busy}>Cancel</Button>
            <Button type="submit" disabled={!!busy} aria-busy={busy === "save" || undefined}>{busy === "save" && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{saved ? "Save database" : "Add database"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
