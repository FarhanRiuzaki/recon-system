"use client";

import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { useLeaveGuard } from "@/lib/client/use-leave-guard";

/** A tab with unsaved edits asks before a link leaves it (ui-standard §5b), as every form page does. */
export function LeaveGuard({ dirty, what }: { dirty: boolean; what: string }) {
  const guard = useLeaveGuard(dirty);
  if (!guard.leaving) return null;
  return (
    <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) guard.stay(); }} auditFields={false} reasons={[]} destructive title="Leave without saving"
      onCloseAutoFocus={(e) => { e.preventDefault(); guard.restoreFocus(); }} description={`Your changes to ${what} aren't saved.`}
      impact={["What you changed is discarded."]} actionLabel="Leave page" onConfirm={async () => guard.leave()} />
  );
}
