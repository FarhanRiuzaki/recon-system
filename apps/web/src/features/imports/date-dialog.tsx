"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { activeElement, Failure, focusBack, SectionHeading, StatusChip } from "@starterkit/ui/ds";
import { appDayStart, formatDate, formatDateTime } from "@starterkit/ui/lib/format";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Skeleton } from "@starterkit/ui/ui/skeleton";
import { toast } from "@starterkit/ui/ui/toast";
import { BRAND } from "@starterkit/shared/brand";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { feedUrl } from "./feed-api";
import { checkChip, DATE_DESCRIPTION, dateChip, historyChip, historyRowsText, rowsText, triggerLabel } from "./import-model";
import { IMPORTS_KEY, useFeedDate } from "./use-imports";

const at = (iso: string | null) => (iso ? formatDateTime(Date.parse(iso)) : "–");
type Act = "retry" | "rerun" | "release";
const LABEL: Record<Act, string> = { retry: "Retry date", rerun: "Rerun date", release: "Release lock" };
const LIST = "grid divide-y divide-line";
const ROW = "grid gap-1 py-2.5 first:pt-0 last:pb-0";

/**
 * One MIS date of a feed opened (a day of its calendar under Monitoring): the date's state, every batch of it in the staging history and every check of
 * it. A manager may retry a failed date at once; a rerun (it replaces the date's rows) and a lock release confirm first.
 * Mounted on the day's click, so focus goes back to that day when it closes (Radix has no trigger to return to).
 */
export function DateDialog({ feedId, feedName, date, onClose }: { feedId: string; feedName: string; date: string; onClose: () => void }) {
  const q = useFeedDate(feedId, date);
  const { can } = useAuth();
  const qc = useQueryClient();
  const [opener] = useState(activeElement);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<"rerun" | "release" | null>(null);
  const day = formatDate(appDayStart(date));
  const skeleton = useDelayedFlag(!q.data && !q.error);

  /** Sends the action; the API's answer is the toast. Throws for the confirm dialog, which shows the failure itself. */
  async function send(kind: Act) {
    toast((await api<{ message: string }>(feedUrl(feedId, kind), { method: "POST", body: JSON.stringify({ date }) })).message);
    await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    onClose();
  }
  async function retry() {
    setBusy(true);
    setError(null);
    try { await send("retry"); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  const s = q.data?.state;
  const held = q.data?.versions.some((v) => v.status === "PROCESSING") ?? false;
  const actions: Act[] = !can("import.manage") || !q.data ? [] : [
    ...(s === "failed" ? ["retry" as const] : []),
    ...(s === "imported" || s === "late" || s === "failed" ? ["rerun" as const] : []),
    ...(held ? ["release" as const] : []),
  ];

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(opener); }}>
        <DialogHeader>
          <DialogTitle>{feedName}, {day}</DialogTitle>
          <DialogDescription>{q.data ? DATE_DESCRIPTION[q.data.state] : "Every batch of this MIS date in the staging history and every check of it."}</DialogDescription>
        </DialogHeader>
        <DialogBody className="grid gap-5">
          {q.error && !q.data && <Failure title="Couldn't load this date" error={q.error} source={BRAND.name} onRetry={() => void q.refetch()} />}
          {!q.data && !q.error && (skeleton ? <div className="grid gap-2" aria-hidden="true"><Skeleton className="h-6 w-1/3" /><Skeleton className="h-20 w-full" /></div> : null)}
          {q.data && <>
            <div><StatusChip {...dateChip(q.data.state)} /></div>
            <section aria-label="History" className="grid gap-3">
              <SectionHeading level={3} title="History" description="Each batch of this date in the staging table, newest first." />
              {q.data.versions.length === 0
                ? <p className="text-body-sm text-fg-3">No batch of this date yet. One appears after the first run that finds the source ready.</p>
                : (
                  <ul className={LIST}>
                    {q.data.versions.map((v) => (
                      <li key={v.id} className={ROW}>
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <StatusChip {...historyChip(v.status)} />
                          <span className="text-body-sm text-fg-2">{at(v.finishedAt ?? v.startedAt)}</span>
                        </span>
                        <span className="text-caption text-fg-3">Rows: {historyRowsText(v)}</span>
                        {v.errorMessage && <span className="text-caption break-words text-down-ink">{v.errorMessage}</span>}
                      </li>
                    ))}
                  </ul>
                )}
            </section>
            <section aria-label="Checks" className="grid gap-3">
              <SectionHeading level={3} title="Checks" description="Each time a run of this app looked at this date, newest first." />
              {q.data.checks.length === 0
                ? <p className="text-body-sm text-fg-3">No check of this date yet. Checks appear once the feed&apos;s scheduler or a manual run reaches it.</p>
                : (
                  <ul className={LIST}>
                    {q.data.checks.map((c) => (
                      <li key={c.id} className={ROW}>
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <StatusChip {...checkChip(c.result)} />
                          <span className="text-body-sm text-fg-2">{at(c.at)}</span>
                          <span className="text-caption text-fg-3">{triggerLabel(c)}</span>
                        </span>
                        {c.rows !== null && <span className="text-caption text-fg-3">Rows: {rowsText(c.rows, c.inserted, c.replaced)}</span>}
                        {c.message && <span className="text-caption break-words text-fg-3">{c.message}</span>}
                      </li>
                    ))}
                  </ul>
                )}
            </section>
          </>}
          {error && <p role="alert" className="rounded-md bg-down-soft px-3 py-2 text-body-sm text-down-ink">{error}</p>}
        </DialogBody>
        {actions.length > 0 && (
          <DialogFooter>
            {actions.map((a) => (
              <Button key={a} type="button" variant="secondary" disabled={busy} aria-busy={(a === "retry" && busy) || undefined}
                onClick={() => (a === "retry" ? void retry() : setConfirming(a))}>
                {a === "retry" && busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{LABEL[a]}
              </Button>
            ))}
          </DialogFooter>
        )}
        {confirming === "rerun" && (
          <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setConfirming(null); }} auditFields={false} reasons={[]} destructive
            title={`Rerun ${day}`} description={`${feedName}: the next run reads ${day} from the source again and replaces the rows it loaded before.`}
            impact={[`The rows of ${day} in the staging table are replaced at the next run.`, "Until then the current rows stay, and the date shows Rerun."]}
            actionLabel="Rerun date" onConfirm={() => send("rerun")} />
        )}
        {confirming === "release" && (
          <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setConfirming(null); }} auditFields={false} reasons={[]}
            title={`Release the lock of ${day}`} description={`${feedName}: a batch of ${day} is still loading. Release it only when the run that holds it has stopped.`}
            impact={[`The held batch of ${day} is released.`, "The next run loads the date again."]}
            actionLabel="Release lock" onConfirm={() => send("release")} />
        )}
      </DialogContent>
    </Dialog>
  );
}
