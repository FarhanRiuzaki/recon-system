"use client";

import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { BlockedButton, Facts, Field, FormFooter, FormSection, InputAffix, Panel, SettingsRow, StatusChip, SwitchRow } from "@starterkit/ui/ds";
import { APP_TIME_ZONE_LABEL, formatDateTime } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, RemoveIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Select } from "@starterkit/ui/ui/select";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportFeedDto, ImportRunStartedDto } from "@starterkit/shared/contracts/imports";
import { type Cron, describeCron, nextRuns, parseCron } from "@starterkit/shared/cron";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { statusChips } from "@/lib/shared/categories";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { feedUrl, misDate, saveSpec } from "./feed-api";
import { LeaveGuard } from "./leave-guard";

const onOff = statusChips<"on" | "off">({ on: ["on", "On"], off: ["off", "Off"] });
const MAX_CRONS = 5;
const RUN_DAYS_MAX = 62;
const DEFAULT_CRON = "30 6,8 * * *";

/** Common schedules: choosing one fills the first cron; its meaning shows under it. */
const COMMON = [
  { label: "06:30 and 08:30, as import-host", cron: "30 6,8 * * *" },
  { label: "Once a day at 07:00", cron: "0 7 * * *" },
  { label: "Every 15 minutes, 06:00 to 09:45", cron: "*/15 6-9 * * *" },
  { label: "Every hour, Monday to Friday", cron: "0 * * * 1-5" },
] as const;

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;

/** The crons together, as the scheduler runs them: the next `count` runs, each once. */
function nextOf(crons: readonly string[], count: number): number[] {
  const parsed = crons.map((c) => parseCron(c)).filter((c): c is Cron => typeof c !== "string");
  return [...new Set(parsed.flatMap((c) => nextRuns(c, Date.now(), count)))].sort((a, b) => a - b).slice(0, count);
}

/** Why a set of crons can't be saved, or null. */
function cronsProblem(crons: readonly string[]): string | null {
  const bad = crons.findIndex((c) => !describeCron(c).ok);
  if (bad >= 0) return crons.length > 1 ? `Fix cron ${bad + 1} first.` : "Fix the cron first.";
  return new Set(crons.map((c) => c.trim())).size === crons.length ? null : "Two crons are the same: remove one.";
}

/**
 * The Schedule tab (owner 27 Nov: a cron, with what it means): when the feed runs and when a run counts as stuck, as a
 * form like the other settings; the scheduler switch; Run now, a one-off run of chosen MIS dates, each option explained.
 */
export function ScheduleTab({ feed }: { feed: ImportFeedDto }) {
  const manage = useAuth().can("import.manage");
  const savedCrons = feed.spec.schedule?.crons ?? null;
  return (
    <div className="grid gap-section">
      <ScheduleForm feed={feed} manage={manage} />
      <SchedulerSwitch feed={feed} manage={manage} savedCrons={savedCrons} />
      {manage && <RunNow feed={feed} />}
    </div>
  );
}

