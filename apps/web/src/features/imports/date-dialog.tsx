"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { activeElement, BlockedButton, Failure, focusBack, SectionHeading, StatusChip } from "@starterkit/ui/ds";
import { appDayStart, formatDate, formatDateTime, formatNumber } from "@starterkit/ui/lib/format";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Skeleton } from "@starterkit/ui/ui/skeleton";
import { toast } from "@starterkit/ui/ui/toast";
import { BRAND } from "@starterkit/shared/brand";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { api } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { feedUrl } from "./feed-api";
import { checkChip, checkRowsText, DATE_DESCRIPTION, datesReadText, dateChip, historyChip, historyRowsText, triggerLabel } from "./import-model";
import { MANAGE_REASON } from "./monitoring-model";
import { IMPORTS_KEY, useFeedDate } from "./use-imports";
import { batchDateTerm, type FeedKind } from "@starterkit/shared/import-files";

const at = (iso: string | null) => (iso ? formatDateTime(Date.parse(iso)) : "–");
const LIST = "grid divide-y divide-line";
const ROW = "grid gap-1 py-2.5 first:pt-0 last:pb-0";

/**
 * One MIS date of a feed opened (a day's details on its calendar under Monitoring): the date's state, every batch of it in the staging history and every check of
 * it. A manager may release a batch a stopped run still holds (confirmed first); loading, retrying or reading the date
 * again is the calendar's Run.
 * Mounted on the day's click, so focus goes back to that day when it closes (Radix has no trigger to return to).
 */
export function DateDialog({ feedId, feedName, kind, date, onClose }: { feedId: string; feedName: string; kind: FeedKind; date: string; onClose: () => void }) {
  const term = batchDateTerm(kind);
  const q = useFeedDate(feedId, date);
  const { can } = useAuth();
  const qc = useQueryClient();
  const [opener] = useState(activeElement);
  const [confirming, setConfirming] = useState(false);
  const day = formatDate(appDayStart(date));
  const skeleton = useDelayedFlag(!q.data && !q.error);

  /** Releases the held batch; the API's answer is the toast. Throws for the confirm dialog, which shows the failure itself. */
  async function release() {
    toast((await api<{ message: string }>(feedUrl(feedId, "release"), { method: "POST", body: JSON.stringify({ date }) })).message);
    await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    onClose();
  }
  // loading, retrying and reading a date again are one action now: choose it on the calendar and run it (RunDialog)
  const held = q.data?.versions.some((v) => v.status === "PROCESSING") ?? false;

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(opener); }}>
        <DialogHeader>
          <DialogTitle>{feedName}, {day}</DialogTitle>
          <DialogDescription>{q.data ? DATE_DESCRIPTION[q.data.state] : `Every batch of this ${term.lower} in the staging history and every check of it.`}</DialogDescription>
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
                        {c.file && <span className="text-caption wrap-anywhere text-fg-3">File <span className="font-mono">{c.file.name}</span>, {formatNumber(c.file.size)} bytes, SHA-256 <span className="font-mono">{c.file.hash.slice(0, 12)}</span></span>}
                        {c.members && c.members.length > 0 && (
                          <span className="text-caption wrap-anywhere text-fg-3">
                            {c.members.length === 1 ? "Member" : "Members"} read: {c.members.map((m, i) => <span key={m.name}>{i > 0 && ", "}<span className="font-mono">{m.name}</span> ({formatNumber(m.rows)} {m.rows === 1 ? "row" : "rows"})</span>)}
                            {(c.membersTotal ?? 0) > c.members.length && `, and ${formatNumber(c.membersTotal! - c.members.length)} more`}
                          </span>
                        )}
                        {c.rows !== null && <span className="text-caption text-fg-3">Rows: {checkRowsText(c)}</span>}
                        {datesReadText(date, c.dates, term) && <span className="text-caption text-fg-3">Dates read: {datesReadText(date, c.dates, term)}</span>}
                        {c.reportDate && <span className="text-caption text-fg-3">Report date in the file: {formatDate(appDayStart(c.reportDate))} {c.reportDate.slice(0, 4)}</span>}
                        {c.totals && !c.totals.mismatch && <span className="text-caption text-fg-3">Totals check: {c.totals.message}</span>}
                        {c.message && <span className="text-caption break-words text-fg-3">{c.message}</span>}
                      </li>
                    ))}
                  </ul>
                )}
            </section>
          </>}
        </DialogBody>
        {held && (
          <DialogFooter>
            <BlockedButton type="button" variant="secondary" reason={can("import.manage") ? null : MANAGE_REASON.release} onClick={() => setConfirming(true)}>Release lock</BlockedButton>
          </DialogFooter>
        )}
        {confirming && (
          <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setConfirming(false); }} auditFields={false} reasons={[]}
            title={`Release the lock of ${day}`} description={`${feedName}: a batch of ${day} is still loading. Release it only when the run that holds it has stopped.`}
            impact={[`The held batch of ${day} is released.`, "Then run the date from the calendar, or let the next run load it."]}
            actionLabel="Release lock" onConfirm={release} />
        )}
      </DialogContent>
    </Dialog>
  );
}
