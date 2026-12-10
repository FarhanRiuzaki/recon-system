"use client";

import { useId } from "react";
import { Checkbox } from "@starterkit/ui/ds";
import { isSpacePermission, MODULES, permissionLabel } from "@starterkit/shared/permissions";
import { SPACE_MODULE_LABEL, SPACE_PERMISSION_TEXT } from "@starterkit/shared/spaces";
import { cellState, type Edit } from "@/lib/shared/matrix";

const NOT_HELD = "Your role doesn't hold this permission, so you can't grant or remove it.";
const text = (name: string): string => (SPACE_PERMISSION_TEXT as Record<string, string>)[name] ?? permissionLabel(name.slice(name.indexOf(".") + 1));

/** The space modules with their permissions among `catalog`: the app's in MODULES order, then names added to a space module on the Permissions page. */
export function spaceGroups(catalog: readonly string[]): { key: string; label: string; names: string[] }[] {
  const held = catalog.filter(isSpacePermission);
  return MODULES.filter((m) => m.scope === "space").map((m) => {
    const own = m.actions.map((a) => `${m.key}.${a}`);
    return { key: m.key, label: SPACE_MODULE_LABEL[m.key] ?? permissionLabel(m.key), names: [...own, ...held.filter((n) => n.startsWith(`${m.key}.`) && !own.includes(n))] };
  });
}

/**
 * A role's space permissions (owner, 10 Dec, DEC-071): what a member who holds the role may do in a space, by module,
 * each permission in words. Every member reads the space; these are the changes. The same draft as the app matrix
 * (`onChange` gets an edit of the current set); without `onChange` it is read-only. `allowed` (the actor's own
 * permissions) mirrors the no-escalation rule: a permission the actor lacks is read-only with the reason.
 */
export function SpacePermissions({ value, catalog, allowed, onChange }: {
  value: ReadonlySet<string>; catalog: readonly string[]; allowed?: ReadonlySet<string>; onChange?: (edit: Edit) => void;
}) {
  const ids = useId();
  const toggle = (names: readonly string[]): Edit => (current) => {
    const out = new Set(current);
    const may = names.filter((n) => !allowed || allowed.has(n));
    const clear = cellState(current, names) === true;
    for (const n of may) { if (clear) out.delete(n); else out.add(n); }
    return out;
  };
  return (
    <div className="grid gap-4 p-3 md:grid-cols-2">
      {spaceGroups(catalog).map((g) => {
        const fixed = !onChange || (!!allowed && !g.names.some((n) => allowed.has(n)));
        return (
          <fieldset key={g.key} className="grid min-w-0 content-start gap-1 rounded-md border border-line p-3">
            <legend className="sr-only">{g.label}</legend>
            <div className="flex items-center gap-1 text-label font-medium text-fg">
              <Checkbox label={`Everything in ${g.label}`} checked={cellState(value, g.names)} readOnly={fixed} onToggle={() => onChange?.(toggle(g.names))} />
              <span aria-hidden="true">{g.label}</span>
            </div>
            {g.names.map((n) => {
              const id = `${ids}-${n}`;
              const reason = onChange && allowed && !allowed.has(n) ? NOT_HELD : undefined;
              return (
                <div key={n} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-1">
                  <Checkbox id={id} label={text(n)} checked={value.has(n)} readOnly={!onChange} reason={reason} onToggle={() => onChange?.(toggle([n]))} />
                  <label htmlFor={id} className={onChange && !reason ? "cursor-pointer pt-1 text-body text-fg" : "pt-1 text-body text-fg-2"}>
                    {text(n)} <span className="font-mono text-mono text-fg-3">{n}</span>
                  </label>
                </div>
              );
            })}
          </fieldset>
        );
      })}
    </div>
  );
}
