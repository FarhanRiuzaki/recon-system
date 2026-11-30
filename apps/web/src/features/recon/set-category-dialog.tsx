"use client";

import { useState } from "react";
import { ConfirmActionDialog, Field } from "@starterkit/ui/ds";
import { formatNumber } from "@starterkit/ui/lib/format";
import { Select } from "@starterkit/ui/ui/select";
import { toast } from "@starterkit/ui/ui/toast";
import type { BulkResult } from "@starterkit/shared/contracts/common";
import type { BulkReconFilter } from "@starterkit/shared/contracts/recon-categories";
import { api, errorText } from "@/lib/client/api";
import { useReconCategories } from "@/lib/client/use-recon-categories";
import { reconApi } from "./use-recons";

/** Set category on the recons picked (`ids`) or on every recon the list matches (`filter`, "Select all N recons"); `count` names them. */
export type SetCategoryScope = { ids: string[]; filter?: BulkReconFilter; count: number };

/** Why the API skipped recons of a Set category. */
const SKIP_TEXT: Record<string, string> = { not_found: "no longer in this space" };

/**
 * The result toast of a Set category, in the users' bulk style: "Set Payments on 3 recons." and, when some were
 * skipped, how many with the reasons in the description; a failure when none was set.
 */
export function setCategoryResult(r: BulkResult, category: string): { text: string; description?: string; failed: boolean } {
  const why = [...new Set(r.skipped.map((s) => SKIP_TEXT[s.code] ?? s.code))].join("; ");
  const text = `Set ${category} on ${r.done.length === 1 ? "1 recon" : `${formatNumber(r.done.length)} recons`}`;
  return { text: r.skipped.length ? `${text}, ${formatNumber(r.skipped.length)} skipped` : `${text}.`, ...(r.skipped.length ? { description: `Skipped: ${why}.` } : {}), failed: r.done.length === 0 && r.skipped.length > 0 };
}

/**
 * Set category (the recon list's bulk action, DEC-067): pick a Recon category for the recons in scope; it applies at
 * once (no version, no approval), one activity entry per recon changed. A failure stays in the dialog; the page clears
 * the selection and refreshes after `onDone`. Loaded on demand (next/dynamic).
 */
export function SetCategoryDialog({ spaceId, scope, onClose, onDone }: { spaceId: string; scope: SetCategoryScope; onClose: () => void; onDone: () => Promise<void> }) {
  const categories = useReconCategories();
  const catalog = categories.data?.items ?? [];
  const [categoryId, setCategoryId] = useState("");
  async function confirm() {
    if (!categoryId) throw new Error("Pick a recon category.");
    const r = await api<BulkResult>(reconApi(spaceId, undefined, "/category"), {
      method: "POST", body: JSON.stringify({ ...(scope.filter ? { filter: scope.filter } : { ids: scope.ids }), categoryId }),
    });
    const out = setCategoryResult(r, catalog.find((c) => c.id === categoryId)?.name ?? "the category");
    if (out.failed) toast.error(out.text, { description: out.description });
    else toast(out.text, out.description ? { description: out.description } : undefined);
    await onDone();
  }
  const noun = scope.count === 1 ? "recon" : "recons";
  return (
    <ConfirmActionDialog open onOpenChange={(o) => { if (!o) onClose(); }} auditFields={false} reasons={[]}
      title={`Set category of ${formatNumber(scope.count)} ${noun}`}
      description="Recons that already have this category stay as they are."
      impact={["Applies at once: no new version and no approval.", "Each recon whose category changes gets an entry in the activity log."]}
      actionLabel="Set category" onConfirm={confirm}
      lead={(
        <Field id="bulk-recon-category" label="Category" required error={categories.error && !categories.data ? `Couldn't load the recon categories. ${errorText(categories.error)}` : null}
          note={categories.data && catalog.length === 0 ? "No recon category exists yet. Someone who manages recon categories creates them on the Recon categories page." : undefined}>
          <Select id="bulk-recon-category" value={categoryId} className="w-full" autoFocus disabled={!categories.data || catalog.length === 0} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">{categories.isPending ? "Loading recon categories…" : "Choose a category"}</option>
            {catalog.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
      )} />
  );
}
