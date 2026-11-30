"use client";

import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { BlockedButton, Field, Panel } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { EditIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Select } from "@starterkit/ui/ui/select";
import { toast } from "@starterkit/ui/ui/toast";
import type { ReconDto } from "@starterkit/shared/contracts/recon";
import type { ReconCategoryRef } from "@starterkit/shared/contracts/recon-categories";
import { api, errorText } from "@/lib/client/api";
import { useReconCategories } from "@/lib/client/use-recon-categories";
import { RECON_KEY } from "@/lib/shared/queries";
import { UNCATEGORIZED_LABEL } from "@/lib/shared/recon-categories";
import { MAKER_REASON, reconApi } from "./use-recons";

/** What the panel says under its title: the rule of a category change (outside the versioned spec). */
export const CATEGORY_NOTE = "Groups this recon with others in lists and filters. A change applies at once: no new version, no approval.";

/** The panel's state for this viewer: change it (a config maker), or the reason why not. */
export function categoryPanelState(category: ReconCategoryRef | null, canEdit: boolean) {
  return { text: category?.name ?? UNCATEGORIZED_LABEL, uncategorized: !category, reason: canEdit ? null : MAKER_REASON };
}

/**
 * A recon's Recon category on its Configuration (DEC-067): classification, not behaviour, so a change is saved at once
 * with PUT …/category (no version, no approval) by whoever edits the recon (SPACE_ACTION.editRecon), with its own
 * result toast; a failure stays under the field. Anyone else reads the category and the reason on Change category.
 */
export function CategoryPanel({ spaceId, recon, canEdit }: { spaceId: string; recon: ReconDto; canEdit: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  // the catalog is read when the picker opens (the reader's view needs only the recon's own category)
  const categories = useReconCategories(editing);
  const catalog = categories.data?.items ?? [];
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const s = categoryPanelState(recon.category, canEdit);

  function start() { setValue(recon.category?.id ?? ""); setError(null); setEditing(true); }
  function stop() { setEditing(false); setError(null); requestAnimationFrame(() => document.getElementById("recon-category-change")?.focus()); }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!value) { setError("Pick a recon category."); return; }
    if (value === recon.category?.id) { stop(); return; }
    setBusy(true);
    setError(null);
    try {
      const r = await api<ReconDto>(reconApi(spaceId, recon.id, "/category"), { method: "PUT", body: JSON.stringify({ categoryId: value }) });
      toast(`${r.name} is now in ${r.category?.name ?? "its new category"}.`);
      await qc.invalidateQueries({ queryKey: RECON_KEY });
      stop();
    } catch (err) {
      setError(errorText(err));
      if (/recon category/i.test(errorText(err))) void categories.refetch(); // deleted meanwhile: the list read again
    } finally {
      setBusy(false);
    }
  }

  const action = editing ? undefined : canEdit
    ? <Button id="recon-category-change" variant="edit" size="sm" onClick={start}><Icon icon={EditIcon} />Change category</Button>
    : <BlockedButton id="recon-category-change" variant="edit" size="sm" reason={s.reason}><Icon icon={EditIcon} />Change category</BlockedButton>;

  return (
    <Panel title="Category" description={CATEGORY_NOTE} actions={action}>
      {editing ? (
        <form noValidate onSubmit={save} aria-label="Change category" className="grid gap-3 md:max-w-120">
          <Field id="recon-category" label="Category" required error={error ?? (categories.error && !categories.data ? `Couldn't load the recon categories. ${errorText(categories.error)}` : null)}>
            <Select id="recon-category" value={value} className="w-full" autoFocus disabled={busy || !categories.data} onChange={(e) => { setValue(e.target.value); setError(null); }}>
              {!value && <option value="">{categories.isPending ? "Loading recon categories…" : "Choose a category"}</option>}
              {catalog.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={busy || !categories.data} aria-busy={busy || undefined}>
              {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save category
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={stop}>Cancel</Button>
          </div>
        </form>
      ) : (
        <p className={s.uncategorized ? "text-body text-fg-3" : "text-body text-fg"}>
          {s.text}
          {s.uncategorized && <span className="block text-body-sm text-fg-3">This recon has no recon category yet. {canEdit ? "Pick its category with Change category." : "A config maker of this space picks its category."}</span>}
        </p>
      )}
    </Panel>
  );
}
