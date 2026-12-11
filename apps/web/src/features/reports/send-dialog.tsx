"use client";

// Send again (DEC-072 stage 3): the stored file of a report, Final only, sent once more to a connection of the space:
// the report's own by default. The file on the server is replaced. The send shows in the report's sends.
import { useState } from "react";
import type { ReportDto, ReportFileDto } from "@starterkit/shared/contracts/reports";
import { folderProblem, REPORT_FOLDER_MAX, remotePathOf } from "@starterkit/shared/reports";
import { BlockedButton, Field } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Select } from "@starterkit/ui/ui/select";
import { toast } from "@starterkit/ui/ui/toast";
import { errorText } from "@/lib/client/api";
import { datesText } from "./report-text";
import { useDestinationOptions, useReportActions } from "./use-reports";

export function SendDialog({ spaceId, report, file, onClose }: { spaceId: string; report: ReportDto; file: ReportFileDto; onClose: () => void }) {
  const { sendAgain } = useReportActions(spaceId);
  const options = useDestinationOptions(spaceId, true);
  const list = options.data?.items ?? [];
  const [to, setTo] = useState(report.delivery.destinationId ?? "");
  const [folder, setFolder] = useState(report.delivery.folder);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folderWhy = folderProblem(folder.trim());
  const why = options.isPending ? "Loading the connections." : !list.length ? "Add a connection first: Reports, then Connections." : !to ? "Pick the connection to send it to." : folderWhy;
  const send = async () => {
    if (why || busy) return;
    setBusy(true); setError(null);
    try {
      await sendAgain(file.id, { destinationId: to, folder: folder.trim() });
      toast("Sending the file. Its result shows under Sends.");
      onClose();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent phone="top">
        <form onSubmit={(e) => { e.preventDefault(); void send(); }} noValidate>
          <DialogHeader>
            <DialogTitle>Send {file.fileName} again</DialogTitle>
            <DialogDescription>{datesText(file.from, file.to)} · the file as it was made{file.masking === "full" ? ", with full customer data" : ""}. A file of that name on the server is replaced.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <fieldset disabled={busy} className="grid min-w-0 gap-4">
              <Field id="send-to" label="Send to" required>
                <Select id="send-to" value={to} onChange={(e) => setTo(e.target.value)}>
                  <option value="">{options.isPending ? "Loading connections…" : "Pick a connection"}</option>
                  {list.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </Select>
              </Field>
              <Field id="send-folder" label="Folder" optional error={folderWhy} note={folderWhy ? undefined : `It goes to ${remotePathOf(folder.trim(), file.fileName)}.`}>
                <Input id="send-folder" value={folder} maxLength={REPORT_FOLDER_MAX} autoComplete="off" spellCheck={false} autoCapitalize="none" onChange={(e) => setFolder(e.target.value)} />
              </Field>
              {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
            </fieldset>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
            {why ? <BlockedButton reason={why}>Send file</BlockedButton>
              : <Button type="submit" disabled={busy} aria-busy={busy || undefined}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Send file</Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
