"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ConfirmActionDialog, Field } from "@starterkit/ui/ds";
import { Input } from "@starterkit/ui/ui/input";
import { Textarea } from "@starterkit/ui/ui/textarea";
import { toast } from "@starterkit/ui/ui/toast";
import type { ReconCategoryDto } from "@starterkit/shared/contracts/recon-categories";
import { RECON_CATEGORY_DESCRIPTION_MAX, RECON_CATEGORY_NAME_MAX } from "@starterkit/shared/recon";
import { api } from "@/lib/client/api";
import { RECON_KEY } from "@/lib/shared/queries";

/** The name and description as the API would take them, or the message the dialog shows (it skips native validation). */
export function categoryInput(name: string, description: string): { name: string; description: string } {
  const n = name.trim(), d = description.trim();
  if (!n) throw new Error("Enter a name for the recon category.");
  if (n.length > RECON_CATEGORY_NAME_MAX) throw new Error(`Use at most ${RECON_CATEGORY_NAME_MAX} characters for the name.`);
  if (d.length > RECON_CATEGORY_DESCRIPTION_MAX) throw new Error(`Use at most ${RECON_CATEGORY_DESCRIPTION_MAX} characters for the description.`);
  return { name: n, description: d };
}

/**
 * Create a Recon category, or edit one's name and description (`category`): for a recon_category.manage holder, from
 * the Recon categories page and the new recon wizard. A new one goes last in the order. The result is a toast; a
 * failure (a name another category has) stays in the dialog. Loaded on demand (next/dynamic) by its callers.
 */
export function CategoryDialog({ category, onClose, onSaved }: { category?: ReconCategoryDto; onClose: () => void; onSaved?: (c: ReconCategoryDto) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(category?.name ?? "");
  const [description, setDescription] = useState(category?.description ?? "");
  async function save() {
    const body = categoryInput(name, description);
    const c = category
      ? await api<ReconCategoryDto>(`/api/recon-categories/${encodeURIComponent(category.id)}`, { method: "PATCH", body: JSON.stringify(body) })
      : await api<ReconCategoryDto>("/api/recon-categories", { method: "POST", body: JSON.stringify(body) });
    toast(category ? `Saved ${c.name}.` : `Created ${c.name}.`);
    await qc.invalidateQueries({ queryKey: RECON_KEY });
    onSaved?.(c);
  }
  return (
    <ConfirmActionDialog open onOpenChange={(o) => { if (!o) onClose(); }} auditFields={false} reasons={[]}
      title={category ? `Edit ${category.name}` : "Create recon category"}
      description={category ? "A new name shows at once on every recon of this category, in every space." : "Recons are grouped by their category in lists and filters. A new category goes last in the order."}
      impact={[]} actionLabel={category ? "Save recon category" : "Create recon category"} onConfirm={save}
      lead={<div className="grid gap-4">
        <Field id="recon-category-name" label="Name" required note={`Up to ${RECON_CATEGORY_NAME_MAX} characters. Each recon category needs a different name.`}>
          <Input id="recon-category-name" value={name} maxLength={RECON_CATEGORY_NAME_MAX} autoFocus autoComplete="off" onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field id="recon-category-description" label="Description" optional note="Which recons belong here, for the config makers who pick it.">
          <Textarea id="recon-category-description" value={description} limit={RECON_CATEGORY_DESCRIPTION_MAX} onChange={(e) => setDescription(e.target.value)} />
        </Field>
      </div>} />
  );
}
