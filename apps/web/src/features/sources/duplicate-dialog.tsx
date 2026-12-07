"use client";

// Duplicate source (owner, 7 Dec): a new source like this one, to change only its query or lookups. Loaded on click.
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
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
import { copiedText, DUPLICATE_SCHEMA, duplicateBody, duplicateInitial, type DuplicateValues } from "./duplicate-model";
import { newVersionHref, sourceApi } from "./use-sources";

/**
 * POST …/sources/{id}/duplicate: the copy's code and name; it opens in the wizard on its draft, ready to change and
 * submit. A taken code stays in the dialog under the code.
 */
export function DuplicateSourceDialog({ spaceId, source: s, onClose }: { spaceId: string; source: SourceDto; onClose: () => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const f = useForm<DuplicateValues>({ initial: duplicateInitial(s), schema: DUPLICATE_SCHEMA, idPrefix: "dup-src" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = f.submit(async (v) => {
    setBusy(true);
    setError(null);
    try {
      const made = await api<SourceDto>(sourceApi(spaceId, s.id, "/duplicate"), { method: "POST", body: JSON.stringify(duplicateBody(v)) });
      toast(`Duplicated ${s.name} as ${made.name}. Change its draft, then submit it for approval.`);
      await qc.invalidateQueries({ queryKey: SOURCES_KEY });
      router.push(newVersionHref(spaceId, made.id, 1));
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
            <DialogTitle>Duplicate source</DialogTitle>
            <DialogDescription>
              A new draft source with {copiedText(s)}, its connection and its lookups&apos; connections. Pulls, records and shares stay with {s.name}.
              Change the query or a lookup on the copy, then submit it for approval.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <fieldset disabled={busy} className="grid min-w-0 gap-4">
              <Field id={f.id("name")} label="Name" required error={f.error("name")}>
                <Input {...f.text("name")} autoComplete="off" autoFocus />
              </Field>
              <Field id={f.id("code")} label="Code" required note="Can't be changed later." error={f.error("code")}>
                <Input {...f.text("code")} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" />
              </Field>
              {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
            </fieldset>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button type="submit" variant="create-solid" disabled={busy} aria-busy={busy || undefined}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Duplicate source</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
