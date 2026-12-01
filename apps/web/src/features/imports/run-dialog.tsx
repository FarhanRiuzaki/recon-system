"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { activeElement, BlockedButton, Failure, focusBack, Notice, StatusChip, SwitchRow } from "@starterkit/ui/ds";
import { appDayStart, formatDate, plural } from "@starterkit/ui/lib/format";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Skeleton } from "@starterkit/ui/ui/skeleton";
import { toast } from "@starterkit/ui/ui/toast";
import { BRAND } from "@starterkit/shared/brand";
import type { ImportRunPlanDto, ImportRunStartedDto } from "@starterkit/shared/contracts/imports";
import { RUN_DATES_MAX } from "@starterkit/shared/imports";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { api, errorText } from "@/lib/client/api";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { importRunPlan } from "@/lib/shared/queries-imports";
import { feedUrl } from "./feed-api";
import { dateChip } from "./import-model";
import { datesLabel, PLAN_TEXT, type RunDate } from "./monitoring-model";
import { watchRun } from "./run-watch";
import { batchDateTerm, type FeedKind } from "@starterkit/shared/import-files";

const day = (d: string) => formatDate(appDayStart(d));
const what = (dates: readonly string[], kind: FeedKind) => (dates.length === 1 ? day(dates[0]!) : plural(dates.length, batchDateTerm(kind).lower, batchDateTerm(kind).plural));

/** The toast of a run queued: what it plans to do with the dates (a dry run writes, so releases, nothing). */
export function queuedText(feedName: string, s: Pick<ImportRunStartedDto, "dates" | "dryRun" | "plan">, kind: FeedKind = "db_host"): string {
  const n = (p: string) => s.plan.filter((x) => x.plan === p).length;
  const parts = s.dryRun ? [] : [n("load") && `${n("load")} to load`, n("retry") && `${n("retry")} failed, to load again`, n("revise") && `${n("revise")} to revise`, n("held") && `${n("held")} still loading`].filter(Boolean);
  return `${feedName}: queued a ${s.dryRun ? "dry run" : "run"} of ${what(s.dates, kind)}${parts.length ? ` (${parts.join(", ")})` : ""}. It starts as soon as the worker is free; this page follows it until it ends.`;
}

/**
 * Runs chosen MIS dates of one feed, now (POST …/run, DEC-067): one action whatever each date's state. The dialog asks
 * the API what the run would do (GET …/run-plan: each date loaded, failed and loaded again, revised (spec 2026-11-30
 * §8: read again, only what changed written, rows the DWH no longer has marked deleted), held, or signed off in a
 * recon), so it shows exactly that, and why it can't run yet, if so (setup, a table not prepared for revisions, a date
 * signed off). A Dry run switch reads, checks and compares, writing nothing (its counts land in the date's checks).
 * Start queues one run of exactly those dates; a revision, which may mark rows deleted, is confirmed first (the shared
 * confirmation, with its impact). The run is then followed (run-watch) until it ends, its result a toast. The same
 * dialog on a feed's calendar and in Needs attention, so the user stays where they are. A failure stays in the dialog.
 */
