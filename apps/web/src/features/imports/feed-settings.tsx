"use client";

// A feed's settings as fields, one implementation for the New feed wizard and the Settings tab (same rules, same words):
// its name, the batch dates it keeps complete (a host feed's MIS dates, a file feed's File dates: batchDateTerm) and when
// one is due (a file feed: N days after its File date, 0 = the same day), and how its batches are named in the staging history.
import { Field, InputAffix, TimeInput, type useForm } from "@starterkit/ui/ds";
import { rules, type Rule, type Schema } from "@starterkit/ui/lib/validate";
import { Input } from "@starterkit/ui/ui/input";
import type { ImportFeedDto, ImportFeedSpec } from "@starterkit/shared/contracts/imports";
import { batchDateTerm, FILE_DUE_DAYS_DEFAULT, FILE_DUE_DAYS_MAX, FILE_DUE_DAYS_MIN } from "@starterkit/shared/import-files";
import { BATCH_PREFIX, HISTORY_SOURCE, RUN_TIME } from "@starterkit/shared/imports";

export type SettingsValues = { name: string; historySource: string; batchPrefix: string; startDate: string; dueTime: string; graceMinutes: string; dueDays: string };
type Form = ReturnType<typeof useForm<SettingsValues>>;

/** The batch prefix of host feeds (a batch is <prefix>:<MIS date>). */
export const HOST_BATCH_PREFIX = "HISTORY_TLHIST";
const pattern = (re: RegExp, message: string): Rule => (value) => (typeof value === "string" && value !== "" && !re.test(value.trim()) ? message : null);
const minutes: Rule = (value) => (typeof value === "string" && value !== "" && (!/^\d{1,3}$/.test(value.trim()) || Number(value) > 720) ? "Use whole minutes, 0 to 720." : null);
const dueDays: Rule = (value) => (typeof value === "string" && (!/^\d$/.test(value.trim()) || Number(value) < FILE_DUE_DAYS_MIN || Number(value) > FILE_DUE_DAYS_MAX)
  ? `Use whole days, ${FILE_DUE_DAYS_MIN} to ${FILE_DUE_DAYS_MAX}.` : null);

export const SETTINGS_SCHEMA: Schema<SettingsValues> = {
  name: [rules.required("Enter a name for the feed."), rules.maxLength(100)],
  historySource: [rules.required("Enter the history source."), pattern(HISTORY_SOURCE, "Use upper case letters, digits and _, starting with a letter, such as KAI_TLHIST.")],
  batchPrefix: [rules.required("Enter the batch prefix."), pattern(BATCH_PREFIX, `Use upper case letters, digits and _, such as ${HOST_BATCH_PREFIX}.`)],
  startDate: [rules.required("Choose the first date the feed keeps complete.")],
  dueTime: [rules.required("Enter the due time."), pattern(RUN_TIME, "Use the 24-hour clock, such as 06:30.")],
  graceMinutes: [rules.required("Enter the grace in minutes."), minutes],
  dueDays: [dueDays],
};
/** The fields' labels, the batch date named for the feed's kind. */
export const settingsLabels = (kind: ImportFeedSpec["kind"]): Record<keyof SettingsValues, string> => ({
  name: "Name", historySource: "History source", batchPrefix: "Batch prefix", startDate: `First ${batchDateTerm(kind).lower}`, dueTime: "Due time", graceMinutes: "Grace", dueDays: "Due day",
});
export const SETTINGS_LABELS = settingsLabels("db_host");

export const settingsOf = (f?: ImportFeedDto): SettingsValues => ({
  // a file feed's batches are keyed by their file and date (no prefix): the field keeps the host's, unseen
  name: f?.name ?? "", historySource: f?.spec.historySource ?? "", batchPrefix: f?.spec.kind === "db_host" ? f.spec.batchPrefix : HOST_BATCH_PREFIX,
  startDate: f?.spec.startDate ?? "", dueTime: f?.spec.due.time ?? "06:30", graceMinutes: String(f?.spec.due.graceMinutes ?? 30),
  dueDays: String(f?.spec.kind === "file" ? f.spec.due.days : FILE_DUE_DAYS_DEFAULT),
});

