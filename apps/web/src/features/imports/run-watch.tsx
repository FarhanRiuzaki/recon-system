"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { toast } from "@starterkit/ui/ui/toast";
import type { Page } from "@starterkit/shared/contracts/common";
import type { ImportRunDto } from "@starterkit/shared/contracts/imports";
import { api } from "@/lib/client/api";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { importMonitoring, latestRuns } from "@/lib/shared/queries-imports";
import { watchedRun } from "./monitoring-model";

/** A run started from this browser, followed until it ends: its feed and the job the API answered. */
export type RunWatch = { feedId: string; feedName: string; jobId: string; since: number };
/** How often a followed run's feed is read again, and how long it is followed before the screen says it still runs. */
const POLL_MS = 10_000;
const WATCH_MAX_MS = 30 * 60_000;

// One store for the session's followed runs, outside React: a run started on a feed's page is still followed on
// Monitoring, and the other way round (each page renders <RunWatchers />).
const watches = new Map<string, RunWatch>();
let list: RunWatch[] = [];
const listeners = new Set<() => void>();
const emit = () => { list = [...watches.values()]; for (const l of listeners) l(); };
const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };
const NONE: RunWatch[] = [];

/** Follows the run of job `jobId` just queued on `feedId` (a newer one replaces the older one). */
export function watchRun(feedId: string, feedName: string, jobId: string) { watches.set(feedId, { feedId, feedName, jobId, since: Date.now() }); emit(); }
const unwatch = (feedId: string) => { if (watches.delete(feedId)) emit(); };

/** Every run this session follows. */
export const useRunWatches = () => useSyncExternalStore(subscribe, () => list, () => NONE);

/**
 * The followed run of `feedId` as it stands: `queued` (no run row of its job yet: it waits for the worker, or for a run
 * of the feed under way), `running`, or null when none is followed. A trigger shows it (pending, and why a second waits).
 */
export function useRunPhase(feedId: string): "queued" | "running" | null {
  const w = useRunWatches().find((x) => x.feedId === feedId);
  const { key, url } = latestRuns(feedId);
  const q = useQuery({ queryKey: key, queryFn: () => api<Page<ImportRunDto>>(url), enabled: !!w });
  if (!w) return null;
  return watchedRun(q.data?.items, w.jobId)?.status === "running" ? "running" : "queued";
}

/** Why a second run of a feed waits while one is followed. */
export const RUN_UNDER_WAY = "A run of this feed is under way. This page follows it, and you can run more dates once it ends.";

/**
 * Follows one run by its job: the feed's newest runs every 10 s (its Runs log's own read); Monitoring's reads again
 * only when the run starts, moves on (its dates) and ends; its result as a toast. Past 30 minutes it stops following and
 * says where the result will be.
 */
function RunWatcher({ w }: { w: RunWatch }) {
  const qc = useQueryClient();
  const { key, url } = latestRuns(w.feedId);
  const q = useQuery({ queryKey: key, queryFn: () => api<Page<ImportRunDto>>(url), refetchInterval: POLL_MS });
  const run = watchedRun(q.data?.items, w.jobId);
  const ended = !!run && run.status !== "running";
  const step = run ? `${run.status}:${run.dates}` : "";
  useEffect(() => {
    if (step) void qc.invalidateQueries({ queryKey: [IMPORTS_KEY[0], importMonitoring.key[1]] });
  }, [step, qc]);
  useEffect(() => {
    if (ended) {
      const text = `${w.feedName}: ${run.message ?? "the run ended."}`;
      if (run.status === "done") toast(text); else toast.error(text);
      unwatch(w.feedId);
      void qc.invalidateQueries({ queryKey: IMPORTS_KEY });
      return;
    }
    const t = setTimeout(() => {
      toast(`${w.feedName}: the run is still going. Its result shows in the feed's Runs log when it ends.`);
      unwatch(w.feedId);
    }, Math.max(0, w.since + WATCH_MAX_MS - Date.now()));
    return () => clearTimeout(t);
  }, [ended, run, w, qc]);
  return null;
}

/** The followed runs' pollers: rendered once by each page that starts runs (a feed's page, Monitoring). */
export function RunWatchers() {
  return <>{useRunWatches().map((w) => <RunWatcher key={`${w.feedId}:${w.jobId}`} w={w} />)}</>;
}
