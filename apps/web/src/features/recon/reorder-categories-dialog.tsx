"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { BlockedButton, Failure } from "@starterkit/ui/ds";
import { plural } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Skeleton } from "@starterkit/ui/ui/skeleton";
import { toast } from "@starterkit/ui/ui/toast";
import { BRAND } from "@starterkit/shared/brand";
import type { ReconCategoryDto } from "@starterkit/shared/contracts/recon-categories";
import { SortableList } from "@/components/sortable-list";
import { api, ApiError, errorText } from "@/lib/client/api";
import { useReconCategories } from "@/lib/client/use-recon-categories";
import { RECON_KEY } from "@/lib/shared/queries";
import { orderChanged } from "@/lib/shared/recon-categories";

/**
 * Reorder the Recon categories (the order every list, filter and picker uses): the whole catalog (at most
 * RECON_CATEGORIES_MAX, so the picker's one page of 100 is all of it) as one hand-ordered list (SortableList: drag the
 * row or its grip, or the keyboard on the grip; owner 24 Nov: no arrow buttons), saved with Save order in one request
 * (PUT …/order: all or nothing, one activity entry). The result is a toast; a failure stays in the dialog, and when the
 * catalog changed meanwhile (409) the list is read again so the order can be made once more. Loaded on demand
 * (next/dynamic).
 */
export function ReorderCategoriesDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const q = useReconCategories();
  const loaded = q.data?.items;
  const [order, setOrder] = useState<ReconCategoryDto[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const items = order ?? loaded ?? [];
  const changed = !!order && !!loaded && orderChanged(loaded.map((c) => c.id), order.map((c) => c.id));

  async function save() {
    if (!order || !changed) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/recon-categories/order", { method: "PUT", body: JSON.stringify({ ids: order.map((c) => c.id) }) });
      toast("Saved the order of recon categories.");
      await qc.invalidateQueries({ queryKey: RECON_KEY });
      onClose();
    } catch (e) {
      setError(errorText(e));
      // nothing was saved; when the catalog changed meanwhile (409), read it again: the order starts from what is there now
      if (e instanceof ApiError && e.code === "invalid_state") {
        await qc.invalidateQueries({ queryKey: RECON_KEY });
        setOrder(null);
      }
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reorder recon categories</DialogTitle>
          <DialogDescription>Lists, filters and pickers show the categories in this order, in every space.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {q.error && !q.data ? <Failure title="Couldn't load the recon categories" error={q.error} source={BRAND.name} onRetry={() => void q.refetch()} />
            : !q.data ? <Skeleton className="h-48" />
            : items.length < 2 ? <p className="text-body-sm text-fg-2">{items.length ? "There is one recon category: nothing to reorder yet." : "No recon categories yet. Create some first."}</p>
            : (
                <SortableList items={items} getKey={(c) => c.id} noun="Category" label="Recon categories in order" wholeRow disabled={busy} className="gap-2"
                  onReorder={(next) => { setOrder(next); setError(null); }}
                  itemClassName="grid grid-cols-[auto_1.5rem_minmax(0,1fr)_auto] items-center gap-2 rounded-md border border-line bg-card px-2 py-1.5"
                  renderItem={(c, { index, handle }) => (
                    <>
                      <span className="flex h-8 items-center">{handle}</span>
                      <span className="tabular text-caption text-fg-3">{index + 1}</span>
                      <span className="truncate text-body text-fg">{c.name}</span>
                      <span className="whitespace-nowrap text-caption text-fg-3">{plural(c.reconCount, "recon", "recons")}</span>
                    </>
                  )} />
            )}
          {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <BlockedButton type="button" reason={changed || busy ? null : "Move a recon category first: the order hasn't changed."} onClick={() => void save()} disabled={busy} aria-busy={busy || undefined}>
            {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save order
          </BlockedButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
