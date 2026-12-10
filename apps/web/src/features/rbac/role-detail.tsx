"use client";

import { useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Failure, Notice, Panel } from "@starterkit/ui/ds";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { formatNumber, plural } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { ArrowRightIcon, KeyIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import { DetailNotFound } from "@/components/detail-not-found";
import { LoadingShape } from "@/components/route-skeleton";
import { PageHeader } from "@/components/shell/page-header";
import { api, isNotFound } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import type { RoleDetailDto, RoleDto } from "@starterkit/shared/contracts/rbac";
import { BRAND } from "@starterkit/shared/brand";
import { isSpacePermission, MODULES } from "@starterkit/shared/permissions";
import { useLeaveGuard } from "@/lib/client/use-leave-guard";
import { type Draft, matrixFor, withDraft } from "@/lib/shared/matrix";
import { PermissionMatrix } from "@/components/permission-matrix";
import { assertRoleName, deleteBlock, RoleNameField } from "./role-name";
import { roleKey, roleUrl, useAfterRbacChange, useRole } from "./use-rbac";
import { ROLE_DETAIL_SHAPE } from "./shapes";
import { SpacePermissions } from "./space-permissions";

type Dialog = "save" | "rename" | null;

/**
 * Opened on click only: the dialog loads then, outside the page's first load (route budget, AGENTS.md §9); the import
 * starts on the first press or focus in the page (intent), so it is there by the time a dialog opens.
 */
const loadDialog = () => import("@starterkit/ui/ds");
const ConfirmActionDialog = dynamic(() => loadDialog().then((m) => m.ConfirmActionDialog), { ssr: false });
const preloadDialog = () => void loadDialog();


const list = (ps: readonly string[]) => ps.join(", ");
/** The app's own modules: the matrix. The space modules are listed under it in words (SpacePermissions). */
const APP_MODULES = MODULES.filter((m) => m.scope !== "space");

export function RoleDetail({ id }: { id: string }) {
  const { can, perms } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  /** Set once this page deleted the role: stop fetching it, drop it from the cache when the page goes away. */
  const [deleted, setDeleted] = useState(false);
  const q = useRole(id, !deleted);
  // No flash: the loading shape appears after 150 ms and then stays at least 300 ms (it holds its place hidden before).
  const skeleton = useDelayedFlag(!q.data && !q.error);
  const changed = useAfterRbacChange();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [name, setName] = useState("");
  // Labels and Save use the draft rebased on the current set: a refetch that already holds part of it shrinks it.
  // The matrix over this catalog: the app's permissions and any added on the Permissions page.
  const mx = useMemo(() => matrixFor(q.data?.catalog), [q.data?.catalog]);
  const appCatalog = useMemo(() => (q.data?.catalog ?? []).filter((n) => !isSpacePermission(n)), [q.data?.catalog]);
  const effective = q.data ? mx.rebase(new Set(q.data.permissions), draft) : { added: [], removed: [] };
  const guard = useLeaveGuard(effective.added.length + effective.removed.length > 0);
  useEffect(() => () => { if (deleted) qc.removeQueries({ queryKey: roleKey(id) }); }, [deleted, id, qc]);

  if (isNotFound(q.error)) return <DetailNotFound title="Role" noun="role" list={{ href: "/roles", label: "Roles" }} />;
  if (q.error && !q.data) return <div className="grid gap-section"><PageHeader title="Role" /><Panel><Failure title="Couldn't load this role" error={q.error} source={BRAND.name} onRetry={() => void q.refetch()} /></Panel></div>;
  const r = q.data;
  if (!r || skeleton) return <LoadingShape sections={ROLE_DETAIL_SHAPE} shown={skeleton} />;

  const saved = new Set(r.permissions);
  // Unsaved edits as add / remove: the matrix shows the server's current set with them applied, and Save sends only
  // them, so a change someone else made meanwhile is neither shown as an edit nor undone.
  const { added, removed } = effective;
  const value = withDraft(saved, draft);
  const dirty = added.length + removed.length > 0;
  const readOnly = r.locked
    ? "Superadmin always holds every permission, so this matrix can't be changed."
    : !can("role.edit") ? "You can view this role. Changing it needs the role edit permission." : null;
  const editBlock = r.locked ? "The Superadmin role can't be renamed." : null;

  async function save() {
    const next = await api<RoleDetailDto>(roleUrl(id), { method: "PATCH", body: JSON.stringify({ add: added, remove: removed }) });
    qc.setQueryData(roleKey(id), next);
    setDraft(null);
    toast(`Saved permissions for ${next.name}.`);
    await changed();
  }
  async function rename() {
    assertRoleName(name);
    const next = await api<RoleDetailDto>(roleUrl(id), { method: "PATCH", body: JSON.stringify({ name: name.trim() }) });
    qc.setQueryData(roleKey(id), next);
    toast(`Renamed to ${next.name}.`);
    await changed();
  }
  async function remove(role: RoleDto) {
    await api(roleUrl(id), { method: "DELETE" });
    setDeleted(true);
    toast(`Deleted ${role.name}.`);
    router.push("/roles");
    await changed(roleKey(id));
  }

  return (
    <div className="grid gap-section" onPointerDown={preloadDialog} onFocus={preloadDialog}>
      <PageHeader title={r.name}
        description={`${plural(r.userCount, "user", "users")} · ${plural(r.memberCount, "member of a space", "members of spaces")} · ${formatNumber(r.permissions.length)} of ${formatNumber(r.catalog.length)} permissions${r.locked ? " · Locked" : ""}`}
        actions={can("user.view") && r.userCount > 0 && <Button asChild variant="link"><Link href={`/users?role=${encodeURIComponent(r.name)}`}>View users<Icon icon={ArrowRightIcon} /></Link></Button>}
        more={[
          ...(can("role.edit") ? [{ label: "Rename role", reason: editBlock, onSelect: () => { setName(r.name); setDialog("rename"); } }] : []),
          ...(can("role.delete") ? [{ label: "Delete role", reason: deleteBlock(r), destructive: true as const, confirm: {
            title: `Delete ${r.name}`, description: "No user and no member of a space has this role.", impact: ["The role and its permission set are removed.", "This can't be undone."], onConfirm: () => remove(r),
          } }] : []),
        ]} />
      {q.error && <Notice tone="warn" live>Couldn&apos;t refresh this role; showing the last loaded permissions.</Notice>}
      <Panel flush icon={KeyIcon} title="In the app" description="Apply to users who hold this role on the Users page. Header checkboxes switch a whole module, an action in every module, or everything"
        actions={!readOnly && (
          <div className="flex flex-wrap items-center gap-2">
            <span role="status" className="text-caption text-fg-2">{dirty ? `${formatNumber(added.length)} to add, ${formatNumber(removed.length)} to remove` : "Change a permission to save."}</span>
            {dirty && <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Discard changes</Button>}
            <Button size="sm" disabled={!dirty} onClick={() => setDialog("save")}>Save permissions</Button>
          </div>
        )}>
        {readOnly && <div className="px-3 pt-3"><Notice>{readOnly}</Notice></div>}
        <PermissionMatrix label={`Permissions of ${r.name}`} value={value} allowed={perms} catalog={appCatalog} modules={APP_MODULES}
          onChange={readOnly ? undefined : (edit) => setDraft((d) => mx.applyEdit(saved, d, edit, perms))} />
      </Panel>
      <Panel flush icon={KeyIcon} title="In a space" description="Apply in the spaces where someone is a member with this role, the same in every space. Every member reads the space; these are the changes">
        <SpacePermissions value={value} catalog={r.catalog} allowed={perms} onChange={readOnly ? undefined : (edit) => setDraft((d) => mx.applyEdit(saved, d, edit, perms))} />
      </Panel>

      {dialog === "save" && (
        <ConfirmActionDialog open onOpenChange={(o) => { if (!o) setDialog(null); }} auditFields={false} reasons={[]} title={`Save permissions for ${r.name}`}
          description={`${plural(added.length, "permission", "permissions")} added, ${plural(removed.length, "permission", "permissions")} removed.`}
          impact={[
            ...(added.length ? [`Adds ${list(added)}`] : []),
            ...(removed.length ? [`Removes ${list(removed)}`] : []),
            "Other permissions of this role stay as they are now, including changes someone else made after you opened this page.",
            `${plural(r.userCount + r.memberCount, "holder gets", "holders get")} the change on their next request.`,
          ]}
          actionLabel="Save permissions" onConfirm={save} />
      )}
      {guard.leaving && (
        <ConfirmActionDialog open onOpenChange={(o) => { if (!o) guard.stay(); }} auditFields={false} reasons={[]} destructive title="Leave without saving"
          description={`${plural(added.length + removed.length, "permission change", "permission changes")} to ${r.name} aren't saved.`}
          impact={["The unsaved changes are discarded."]} actionLabel="Leave page" onConfirm={async () => { setDraft(null); guard.leave(); }} />
      )}
      {dialog === "rename" && (
        <ConfirmActionDialog open onOpenChange={(o) => { if (!o) setDialog(null); }} auditFields={false} reasons={[]} title={`Rename ${r.name}`}
          description="Users with this role keep it under the new name." impact={[]} actionLabel="Rename role"
          lead={<RoleNameField value={name} onChange={setName} />} onConfirm={rename} />
      )}
    </div>
  );
}
