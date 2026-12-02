"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import { BlockedButton, Facts, Field, FormFooter, FormSection, InputAffix, Panel, SettingsRow, StatusChip } from "@starterkit/ui/ds";
import { APP_TIME_ZONE_LABEL, formatDateTime } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, RemoveIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Select } from "@starterkit/ui/ui/select";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportFeedDto } from "@starterkit/shared/contracts/imports";
import { type Cron, describeCron, describeCrons, nextRuns, parseCron } from "@starterkit/shared/cron";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { feedUrl, saveSpec } from "./feed-api";
import { schedulerSwitch, schedulerSwitchChip } from "./import-model";
import { monitorFeedHref } from "./monitoring-model";
import { LeaveGuard } from "./leave-guard";
import { batchDateTerm, dueOnItsDate, type FeedKind } from "@starterkit/shared/import-files";

const MAX_CRONS = 5;
const DEFAULT_CRON = "30 6,8 * * *";

/** Common schedules: choosing one fills the first cron; its meaning shows under it. */
const COMMON = [
  { label: "06:30 and 08:30, as the earlier import job", cron: "30 6,8 * * *" },
  { label: "Once a day at 07:00", cron: "0 7 * * *" },
  { label: "Every 15 minutes, 06:00 to 09:45", cron: "*/15 6-9 * * *" },
  { label: "Every hour, Monday to Friday", cron: "0 * * * 1-5" },
] as const;

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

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
 * form like the other settings; the scheduler switch; and where its dates run now (its calendar in Monitoring).
 */
export function ScheduleTab({ feed }: { feed: ImportFeedDto }) {
  const manage = useAuth().can("import.manage");
  const savedCrons = feed.spec.schedule?.crons ?? null;
  return (
    <div className="grid gap-section">
      <ScheduleForm feed={feed} manage={manage} />
      <SchedulerSwitch feed={feed} manage={manage} savedCrons={savedCrons} />
      <RunPointer feed={feed} />
    </div>
  );
}

/** Why a "stuck after" value can't be saved, or null. */
export const stuckProblem = (max: string) => (/^\d+$/.test(max) && Number(max) >= 5 && Number(max) <= 240 ? null : "Use whole minutes from 5 to 240.");
/** Why a schedule can't be saved, or null (the wizard's Schedule step and the Schedule tab). */
export const scheduleProblem = (crons: readonly string[], max: string) => cronsProblem(crons) ?? stuckProblem(max);

