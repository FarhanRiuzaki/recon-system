import type { ImportFeedDto, ImportFeedSpec } from "@starterkit/shared/contracts/imports";
import { api } from "@/lib/client/api";

export const feedUrl = (id: string, tail = "") => `/api/imports/feeds/${encodeURIComponent(id)}${tail ? `/${tail}` : ""}`;

/** Saves a feed's spec with `patch` merged in (PATCH replaces the spec whole). */
export const saveSpec = (feed: ImportFeedDto, patch: Partial<ImportFeedSpec>): Promise<ImportFeedDto> =>
  api<ImportFeedDto>(feedUrl(feed.id), { method: "PATCH", body: JSON.stringify({ spec: { ...feed.spec, ...patch } }) });

/** A MIS date `days` before today (WIB) as YYYY-MM-DD: yesterday by default, the newest a run takes. */
export function misDate(days = 1): string {
  const d = new Date(Date.now() + 7 * 3_600_000 - days * 86_400_000);
  return d.toISOString().slice(0, 10);
}
