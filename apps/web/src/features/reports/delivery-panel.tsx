"use client";

// A report's delivery (DEC-072 stage 3): Manual (a person downloads it), or Automatic: when a date is signed off, the
// app makes that date's file and sends it to a connection of the space, into a folder there. Never after a run and
// never by the clock. Who may not deliver reads what is set.
import { useState } from "react";
import type { ReportDto } from "@starterkit/shared/contracts/reports";
import { folderProblem, REPORT_FOLDER_MAX, REPORT_MODE_LABEL, type ReportMode } from "@starterkit/shared/reports";
import Link from "next/link";
import { BlockedButton, Facts, Field, Notice, Panel, Segmented } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Select } from "@starterkit/ui/ui/select";
import { toast } from "@starterkit/ui/ui/toast";
import { errorText } from "@/lib/client/api";
import { reportsHref, useDestinationOptions, useReportActions } from "./use-reports";

const MODES = (["manual", "automatic"] as const).map((value) => ({ value, label: REPORT_MODE_LABEL[value] }));
const WHEN = "When a date is signed off, its file is made and sent. A date signed off before this was set isn't sent: use Send again on its file.";

export function DeliveryPanel({ spaceId, report, deliver }: { spaceId: string; report: ReportDto; deliver: boolean }) {
  const saved = report.delivery;
  if (!deliver) return (
    <Panel title="Delivery">
      <Facts items={[
        ["How", REPORT_MODE_LABEL[saved.mode]],
        ["Sent to", saved.mode === "automatic" ? saved.destination : null],
        ["Folder", saved.mode === "automatic" ? saved.folder || "The sign-in's home folder" : null],
        ["When", saved.mode === "automatic" ? "Each date, when it is signed off" : "A person downloads it for the dates they pick"],
      ]} />
    </Panel>
  );
  return <DeliveryForm key={`${saved.mode}:${saved.destinationId}:${saved.folder}`} spaceId={spaceId} report={report} />;
}

function DeliveryForm({ spaceId, report }: { spaceId: string; report: ReportDto }) {
  const saved = report.delivery;
  const { setDelivery } = useReportActions(spaceId);
  const options = useDestinationOptions(spaceId, true);
  const [mode, setMode] = useState<ReportMode>(saved.mode);
  const [to, setTo] = useState(saved.destinationId ?? "");
  const [folder, setFolder] = useState(saved.folder);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = options.data?.items ?? [];
  const auto = mode === "automatic";
  const folderWhy = auto ? folderProblem(folder.trim()) : null;
  const dirty = mode !== saved.mode || (auto && (to !== (saved.destinationId ?? "") || folder.trim() !== saved.folder));
  const why = !dirty ? "Nothing changed." : auto && !to ? (list.length ? "Pick the connection the report is sent to." : "Add a connection first: Reports, then Connections.") : folderWhy;
  const save = async () => {
    if (why || busy) return;
    setBusy(true); setError(null);
    try {
      await setDelivery(report.id, auto ? { mode, destinationId: to, folder: folder.trim() } : { mode, destinationId: null, folder: "" });
      toast(auto ? "Delivery set to Automatic." : "Delivery set to Manual.");
    } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };
  return (
    <Panel title="Delivery">
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }} noValidate>
        <fieldset disabled={busy} className="grid min-w-0 gap-4">
          <Segmented label="How the report is delivered" value={mode} options={MODES} onChange={setMode} />
          {!auto ? <p className="text-body-sm text-fg-2">A person downloads it for the dates they pick. Nothing is sent by itself.</p> : (
            <>
              <Field id="delivery-to" label="Send to" required note="A connection of this space.">
                <Select id="delivery-to" value={to} onChange={(e) => setTo(e.target.value)} className="md:w-80">
                  <option value="">{options.isPending ? "Loading connections…" : "Pick a connection"}</option>
                  {list.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </Select>
              </Field>
              <p className="text-body-sm"><Link className="text-primary hover:underline" href={reportsHref(spaceId, "/connections")}>Manage connections</Link></p>
              <Field id="delivery-folder" label="Folder" optional error={folderWhy} note="Where on the server the file goes, such as outgoing/reports. Empty = the sign-in's home folder. The folder must exist.">
                <Input id="delivery-folder" value={folder} maxLength={REPORT_FOLDER_MAX} autoComplete="off" spellCheck={false} autoCapitalize="none" onChange={(e) => setFolder(e.target.value)} className="md:w-80" />
              </Field>
              <Notice>{WHEN}{report.templateStatus !== "active" ? " This report's design has no active version, so no file is made until it has one." : ""}</Notice>
            </>
          )}
          {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
        </fieldset>
        <div>
          {why ? <BlockedButton reason={why}>Save delivery</BlockedButton>
            : <Button type="submit" disabled={busy} aria-busy={busy || undefined}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save delivery</Button>}
        </div>
      </form>
    </Panel>
  );
}
