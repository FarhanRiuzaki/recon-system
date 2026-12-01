"use client";

import { useQuery } from "@tanstack/react-query";
import type { ImportFileConnectionDto } from "@starterkit/shared/contracts/imports";
import { api, isNotFound } from "@/lib/client/api";
import { importFeedConnection } from "@/lib/shared/queries-imports";

/** A saved file feed's server, or null before one is saved (its GET answers 404); off for a host feed. */
export function useFeedConnection(feedId: string, enabled = true) {
  const { key, url } = importFeedConnection(feedId);
  return useQuery({ queryKey: key, enabled, queryFn: async () => {
    try { return await api<ImportFileConnectionDto>(url); } catch (e) { if (isNotFound(e)) return null; throw e; }
  } });
}
