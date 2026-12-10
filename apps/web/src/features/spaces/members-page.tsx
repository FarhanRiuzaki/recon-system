"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import Link from "next/link";
import { ActionMenu, activeElement, ColumnsMenu, DataTable, FilterLayout, FilterSearch, FilterSurface, focusBack, Notice, Panel, StatusChip, Toolbar } from "@starterkit/ui/ds";
import { HEALTH } from "@starterkit/ui/lib/status";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, UsersIcon } from "@starterkit/ui/ui/icons";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { PageHeader } from "@/components/shell/page-header";
import { api, errorText } from "@/lib/client/api";
import { toast } from "@starterkit/ui/ui/toast";
import { useQueryClient } from "@tanstack/react-query";
import type { SpaceDto } from "@starterkit/shared/contracts/spaces";
import { spaceMore } from "./space-settings";
import { useAuth } from "@/lib/client/auth-context";
import { useSpaceRoleOptions } from "@/lib/client/use-space-role-options";
import { useTableQuery } from "@/lib/client/use-table-query";
import type { SpaceMemberDto } from "@starterkit/shared/contracts/spaces";
import { mayDo, LAST_SPACE_ADMIN, SOURCE_ADMIN_REASON } from "@starterkit/shared/spaces";
import { activityInvestigationHref } from "@/lib/shared/activity-links";
import { SPACE_MEMBERS } from "@/lib/shared/queries";
import { MEMBER_COLUMNS } from "./member-columns";
import { SPACES_KEY, useSpace } from "./use-spaces";
import { statusTone } from "@/lib/shared/categories";

/** The member dialogs load on click, outside the page's first load (route budget, AGENTS.md §9); the import starts on the first press or focus in the page. */
const loadDialogs = () => import("./member-dialogs");
const AddMemberDialog = dynamic(() => loadDialogs().then((m) => m.AddMemberDialog), { ssr: false });
const ChangeRolesDialog = dynamic(() => loadDialogs().then((m) => m.ChangeRolesDialog), { ssr: false });
const RemoveMemberDialog = dynamic(() => loadDialogs().then((m) => m.RemoveMemberDialog), { ssr: false });
const SpaceSettingsDialog = dynamic(() => import("./space-settings-dialog").then((m) => m.SpaceSettingsDialog), { ssr: false });
const preloadDialogs = () => void loadDialogs();

const FILTER_DEFAULTS = { q: "" };
const FILTER_FIELDS = [{ key: "q", label: "Search" }] as const;
const LEGEND = [{ health: statusTone("active"), label: "Active", description: "Can sign in." }, { health: statusTone("inactive"), label: "Inactive", description: HEALTH.stopped.description }];

/**
 * A space's members (page.tsx has checked the viewer may open the space and prefetched it with the first page): who is
 * in the space and which roles of the Roles page each holds here. What a role may do is set on the Roles page only
 * (owner, 10 Dec, DEC-071), the same in every space; this page says so and links there. A member whose roles manage
 * members, or a holder of space.manage, also sees Add member and the row actions Change roles and Remove from space;
 * only a space.manage holder may grant or remove a role that connects sources.
 */
