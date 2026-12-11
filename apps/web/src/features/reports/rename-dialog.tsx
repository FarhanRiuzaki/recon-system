"use client";

// Rename a report design or a report (`noun`): the name changes at once, whatever its state (a design's name is no
// part of a version, so no draft is needed; owner 11 Dec 2026). Files made before keep their own file names.
import { useState } from "react";
import { REPORT_NAME_MAX } from "@starterkit/shared/reports";
import { Field } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { toast } from "@starterkit/ui/ui/toast";
import { errorText } from "@/lib/client/api";

export function RenameDialog({ noun, name, rename, onClose }: { noun: "report design" | "report"; name: string; rename: (name: string) => Promise<unknown>; onClose: () => void }) {
  const [value, setValue] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = value.trim();
  const send = async () => {
    if (busy) return;
    if (!next) { setError(`Name the ${noun}.`); return; }
    if (next === name) { onClose(); return; }
    setBusy(true); setError(null);
    try {
      await rename(next);
      toast(`Renamed to “${next}”.`);
      onClose();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent phone="top">
        <form onSubmit={(e) => { e.preventDefault(); void send(); }} noValidate>
          <DialogHeader>
            <DialogTitle>Rename {noun}</DialogTitle>
            <DialogDescription>The new name shows everywhere at once. Files already made keep their file names.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Field id="report-rename" label="Name" required error={error}>
              <Input id="report-rename" value={value} maxLength={REPORT_NAME_MAX} autoComplete="off" disabled={busy} onChange={(e) => { setValue(e.target.value); setError(null); }} />
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={busy} aria-busy={busy || undefined}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Rename {noun}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
