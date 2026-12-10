import { selectionState, selectionValues } from "@starterkit/shared/filter-selection";

export type MenuOption = { value: string; label: string };
/** The menu's value while a URL or a saved view names several values: shown as "N <many>", never sent. */
export const MANY = "__many";

/**
 * A multi-value filter (its URL state, `selectionState`) shown as one single-choice toolbar menu (owner, 10 Dec: a
 * list's filters sit in its card as dropdowns): `any` first, then the options. One value picked is the menu's value;
 * several (an older link or saved view) show as "N <many>" until the viewer picks one or `any`.
 */
export function menuChoice(selection: string, options: readonly MenuOption[], any: string, many: string): { value: string; options: MenuOption[] } {
  const picked = selectionValues(selection);
  const base = [{ value: "", label: any }, ...options];
  if (picked.length <= 1) return { value: picked[0] ?? "", options: base };
  return { value: MANY, options: [...base, { value: MANY, label: `${picked.length} ${many}` }] };
}

/** The filter state a menu pick writes: one value, none for `any`; null for the "several" entry itself (nothing changes). */
export const menuPick = (value: string): string | null => (value === MANY ? null : value ? selectionState([value]) : "");