export function MembersPage({ id }: { id: string }) {
  const { can } = useAuth();
  const router = useRouter();
  const space = useSpace(id).data;
  const t = useTableQuery<SpaceMemberDto, { q: string }>(SPACE_MEMBERS(id));
  const name = space?.name ?? "";
  const canSourceAdmin = can("space.manage");
  const manage = canSourceAdmin || mayDo(space?.can ?? [], "manageMembers");
  const roleOptions = useSpaceRoleOptions(id).data;
  /** The keys of the roles that hold `action` now (none while the roles load: nothing is locked then, the API still refuses). */
  const rolesThat = (action: "manageMembers" | "connectSource") => new Set((roleOptions ?? []).filter((r) => mayDo(r.can, action)).map((r) => r.key));
  const managing = rolesThat("manageMembers"), connecting = rolesThat("connectSource");
  type Open = { kind: "add" } | { kind: "roles" | "remove"; member: SpaceMemberDto };
  const [dialog, setDialog] = useState<Open | null>(null);
  const [settings, setSettings] = useState(false);
  const qc = useQueryClient();
  // Focus goes back to what opened the dialog: the row's menu button (its item is gone by then) or Add member; the
  // next row's actions (or the list) when that row was removed (AGENTS.md §7: focus in a row that goes away moves to the next row).
  const origin = useRef<HTMLElement | null>(null);
  const rowIndex = useRef(0);
  const open = (d: Open) => {
    origin.current = document.querySelector<HTMLElement>('[data-slot="action-menu-trigger"][aria-expanded="true"]') ?? activeElement();
    const tr = origin.current?.closest("tr[data-key]");
    rowIndex.current = tr ? [...tr.parentElement!.children].indexOf(tr) : 0;
    setDialog(d);
  };
  const close = () => setDialog(null);
  // The removed row is gone by now (the dialog closes after the list refreshed), so `origin` is unusable and the fallbacks apply: the
  // row that took its place, else the one before it, else the list.
  const returnFocus = () => {
    const n = document.querySelectorAll("tr[data-key]").length;
    focusBack(origin.current, document, { fallbacks: [
      `tr[data-key]:nth-child(${Math.min(rowIndex.current + 1, Math.max(n, 1))}) [data-slot="action-menu-trigger"]`,
      '[role="region"][aria-label^="Members,"]',
    ] });
  };
  // ponytail: the only active space admin is known only while the table holds every member (no search, one page);
  // otherwise nothing is locked here and the API's 409 last_space_admin shows in the dialog. A role filter on the
  // members API would lift that ceiling.
  const complete = !t.state.q && !t.totalCapped && t.rows.length === t.total;
  const activeAdmin = (m: SpaceMemberDto) => m.active && m.roles.some((r) => managing.has(r));
  const lastAdmin = (m: SpaceMemberDto) => complete && activeAdmin(m) && !t.rows.some((o) => o.userId !== m.userId && activeAdmin(o));
  /** Why "Remove from space" is off for `m`, or null. */
  const removeBlocked = (m: SpaceMemberDto) => (lastAdmin(m) ? LAST_SPACE_ADMIN : !canSourceAdmin && m.roles.some((r) => connecting.has(r)) ? SOURCE_ADMIN_REASON : null);

  const setStatus = async (status: SpaceDto["status"]) => {
    await api<SpaceDto>(`/api/spaces/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status }) });
    toast(status === "archived" ? `Archived ${name}.` : `Unarchived ${name}.`);
    await qc.invalidateQueries({ queryKey: SPACES_KEY });
  };
  const more = space ? spaceMore(space, manage, {
    settings: () => setSettings(true),
    archive: () => setStatus("archived"),
    unarchive: () => { setStatus("active").catch((e: unknown) => toast.error(errorText(e))); },
  }) : [];

  return (
    <div className="grid gap-section" onPointerDown={manage ? preloadDialogs : undefined} onFocus={manage ? preloadDialogs : undefined}>
      <PageHeader title="Members" more={more.length ? more : undefined}
        status={space?.status === "archived" ? <StatusChip health={statusTone("archived")} label="Archived" /> : undefined}
        description={`People in the ${name} space and their roles.`}
        actions={manage ? <Button variant="create-solid" onClick={() => open({ kind: "add" })}><Icon icon={AddIcon} />Add member</Button> : undefined} />
      <FilterSurface>
      {t.staleError && <Notice tone="warn" live>Couldn&apos;t refresh the members; showing the ones loaded before. {errorText(t.staleError)}</Notice>}
      {t.viewNotRemembered && <Notice>This filter selection works at this URL, but is too long to remember in navigation. Save a named view to reopen it.</Notice>}
      <FilterLayout busy={t.paging.busy} values={{ q: t.state.q }} defaults={FILTER_DEFAULTS} fields={FILTER_FIELDS}
        onApply={(values, options) => t.set(values, options)} filters={(draft, patch) =>
          <FilterSearch label="Search members" value={draft.q} onChange={q => patch({ q })} placeholder="Name or username" />}>
      {({ summary }) => <Panel toolbar={<Toolbar end={<><SavedViewsMenu /><ColumnsMenu columns={MEMBER_COLUMNS} hidden={t.hidden} onChange={t.setHidden} /></>}>{null}</Toolbar>}
        flush icon={UsersIcon} title="All members" count={t.count} legend={LEGEND}>
        {summary}
        <DataTable label="Members" rowHeight="identity" columns={MEMBER_COLUMNS} hidden={t.hidden} rows={t.rows} rowKey={(m) => m.userId} loading={t.loading}
          sort={t.sort} onSortChange={t.onSortChange} paging={t.paging}
          error={t.loadError ? { title: "Couldn't load members", cause: errorText(t.loadError), onRetry: () => void t.query.refetch() } : null}
          empty={t.state.q
            ? { icon: UsersIcon, title: "No members match", description: "Change the search, or clear it to see every member." }
            : { icon: UsersIcon, title: "No members yet", description: "Members appear here once someone who manages this space adds them." }}
          rowActions={can("audit.view") || manage ? (m) => {
            const blocked = removeBlocked(m);
            return (
              <ActionMenu label={`Actions for ${m.name} (${m.username})`} actions={[
                ...(can("audit.view") ? [{ id: "activity", label: "View activity", onSelect: () => router.push(activityInvestigationHref("range=90d", { actorId: m.userId })) }] : []),
                ...(manage ? [
                  { id: "roles", label: "Change roles", onSelect: () => open({ kind: "roles", member: m }) },
                  { id: "remove", label: "Remove from space", destructive: true, disabled: !!blocked, hint: blocked ?? undefined, onSelect: () => open({ kind: "remove", member: m }) },
                ] : []),
              ]} />
            );
          } : undefined} />
      </Panel>}
      </FilterLayout>
      <Notice>
        What each role can do is set on the Roles page and is the same in every space. Here a person is given the roles they hold in this space.
        {can("role.view") && <>{" "}<Link href="/roles" className="underline underline-offset-4">Open Roles</Link></>}
      </Notice>
      </FilterSurface>
      {space && dialog?.kind === "add" && <AddMemberDialog space={space} canSourceAdmin={canSourceAdmin} onClose={close} returnFocus={returnFocus} />}
      {space && dialog?.kind === "roles" && (
        <ChangeRolesDialog space={space} member={dialog.member} canSourceAdmin={canSourceAdmin} lockedSpaceAdmin={lastAdmin(dialog.member)} onClose={close} returnFocus={returnFocus} />
      )}
      {space && dialog?.kind === "remove" && <RemoveMemberDialog space={space} member={dialog.member} onClose={close} returnFocus={returnFocus} />}
      {space && settings && <SpaceSettingsDialog space={space} onClose={() => setSettings(false)} />}
    </div>
  );
}