/** When the feed runs (its crons, in words, with the next runs) and when a run counts as stuck, as two form sections. */
export function ScheduleFields({ crons, onCrons, max, onMax, schedulerOn, kind = "db_host", sameDay = false }: {
  crons: string[]; onCrons: (crons: string[]) => void; max: string; onMax: (max: string) => void; schedulerOn: boolean; kind?: FeedKind;
  /** A file feed due on its own File date (due.days 0): its runs take dates up to today. */
  sameDay?: boolean;
}) {
  const words = crons.map((c) => describeCron(c));
  const upcoming = cronsProblem(crons) ? [] : nextOf(crons, 4);
  // each cron keeps an id (React key and focus target) while crons come and go; a list set from outside (a reset,
  // a common schedule) of another length starts the ids again
  const [{ ids, seq }, setRows] = useState(() => ({ ids: crons.map((_, i) => i), seq: crons.length }));
  if (ids.length !== crons.length) setRows({ ids: crons.map((_, i) => seq + i), seq: seq + crons.length });
  const setIds = (next: number[], used = seq) => setRows({ ids: next, seq: used });
  // an error shows once its field was left, never while it is typed (field.tsx)
  const [left, setLeft] = useState<ReadonlySet<string>>(() => new Set());
  const leave = (k: string) => setLeft((l) => (l.has(k) ? l : new Set(l).add(k)));
  const focusCron = (id: number) => requestAnimationFrame(() => document.getElementById(`sch-cron-${id}`)?.focus());
  const add = () => { const id = seq; setIds([...ids, id], seq + 1); onCrons([...crons, "0 12 * * *"]); focusCron(id); };
  const remove = (i: number) => {
    const next = ids[i + 1] ?? ids[i - 1];
    setIds(ids.filter((_, j) => j !== i));
    onCrons(crons.filter((_, j) => j !== i));
    if (next !== undefined) focusCron(next);
  };
  return (
    <>
      <FormSection title="When it runs"
        description={`Each run loads every ${batchDateTerm(kind).lower} not imported yet, from the first one to ${sameDay ? "today (its file arrives on its own date)" : "yesterday"}, and the dates set to rerun. A run with nothing new only checks. Times are ${APP_TIME_ZONE_LABEL}.`}>
        <div className="grid gap-4">
          {crons.map((c, i) => (
            <div key={ids[i] ?? i} className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <Field id={`sch-cron-${ids[i] ?? i}`} label={crons.length > 1 ? `Cron ${i + 1}` : "Cron"} error={words[i]!.ok || !left.has(`c${ids[i]}`) ? undefined : words[i]!.text}
                  note={words[i]!.ok ? `${words[i]!.text}.` : undefined}
                  help={<>Five parts: minute, hour, day of the month, month, weekday (0 is Sunday). <span className="font-mono">*</span> is every value, <span className="font-mono">6,8</span> a list, <span className="font-mono">6-9</span> a range, <span className="font-mono">*/15</span> every 15. Runs are at least 5 minutes apart.</>}>
                  <Input id={`sch-cron-${ids[i] ?? i}`} value={c} onChange={(e) => onCrons(crons.map((x, j) => (j === i ? e.target.value : x)))} onBlur={() => leave(`c${ids[i]}`)} autoComplete="off" spellCheck={false} className="font-mono md:w-72" />
                </Field>
              </div>
              {crons.length > 1 && (
                <Button type="button" size="icon" variant="remove" className="mt-6" aria-label={`Remove cron ${i + 1}`} onClick={() => remove(i)}><Icon icon={RemoveIcon} /></Button>
              )}
            </div>
          ))}
          <div className="flex flex-wrap items-end gap-3">
              <Field id="sch-common" label="Common schedules" optional>
                <Select id="sch-common" value="" onChange={(e) => { if (e.target.value) onCrons([e.target.value, ...crons.slice(1)]); }} className="md:w-72">
                  <option value="">Choose one to fill the cron</option>
                  {COMMON.map((p) => <option key={p.cron} value={p.cron}>{p.label}</option>)}
                </Select>
              </Field>
              <BlockedButton type="button" variant="create" reason={crons.length >= MAX_CRONS ? `At most ${MAX_CRONS} crons.` : null}
                onClick={add}><Icon icon={AddIcon} />Add another cron</BlockedButton>
          </div>
          <Facts items={[
            // with several crons, what they make together (each cron's own words are under its field)
            ...(crons.length > 1 && !cronsProblem(crons) ? [{ label: "Together", value: `${describeCrons(crons).text} (${APP_TIME_ZONE_LABEL})` }] : []),
            { label: "Next runs", value: upcoming.length ? `${upcoming.map((at) => formatDateTime(at)).join(" · ")}${schedulerOn ? "" : " (once the scheduler is on)"}` : "–" }]} />
        </div>
      </FormSection>
      <FormSection title="When a run is stuck" description="Monitoring shows a run as stuck when it stops answering, or runs longer than this.">
        <Field id="sch-max" label="Stuck after" required error={left.has("max") ? stuckProblem(max) : null}
          note="A stuck run isn't stopped: Monitoring lets you release it. Next runs of the feed wait until it ends, since two runs of a feed never overlap.">
          <InputAffix id="sch-max" value={max} onChange={(e) => onMax(e.target.value)} onBlur={() => leave("max")} inputMode="numeric" suffix="minutes" className="w-36" />
        </Field>
      </FormSection>
    </>
  );
}

