"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useCallback, useState } from "react";
import { type ComboOption, Combobox, ConfirmActionDialog, Field } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import type { Page } from "@starterkit/shared/contracts/common";
import type { SpaceCandidateDto, SpaceMemberDto } from "@starterkit/shared/contracts/spaces";
import { RoleChecklist } from "@/components/role-checklist";
import { api, ApiError, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { useSpaceRoleOptions } from "@/lib/client/use-space-role-options";
import { spaceCandidates, spaceOptions } from "@/lib/shared/queries";
import { membershipProblems } from "@/lib/shared/membership";
import { SPACES_KEY } from "./use-spaces";

type Space = { id: string; name: string };
const memberUrl = (spaceId: string, userId: string) => `/api/spaces/${encodeURIComponent(spaceId)}/members/${encodeURIComponent(userId)}`;
const ERROR = "text-body-sm text-down-ink";
const lastAdminText = (name: string) =>
  `${name} is the only active member who manages this space's members, and a space needs at least one. Give someone else a role that manages members first.`;
/** The dialog's failure line: the final copy for a 409 last_space_admin (the table could not tell beforehand), else the server's text. */
export const memberError = (err: unknown, name: string): string =>
  err instanceof ApiError && err.code === "last_space_admin" ? lastAdminText(name) : errorText(err);

/** PUT the member's whole role set, then refresh everything under "spaces" (the members table, candidates, the caller's own roles). */
function useSetRoles(space: Space) {
  const qc = useQueryClient();
  return async (userId: string, roles: string[]) => {
    await api(memberUrl(space.id, userId), { method: "PUT", body: JSON.stringify({ roles }) });
    await qc.invalidateQueries({ queryKey: SPACES_KEY });
  };
}

/** A role dialog: title, description, the fields, an inline failure beside the submit, Cancel and the submit button. */
function RolesDialog({ title, description, phone, busy, error, submitLabel, canSubmit, create = false, onClose, onSubmit, returnFocus, focusRole, children }: {
  title: string; description: string; phone?: "top"; busy: boolean; error: string | null; submitLabel: string; canSubmit: boolean;
  /** The submit adds something (create intent, green). */
  create?: boolean;
  onClose: () => void; onSubmit: () => void; returnFocus: () => void; focusRole?: boolean; children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent phone={phone} className="max-h-[calc(100dvh-2rem)] grid-rows-[minmax(0,1fr)]" onCloseAutoFocus={(e) => { e.preventDefault(); returnFocus(); }}
        onOpenAutoFocus={focusRole ? (e) => {
          // The first role that can change, not a locked one: its reason tooltip would take the first Escape.
          const first = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[role="checkbox"]:not([aria-readonly="true"])');
          if (first) { e.preventDefault(); first.focus(); }
        } : undefined}>
        <form noValidate className="flex min-h-0 flex-col" onSubmit={(e: FormEvent) => { e.preventDefault(); if (canSubmit && !busy) onSubmit(); }}>
          <DialogHeader className="shrink-0">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <fieldset disabled={busy} className="grid min-w-0 gap-4">
            {children}
            {error && <p role="alert" className={ERROR}>{error}</p>}
          </fieldset>
          </DialogBody>
          <DialogFooter className="shrink-0">
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button type="submit" variant={create ? "create-solid" : undefined} disabled={busy || !canSubmit} aria-busy={busy || undefined}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{submitLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Runs `fn` with the dialog busy; a failure stays in the dialog (the API's 403 / 409 message). */
function useRun(onDone: () => void, name = "") {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onDone();
    } catch (err) {
      setError(memberError(err, name));
      setBusy(false);
    }
  };
  return { busy, error, run };
}

/**
 * Change roles (Figma 01 Dialog/Change roles): which roles of the Roles page the member holds in this space. Save
 * roles is off until the set changes; no role picked → the inline reason, and Save stays off; `lockedSpaceAdmin` → the
 * full "only manager" line under the roles.
 */
export function ChangeRolesDialog({ space, member, canSourceAdmin, lockedSpaceAdmin, onClose, returnFocus }: {
  space: Space; member: SpaceMemberDto; canSourceAdmin: boolean; lockedSpaceAdmin: boolean; onClose: () => void; returnFocus: () => void;
}) {
  const [roles, setRoles] = useState<string[]>(member.roles);
  const options = useSpaceRoleOptions(space.id).data;
  const setMember = useSetRoles(space);
  const { busy, error, run } = useRun(onClose, member.name);
  const none = roles.length === 0;
  const changed = [...roles].sort().join() !== [...member.roles].sort().join();
  return (
    <RolesDialog title={`Change roles for ${member.name}`} description={`The roles ${member.name} holds in the ${space.name} space.`} busy={busy} error={error}
      submitLabel="Save roles" canSubmit={changed && !none} onClose={onClose} returnFocus={returnFocus} focusRole
      onSubmit={() => void run(async () => { await setMember(member.userId, roles); toast(`Changed the roles of ${member.name} (${member.username}).`); })}>
      <RoleChecklist legend={`Roles in ${space.name}`} options={options} value={roles} onChange={setRoles} canSourceAdmin={canSourceAdmin} lockedSpaceAdmin={lockedSpaceAdmin} />
      {lockedSpaceAdmin && (
        <p className="text-body-sm text-fg-2">{lastAdminText(member.name)}</p>
      )}
      {none && <p role="alert" className={ERROR}>Pick at least one role. To take {member.name} out of this space, use Remove from space.</p>}
    </RolesDialog>
  );
}

/**
 * Add member (Figma 01 Dialog/Add member): a person from the app's users (GET …/candidates; members are marked and
 * can't be picked) and their roles; Add member stays on, and submitting without a person or a role says what is missing
 * inline (as Change roles does for no roles); one PUT for that user.
 */
export function AddMemberDialog({ space, canSourceAdmin, onClose, returnFocus }: { space: Space; canSourceAdmin: boolean; onClose: () => void; returnFocus: () => void }) {
  const qc = useQueryClient();
  const [person, setPerson] = useState<ComboOption | null>(null);
  const [roles, setRoles] = useState<string[]>([]);
  const options = useSpaceRoleOptions(space.id).data;
  const [tried, setTried] = useState(false);
  const setMember = useSetRoles(space);
  const { busy, error, run } = useRun(onClose);
  const loadOptions = useCallback(async (q: string, signal: AbortSignal) => {
    const { key, url } = spaceCandidates(space.id, q);
    const page = await qc.fetchQuery({ queryKey: key, queryFn: () => api<Page<SpaceCandidateDto>>(url, { signal }) });
    return page.items.map((c) => ({ value: c.userId, label: c.name, description: c.member ? `${c.username} (already a member)` : c.username, disabled: c.member }));
  }, [qc, space.id]);
  const problems = tried ? membershipProblems({ target: person, roles }, "person") : null;
  return (
    <RolesDialog title={`Add a member to ${space.name}`} phone="top" busy={busy} error={error} create
      description="People sign in with their bank directory account. Only people who have signed in once can be found."
      submitLabel="Add member" canSubmit onClose={onClose} returnFocus={returnFocus}
      onSubmit={() => {
        if (!person || membershipProblems({ target: person, roles }, "person")) { setTried(true); if (!person) document.getElementById("add-member-person")?.focus(); return; }
        // A candidate that can be picked is not a member yet, so its description is the username.
        void run(async () => { await setMember(person.value, roles); toast(`Added ${person.label} (${person.description}) to ${space.name}.`); });
      }}>
      <Field id="add-member-person" label="Person" required error={problems?.target}>
        <Combobox id="add-member-person" label="Person" placeholder="Name or username" value={person} onChange={setPerson} loadOptions={loadOptions}
          emptyText="No one matches. Try another name or username." />
      </Field>
      <RoleChecklist legend={`Roles in ${space.name}`} options={options} value={roles} onChange={setRoles} canSourceAdmin={canSourceAdmin} lockedSpaceAdmin={false} />
      {problems?.roles && <p role="alert" className={ERROR}>{problems.roles}</p>}
    </RolesDialog>
  );
}

/**
 * Remove from space: destructive confirm; the API's 403 / 409 stays in the dialog. Breaks and approvals come in Plan 5.
 * Removing yourself ends your access here: go where /spaces sends you next, refreshing only the switcher's list (this
 * space's members and detail would now answer 403 and flash an error before the page leaves).
 */
export function RemoveMemberDialog({ space, member, onClose, returnFocus }: {
  space: Space; member: SpaceMemberDto; onClose: () => void; returnFocus: () => void;
}) {
  const qc = useQueryClient();
  const router = useRouter();
  const self = member.userId === useAuth().user.id;
  async function remove() {
    try {
      await api(memberUrl(space.id, member.userId), { method: "DELETE" });
    } catch (err) {
      throw new Error(memberError(err, member.name));
    }
    toast(`Removed ${member.name} (${member.username}) from ${space.name}.`);
    if (self) router.push("/spaces");
    await qc.invalidateQueries({ queryKey: self ? spaceOptions().key : SPACES_KEY });
  }
  return (
    <ConfirmActionDialog open onOpenChange={(o) => { if (!o) onClose(); }} auditFields={false} reasons={[]} destructive impact={[]}
      title={`Remove ${member.name} from ${space.name}?`}
      description={`${member.name} loses access to ${space.name} right away. ${member.name}'s past actions stay in the activity log.`}
      actionLabel="Remove from space" onConfirm={remove} onCloseAutoFocus={(e) => { e.preventDefault(); returnFocus(); }} />
  );
}
