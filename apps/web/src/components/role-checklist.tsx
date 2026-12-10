"use client";

import { useId } from "react";
import { Checkbox } from "@starterkit/ui/ds";
import type { SpaceRoleDto } from "@starterkit/shared/contracts/spaces";
import { LAST_SPACE_ADMIN, mayDo, SOURCE_ADMIN_REASON, spaceRightsText } from "@starterkit/shared/spaces";

/** `canSourceAdmin`: the actor holds space.manage; `lockedSpaceAdmin`: the member is the space's only active one who manages its members. */
type Locks = { canSourceAdmin: boolean; lockedSpaceAdmin: boolean };

/**
 * The reason `role` can't be toggled, or null: a role that connects sources needs space.manage; the last role that
 * manages members of the space's only manager stays on.
 */
function lockOf(role: SpaceRoleDto, value: readonly string[], options: readonly SpaceRoleDto[], l: Locks): string | null {
  if (mayDo(role.can, "connectSource") && !l.canSourceAdmin) return SOURCE_ADMIN_REASON;
  const managing = options.filter((o) => mayDo(o.can, "manageMembers") && value.includes(o.key));
  return l.lockedSpaceAdmin && managing.length === 1 && managing[0]!.key === role.key ? LAST_SPACE_ADMIN : null;
}

/** `value` with `role` toggled, in the order of `options`; a locked role stays as it is, so the PUT never changes it. */
export function toggleRole(value: readonly string[], role: SpaceRoleDto, options: readonly SpaceRoleDto[], l: Locks): string[] {
  if (lockOf(role, value, options, l)) return [...value];
  const next = value.includes(role.key) ? value.filter((k) => k !== role.key) : [...value, role.key];
  // a role the list no longer offers (deleted meanwhile) is dropped by the server's check, not silently here
  return [...options.filter((o) => next.includes(o.key)).map((o) => o.key), ...next.filter((k) => !options.some((o) => o.key === k))];
}

/**
 * The roles a member can hold in a space (owner, 10 Dec, DEC-071): every role of the Roles page, each with what it
 * changes in a space in a few words. What a role may do is set on the Roles page only; here one picks which roles the
 * person holds in this space. `options` undefined = still loading.
 */
export function RoleChecklist({ legend, options, value, onChange, canSourceAdmin, lockedSpaceAdmin }: {
  legend: string; options: readonly SpaceRoleDto[] | undefined; value: readonly string[]; onChange: (roles: string[]) => void; canSourceAdmin: boolean; lockedSpaceAdmin: boolean;
}) {
  const locks = { canSourceAdmin, lockedSpaceAdmin };
  const ids = useId();
  return (
    <fieldset className="grid min-w-0 gap-3" aria-busy={!options || undefined}>
      <legend className="mb-3 text-label text-fg">{legend}</legend>
      {!options && <p role="status" className="text-body-sm text-fg-3">Loading roles…</p>}
      {options?.length === 0 && <p className="text-body-sm text-fg-3">No roles yet. Roles appear here once one is created on the Roles page.</p>}
      {options?.map((role) => {
        const reason = lockOf(role, value, options, locks);
        const id = `${ids}-${role.key}`;
        return (
          <div key={role.key} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2">
            <Checkbox id={id} label={role.name} checked={value.includes(role.key)} reason={reason ?? undefined} onToggle={() => onChange(toggleRole(value, role, options, locks))} />
            <label htmlFor={id} className={reason ? "grid gap-0.5 pt-1 text-fg-3" : "grid cursor-pointer gap-0.5 pt-1"}>
              <span className="text-body">{role.name}</span>
              <span className="text-caption text-fg-3">{spaceRightsText(role.can)}</span>
              {reason === SOURCE_ADMIN_REASON && <span aria-hidden="true" className="text-caption text-fg-2">{reason}</span>}
            </label>
          </div>
        );
      })}
      <p className="text-caption text-fg-3">What each role can do is set on the Roles page and is the same in every space. Someone who holds a maker and a checker role still can&apos;t approve their own requests.</p>
    </fieldset>
  );
}
