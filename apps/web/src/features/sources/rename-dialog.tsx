"use client";

// Rename source (owner, 8 Dec: tidy names and codes before the recons are made). Loaded on click.
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Field, useForm } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { toast } from "@starterkit/ui/ui/toast";
import type { SourceDto } from "@starterkit/shared/contracts/sources";
import { returnToMore } from "@/components/shell/page-header";
import { api, errorText } from "@/lib/client/api";
import { SOURCES_KEY } from "@/lib/shared/queries";
import { codeLocked, RENAME_SCHEMA, renameBody, renameInitial, type RenameValues } from "./rename-model";
import { sourceApi } from "./use-sources";

/**
 * PATCH …/sources/{id}: a new name, and a new code while no recon reads the source and it isn't shared (the code is
 * read-only with the reason otherwise; a refusal the page couldn't foresee, a recon draft reading it, stays in the
 * dialog). Recons, pulls and records keep pointing at the source.
 */
export function RenameSourceDialog({ spaceId, source: s, onClose }: { spaceId: string; source: SourceDto; onClose: () => void }) {
  const qc = useQueryClient();
  const locked = codeLocked(s);
  const f = useForm<RenameValues>({ initial: renameInitial(s), schema: RENAME_SCHEMA, idPrefix: "ren-src" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = f.submit(async (v) => {
    const b = renameBody(s, v, !!locked);
    if (!b) { onClose(); return; }
    setBusy(true);
    setError(null);
    try {
      const done = await api<SourceDto>(sourceApi(spaceId, s.id), { method: "PATCH", body: JSON.stringify(b) });
      toast(b.code ? `Renamed the source to ${done.name}, code ${done.code}.` : `Renamed the source to ${done.name}.`);
      await qc.invalidateQueries({ queryKey: SOURCES_KEY });
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent phone="top" onCloseAutoFocus={returnToMore}>
        <form onSubmit={save} noValidate>
          <DialogHeader>
            <DialogTitle>Rename source</DialogTitle>
            <DialogDescription>
              Recons, pulls and records keep pointing at {s.name}; only how it is named changes. The code can change while no recon reads the source and it isn&apos;t shared.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <fieldset disabled={busy} className="grid min-w-0 gap-4">
              <Field id={f.id("name")} label="Name" required error={f.error("name")}>
                <Input {...f.text("name")} autoComplete="off" autoFocus />
              </Field>
              <Field id={f.id("code")} label="Code" required note={locked ?? "Letters, digits, - or _."} error={locked ? undefined : f.error("code")}>
                <Input {...f.text("code")} readOnly={!!locked} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" />
              </Field>
              {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
            </fieldset>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={busy} aria-busy={busy || undefined}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Rename source</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
