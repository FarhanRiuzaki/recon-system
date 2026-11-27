"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Checkbox, Field, Notice, Panel, StatusChip } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportFeedDto, ImportRunStartedDto } from "@starterkit/shared/contracts/imports";
import { RUN_TIME } from "@starterkit/shared/imports";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { statusChips } from "@/lib/shared/categories";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { feedUrl, misDate, saveSpec } from "./feed-api";
import { LeaveGuard } from "./leave-guard";

const onOff = statusChips<"on" | "off">({ on: ["on", "On"], off: ["off", "Off"] });

/**
 * The Schedule tab: the run times (Asia/Jakarta) and how long a run may take before it counts as stuck; the scheduler
 * switch (on needs a complete feed); Run now for a date range, a dry run or a forced reread.
 */
export function ScheduleTab({ feed }: { feed: ImportFeedDto }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const manage = can("import.manage");
  const initialTimes = feed.spec.schedule?.times.join(", ") ?? "06:30, 08:30";
  const initialMax = String(feed.spec.schedule?.maxMinutes ?? 30);
  const [times, setTimes] = useState(initialTimes);
  const [max, setMax] = useState(initialMax);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [from, setFrom] = useState(misDate());
  const [to, setTo] = useState(misDate());
  const [dryRun, setDryRun] = useState(true);
  const [force, setForce] = useState(false);
  const list = times.split(",").map((t) => t.trim()).filter(Boolean);
  const timesOk = list.length > 0 && list.every((t) => RUN_TIME.test(t)) && /^\d+$/.test(max);
  const dirty = times !== initialTimes || max !== initialMax;

  async function act(kind: string, fn: () => Promise<unknown>, done: string) {
    setBusy(kind);
    setError(null);
    try {
      await fn();
      toast(done);
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    } catch (e) {
      setError(errorText(e));
      if (kind === "scheduler") throw e;
    } finally {
      setBusy(null);
    }
  }
  const saveTimes = () => act("times", () => saveSpec(feed, { schedule: { times: list, maxMinutes: Number(max) } }), "Saved the schedule.");
  const toggle = () => act("scheduler", () => api(feedUrl(feed.id, "scheduler"), { method: "POST", body: JSON.stringify({ on: !feed.schedulerOn }) }),
    feed.schedulerOn ? "Turned the scheduler off." : "Turned the scheduler on.");
  const runNow = () => act("run", () => api<ImportRunStartedDto>(feedUrl(feed.id, "run"), { method: "POST", body: JSON.stringify({ from, to, dryRun, force }) }),
    `Queued a ${dryRun ? "dry run" : "run"} of ${from === to ? from : `${from} to ${to}`}. Its result shows in Monitor.`);

  return (
    <div className="grid gap-section">
      <Panel title="Scheduler" actions={<StatusChip {...onOff(feed.schedulerOn ? "on" : "off")} />}
        description={feed.schedulerOn ? "Runs on its own at its run times: every date from the first MIS date to yesterday not yet imported, plus dates set to rerun."
          : "Off: nothing runs on its own. Its dates are still watched in Monitoring."}>
        <div className="grid gap-4 p-4">
          {!feed.schedulerOn && feed.missing.length > 0 && <Notice>To turn it on, the feed still needs: {feed.missing.join(" ")}</Notice>}
          <div className="grid gap-4 md:grid-cols-2">
            <Field id="run-times" label="Run times" note="HH:MM, comma-separated. import-host ran at 06:30 and 08:30."><Input id="run-times" value={times} onChange={(e) => setTimes(e.target.value)} readOnly={!manage} /></Field>
            <Field id="run-max" label="Longest run" note="Minutes; a run past it shows as stuck."><Input id="run-max" value={max} onChange={(e) => setMax(e.target.value)} readOnly={!manage} inputMode="numeric" className="w-28" /></Field>
          </div>
          {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
          {manage && (
            <div className="flex flex-wrap gap-2">
              <Button disabled={!dirty || !timesOk || !!busy} aria-busy={busy === "times" || undefined} onClick={() => void saveTimes()}>{busy === "times" && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save schedule</Button>
              <Button variant={feed.schedulerOn ? "secondary" : "default"} disabled={!!busy || dirty || (!feed.schedulerOn && feed.missing.length > 0)} onClick={() => setConfirm(true)}>
                {feed.schedulerOn ? "Turn scheduler off" : "Turn scheduler on"}
              </Button>
            </div>
          )}
        </div>
      </Panel>
      {manage && (
        <Panel title="Run now" description="One run of the MIS dates from–to (at most 62). A dry run reads and checks everything and writes nothing to staging.">
          <div className="grid gap-4 p-4">
            <div className="flex flex-wrap items-end gap-3">
              <Field id="run-from" label="From"><Input id="run-from" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="md:w-44" /></Field>
              <Field id="run-to" label="To"><Input id="run-to" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="md:w-44" /></Field>
            </div>
            <Checkbox checked={dryRun} onToggle={() => setDryRun(!dryRun)} label="Dry run: write nothing" />
            <Checkbox checked={force} onToggle={() => setForce(!force)} label="Read imported dates again and replace their rows" />
            <div><Button variant="secondary" disabled={!!busy || !from || !to || from > to || feed.missing.some((m) => m !== "Set the run times.")} aria-busy={busy === "run" || undefined} onClick={() => void runNow()}>
              {busy === "run" && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{dryRun ? "Start dry run" : "Start run"}
            </Button></div>
          </div>
        </Panel>
      )}
      <LeaveGuard dirty={dirty && !busy} what="the schedule" />
      {confirm && (
        <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setConfirm(false); }} auditFields={false} reasons={[]} destructive={feed.schedulerOn}
          title={feed.schedulerOn ? `Turn off the scheduler of ${feed.name}` : `Turn on the scheduler of ${feed.name}`}
          description={feed.schedulerOn ? "Nothing of this feed runs on its own until it is turned on again." : `It runs at ${feed.spec.schedule?.times.join(" and ")} and loads every pending date into ${feed.spec.table?.name}.`}
          impact={feed.schedulerOn ? ["Its dates are still watched in Monitoring."] : ["If import-host still loads this feed, comment out its cron line: both share the history, so nothing loads twice, but one is enough."]}
          actionLabel={feed.schedulerOn ? "Turn scheduler off" : "Turn scheduler on"} onConfirm={toggle} />
      )}
    </div>
  );
}