function ScheduleForm({ feed, manage }: { feed: ImportFeedDto; manage: boolean }) {
  const qc = useQueryClient();
  const initial = { crons: feed.spec.schedule?.crons ?? [DEFAULT_CRON], max: String(feed.spec.schedule?.maxMinutes ?? 30) };
  const [crons, setCrons] = useState<string[]>(initial.crons);
  const [max, setMax] = useState(initial.max);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const words = crons.map((c) => describeCron(c));
  const maxProblem = /^\d+$/.test(max) && Number(max) >= 5 && Number(max) <= 240 ? null : "Use whole minutes from 5 to 240.";
  const changed = !feed.spec.schedule || JSON.stringify(crons) !== JSON.stringify(initial.crons) || max !== initial.max;
  const blocked = cronsProblem(crons) ?? maxProblem ?? (changed ? null : "Nothing changed yet.");
  const upcoming = cronsProblem(crons) ? [] : nextOf(crons, 4);
  const edit = (i: number, v: string) => setCrons((cs) => cs.map((c, j) => (j === i ? v : c)));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (blocked) return;
    setBusy(true);
    setError(null);
    try {
      await saveSpec(feed, { schedule: { crons: crons.map((c) => c.trim()), maxMinutes: Number(max) } });
      toast(`Saved. It runs ${words.map((w) => lower(w.text)).join("; ")} (${APP_TIME_ZONE_LABEL})${feed.schedulerOn ? "." : ", once the scheduler is on."}`);
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel bodyClassName="md:p-6">
      <form noValidate onSubmit={(e) => void save(e)} aria-label="Schedule">
        <fieldset disabled={busy || !manage} className="contents">
          <FormSection title="When it runs"
            description={`Each run loads every MIS date not imported yet, from the first MIS date to yesterday, and the dates set to rerun. A run with nothing new only checks. Times are ${APP_TIME_ZONE_LABEL}.`}>
            <div className="grid gap-4">
              {crons.map((c, i) => (
                <div key={i} className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <Field id={`sch-cron-${i}`} label={crons.length > 1 ? `Cron ${i + 1}` : "Cron"} error={words[i]!.ok ? undefined : words[i]!.text}
                      note={words[i]!.ok ? `${words[i]!.text}.` : undefined}
                      help={<>Five parts: minute, hour, day of the month, month, weekday (0 is Sunday). <span className="font-mono">*</span> is every value, <span className="font-mono">6,8</span> a list, <span className="font-mono">6-9</span> a range, <span className="font-mono">*/15</span> every 15. Runs are at least 5 minutes apart.</>}>
                      <Input id={`sch-cron-${i}`} value={c} onChange={(e) => edit(i, e.target.value)} readOnly={!manage} autoComplete="off" spellCheck={false} className="font-mono md:w-72" />
                    </Field>
                  </div>
                  {manage && crons.length > 1 && (
                    <Button type="button" size="icon" variant="remove" className="mt-6" aria-label={`Remove cron ${i + 1}`} onClick={() => setCrons((cs) => cs.filter((_, j) => j !== i))}><Icon icon={RemoveIcon} /></Button>
                  )}
                </div>
              ))}
              {manage && (
                <div className="flex flex-wrap items-end gap-3">
                  <Field id="sch-common" label="Common schedules" optional>
                    <Select id="sch-common" value="" onChange={(e) => { if (e.target.value) setCrons([e.target.value, ...crons.slice(1)]); }} className="md:w-72">
                      <option value="">Choose one to fill the cron</option>
                      {COMMON.map((p) => <option key={p.cron} value={p.cron}>{p.label}</option>)}
                    </Select>
                  </Field>
                  <BlockedButton type="button" variant="create" reason={crons.length >= MAX_CRONS ? `At most ${MAX_CRONS} crons.` : null}
                    onClick={() => setCrons((cs) => [...cs, "0 12 * * *"])}><Icon icon={AddIcon} />Add another cron</BlockedButton>
                </div>
              )}
              <Facts items={[{ label: "Next runs", value: upcoming.length ? `${upcoming.map((at) => formatDateTime(at)).join(" · ")}${feed.schedulerOn ? "" : " (once the scheduler is on)"}` : "—" }]} />
            </div>
          </FormSection>
          <FormSection title="When a run is stuck" description="Monitoring shows a run as stuck when it stops answering, or runs longer than this.">
            <Field id="sch-max" label="Stuck after" required error={maxProblem}
              note="A stuck run isn't stopped: Monitoring lets you release it. Next runs of the feed wait until it ends, since two runs of a feed never overlap.">
              <InputAffix id="sch-max" value={max} onChange={(e) => setMax(e.target.value)} readOnly={!manage} inputMode="numeric" suffix="minutes" className="w-36" />
            </Field>
          </FormSection>
        </fieldset>
        {manage && <>
          {error && <p role="alert" className="mb-4 text-body-sm text-down-ink">{error}</p>}
          <FormFooter className="md:-mx-6 md:-mb-6 md:px-6"
            primary={<BlockedButton type="submit" reason={blocked} disabled={busy} aria-busy={busy || undefined}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save schedule</BlockedButton>}
            cancel={changed && feed.spec.schedule ? <Button type="button" variant="ghost" disabled={busy} onClick={() => { setCrons(initial.crons); setMax(initial.max); setError(null); }}>Discard changes</Button> : undefined} />
        </>}
      </form>
      <LeaveGuard dirty={manage && changed && !!feed.spec.schedule && !busy} what="the schedule" />
    </Panel>
  );
}

