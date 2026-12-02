"use client";

import Link from "next/link";
import { useState } from "react";
import { EmptyState, Panel, StatusChip } from "@starterkit/ui/ds";
import { appDayStart, formatDate, formatNumber, formatRelative, plural } from "@starterkit/ui/lib/format";
import { cn } from "@starterkit/ui/lib/cn";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { ArrowRightIcon, SuccessIcon, WarningIcon } from "@starterkit/ui/ui/icons";
import type { ImportAttentionDto, ImportMonitoringDto } from "@starterkit/shared/contracts/imports";
import { ARRIVED_STATES } from "@starterkit/shared/imports";
import { ATTENTION_LEGEND, ATTENTION_SINCE, attentionChip } from "./import-model";
import { attentionHref, pathParts } from "./monitoring-model";

const day = (d: string) => formatDate(appDayStart(d));
/** Items shown before "Show all": the worst first, so the rest can wait a click. */
const FIRST = 6;

/**
 * "All 12 feeds are complete for 29 Nov." or, while some aren't due yet, how many are. Feeds whose latest dates differ
 * (a file feed due on its own File date: today) say "for their latest dates".
 */
export function completeText(m: Pick<ImportMonitoringDto, "summary" | "date">): string {
  const total = Object.values(m.summary).reduce((a, n) => a + n, 0);
  const arrived = ARRIVED_STATES.reduce((a, s) => a + (m.summary[s] ?? 0), 0);
  const of = m.date ? `for ${day(m.date)}` : total === 1 ? "for its latest date" : "for their latest dates";
  if (total === 0) return m.date ? `No feed is due for ${day(m.date)} yet.` : "No feed is due yet.";
  if (arrived === total) return total === 1 ? `The 1 feed is complete ${of}.` : `All ${formatNumber(total)} feeds are complete ${of}.`;
  return `${formatNumber(arrived)} of ${plural(total, "feed is", "feeds are")} complete ${of}; the others aren't due yet.`;
}

/**
 * Needs attention (spec §6.2): what to look at now, worst first as the API lists it, each with where it sits (Category ›
 * Recon › Feed), since when and the message. The panel only points (owner, 30 Nov): each item is one link to its feed's
 * page under Monitoring, its missing, failed or late dates already chosen on the calendar there, where the run, the
 * logs and Release are; a database refusing connections links to the Connections panel. The sidebar badge counts the
 * same list. Empty: every feed's latest date is in, or not due yet.
 */
export function AttentionPanel({ m }: { m: ImportMonitoringDto }) {
  const [all, setAll] = useState(false);
  const items = all ? m.attention : m.attention.slice(0, FIRST);
  return (
    <section aria-label="Needs attention" className="grid min-w-0">
      <Panel icon={WarningIcon} title="Needs attention" count={m.attention.length} legend={ATTENTION_LEGEND} className="h-full"
        description={m.attention.length ? "The worst first. Open an item to work on its feed; it clears on its own once its cause is gone." : undefined}>
        {m.attention.length === 0 ? (
          <EmptyState icon={SuccessIcon} title="Nothing needs attention" description={`${completeText(m)} Late, missing or failed dates and scheduler issues appear here.`} />
        ) : (
          <div className="grid gap-3">
            <ul className="-mx-2 grid gap-1">
              {items.map((a, i) => <AttentionItem key={`${a.kind}:${a.feed?.id ?? a.target ?? ""}:${i}`} a={a} />)}
            </ul>
            {m.attention.length > FIRST && (
              <div><Button type="button" variant="ghost" size="sm" aria-expanded={all} onClick={() => setAll(!all)}>
                {all ? "Show the first 6" : `Show all ${formatNumber(m.attention.length)} items`}
              </Button></div>
            )}
          </div>
        )}
      </Panel>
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

/** One item: its kind, path, message and since; the whole item is one link (its text is the link's name). */
function AttentionItem({ a }: { a: ImportAttentionDto }) {
  const href = attentionHref(a);
  const parts = pathParts(a.path);
  const since = ATTENTION_SINCE[a.kind];
  const body = <>
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <StatusChip {...attentionChip(a.kind)} interactive={href ? false : undefined} />
      {parts.length > 0 && <PathLine parts={parts} />}
    </span>
    <span className="text-body-sm wrap-anywhere text-fg-2">{a.message}</span>
    {since && a.since && <span className="text-caption text-fg-3">{since} {formatRelative(Date.parse(a.since))}</span>}
  </>;
  const box = "grid min-w-0 gap-1 rounded-md px-2 py-2.5";
  return (
    <li className="min-w-0">
      {href ? (
        <Link href={href} className={cn(box, "group hover:bg-tray focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary")}>
          {body}
          <span className="flex items-center gap-1 text-caption font-medium text-fg-2 group-hover:text-fg">
            {href.startsWith("#") ? "Show connections" : a.dates.length && href.includes("?") ? "Open the feed with these dates chosen" : "Open the feed"}<Icon icon={ArrowRightIcon} className="size-3.5" />
          </span>
        </Link>
      ) : <div className={box}>{body}</div>}
    </li>
  );
}
