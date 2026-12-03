"use client";

import { useEffect, useState } from "react";
import { Field, Progress, StatTile, StatTiles, StatTileSkeletons } from "@starterkit/ui/ds";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { appDate, formatDateTime, formatNumber } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { RefreshIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import type { SourceCountDto, SourceCountStateDto, SourceSpec } from "@starterkit/shared/contracts/sources";
import { COUNT_KEEP_HOURS } from "@starterkit/shared/lookups";
import { api, errorText } from "@/lib/client/api";
import { sourceApi } from "../use-sources";
import { COUNT_NOTE, countProgress, counting, funnelSentence, funnelSteps } from "./count-model";

/** How often a running count is asked again. */
const POLL_MS = 2000;

/**
 * Count all rows (owner, 3 Dec 2026), under Test on the sample: how the source's rows narrow over all its data, counted
 * on the server (the table, the query, each lookup in order, what is kept), while the sample rows stay Test on the
 * sample's. A count runs in the background: its progress shows here, and someone who leaves finds the result when they
 * come back (kept COUNT_KEEP_HOURS). Five states: loading (the tiles' shape), empty (until a first count), error (with
 * Try again), stale (a count running or failed over the last one done) and data.
 */
export function CountPanel({ spaceId, sourceId, versionId, spec, businessDate }: {
  spaceId: string; sourceId: string; versionId: string;
  /** The spec as edited: the count runs over it (checked like a save). */
  spec: SourceSpec;
  /** The preview's business date (a snapshot's default). */
  businessDate: string;
}) {
  const snapshot = spec.input.kind === "db_snapshot";
  const url = sourceApi(spaceId, sourceId, `/versions/${encodeURIComponent(versionId)}/count`);
  const [state, setState] = useState<SourceCountStateDto | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // a snapshot's query reads one date: today's (Asia/Jakarta) unless the preview has one
  const [date, setDate] = useState(() => (snapshot ? businessDate || appDate(Date.now()) : ""));
  /** Bumped to read the count again (a running count's poll, Try again). */
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let gone = false;
    api<SourceCountStateDto>(url)
      .then((s) => { if (!gone) { setState(s); setReadError(null); } })
      .catch((e: unknown) => { if (!gone) setReadError(errorText(e)); });
    return () => { gone = true; };
  }, [url, tick]);

  // a count that runs is read again every POLL_MS until it is done or failed
  const running = counting(state?.latest);
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(() => setTick((n) => n + 1), POLL_MS);
    return () => clearTimeout(t);
  }, [running, state]);

  const start = async () => {
    setStarting(true);
    setStartError(null);
    try {
      const made = await api<SourceCountDto>(url, { method: "POST", body: JSON.stringify({ spec, ...(date ? { businessDate: date } : {}) }) });
      // the last one done stays on screen while the new one counts
      setState((s) => ({ latest: made, previous: s?.latest?.status === "done" ? s.latest : (s?.previous ?? null) }));
    } catch (e) {
      setStartError(errorText(e));
    } finally {
      setStarting(false);
    }
  };

  const latest = state?.latest ?? null;
  const shown = latest?.status === "done" ? latest : (state?.previous ?? null);
  const loading = useDelayedFlag(state === null && !readError);
  const busy = useDelayedFlag(running && !!shown);
  const progress = running && latest ? countProgress(latest) : null;
  const steps = shown?.funnel ? funnelSteps(shown.funnel) : [];

  return (
    <section aria-labelledby="src-lookups-count" className="grid gap-3 border-t border-line pt-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <h3 id="src-lookups-count" className="text-title-3 text-fg">All rows</h3>
          <p className="text-body-sm text-fg-2">{COUNT_NOTE}</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-full sm:w-44">
            <Field id="src-lookups-count-date" label="Business date" optional={!snapshot} note={snapshot ? undefined : "Empty: every date"}>
              <Input id="src-lookups-count-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
          </div>
          <Button type="button" variant="secondary" disabled={starting || running || (snapshot && !date)} aria-busy={starting || running || undefined} onClick={() => void start()}
            title={running ? "A count is running. Its result shows here when it is done." : snapshot && !date ? "Choose the business date the query reads." : undefined}>
            {(starting || running) && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{latest ? "Count again" : "Count all rows"}
          </Button>
        </div>
      </div>
      {startError && <p role="alert" className="text-body-sm text-down-ink">{startError}</p>}
      {readError && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-body-sm text-down-ink">{readError}</p>
          <Button type="button" variant="secondary" size="sm" onClick={() => { setReadError(null); setTick((n) => n + 1); }}><Icon icon={RefreshIcon} />Try again</Button>
        </div>
      )}
      {loading && <div aria-busy="true"><StatTiles className="md:grid-cols-3 lg:grid-flow-row lg:grid-cols-4"><StatTileSkeletons count={4} progress /></StatTiles></div>}
      {state && !latest && !readError && (
        <p className="text-body-sm text-fg-2">Count all rows to see how the source&rsquo;s rows narrow over all its data: the table, the query, each lookup and what is kept. The result stays here for {COUNT_KEEP_HOURS} hours.</p>
      )}
      {progress && (
        <div role="status" className="grid gap-1">
          <Progress label="Counting all rows" value={progress.value} max={progress.max} valueText={progress.text} />
          <p className="text-caption text-fg-3">Runs on the server: you can leave this page and come back.</p>
        </div>
      )}
      {latest?.status === "failed" && <p role="alert" className="text-body-sm text-down-ink">{latest.error}</p>}
      {shown?.funnel && (
        <div aria-busy={busy || undefined} className={busy ? "grid gap-3 opacity-60 transition-opacity duration-(--dur-fast)" : "grid gap-3"}>
          <p role={running ? undefined : "status"} className="text-body text-fg">{funnelSentence(shown.funnel)}.</p>
          <StatTiles className="md:grid-cols-3 lg:grid-flow-row lg:grid-cols-4">
            {steps.map((s) => <StatTile key={s.key} label={s.label} value={formatNumber(s.value)} progress={s.share} caption={s.caption} />)}
          </StatTiles>
          {shown.funnel.tableNote && <p className="text-caption text-fg-3">Rows in the table aren&rsquo;t counted: {lowerFirst(shown.funnel.tableNote)}</p>}
          <p className="text-caption text-fg-3">
            {shown !== latest ? "The last count that finished: " : "Counted "}
            {shown.finishedAt ? formatDateTime(Date.parse(shown.finishedAt)) : ""}{shown.startedBy ? ` by ${shown.startedBy}` : ""}, on the lookups as they were then. Count again after changing them.
          </p>
        </div>
      )}
    </section>
  );
}

const lowerFirst = (s: string) => (s ? s[0]!.toLowerCase() + s.slice(1) : s);