function SchedulerSwitch({ feed, manage, savedCrons }: { feed: ImportFeedDto; manage: boolean; savedCrons: string[] | null }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const when = (savedCrons ?? []).map((c) => lower(describeCron(c).text)).join("; ");
  const reason = feed.schedulerOn ? null : feed.missing.length ? `Finish setup first: ${feed.missing.join(" ")}` : null;
  async function toggle() {
    await api(feedUrl(feed.id, "scheduler"), { method: "POST", body: JSON.stringify({ on: !feed.schedulerOn }) });
    toast(feed.schedulerOn ? "Turned the scheduler off. Nothing of this feed runs on its own now." : `Turned the scheduler on. It runs ${when} (${APP_TIME_ZONE_LABEL}).`);
    await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
  }
  return (
    <>
      <SettingsRow title="Scheduler"
        description={feed.schedulerOn ? `On: it runs ${when} (${APP_TIME_ZONE_LABEL}).` : "Off: nothing runs on its own. Its dates are still watched in Monitoring, and Run now still works."}>
        <div className="flex shrink-0 items-center gap-3">
          <StatusChip {...onOff(feed.schedulerOn ? "on" : "off")} />
          {manage && (
            <BlockedButton variant={feed.schedulerOn ? "caution" : "secondary"} reason={reason} onClick={() => setConfirm(true)}>
              {feed.schedulerOn ? "Turn scheduler off" : "Turn scheduler on"}
            </BlockedButton>
          )}
        </div>
      </SettingsRow>
      {confirm && (
        <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setConfirm(false); }} auditFields={false} reasons={[]} destructive={feed.schedulerOn}
          title={feed.schedulerOn ? `Turn off the scheduler of ${feed.name}` : `Turn on the scheduler of ${feed.name}`}
          description={feed.schedulerOn ? "Nothing of this feed runs on its own until it is turned on again." : `It runs ${when} (${APP_TIME_ZONE_LABEL}) and loads every pending MIS date into ${feed.spec.table?.name}.`}
          impact={feed.schedulerOn ? ["Its dates are still watched in Monitoring.", "Run now still works."]
            : ["If import-host still loads this feed, comment out its cron line: both share the history, so nothing loads twice, but one is enough."]}
          actionLabel={feed.schedulerOn ? "Turn scheduler off" : "Turn scheduler on"} onConfirm={toggle} />
      )}
    </>
  );
}

function RunNow({ feed }: { feed: ImportFeedDto }) {
  const qc = useQueryClient();
  const [from, setFrom] = useState(misDate());
  const [to, setTo] = useState(misDate());
  const [dryRun, setDryRun] = useState(true);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const setup = feed.missing.filter((m) => !/^Set when it runs/.test(m));
  const days = from && to ? daysBetween(from, to) : 0;
  const range = from === to ? from : `${from} to ${to}`;
  const blocked = setup.length ? `Finish setup first: ${setup.join(" ")}`
    : !from || !to ? "Choose both MIS dates."
    : from > to ? "The first MIS date is after the last."
    : days > RUN_DAYS_MAX ? `At most ${RUN_DAYS_MAX} MIS dates at once; this range has ${days}.` : null;

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<ImportRunStartedDto>(feedUrl(feed.id, "run"), { method: "POST", body: JSON.stringify({ from, to, dryRun, force }) });
      toast(`Queued a ${dryRun ? "dry run" : "run"} of ${r.dates.length === 1 ? r.dates[0] : `${r.dates.length} MIS dates`}. Its result shows in Monitoring, under this feed's runs.`);
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    } catch (x) {
      setError(errorText(x));
      throw x;
    } finally {
      setBusy(false);
    }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (blocked) return;
    // a real run that replaces imported rows is asked first; the others start at once
    if (force && !dryRun) setConfirm(true);
    else void start().catch(() => {});
  };

  return (
    <Panel title="Run now" bodyClassName="md:p-6"
      description="One run, now, of the MIS dates you choose, whether the scheduler is on or off: to load a date by hand, catch up a range, or check the feed before turning the scheduler on. It runs in the background.">
      <form noValidate onSubmit={submit} aria-label="Run now" className="grid gap-5">
        <fieldset disabled={busy} className="contents">
          <div className="grid gap-4 md:grid-cols-2">
            <Field id="run-from" label="From MIS date" required><Input id="run-from" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field id="run-to" label="To MIS date" required note={`At most ${RUN_DAYS_MAX} MIS dates.`}><Input id="run-to" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
          <div className="grid gap-3">
            <SwitchRow label="Dry run" checked={dryRun} onChange={setDryRun}
              description="Reads each MIS date from the DWH, maps and checks every row and reports what it would load, but writes nothing to the staging table or its history. Turn off to load." />
            <SwitchRow label="Read imported dates again" checked={force} onChange={setForce}
              description="A MIS date already imported is normally skipped. On, it is read from the DWH again and its rows are replaced, like Rerun in Monitoring. Only for a date the DWH changed." />
          </div>
        </fieldset>
        {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
        <FormFooter className="md:-mx-6 md:-mb-6 md:px-6"
          primary={<BlockedButton type="submit" variant="secondary" reason={blocked} disabled={busy} aria-busy={busy || undefined}>
            {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{dryRun ? "Start dry run" : "Start run"}
          </BlockedButton>} />
      </form>
      {confirm && (
        <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setConfirm(false); }} auditFields={false} reasons={[]} destructive
          title={`Read ${range} again`} description={`The imported rows of ${range} in ${feed.spec.table?.name} are replaced by what the DWH has now.`}
          impact={["Rows the DWH no longer has are removed from the staging table.", "A MIS date not imported yet is loaded as usual."]}
          actionLabel="Start run" onConfirm={start} />
      )}
    </Panel>
  );
}
