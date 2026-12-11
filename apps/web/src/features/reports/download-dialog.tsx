"use client";

// Download a report (DEC-072): the dates are picked here, at download. The dialog says before anything is made when
// the recon hasn't run for a date (the file would miss it) and when a date isn't signed off (the file is Not final);
// neither stops the person. The file is made in the background: the dialog shows how far it is and offers the file
// once it is ready. Closing it loses nothing: the file is in the report's history.
import { useState } from "react";
import type { ReportDto, ReportFileDto } from "@starterkit/shared/contracts/reports";
import { BlockedButton, Field, Notice } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { ExportIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { errorText } from "@/lib/client/api";
import { FULL_REASON } from "./report-columns";
import { datesText, FORMAT_LABEL, generateProblem, notRunNotice, openDatesNotice, statusText } from "./report-text";
import { downloadHref, useReportActions, useReportDates, useReportFile } from "./use-reports";

const yesterday = () => new Date(Date.now() - 86400_000).toISOString().slice(0, 10);

export function DownloadDialog({ spaceId, report, full, onClose }: { spaceId: string; report: ReportDto; full: boolean; onClose: () => void }) {
  const { make } = useReportActions(spaceId);
  const [from, setFrom] = useState(yesterday), [to, setTo] = useState(yesterday);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fileId, setFileId] = useState<string | null>(null);
  const range = generateProblem(from, to);
  const dates = useReportDates(spaceId, report.id, from, to, !range && !fileId);
  const file = useReportFile(spaceId, fileId);
  const why = report.templateStatus === "retired" ? "This report's design is retired, so it makes no more files."
    : report.templateStatus === "draft" ? "This report's design has no active version yet. Activate its draft first." : range;
  const notRun = dates.data ? notRunNotice(dates.data.dates.filter((d) => !d.ran).map((d) => d.date)) : null;
  const open = dates.data ? openDatesNotice(dates.data.dates.filter((d) => !d.final).length) : null;
  const send = async () => {
    if (why || busy) return;
    setBusy(true); setError(null);
    try { setFileId((await make({ reportId: report.id, from, to })).id); } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };
  const made: ReportFileDto | undefined = file.data;
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent phone="top">
        <form onSubmit={(e) => { e.preventDefault(); void send(); }} noValidate>
          <DialogHeader>
            <DialogTitle>Download {report.name}</DialogTitle>
            <DialogDescription>{report.recon} · {FORMAT_LABEL[report.format]} · {report.masking === "full" ? "full customer data" : "customer data masked"}. Every download is logged.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {!fileId ? (
              <fieldset disabled={busy} className="grid min-w-0 gap-4">
                <div className="grid gap-4 md:grid-cols-2">
                  <Field id="report-from" label="From" required><Input id="report-from" type="date" value={from} onChange={(e) => { setFrom(e.target.value); if (from === to) setTo(e.target.value); }} /></Field>
                  <Field id="report-to" label="To" required><Input id="report-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
                </div>
                {notRun && <Notice tone="warn" live>{notRun}</Notice>}
                {open && <Notice live>{open}</Notice>}
                {!range && dates.error ? <Notice tone="warn">Couldn&apos;t check these dates: {errorText(dates.error)} You can still make the report.</Notice> : null}
                {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
              </fieldset>
            ) : (
              <div className="grid min-w-0 gap-3" aria-live="polite">
                <p className="text-body-sm text-fg-2">{datesText(from, to)}</p>
                {!made || made.status === "queued" || made.status === "making"
                  ? <Notice tone="progress" live>{made ? statusText(made) : "Queued"}. You can close this: the file will be in the report&apos;s history.</Notice>
                  : made.status === "ready"
                    ? <Notice live>Ready: {made.fileName}{made.final ? "" : " · Not final"}.</Notice>
                    : <Notice tone="warn" live>{made.error ?? "The report stopped."} Make it again from the report&apos;s history.</Notice>}
                {file.error ? <Notice tone="warn">Couldn&apos;t read how far it is: {errorText(file.error)} The file will be in the report&apos;s history.</Notice> : null}
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>{fileId ? "Close" : "Cancel"}</Button>
            {!fileId ? (why ? <BlockedButton reason={why}><Icon icon={ExportIcon} />Make report</BlockedButton>
              : <Button type="submit" disabled={busy} aria-busy={busy || undefined}><Icon icon={busy ? SpinnerIcon : ExportIcon} className={busy ? "motion-safe:animate-spin" : undefined} />Make report</Button>)
              : made?.status === "ready" ? (made.masking === "full" && !full
                ? <BlockedButton reason={FULL_REASON}><Icon icon={ExportIcon} />Download file</BlockedButton>
                : <Button asChild><a href={downloadHref(spaceId, made)} download><Icon icon={ExportIcon} />Download file</a></Button>)
              : made?.status === "failed" ? null
              : <Button type="button" disabled aria-busy><Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />Making the file</Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
