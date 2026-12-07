import type { SourceDto } from "@starterkit/shared/contracts/sources";
import { plural } from "@starterkit/ui/lib/format";
import type { HeaderConfirm } from "@/components/shell/page-header";

/**
 * "Delete this draft source?" (designer's copy, board 127:10387): a source nobody submitted, deleted with its
 * connection and draft (DELETE …/sources/{id}); asked from the header's ⋯ menu, a failure stays in the dialog.
 */
export const discardConfirm = (name: string, onConfirm: () => Promise<void>): HeaderConfirm => ({
  title: "Delete this draft source?",
  description: `${name} was never submitted, so nothing was pulled or ingested. Its connection and draft settings are removed. This can't be undone.`,
  onConfirm,
});

/**
 * Why a source with a history can't be deleted from its page, or null: shared, or read by a published recon. The API
 * checks again (a recon draft reading it, an ingest step running) and its refusal stays in the dialog.
 */
export function deleteBlocked(s: Pick<SourceDto, "shares" | "usedBy">): string | null {
  if (s.shares.length) return `Shared with ${plural(s.shares.length, "space", "spaces")}. Remove its shares first.`;
  if (s.usedBy.length) return `${plural(s.usedBy.length, "published recon reads", "published recons read")} it. A source a recon reads stays.`;
  return null;
}

/**
 * "Delete <source>" (owner, 7 Dec: a source whose data came in wrong is deleted and made again): DELETE …/sources/{id}
 * removes it with everything it took in, in one go; asked from the header's ⋯ menu, a failure stays in the dialog.
 */
export const deleteConfirm = (name: string, onConfirm: () => Promise<void>): HeaderConfirm => ({
  title: `Delete ${name}`,
  description: "It stops reading data, and everything it took in is removed with it.",
  impact: [
    "Its versions, connection, records, quarantined lines and pull and file history are removed.",
    "Its staging table, inbox files and activity log entries stay as they are.",
    "This can't be undone.",
  ],
  actionLabel: "Delete source",
  onConfirm,
});