export function RunDialog({ feedId, feedName, kind, dates, onClose, onStarted }: {
  feedId: string; feedName: string; kind: FeedKind; dates: readonly RunDate[]; onClose: () => void; onStarted?: () => void;
}) {
  const term = batchDateTerm(kind);
  const qc = useQueryClient();
  const [opener] = useState(activeElement);
  const [dryRun, setDryRun] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const tooMany = dates.length > RUN_DATES_MAX;
  const { key, url } = importRunPlan(feedId, dates.map((d) => d.date));
  const q = useQuery({ queryKey: key, queryFn: () => api<ImportRunPlanDto>(url), enabled: !tooMany, staleTime: 0 });
  const skeleton = useDelayedFlag(!q.data && !q.error && !tooMany);
  const stateOf = new Map(dates.map((d) => [d.date, d.state]));
  const plan = q.data?.plan ?? [];
  const revised = plan.filter((p) => p.plan === "revise").map((p) => p.date);
  const signed = plan.filter((p) => p.plan === "signed_off").map((p) => p.date);
  const revising = revised.length > 0 && !dryRun;
  const reason = tooMany ? `A run takes at most ${RUN_DATES_MAX} ${term.plural}; ${dates.length} are chosen. Choose fewer.`
    : q.data?.blocked ?? (!q.data ? "Reading what the run would do with each date."
      : signed.length ? `${signed.map(day).join(", ")} ${signed.length === 1 ? "is" : "are"} signed off in a recon: leave ${signed.length === 1 ? "it" : "them"} out of the run. A signed-off date is final.` : null);

  /** Queues the run; throws for the confirmation, which shows the failure itself. */
  async function send() {
    const s = await api<ImportRunStartedDto>(feedUrl(feedId, "run"), { method: "POST", body: JSON.stringify({ dates: plan.map((p) => p.date), dryRun }) });
    watchRun(feedId, feedName, s.jobId);
    toast(queuedText(feedName, s, kind));
    await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    onStarted?.();
    onClose();
  }
  async function start() {
    if (revising) { setConfirming(true); return; }
    setBusy(true);
    setError(null);
    try { await send(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(opener); }}>
        <DialogHeader>
          <DialogTitle>Run {datesLabel(dates, term)}</DialogTitle>
          <DialogDescription>{feedName}: one run now, in the background, of exactly these {term.plural}. Each is loaded, loaded again or revised as its history asks.</DialogDescription>
        </DialogHeader>
        <DialogBody className="grid gap-4">
          {q.error && !q.data ? <Failure title="Couldn't read what the run would do" error={q.error} source={BRAND.name} onRetry={() => void q.refetch()} />
            : !q.data ? (!tooMany && <div aria-hidden="true" className={skeleton ? "grid gap-2" : "invisible grid gap-2"}>{dates.slice(0, 4).map((d) => <Skeleton key={d.date} className="h-10 w-full" />)}</div>)
              : (
                <ul aria-label={`${term.label}s to run`} className="scroll-quiet grid max-h-72 divide-y divide-line overflow-y-auto">
                  {plan.map((p) => {
                    const state = stateOf.get(p.date) ?? null;
                    return (
                      <li key={p.date} className="grid gap-1 py-2 first:pt-0 last:pb-0">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="w-16 text-body-sm tabular text-fg">{day(p.date)}</span>
                          {state ? <StatusChip {...dateChip(state)} /> : <span className="text-caption text-fg-3">Not loaded</span>}
                        </span>
                        <span className={p.plan === "signed_off" ? "text-caption text-down-ink" : "text-caption text-fg-3"}>
                          {dryRun && p.plan !== "signed_off" && p.plan !== "held" ? "Read, checked and compared with what is loaded; nothing is written." : PLAN_TEXT[p.plan]}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
          <SwitchRow label="Dry run" checked={dryRun} onChange={setDryRun}
            description="Reads and checks each date against the mapping and the table, counts what a revision would change, and writes nothing: no rows, no history. The counts are in the date's checks." />
          {revising && <Notice>{revised.length === 1 ? "1 date is already loaded: it is compared" : `${revised.length} dates are already loaded: they are compared`} with what the DWH has now on the dedupe key. Only changed rows are updated and new ones added; rows the DWH no longer has are marked deleted, never removed. You confirm it before the run starts.</Notice>}
          {error && <p role="alert" className="rounded-md bg-down-soft px-3 py-2 text-body-sm text-down-ink">{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <BlockedButton type="button" reason={reason} disabled={busy} aria-busy={busy || undefined} onClick={() => void start()}>
            {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{dryRun ? "Start dry run" : revising ? "Start run…" : "Start run"}
          </BlockedButton>
        </DialogFooter>
        {confirming && (
          <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setConfirming(false); }} auditFields={false} reasons={[]}
            title={`Revise ${what(revised, kind)}`}
            description={`${feedName}: ${revised.map(day).join(", ")} ${revised.length === 1 ? "is" : "are"} read again from the DWH and compared with the rows loaded before, on the dedupe key.`}
            impact={["Changed rows are updated in place and keep their identity; new rows are added; unchanged rows stay as they are.",
              "Rows the DWH no longer has are marked deleted, never removed; sources reading the table see every change at their next pull.",
              ...(plan.length > revised.length ? [`The other ${plan.length - revised.length === 1 ? "date is" : `${plan.length - revised.length} dates are`} run as listed.`] : [])]}
            actionLabel="Start run" onConfirm={send} />
        )}
      </DialogContent>
    </Dialog>
  );
}
