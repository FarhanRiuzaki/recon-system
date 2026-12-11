"use client";

// Add report (DEC-072): a report is a report design put to use under a name. Pick the design (an active one: only
// that makes files) and name it; the name starts as the design's and is the person's from the first key they press.
import { useState } from "react";
import { REPORT_NAME_MAX } from "@starterkit/shared/reports";
import type { ReportDto } from "@starterkit/shared/contracts/reports";
import { BlockedButton, Field } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Select } from "@starterkit/ui/ui/select";
import { toast } from "@starterkit/ui/ui/toast";
import { errorText } from "@/lib/client/api";
import { FORMAT_LABEL, NO_DESIGN_REASON } from "./report-text";
import { useActiveTemplates, useReportActions } from "./use-reports";

export function AddReportDialog({ spaceId, template, onAdded, onClose }: { spaceId: string; template?: string; onAdded: (r: ReportDto) => void; onClose: () => void }) {
  const q = useActiveTemplates(spaceId);
  const templates = q.data?.items ?? [];
  const { add } = useReportActions(spaceId);
  const [pick, setPick] = useState(template ?? "");
  const chosen = templates.find((t) => t.id === pick) ?? templates[0];
  const [typed, setTyped] = useState<string | null>(null);
  const name = typed ?? chosen?.name ?? "";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const why = q.isPending ? "Loading the report designs." : !chosen ? NO_DESIGN_REASON : null;
  const send = async () => {
    if (why || busy || !chosen) return;
    if (!name.trim()) { setError("Name the report."); return; }
    setBusy(true); setError(null);
    try {
      const r = await add({ templateId: chosen.id, name: name.trim() });
      toast(`Added “${r.name}”.`);
      onAdded(r);
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent phone="top">
        <form onSubmit={(e) => { e.preventDefault(); void send(); }} noValidate>
          <DialogHeader>
            <DialogTitle>Add report</DialogTitle>
            <DialogDescription>A report makes its file from a report design. You pick the dates each time you download it.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <fieldset disabled={busy} className="grid min-w-0 gap-4">
              <Field id="add-report-design" label="Report design" required>
                <Select id="add-report-design" value={chosen?.id ?? ""} onChange={(e) => setPick(e.target.value)}>
                  {templates.map((t) => <option key={t.id} value={t.id}>{t.name} · {t.recon.name} · {FORMAT_LABEL[t.format]}</option>)}
                </Select>
              </Field>
              <Field id="add-report-name" label="Name" required error={error === "Name the report." ? error : null}>
                <Input id="add-report-name" value={name} maxLength={REPORT_NAME_MAX} autoComplete="off" onChange={(e) => { setTyped(e.target.value); setError(null); }} />
              </Field>
              {error && error !== "Name the report." && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
            </fieldset>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
            {why ? <BlockedButton variant="create-solid" reason={why}><Icon icon={AddIcon} />Add report</BlockedButton>
              : <Button type="submit" variant="create-solid" disabled={busy} aria-busy={busy || undefined}><Icon icon={busy ? SpinnerIcon : AddIcon} className={busy ? "motion-safe:animate-spin" : undefined} />Add report</Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
