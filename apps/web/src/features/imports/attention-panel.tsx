"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRef, useState } from "react";
import { activeElement, BlockedButton, EmptyState, focusBack, Panel, RelativeTime, StatusChip } from "@starterkit/ui/ds";
import { appDayStart, formatDate, formatNumber, plural } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { ArrowRightIcon, SuccessIcon, WarningIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportAttentionDto, ImportMonitoringDto } from "@starterkit/shared/contracts/imports";
import { ARRIVED_STATES } from "@starterkit/shared/imports";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { feedUrl } from "./feed-api";
import { ReleaseDialog } from "./feed-logs";
import { ATTENTION_LEGEND, ATTENTION_SINCE, attentionChip } from "./import-model";
import { type AttentionDo, attentionAction, listText, monitorFeedHref, pathParts, type ReleaseTarget, retryEach, RetryStopped } from "./monitoring-model";

const day = (d: string) => formatDate(appDayStart(d));
/** Items shown before "Show all": the worst first, so the rest can wait a click. */
const FIRST = 6;

type Retry = Extract<AttentionDo, { kind: "retry" }>;

/** "All 12 feeds are complete for 29 Nov." or, while some aren't due yet, how many are. */
export function completeText(m: Pick<ImportMonitoringDto, "summary" | "date">): string {
  const total = Object.values(m.summary).reduce((a, n) => a + n, 0);
  const arrived = ARRIVED_STATES.reduce((a, s) => a + (m.summary[s] ?? 0), 0);
  if (total === 0) return `No feed is due for ${day(m.date)} yet.`;
  if (arrived === total) return total === 1 ? `The 1 feed is complete for ${day(m.date)}.` : `All ${formatNumber(total)} feeds are complete for ${day(m.date)}.`;
  return `${formatNumber(arrived)} of ${plural(total, "feed is", "feeds are")} complete for ${day(m.date)}; the others aren't due yet.`;
}

/**
 * Needs attention (spec §6.2): what to do now, worst first as the API lists it, each with where it sits (Category ›
 * Recon › Feed), since when, the message and its action (Run now, Retry, Release, Open). The sidebar badge counts the
 * same list. Empty: every feed's yesterday is in, or not due yet.
 */
export function AttentionPanel({ m }: { m: ImportMonitoringDto }) {
  const { can } = useAuth();
  const manage = can("import.manage");
  const [all, setAll] = useState(false);
  const [retrying, setRetrying] = useState<Retry | null>(null);
  const [releasing, setReleasing] = useState<ReleaseTarget | null>(null);
  const items = all ? m.attention : m.attention.slice(0, FIRST);
  return (
    <section aria-label="Needs attention" className="grid min-w-0">
      <Panel icon={WarningIcon} title="Needs attention" count={m.attention.length} legend={ATTENTION_LEGEND} className="h-full"
        description={m.attention.length ? "The worst first. Each item clears on its own once its cause is gone." : undefined}>
        {m.attention.length === 0 ? (
          <EmptyState icon={SuccessIcon} title="Nothing needs attention" description={`${completeText(m)} Late, missing or failed dates and scheduler issues appear here.`} />
        ) : (
          <div className="grid gap-3">
            <ul className="grid divide-y divide-line">
              {items.map((a, i) => (
                <AttentionItem key={`${a.kind}:${a.feed?.id ?? a.target ?? ""}:${i}`} a={a} manage={manage} onRetry={setRetrying} onRelease={setReleasing} />
              ))}
            </ul>
            {m.attention.length > FIRST && (
              <div><Button type="button" variant="ghost" size="sm" aria-expanded={all} onClick={() => setAll(!all)}>
                {all ? "Show the first 6" : `Show all ${formatNumber(m.attention.length)} items`}
              </Button></div>
            )}
          </div>
        )}
      </Panel>
      {retrying && <RetryDialog r={retrying} onClose={() => setRetrying(null)} />}
      {releasing && <ReleaseDialog target={releasing} onClose={() => setReleasing(null)} />}
    </section>
  );
}

/** Category › Recon › Feed, the feed in the ink of a name; the separators are drawn, not read. */
export function PathLine({ parts }: { parts: readonly string[] }) {
  return (
    <span className="min-w-0 text-body-sm wrap-anywhere text-fg-2">
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && <span aria-hidden="true" className="px-1 text-fg-3">›</span>}
          {i > 0 && <span className="sr-only">, </span>}
          <span className={i === parts.length - 1 ? "font-medium text-fg" : undefined}>{p}</span>
        </span>
      ))}
    </span>
  );
}

