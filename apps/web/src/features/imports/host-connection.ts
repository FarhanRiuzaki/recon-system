"use client";

import { useQuery } from "@tanstack/react-query";
import type { ImportConnectionDto } from "@starterkit/shared/contracts/imports";
import { api, isNotFound } from "@/lib/client/api";
import { hostConnection } from "@/lib/shared/queries-imports";

/**
 * The host connection, or null before one is saved (its GET answers 404). This null, not an error's wording, is how a
 * screen knows there is none: the Test query and the Query step offer to set it.
 */
export function useHostConnection() {
  return useQuery({ queryKey: hostConnection.key, queryFn: async () => {
    try { return await api<ImportConnectionDto>(hostConnection.url); } catch (e) { if (isNotFound(e)) return null; throw e; }
  } });
}
