import { CategoryChip, type CategorySlot } from "@starterkit/ui/ds";
import { categoryChip } from "@/lib/shared/categories";

// Kept apart from the status pills next to them (green Active, orange Degraded): violet, blue, then grey (design-system §3.3).
const SLOT: Record<string, CategorySlot> = { Superadmin: 4, Admin: 1, Viewer: "neutral" };

/** Role names as category chips; the same role has the same slot everywhere. `total` > roles.length adds "+N more" (a capped list). A role not named above is slot 3. */
export function RoleChips({ roles, total = roles.length }: { roles: readonly string[]; total?: number }) {
  if (roles.length === 0) return <span className="text-fg-3">No role</span>;
  return (
    <span className="flex flex-wrap items-center gap-1">
      {roles.map((r) => <CategoryChip key={r} label={r} slot={SLOT[r] ?? 3} />)}
      {total > roles.length && <span className="text-caption text-fg-3">+{total - roles.length} more</span>}
    </span>
  );
}

/**
 * A member's roles in a space by their names on the Roles page (`names` in the order of `roles`, the role keys); a
 * built-in role keeps its slot of the chip map (`categories.ts` spaceRole), any other role is neutral.
 */
export function SpaceRoleChips({ roles, names }: { roles: readonly string[]; names: readonly string[] }) {
  if (roles.length === 0) return <span className="text-fg-3">No role</span>;
  return <span className="flex flex-wrap items-center gap-1">{roles.map((r, i) => <CategoryChip key={r} label={names[i] ?? r} slot={categoryChip("spaceRole", r)} />)}</span>;
}
