"use client";

import { useId } from "react";
import { CategoryChip, Checkbox } from "@starterkit/ui/ds";
import { permissionGroups, type PermissionModule } from "@starterkit/shared/permission-groups";
import { cellState, type Edit } from "@/lib/shared/matrix";

const NOT_HELD = "Your role doesn't hold this permission, so you can't grant or remove it.";
/** Where a module's permissions apply, said on its header. */
const SCOPE = {
  space: { label: "Per space", slot: "teal", hint: "Applies in the spaces where someone is a member with this role." },
  app: { label: "All spaces", slot: "neutral", hint: "Applies to users who hold this role on the Users page." },
} as const;

/**
 * A role's permissions the way the sidebar lists the pages (owner, 10 Dec, DEC-071): the menu group (Work, Setup,
 * Import …), then a card per module, then each permission in words with its name. A module's header (its name, where
 * it applies, one checkbox for all of it) stands apart from the permissions under it: on the tray, in the label weight,
 * the permissions indented below a line. `onChange` gets an edit of the current set (the page's draft); without it the
 * list is read-only. `allowed` (the actor's own permissions) mirrors the no-escalation rule: a permission the actor
 * lacks is read-only with the reason, and a module's checkbox skips it.
 */
export function RolePermissions({ label, value, catalog, allowed, onChange }: {
  label: string; value: ReadonlySet<string>; catalog: readonly string[]; allowed?: ReadonlySet<string>; onChange?: (edit: Edit) => void;
}) {
  const toggle = (names: readonly string[]): Edit => (current) => {
    const out = new Set(current);
    const may = names.filter((n) => !allowed || allowed.has(n));
    const clear = cellState(current, may) === true;
    for (const n of may) { if (clear) out.delete(n); else out.add(n); }
    return out;
  };
  return (
    <div role="group" aria-label={label} className="grid gap-5 p-3">
      {permissionGroups(catalog).map((g) => (
        <section key={g.key} aria-label={g.label} className="grid gap-2">
          <h3 className="eyebrow text-fg-3">{g.label}</h3>
          <div className="grid items-start gap-3 md:grid-cols-2">
            {g.modules.map((m) => <Module key={m.key} m={m} value={value} allowed={allowed} toggle={toggle} onChange={onChange} />)}
          </div>
        </section>
      ))}
    </div>
  );
}

function Module({ m, value, allowed, toggle, onChange }: {
  m: PermissionModule; value: ReadonlySet<string>; allowed?: ReadonlySet<string>; toggle: (names: readonly string[]) => Edit; onChange?: (edit: Edit) => void;
}) {
  const ids = useId();
  const names = m.permissions.map((p) => p.name);
  const fixed = !onChange || (!!allowed && !names.some((n) => allowed.has(n)));
  const scope = SCOPE[m.scope];
  return (
    <fieldset className="min-w-0 overflow-hidden rounded-md border border-line">
      <legend className="sr-only">{m.label}</legend>
      {/* the module: its own row on the tray, apart from its permissions */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-tray px-2 py-1.5">
        <Checkbox label={`Everything in ${m.label}`} checked={cellState(value, names)} readOnly={fixed} onToggle={() => onChange?.(toggle(names))} />
        <span aria-hidden="true" className="min-w-0 flex-1 text-body font-medium text-fg">{m.label}</span>
        <span title={scope.hint}><CategoryChip label={scope.label} slot={scope.slot} /></span>
      </div>
      <ul className="grid gap-0.5 py-1.5 pr-2 pl-6">
        {m.permissions.map((p) => {
          const id = `${ids}-${p.name}`;
          const reason = onChange && allowed && !allowed.has(p.name) ? NOT_HELD : undefined;
          return (
            <li key={p.name} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-1">
              <Checkbox id={id} label={p.text} checked={value.has(p.name)} readOnly={!onChange} reason={reason} onToggle={() => onChange?.(toggle([p.name]))} />
              <label htmlFor={id} className={onChange && !reason ? "grid cursor-pointer gap-0.5 pt-1" : "grid gap-0.5 pt-1"}>
                <span className={reason || !onChange ? "text-body-sm text-fg-2" : "text-body-sm text-fg"}>{p.text}</span>
                <span className="font-mono text-caption text-fg-3">{p.name}</span>
              </label>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
