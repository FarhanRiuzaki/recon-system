"use client";

import { useQuery } from "@tanstack/react-query";
import type { Page } from "@starterkit/shared/contracts/common";
import type { SpaceRoleDto } from "@starterkit/shared/contracts/spaces";
import { api } from "@/lib/client/api";
import { spaceRoleOptions } from "@/lib/shared/queries";

/**
 * The roles a member can hold in space `spaceId`, each with what it lets a member do there (set on the Roles page,
 * DEC-071); undefined while loading or without a space. One hook for every picker that needs them.
 */
export function useSpaceRoleOptions(spaceId: string | undefined, enabled = true) {
  const o = spaceRoleOptions(spaceId ?? "");
  return useQuery({ queryKey: o.key, queryFn: () => api<Page<SpaceRoleDto>>(o.url), enabled: enabled && !!spaceId, select: (p) => p.items });
}
