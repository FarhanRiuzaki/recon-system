"use client";

import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Field } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportFeedDto } from "@starterkit/shared/contracts/imports";
import { hostBillerParts, STG_TABLE_NAME } from "@starterkit/shared/imports";
import { errorText } from "@/lib/client/api";
import { saveSpec } from "./feed-api";
import { IMPORTS_KEY } from "./use-imports";

const codes = (s: string) => s.split(/[\s,]+/).filter(Boolean).map(Number);
const codesOk = (s: string) => /^\s*\d+(\s*,\s*\d+)*\s*$/.test(s);

/**
 * Fills a feed from import-host's host-biller layout (feeds/host_biller.py): the SQL Server query for its codes and
 * provider, the stg_<biller>_host table, the mapping, the code rules and the 06:30 / 08:30 schedule. What it replaces
 * stays editable on the tabs; the history source, start date and due stay as they are.
 */
export function TemplateDialog({ feed, onClose }: { feed: ImportFeedDto; onClose: () => void }) {
  const qc = useQueryClient();
  const [v, setV] = useState({ table: feed.spec.table?.name ?? "", host: "", dwh: "4785, 4788", provider: "", label: "", verified: "", extra: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof v, x: string) => setV((p) => ({ ...p, [k]: x }));
  const ok = STG_TABLE_NAME.test(v.table.trim()) && codesOk(v.host) && codesOk(v.dwh) && v.provider.trim() && v.label.trim() && (!v.verified.trim() || codesOk(v.verified));
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const parts = hostBillerParts({
        table: v.table.trim(), hostCodes: codes(v.host), dwhCodes: codes(v.dwh), provider: v.provider.trim(), label: v.label.trim(), verified: codes(v.verified),
        extra: v.extra.split(/[\s,]+/).filter(Boolean).map((x) => x.toUpperCase()),
      });
      await saveSpec(feed, parts);
      toast(`Filled ${feed.name} from the host-biller template.`);
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent>
        <form onSubmit={(e) => void submit(e)} aria-label="Host-biller template">
          <DialogHeader>
            <DialogTitle>Fill from the host-biller template</DialogTitle>
            <DialogDescription>import-host&apos;s KAI, INDOVISION and GARUDA layout: the query, table, mapping, code rules and the 06:30 and 08:30 run times. It replaces those parts of this feed.</DialogDescription>
          </DialogHeader>
          <DialogBody className="grid gap-4">
            <Field id="tpl-table" label="Target table" required note="stg_<biller>_host, e.g. stg_kai_host."><Input id="tpl-table" value={v.table} onChange={(e) => set("table", e.target.value)} className="font-mono" /></Field>
            <div className="grid gap-4 md:grid-cols-2">
              <Field id="tpl-host" label="HOST codes" required note="TLBTCD, e.g. 4624, 4625."><Input id="tpl-host" value={v.host} onChange={(e) => set("host", e.target.value)} className="font-mono" /></Field>
              <Field id="tpl-dwh" label="DWH codes" required note="Shared codes told apart by RMAPID."><Input id="tpl-dwh" value={v.dwh} onChange={(e) => set("dwh", e.target.value)} className="font-mono" /></Field>
            </div>
            <Field id="tpl-provider" label="Provider (RMAPID)" required note="e.g. PAY TICKET KAI."><Input id="tpl-provider" value={v.provider} onChange={(e) => set("provider", e.target.value)} className="font-mono" /></Field>
            <Field id="tpl-label" label="Transaction type" required note="The biller label of HOST rows, e.g. KAI."><Input id="tpl-label" value={v.label} onChange={(e) => set("label", e.target.value)} /></Field>
            <Field id="tpl-verified" label="Verified codes" note="Codes whose mapping was checked on real rows; a date with another code fails until it is."><Input id="tpl-verified" value={v.verified} onChange={(e) => set("verified", e.target.value)} className="font-mono" /></Field>
            <Field id="tpl-extra" label="Extra raw columns" note="TLHIST columns kept as they are in columns of their own (GARUDA: TLBF05, TLBF07, TLBF10)."><Input id="tpl-extra" value={v.extra} onChange={(e) => set("extra", e.target.value)} className="font-mono" /></Field>
            {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !ok} aria-busy={busy || undefined}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Fill feed</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
