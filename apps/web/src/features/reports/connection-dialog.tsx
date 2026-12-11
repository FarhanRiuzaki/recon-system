"use client";

// Add or edit a report connection (DEC-072 stage 3): its name and the server's fields (the form an Import file feed's
// server uses), Test connection and, for SFTP, the host key the test showed, confirmed here and pinned with the save.
// The secret is typed once; editing keeps it while the server, user and sign-in stay the same.
import { useState } from "react";
import type { ReportDestinationDto, ReportDestinationTestDto } from "@starterkit/shared/contracts/reports";
import { REPORT_NAME_MAX } from "@starterkit/shared/reports";
import { BlockedButton, ErrorSummary, Field, Notice } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { toast } from "@starterkit/ui/ui/toast";
import { CONNECTION_LABELS, HostKeyBox, ServerFields } from "@/components/file-server/server-fields";
import { errorText } from "@/lib/client/api";
import { destinationBody, type DestinationDraft, destinationDraftOf, destinationProblems, destinationTestBody, secretKept } from "./connection-model";
import { useReportActions } from "./use-reports";

const LABELS = { name: "Name", ...CONNECTION_LABELS };

export function ConnectionDialog({ spaceId, saved, onClose }: { spaceId: string; saved: ReportDestinationDto | null; onClose: () => void }) {
  const act = useReportActions(spaceId);
  const [d, setD] = useState<DestinationDraft>(() => destinationDraftOf(saved));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<ReportDestinationTestDto | null>(null);
  const stored = secretKept(d, saved);
  const problems = destinationProblems(d, { stored });
  const shown = tried ? problems : {};
  const testBlocked = Object.values(destinationProblems(d, { stored, test: true }))[0] ?? null;
  const runTest = async () => {
    setBusy("test"); setError(null);
    try { setTest(await act.testDestination(destinationTestBody(d, stored ? saved?.id : undefined))); } catch (e) { setError(errorText(e)); }
    setBusy(null);
  };
  const save = async () => {
    if (busy) return;
    setTried(true);
    if (Object.keys(problems).length) return;
    setBusy("save"); setError(null);
    try {
      const out = saved ? await act.updateDestination(saved.id, destinationBody(d)) : await act.addDestination(destinationBody(d));
      toast(saved ? `Saved “${out.name}”.` : `Added “${out.name}”.`);
      onClose();
    } catch (e) { setError(errorText(e)); setBusy(null); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-160">
        <form onSubmit={(e) => { e.preventDefault(); void save(); }} noValidate>
          <DialogHeader>
            <DialogTitle>{saved ? "Edit connection" : "Add connection"}</DialogTitle>
            <DialogDescription>An FTP or SFTP server this space sends its reports to. Its password or key is stored encrypted and never shown again.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <fieldset disabled={!!busy} className="grid min-w-0 gap-4">
              {tried && Object.keys(shown).length > 0 && <ErrorSummary errors={shown} idPrefix="rc" labels={LABELS} />}
              <Field id="rc-name" label="Name" required error={shown.name} note="What people pick it by, such as the bank or the regulator.">
                <Input id="rc-name" value={d.name} maxLength={REPORT_NAME_MAX} autoComplete="off" onChange={(e) => setD({ ...d, name: e.target.value })} />
              </Field>
              <ServerFields d={d.server} onChange={(server) => setD({ ...d, server })} errors={shown} stored={stored} idPrefix="rc" />
              <div className="grid gap-3">
                <div>
                  <BlockedButton type="button" variant="secondary" reason={testBlocked} disabled={!!busy} aria-busy={busy === "test" || undefined} onClick={() => void runTest()}>
                    {busy === "test" && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Test connection
                  </BlockedButton>
                </div>
                <div role="status" className="grid gap-3 empty:hidden">
                  {test && <Notice tone={test.ok ? "info" : "warn"}>{test.message}{test.code ? ` (${test.code})` : ""}</Notice>}
                  {test?.hostKey && d.server.engine === "sftp" && <HostKeyBox d={d.server} onChange={(server) => setD({ ...d, server })} shown={test.hostKey} changed={test.hostKeyChanged} what="the connection" />}
                </div>
                {shown.hostKey && !test?.hostKey && <p id="rc-hostKey" className="text-body-sm text-down-ink">{shown.hostKey}</p>}
              </div>
              {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
            </fieldset>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={!!busy}>Cancel</Button>
            <Button type="submit" disabled={!!busy} aria-busy={busy === "save" || undefined}>{busy === "save" && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{saved ? "Save connection" : "Add connection"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
