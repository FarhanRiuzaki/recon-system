import { mayDo, SPACE_ROLES, type SpaceCan, type SpaceRole } from "@starterkit/shared/spaces";

/** Members of a space are managed by a member whose roles hold `member.manage`, or by a holder of the global `space.manage` permission. */
export const canManageMembers = (actorCan: ReadonlySet<SpaceCan>, hasSpaceManage: boolean): boolean =>
  hasSpaceManage || mayDo(actorCan, "manageMembers");

/**
 * True when a role change gains or loses a role that connects sources (holds `source.connect`: connections and
 * credentials), which only a holder of `space.manage` may do (spec §11b). `connects` = the keys of those roles.
 */
export const connectRoleChanged = (before: readonly string[], after: readonly string[], connects: ReadonlySet<string>): boolean =>
  [...connects].some((k) => before.includes(k) !== after.includes(k));

/** Role keys in one order for every answer: the built-in ones first (SPACE_ROLES), then the others by key. */
export const inRoleOrder = (keys: readonly string[] | null | undefined): string[] => {
  const all = [...new Set(keys ?? [])];
  return [...SPACE_ROLES.filter((r) => all.includes(r)), ...all.filter((k) => !(SPACE_ROLES as readonly string[]).includes(k)).sort()];
};

export const isSpaceRole = (x: unknown): x is SpaceRole => (SPACE_ROLES as readonly unknown[]).includes(x);
