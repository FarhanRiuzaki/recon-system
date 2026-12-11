// A report connection (DEC-072 stage 3) as a form, pure: the shared server draft and its checks (components/file-server),
// a name on top, and the bodies of its save and its test.
import type { ReportDestinationBody, ReportDestinationDto, ReportDestinationTestBody } from "@starterkit/shared/contracts/reports";
import { REPORT_NAME_MAX } from "@starterkit/shared/reports";
import { type ConnectionDraft, connectionDraftOf, type ConnectionErrors, connectionProblems, fieldsOf, secretOf } from "@/components/file-server/server-model";

export type DestinationDraft = { name: string; server: ConnectionDraft };
export type DestinationErrors = ConnectionErrors & { name?: string };
export const destinationDraftOf = (d?: ReportDestinationDto | null): DestinationDraft => ({ name: d?.name ?? "", server: connectionDraftOf(d) });
/** Whether the saved secret serves the draft as it stands: the same server, user and sign-in (else it is typed again). */
export const secretKept = (d: DestinationDraft, saved: ReportDestinationDto | null | undefined): boolean =>
  !!saved && saved.engine === d.server.engine && saved.host === d.server.host.trim() && String(saved.port) === d.server.port.trim() && saved.user === d.server.user.trim()
    && saved.auth === (d.server.engine === "ftp" ? "password" : d.server.auth);

export function destinationProblems(d: DestinationDraft, o: { stored: boolean; test?: boolean }): DestinationErrors {
  const e: DestinationErrors = {};
  if (!o.test && !d.name.trim()) e.name = "Name the connection.";
  else if (d.name.trim().length > REPORT_NAME_MAX) e.name = `Keep the name under ${REPORT_NAME_MAX + 1} characters.`;
  return { ...e, ...connectionProblems(d.server, o) };
}

export const destinationBody = (d: DestinationDraft): ReportDestinationBody =>
  ({ name: d.name.trim(), ...fieldsOf(d.server), ...secretOf(d.server), hostKey: d.server.engine === "sftp" ? d.server.hostKey : null });
/** A test of the server as typed: `id` lets the saved secret serve when none is typed; the key expected is the confirmed one. */
export const destinationTestBody = (d: DestinationDraft, id: string | undefined, folder?: string): ReportDestinationTestBody =>
  ({ ...(id ? { id } : {}), ...fieldsOf(d.server), ...secretOf(d.server), ...(d.server.engine === "sftp" && d.server.hostKey ? { hostKey: d.server.hostKey } : {}), ...(folder ? { folder } : {}) });