/** The spec with these settings, the rest of `base` kept as it is (a file feed has no batch prefix). */
export const withSettings = <S extends ImportFeedSpec>(base: S, v: SettingsValues): S => ({
  ...base, historySource: v.historySource.trim(), ...(base.kind === "db_host" ? { batchPrefix: v.batchPrefix.trim() } : {}), startDate: v.startDate,
  due: { time: v.dueTime.trim(), graceMinutes: Number(v.graceMinutes), ...(base.kind === "file" ? { days: Number(v.dueDays) } : {}) },
});

export function NameField({ f }: { f: Form }) {
  return (
    <Field id={f.id("name")} label="Name" required note="Unique across feeds, such as KAI host." error={f.error("name")}>
      <Input {...f.text("name")} autoComplete="off" className="md:w-96" />
    </Field>
  );
}

/**
 * The first batch date, and when a batch date is due (late or missing after it): a host feed's MIS date the next day, a
 * file feed's File date N days after it, or on the File date itself (0: its dates then run up to today, not yesterday).
 */
export function DateFields({ f, kind = "db_host" }: { f: Form; kind?: ImportFeedSpec["kind"] }) {
  const term = batchDateTerm(kind);
  const raw = f.values.dueDays.trim();
  const days = kind === "file" && /^\d$/.test(raw) ? Number(raw) : 1;
  const when = days === 0 ? "on D itself, the same day as its File date" : `on D + ${days}`;
  const newest = days === 0 ? "today" : "yesterday";
  return (
    <>
      <Field id={f.id("startDate")} label={`First ${term.lower}`} required error={f.error("startDate")}
        note={`The first date the feed keeps complete. Monitoring watches every date from it to ${newest}; earlier dates are never read.`}>
        <Input {...f.text("startDate")} type="date" className="md:w-44" />
      </Field>
      <div className="grid gap-4 md:grid-cols-3">
        {kind === "file" && (
          <Field id={f.id("dueDays")} label="Due day" required error={f.error("dueDays")} note={`Days after the File date the file is due, ${FILE_DUE_DAYS_MIN} to ${FILE_DUE_DAYS_MAX}: 1 when the file of D arrives on D + 1; 0 when it arrives the same day as its File date (its dates then run up to today).`}>
            <InputAffix {...f.text("dueDays")} inputMode="numeric" suffix="days" className="md:w-36" />
          </Field>
        )}
        <Field id={f.id("dueTime")} label="Due time" required note={`${term.label} D should be loaded by this time ${when}.`} error={f.error("dueTime")}>
          <TimeInput {...f.text("dueTime")} className="md:w-36" />
        </Field>
        <Field id={f.id("graceMinutes")} label="Grace" required error={f.error("graceMinutes")}
          note="After the due time and grace, a date not loaded shows as Missing; one loaded later shows as Late.">
          <InputAffix {...f.text("graceMinutes")} inputMode="numeric" suffix="minutes" className="md:w-36" />
        </Field>
      </div>
    </>
  );
}

/**
 * How the feed's batches are named in the staging history (the API refuses a change once history has a batch of them).
 * A file feed's batch is its file, named as on the server: no batch prefix.
 */
export function HistoryFields({ f, kind = "db_host" }: { f: Form; kind?: ImportFeedSpec["kind"] }) {
  return (
    <>
      <Field id={f.id("historySource")} label="History source" required error={f.error("historySource")}
        note={kind === "file"
          ? "How this feed's files are named in the staging history. For a biller the earlier import job (import-biller) already loads, use the name it writes, such as KAI_BILLER, so the dates it loaded count as loaded. It can't change once the history has a file of it."
          : "How this feed's batches are named in the staging history. For a biller already loaded by the earlier import job, use the name it writes, such as KAI_TLHIST, so its history continues. It can't change once the history has a batch of it."}>
        <Input {...f.text("historySource")} autoComplete="off" spellCheck={false} className="font-mono md:w-72" />
      </Field>
      {kind === "db_host" && <Field id={f.id("batchPrefix")} label="Batch prefix" required error={f.error("batchPrefix")}
        note={`A batch is named <prefix>:<MIS date>. Host feeds use ${HOST_BATCH_PREFIX}.`}>
        <Input {...f.text("batchPrefix")} autoComplete="off" spellCheck={false} className="font-mono md:w-72" />
      </Field>}
    </>
  );
}