function ScheduleForm({ feed, manage }: { feed: ImportFeedDto; manage: boolean }) {
  const qc = useQueryClient();
  const initial = { crons: feed.spec.schedule?.crons ?? [DEFAULT_CRON], max: String(feed.spec.schedule?.maxMinutes ?? 30) };
  const [crons, setCrons] = useState<string[]>(initial.crons);
  const [max, setMax] = useState(initial.max);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // edited: the fields differ from what opened; changed: there is something to save (a feed without a schedule yet saves its default)
  const edited = JSON.stringify(crons) !== JSON.stringify(initial.crons) || max !== initial.max;
  const changed = !feed.spec.schedule || edited;
  const blocked = scheduleProblem(crons, max) ?? (changed ? null : "Nothing changed yet.");

  async function save(e: FormEvent) {
    e.preventDefault();
    if (blocked) return;
    setBusy(true);
    setError(null);
    try {
      await saveSpec(feed, { schedule: { crons: crons.map((c) => c.trim()), maxMinutes: Number(max) } });
      toast(`Saved. It runs ${lower(describeCrons(crons).text)} (${APP_TIME_ZONE_LABEL})${feed.schedulerOn ? "." : ", once the scheduler is on."}`);
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  }

  // a reader sees the schedule as text, never as fields they can't change (ui-standard §1a)
  if (!manage) {
    return (
      <Panel title="Schedule">
        <Facts items={[
          { label: "Runs", value: feed.spec.schedule ? `${describeCrons(initial.crons).text} (${APP_TIME_ZONE_LABEL})` : "Not set yet" },
          { label: "Stuck after", value: `${initial.max} minutes` },
        ]} />
      </Panel>
    );
  }
  return (
    <Panel bodyClassName="md:p-6">
      <form noValidate onSubmit={(e) => void save(e)} aria-label="Schedule">
        <fieldset disabled={busy} className="contents">
          <ScheduleFields crons={crons} onCrons={setCrons} max={max} onMax={setMax} schedulerOn={feed.schedulerOn} kind={feed.kind} sameDay={dueOnItsDate(feed.spec)} />
        </fieldset>
        {error && <p role="alert" className="mb-4 text-body-sm text-down-ink">{error}</p>}
          <FormFooter className="md:-mx-6 md:-mb-6 md:px-6"
            primary={<BlockedButton type="submit" reason={blocked} disabled={busy} aria-busy={busy || undefined}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save schedule</BlockedButton>}
            cancel={edited ? <Button type="button" variant="ghost" disabled={busy} onClick={() => { setCrons(initial.crons); setMax(initial.max); setError(null); }}>Discard changes</Button> : undefined} />
      </form>
      <LeaveGuard dirty={edited && !busy} what="the schedule" />
    </Panel>
  );
}

function SchedulerSwitch({ feed, manage, savedCrons }: { feed: ImportFeedDto; manage: boolean; savedCrons: string[] | null }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const when = lower(describeCrons(savedCrons ?? []).text);
  const reason = feed.schedulerOn ? null : feed.missing.length ? `Finish setup first: ${feed.missing.join(" ")}` : null;
  async function toggle() {
    await api(feedUrl(feed.id, "scheduler"), { method: "POST", body: JSON.stringify({ on: !feed.schedulerOn }) });
    toast(feed.schedulerOn ? "Turned the scheduler off. Nothing of this feed runs on its own now." : `Turned the scheduler on. It runs ${when} (${APP_TIME_ZONE_LABEL}).`);
    await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
  }
  return (
    <>
      <SettingsRow title="Scheduler"
        description={feed.schedulerOn ? `On: it runs ${when} (${APP_TIME_ZONE_LABEL}).` : "Off: nothing runs on its own. Its dates are still watched in Monitoring, and can still be run from there."}>
        <div className="flex shrink-0 items-center gap-3">
          <StatusChip {...schedulerSwitchChip(schedulerSwitch(feed.schedulerOn))} />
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
          description={feed.schedulerOn ? "Nothing of this feed runs on its own until it is turned on again." : `It runs ${when} (${APP_TIME_ZONE_LABEL}) and loads every pending ${batchDateTerm(feed.kind).lower} into ${feed.spec.table?.name}.`}
          impact={feed.schedulerOn ? ["Its dates are still watched in Monitoring.", "Its dates can still be run from Monitoring."]
            : ["If the earlier import job still loads this feed, turn its schedule off: both share the history, so nothing loads twice, but one is enough."]}
          actionLabel={feed.schedulerOn ? "Turn scheduler off" : "Turn scheduler on"} onConfirm={toggle} />
      )}
    </>
  );
}

/** Where a feed's dates run now (DEC-067): its page under Monitoring, where the dates are chosen on its calendar. */
function RunPointer({ feed }: { feed: ImportFeedDto }) {
  return (
    <Panel title="Run dates now">
      <p className="text-body-sm text-fg-2">
        Dates run from the feed&apos;s calendar in Monitoring: choose the {batchDateTerm(feed.kind).plural} there, and each is loaded, retried or read again as its state asks.{" "}
        <Link href={monitorFeedHref(feed.id)} className="font-medium text-fg underline">Run dates from Monitoring › {feed.name}</Link>
      </p>
    </Panel>
  );
}
