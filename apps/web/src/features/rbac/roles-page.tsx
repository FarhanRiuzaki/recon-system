"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ActionMenu, type Column, ColumnsMenu, DataTable, FilterLayout, FilterSurface, FilterSearch, Notice, Panel, Toolbar } from "@starterkit/ui/ds";
import { formatNumber, plural } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, KeyIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { PageHeader } from "@/components/shell/page-header";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { useTableQuery } from "@/lib/client/use-table-query";
import type { RoleDto } from "@starterkit/shared/contracts/rbac";
import { ROLES } from "@/lib/shared/queries";
import { assertRoleName, deleteBlock, RoleNameField } from "./role-name";
import { rolePage, roleUrl, useAfterRbacChange } from "./use-rbac";

/**
 * Opened on click only: the dialog loads then, outside the page's first load (route budget, AGENTS.md §9); the import
 * starts on the first press or focus in the page (intent), so it is there by the time a dialog opens.
 */
const loadDialog = () => import("@starterkit/ui/ds");
const ConfirmActionDialog = dynamic(() => loadDialog().then((m) => m.ConfirmActionDialog), { ssr: false });
const preloadDialog = () => void loadDialog();

const FILTER_DEFAULTS = { q: "" };
const FILTER_FIELDS = [{ key: "q", label: "Search" }] as const;

const LINK = "font-medium text-fg hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

export function RolesPage() {
  const { can } = useAuth();
  const router = useRouter();
  const t = useTableQuery<RoleDto, { q: string }>(ROLES);
  const set = t.set;
  const changed = useAfterRbacChange();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<RoleDto | null>(null);

  const columns: Column<RoleDto>[] = [
    { key: "name", header: "Role", sortable: true, mobile: "title", cell: (r) => (
      <span className="flex items-center gap-2"><Link href={rolePage(r.id)} className={LINK}>{r.name}</Link>{r.locked && <span className="text-caption text-fg-3">Locked</span>}</span>
    ) },
    { key: "permissions", header: "Permissions", sortable: true, align: "right", cell: (r) => formatNumber(r.permissions.length) },
    { key: "users", header: "Users", sortable: true, cell: (r) => (can("user.view") && r.userCount > 0
      ? <Link href={`/users?role=${encodeURIComponent(r.name)}`} className="text-fg hover:underline">{plural(r.userCount, "user", "users")}</Link>
      : plural(r.userCount, "user", "users")) },
    { key: "members", header: "In spaces", cell: (r) => (r.memberCount > 0 ? plural(r.memberCount, "member", "members") : <span className="text-fg-3">None</span>) },
  ];

  async function create() {
    assertRoleName(name);
    const role = await api<RoleDto>("/api/roles", { method: "POST", body: JSON.stringify({ name: name.trim() }) });
    toast(`Created ${role.name}. Pick its permissions next.`);
    await changed();
    router.push(rolePage(role.id));
  }

  async function remove(r: RoleDto) {
    await api(roleUrl(r.id), { method: "DELETE" });
    toast(`Deleted ${r.name}.`);
    await changed();
  }

  return (
    <div className="grid gap-section" onPointerDown={preloadDialog} onFocus={preloadDialog}>
      <PageHeader title="Roles" description="Sets of permissions given to users."
        actions={can("role.create") ? <Button variant="create-solid" onClick={() => { setName(""); setCreating(true); }}><Icon icon={AddIcon} />Create role</Button> : undefined} />
      <FilterSurface>
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the roles; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      {t.viewNotRemembered && <Notice>This filter selection works at this URL, but is too long to remember in navigation. Save a named view to reopen it.</Notice>}
      <FilterLayout busy={t.paging.busy} values={{ q: t.state.q }} defaults={FILTER_DEFAULTS} fields={FILTER_FIELDS}
        onApply={(values, options) => set(values, options)} filters={(draft, patch) =>
          <FilterSearch label="Search roles" value={draft.q} onChange={q => patch({ q })} placeholder="Role name" />}>
      {({ summary }) => <Panel toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={columns} hidden={t.hidden} onChange={t.setHidden} /></>}>{null}</Toolbar>}
        flush icon={KeyIcon} title="All roles" count={t.count}>
        {summary}
        <DataTable label="Roles" columns={columns} hidden={t.hidden} rows={t.rows} rowKey={(r) => r.id} loading={t.loading}
          sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
          error={t.loadError ? { title: "Couldn't load roles", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
          empty={t.state.q
            ? { icon: KeyIcon, title: "No roles match", description: "Change the search, or clear it to see every role." }
            : { icon: KeyIcon, title: "No roles yet", description: "Roles appear here after you create them." }}
          rowActions={(r) => {
            const block = deleteBlock(r);
            return <ActionMenu label={`Actions for ${r.name}`} actions={[
              { id: "open", label: "View role", onSelect: () => router.push(rolePage(r.id)) },
              ...(can("role.delete") ? [{ id: "delete", label: "Delete role", destructive: true, disabled: !!block, hint: block ?? undefined, onSelect: () => setDeleting(r) }] : []),
            ]} />;
          }} />
      </Panel>}
      </FilterLayout>
      </FilterSurface>
      {creating && (
        <ConfirmActionDialog open onOpenChange={(o) => { if (!o) setCreating(false); }} auditFields={false} reasons={[]} title="Create role"
          description="The role starts with no permissions; you pick them on the next page." impact={[]} actionLabel="Create role"
          lead={<RoleNameField value={name} onChange={setName} />} onConfirm={create} />
      )}
      {deleting && (
        <ConfirmActionDialog open onOpenChange={(o) => { if (!o) setDeleting(null); }} auditFields={false} reasons={[]} destructive title={`Delete ${deleting.name}`}
          description="No user has this role." impact={["The role and its permission set are removed.", "This can't be undone."]} actionLabel="Delete role"
          onConfirm={() => remove(deleting)} />
      )}
    </div>
  );
}
