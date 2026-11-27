"use client";

import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Checkbox, Field, Notice } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { PasswordInput } from "@starterkit/ui/ui/password-input";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportConnectionDto, ImportConnectionTestDto } from "@starterkit/shared/contracts/imports";
import { api, errorText } from "@/lib/client/api";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { hostConnection } from "@/lib/shared/queries-imports";

type Values = { host: string; port: string; database: string; user: string; password: string; tls: boolean; connectTimeoutSeconds: string; statementTimeoutSeconds: string };
const valuesOf = (c: ImportConnectionDto | null): Values => ({
  host: c?.host ?? "", port: String(c?.port ?? 1433), database: c?.database ?? "", user: c?.user ?? "", password: "", tls: c?.tls ?? false,
  connectTimeoutSeconds: String(c?.connectTimeoutSeconds ?? 30), statementTimeoutSeconds: String(c?.statementTimeoutSeconds ?? 300),
});

/**
 * The one DWH connection every host feed reads through (spec §4.1). The password is required the first time and kept
 * when left empty later; it is never shown. Test tries what is typed (with the stored password when none is typed).
 */
export function HostConnectionDialog({ connection, onClose }: { connection: ImportConnectionDto | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [v, setV] = useState<Values>(valuesOf(connection));
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<ImportConnectionTestDto | null>(null);
  const set = <K extends keyof Values>(k: K, x: Values[K]) => setV((p) => ({ ...p, [k]: x }));
  const body = () => JSON.stringify({
    engine: "mssql", host: v.host.trim(), port: Number(v.port), database: v.database.trim(), user: v.user.trim(), tls: v.tls,
    connectTimeoutSeconds: Number(v.connectTimeoutSeconds), statementTimeoutSeconds: Number(v.statementTimeoutSeconds), ...(v.password ? { password: v.password } : {}),
  });
  const missing = !v.host.trim() || !v.database.trim() || !v.user.trim() || !/^\d+$/.test(v.port) || (!connection && !v.password);

  async function run(kind: "save" | "test") {
    setBusy(kind);
    setError(null);
    if (kind === "test") setTest(null);
    try {
      if (kind === "test") setTest(await api<ImportConnectionTestDto>("/api/imports/connections/test", { method: "POST", body: body() }));
      else {
        await api<ImportConnectionDto>(hostConnection.url, { method: "PUT", body: body() });
        toast("Saved the host connection.");
        await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
        onClose();
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); if (!missing) void run("save"); };

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent>
        <form onSubmit={submit} aria-label="Host connection">
          <DialogHeader>
            <DialogTitle>Host connection</DialogTitle>
            <DialogDescription>
              The DWH every host feed reads{connection ? `: ${connection.usedBy} host ${connection.usedBy === 1 ? "feed uses" : "feeds use"} it` : ""}. Only plain SELECT statements are ever sent through it.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="grid gap-4">
            <div className="grid gap-4 md:grid-cols-[1fr_8rem]">
              <Field id="hc-host" label="Host" required><Input id="hc-host" value={v.host} onChange={(e) => set("host", e.target.value)} autoComplete="off" className="font-mono" /></Field>
              <Field id="hc-port" label="Port" required><Input id="hc-port" value={v.port} onChange={(e) => set("port", e.target.value)} inputMode="numeric" /></Field>
            </div>
            <Field id="hc-db" label="Database" required><Input id="hc-db" value={v.database} onChange={(e) => set("database", e.target.value)} autoComplete="off" className="font-mono" /></Field>
            <Field id="hc-user" label="Login" required><Input id="hc-user" value={v.user} onChange={(e) => set("user", e.target.value)} autoComplete="off" className="font-mono" /></Field>
            <Field id="hc-pw" label="Password" required={!connection} note={connection ? "Leave empty to keep the stored password." : undefined}>
              <PasswordInput id="hc-pw" value={v.password} onChange={(e) => set("password", e.target.value)} autoComplete="off" />
            </Field>
            <div className="grid gap-4 md:grid-cols-2">
              <Field id="hc-ct" label="Connect timeout" note="Seconds."><Input id="hc-ct" value={v.connectTimeoutSeconds} onChange={(e) => set("connectTimeoutSeconds", e.target.value)} inputMode="numeric" /></Field>
              <Field id="hc-st" label="Statement timeout" note="Seconds a query may run."><Input id="hc-st" value={v.statementTimeoutSeconds} onChange={(e) => set("statementTimeoutSeconds", e.target.value)} inputMode="numeric" /></Field>
            </div>
            <Checkbox checked={v.tls} onToggle={() => set("tls", !v.tls)} label="Encrypt the connection (TLS)" />
            {test && <Notice tone={test.ok ? "info" : "warn"} live>{test.message}{test.version ? ` ${test.version}` : ""}{test.code ? ` (${test.code})` : ""}</Notice>}
            {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={!!busy} onClick={onClose}>Cancel</Button>
            <Button type="button" variant="secondary" disabled={!!busy || missing && !connection} aria-busy={busy === "test" || undefined} onClick={() => void run("test")}>
              {busy === "test" && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Test connection
            </Button>
            <Button type="submit" disabled={!!busy || missing} aria-busy={busy === "save" || undefined}>
              {busy === "save" && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save connection
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