function AttentionItem({ a, manage, onRetry, onRelease }: { a: ImportAttentionDto; manage: boolean; onRetry: (r: Retry) => void; onRelease: (t: ReleaseTarget) => void }) {
  const act = attentionAction(a, manage);
  const parts = pathParts(a.path);
  const since = ATTENTION_SINCE[a.kind];
  // a feed's page beside an action that isn't already the way there
  const openFeed = a.feed && !(act?.kind === "link" && act.href === monitorFeedHref(a.feed.id));
  return (
    <li className="grid gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0 md:grid-cols-[minmax(0,1fr)_auto] md:items-start">
      <div className="grid min-w-0 gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <StatusChip {...attentionChip(a.kind)} />
          {parts.length > 0 && <PathLine parts={parts} />}
        </div>
        <p className="text-body-sm wrap-anywhere text-fg-2">{a.message}</p>
        {since && a.since && <p className="text-caption text-fg-3">{since} <RelativeTime at={Date.parse(a.since)} /></p>}
      </div>
      {(act || openFeed) && (
        <div className="flex flex-wrap items-center gap-2 md:justify-end">
          {act?.kind === "link" && (act.label === "Run now"
            ? <Button asChild size="sm" variant="secondary"><Link href={act.href}>{act.label}</Link></Button>
            : <Button asChild size="sm" variant="link"><Link href={act.href}>{act.label}<Icon icon={ArrowRightIcon} /></Link></Button>)}
          {act?.kind === "retry" && <Button type="button" size="sm" variant="secondary" onClick={() => onRetry(act)}>{act.label}</Button>}
          {act?.kind === "release" && <Button type="button" size="sm" variant="secondary" onClick={() => onRelease(act.target)}>{act.label}</Button>}
          {act?.kind === "blocked" && <BlockedButton size="sm" variant="secondary" reason={act.reason}>{act.label}</BlockedButton>}
          {openFeed && <Button asChild size="sm" variant="link"><Link href={monitorFeedHref(a.feed!.id)}>Open feed<Icon icon={ArrowRightIcon} /></Link></Button>}
        </div>
      )}
    </li>
  );
}

/**
 * Confirms a retry of a feed's failed dates (POST …/retry, one date after another): each failed batch is released and
 * the next run loads the date again. A failure stays in the dialog, naming the date; the dates before it are done.
 */
function RetryDialog({ r, onClose }: { r: Retry; onClose: () => void }) {
  const qc = useQueryClient();
  const [opener] = useState(activeElement);
  // the dates released so far: confirming again after a failure goes on from the one that failed
  const done = useRef(new Set<string>());
  const one = r.dates.length === 1;
  const what = one ? day(r.dates[0]!) : `${formatNumber(r.dates.length)} MIS dates`;
  return (
    <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) onClose(); }} auditFields={false} reasons={[]}
      onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(opener, document, { fallbacks: ['section[aria-label="Needs attention"]'] }); }}
      title={`Retry ${what}`}
      description={one
        ? `${r.feedName}: the failed load of ${day(r.dates[0]!)} is released, so the next run loads it again.`
        : `${r.feedName}: the failed loads of ${listText(r.dates.map(day))} are released, so the next run loads them again.`}
      impact={["Fix the cause in the message first, or the date fails again.", "To load sooner than the next run, start Run now on the feed's Schedule tab."]}
      actionLabel={r.label}
      onConfirm={async () => {
        let last = "";
        try {
          last = await retryEach(r.dates, done.current, async (date) =>
            (await api<{ message: string }>(feedUrl(r.feedId, "retry"), { method: "POST", body: JSON.stringify({ date }) })).message);
        } catch (e) {
          // the dates before it are released; the failure names the one that wasn't, and confirming again goes on from it
          if (e instanceof RetryStopped) throw one ? e.error : new Error(`${day(e.date)}: ${errorText(e.error)} The dates before it are released.`);
          throw e;
        } finally {
          await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
        }
        toast(one && last ? last : `Released ${what} of ${r.feedName}: the next run loads ${one ? "it" : "them"} again.`);
      }} />
  );
}
