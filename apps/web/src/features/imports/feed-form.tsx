"use client";

import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { BlockedButton, ErrorSummary, FormFooter, FormSection, Panel, RequiredNote, useForm } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportFeedDto } from "@starterkit/shared/contracts/imports";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { api, errorText } from "@/lib/client/api";
import { useLeaveGuard } from "@/lib/client/use-leave-guard";
import { feedUrl } from "./feed-api";
import { DateFields, HistoryFields, NameField, SETTINGS_SCHEMA, settingsLabels, type SettingsValues, settingsOf, withSettings } from "./feed-settings";
import { IMPORTS_KEY } from "./use-imports";

/**
 * The Settings tab's form (import.manage): the feed's name, the MIS dates it keeps complete and when one is due, and how
 * its batches are named in history, in the sections of the house form; the rest of the spec is kept as it is.
 */
export function FeedForm({ feed }: { feed: ImportFeedDto }) {
  const qc = useQueryClient();
  const initial = settingsOf(feed);
  const f = useForm<SettingsValues>({ initial, schema: SETTINGS_SCHEMA, idPrefix: "feed" });
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = (Object.keys(initial) as (keyof SettingsValues)[]).some((k) => f.values[k] !== initial[k]);
  const guard = useLeaveGuard(dirty && !busy);

  const save = (event: FormEvent<HTMLFormElement>) => f.submit(async (v) => {
    if (saving.current || !dirty) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    try {
      const saved = await api<ImportFeedDto>(feedUrl(feed.id), { method: "PATCH", body: JSON.stringify({ name: v.name.trim(), spec: withSettings(feed.spec, v) }) });
      toast(`Saved the settings of ${saved.name}.`);
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    } catch (err) {
      setError(errorText(err));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  })(event);

  return (
    <Panel bodyClassName="md:p-6">
      <form noValidate onSubmit={save} aria-label="Settings">
        {f.submitted && <div className="mb-6"><ErrorSummary errors={f.shown} idPrefix="feed" labels={settingsLabels(feed.kind)} /></div>}
        <RequiredNote className="mb-6" />
        <fieldset disabled={busy} className="contents">
          <FormSection title="Feed" description="How the feed is named in Monitoring, the feed list and the activity log.">
            <NameField f={f} />
          </FormSection>
          <FormSection title="Dates" description="Which MIS dates the feed keeps complete, and when a date counts as late or missing.">
            <DateFields f={f} kind={feed.kind} />
          </FormSection>
          <FormSection title="History" description="How the feed's batches are named in the staging history: Monitoring and the runs read them by these names.">
            <HistoryFields f={f} kind={feed.spec.kind} />
          </FormSection>
        </fieldset>
        {error && <p role="alert" className="mb-4 text-body-sm text-down-ink">{error}</p>}
        <FormFooter className="md:-mx-6 md:-mb-6 md:px-6"
          primary={<BlockedButton type="submit" reason={dirty ? null : "Nothing changed yet."} disabled={busy} aria-busy={busy || undefined}>
            {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save settings
          </BlockedButton>}
          cancel={dirty ? <Button type="button" variant="ghost" disabled={busy} onClick={() => { f.reset(); setError(null); }}>Discard changes</Button> : undefined} />
      </form>
      {guard.leaving && (
        <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) guard.stay(); }} auditFields={false} reasons={[]} destructive title="Leave without saving"
          onCloseAutoFocus={(e) => { e.preventDefault(); guard.restoreFocus(); }}
          description={`Your changes to the settings of ${feed.name} aren't saved.`}
          impact={["What you changed is discarded."]} actionLabel="Leave page" onConfirm={async () => guard.leave()} />
      )}
    </Panel>
  );
}
