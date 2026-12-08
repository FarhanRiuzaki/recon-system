// Rename source (owner, 8 Dec: tidy names and codes before the recons are made): the dialog's values, checks and body,
// and why the code can't change, as values. Pure: no React.
import type { SourceDto } from "@starterkit/shared/contracts/sources";
import { plural } from "@starterkit/ui/lib/format";
import { DUPLICATE_SCHEMA, type DuplicateValues } from "./duplicate-model";

export type RenameValues = DuplicateValues;
/** The same checks as a new source's code and name. */
export const RENAME_SCHEMA = DUPLICATE_SCHEMA;
export const renameInitial = (s: Pick<SourceDto, "code" | "name">): RenameValues => ({ code: s.code, name: s.name });

/**
 * Why the code can't change from the page, or null: shared, or read by a published recon. The API checks again (a
 * recon draft reading it) and its refusal shows under the code.
 */
export function codeLocked(s: Pick<SourceDto, "shares" | "usedBy">): string | null {
  if (s.shares.length) return `Shared with ${plural(s.shares.length, "space", "spaces")}, so the code stays. Remove its shares first.`;
  if (s.usedBy.length) return `${plural(s.usedBy.length, "published recon reads", "published recons read")} it, so the code stays.`;
  return null;
}

/** What the dialog sends: only what changed (the name trimmed, the code trimmed in lower case); null when nothing did. */
export function renameBody(s: Pick<SourceDto, "code" | "name">, v: RenameValues, locked: boolean): { code?: string; name?: string } | null {
  const code = v.code.trim().toLowerCase(), name = v.name.trim();
  const b = { ...(!locked && code !== s.code ? { code } : {}), ...(name !== s.name ? { name } : {}) };
  return Object.keys(b).length ? b : null;
}
