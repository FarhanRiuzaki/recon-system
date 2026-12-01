"use client";

import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { activeElement, BlockedButton, Checkbox, Facts, focusBack, Notice } from "@starterkit/ui/ds";
import { formatNumber, plural } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Skeleton } from "@starterkit/ui/ui/skeleton";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportDedupeDto, ImportFeedDto, ImportTable, ImportTableStatusDto } from "@starterkit/shared/contracts/imports";
import { canonicalJson } from "@starterkit/shared/imports";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { api, errorText } from "@/lib/client/api";
import { importTableStatus } from "@/lib/shared/queries-imports";
import { feedUrl } from "./feed-api";
import { correctableKeyColumns, dedupeText, DEDUPE_MAX } from "./table-model";
import { IMPORTS_KEY, useTableStatus } from "./use-imports";
import { batchDateTerm, SOURCE_MEMBER } from "@starterkit/shared/import-files";

/** What the dedupe key is for, said where it is changed (spec 2026-11-30 §8). */
const KEY_PURPOSE = "The dedupe key is how a transaction is recognised when its date is read again: a row with the same key is the same transaction, "
  + "updated in place when its values changed. Choose columns that never change for a transaction.";
const CORRECTABLE = "A column the source may correct, such as an amount, doesn't belong in the key: a corrected value would read as a new transaction and the old one as deleted.";

/**
 * Revisions of a created or adopted table (spec 2026-11-30 §8): whether the table is prepared (it has deleted_at, so a
 * date read again marks rows the source no longer has as deleted), Prepare for revisions (asked first; idempotent), and
 * the dedupe key with Change dedupe key. Reads the table's state from staging; each action works on the saved table.
 */
export function TableRevisions({ feed, manage, dirty }: { feed: ImportFeedDto; manage: boolean; dirty: boolean }) {
  const qc = useQueryClient();
  const t = feed.spec.table!;
  const status = useTableStatus(feed.id);
  const loading = useDelayedFlag(status.isPending);
  const [preparing, setPreparing] = useState(false);
  const [preparingMembers, setPreparingMembers] = useState(false);
  const [changing, setChanging] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const s = status.data;
  const ready = s?.revisions === true;
  const saveFirst = dirty ? "Save the table and mapping first: this works on the saved table." : null;
  const prepareReason = !manage ? "Only someone who manages imports prepares a table." : saveFirst ?? (!s ? "Reading the table's state." : !s.exists ? `The staging database has no table ${t.name}.` : ready ? "The table is prepared." : null);
  const changeReason = !manage ? "Only someone who manages imports changes the dedupe key." : saveFirst ?? (s && !s.exists ? `The staging database has no table ${t.name}.` : null);
  const open = (set: (v: boolean) => void) => { opener.current = activeElement(); set(true); };
  // a zip package's table (spec 2026-12-01 §6): source_member says which member each row came from
  const members = s?.members;
  const membersReason = !manage ? "Only someone who manages imports prepares a table." : saveFirst ?? (!s ? "Reading the table's state." : !s.exists ? `The staging database has no table ${t.name}.` : null);

  const revisionsText = status.error ? <span className="text-down-ink">Couldn&apos;t read the table: {errorText(status.error)}</span>
    : !s ? (loading ? <Skeleton className="h-4 w-48" /> : null)
      : !s.exists ? <span className="text-fg-3">The table isn&apos;t in the staging database.</span>
        : ready ? "Prepared: a date read again updates changed rows and marks rows the source no longer has as deleted."
          : <span className="text-degraded-ink">Not prepared: a date already loaded can&apos;t be read again until it is.</span>;

  return (
    <section aria-labelledby="tm-revisions-title" className="grid gap-4 border-t border-line pt-4">
      <div className="grid gap-0.5">
        <h3 id="tm-revisions-title" className="text-title-3 text-fg">Revisions</h3>
        <p className="text-body-sm text-fg-3">A date read again is compared with its rows on the dedupe key: changed rows are updated in place, new ones added, rows the source no longer has marked deleted. Nothing is removed.</p>
      </div>
      <Facts items={[
        ["Revisions", revisionsText],
        ["Dedupe key", <span key="k" className="font-mono text-mono">{dedupeText(t.dedupe)}</span>],
        ...(members === undefined || members === null ? [] : [["Zip members", members
          ? <>Prepared: each row says its member in <span className="font-mono">source_member</span>.</>
          : <span className="text-degraded-ink">Not prepared: a feed reading every matching member can&apos;t load until it is.</span>] as const]),
      ]} />
      {status.error && <div><Button type="button" variant="secondary" size="sm" onClick={() => void status.refetch()}>Read again</Button></div>}
      <div className="flex flex-wrap gap-2">
        {!ready && (
          <BlockedButton type="button" variant="secondary" reason={prepareReason} onClick={() => open(setPreparing)}>Prepare for revisions…</BlockedButton>
        )}
        {members === false && (
          <BlockedButton type="button" variant="secondary" reason={membersReason} onClick={() => open(setPreparingMembers)}>Prepare for zip members…</BlockedButton>
        )}
        <BlockedButton type="button" variant="secondary" reason={changeReason} onClick={() => open(setChanging)}>Change dedupe key…</BlockedButton>
      </div>

      {preparing && (
        <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setPreparing(false); }} auditFields={false} reasons={[]}
          title={`Prepare ${t.name} for revisions`}
          description="Adds the deleted_at column to the table in the staging database, so a date read again can mark rows the source no longer has as deleted."
          impact={["A nullable column without a default: the table isn't rewritten and its rows stay as they are.",
            "From now on this feed is the table's only writer: no other program (the old import-host, a script) may still load it, or rows it writes could be read as changed or deleted.",
            "Recons and sources reading the table keep working; a source can read deleted_at to void a deleted row."]}
          actionLabel="Prepare table"
          onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(opener.current); }}
          onConfirm={async () => {
            let next: ImportTableStatusDto;
            try {
              next = await api<ImportTableStatusDto>(feedUrl(feed.id, "table/revisions"), { method: "POST" });
            } catch (x) {
              throw new Error(errorText(x)); // shown in the dialog
            }
            qc.setQueryData(importTableStatus(feed.id).key, next);
            toast(`Prepared ${t.name} for revisions.`);
          }} />
      )}
      {preparingMembers && (
        <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setPreparingMembers(false); }} auditFields={false} reasons={[]}
          title={`Prepare ${t.name} for zip members`}
          description="Adds the source_member column to the table in the staging database, so each row a zip's members load says which member it came from."
          impact={["A nullable column without a default: the table isn't rewritten and its rows stay as they are, without a member.",
            "Recons and sources reading the table keep working."]}
          actionLabel="Prepare table"
          onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(opener.current); }}
          onConfirm={async () => {
            let next: ImportTableStatusDto;
            try {
              next = await api<ImportTableStatusDto>(feedUrl(feed.id, "table/members"), { method: "POST" });
            } catch (x) {
              throw new Error(errorText(x)); // shown in the dialog
            }
            qc.setQueryData(importTableStatus(feed.id).key, next);
            toast(`Prepared ${t.name} for zip members.`);
          }} />
      )}
      {changing && <DedupeDialog feed={feed} table={t} onClose={() => setChanging(false)} opener={opener}
        onChanged={async () => { await qc.invalidateQueries({ queryKey: IMPORTS_KEY }); }} />}
    </section>
  );
}

/**
 * Change dedupe key: the table's columns, each in the key or not (a text one compared trimmed, in any case, or not),
 * in the table's order. The API checks the rows already there stay unique under the new key: when not, the clashing
 * keys are shown and nothing changed. A number or time in the key is warned about (a source may correct it).
 */
function DedupeDialog({ feed, table, opener, onClose, onChanged }: {
  feed: ImportFeedDto; table: ImportTable; opener: { readonly current: HTMLElement | null }; onClose: () => void; onChanged: () => Promise<void>;
}) {
  const [key, setKey] = useState<ImportTable["dedupe"]>(table.dedupe);
  // a zip package feed reading every matching member may key on the member too (spec 2026-12-01 §6)
  const memberKey = feed.spec.kind === "file" && feed.spec.location?.package?.take === "all";
  const keyTable: ImportTable = memberKey ? { ...table, columns: [...table.columns, { name: SOURCE_MEMBER, type: "varchar", required: false }] } : table;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clashes, setClashes] = useState<ImportDedupeDto["clashes"] | null>(null);
  const inKey = (c: string) => key.find((d) => d.column === c);
  // the key in the table's column order, so the index reads like the table
  const toggle = (c: string) => setKey((k) => (k.some((d) => d.column === c) ? k.filter((d) => d.column !== c)
    : keyTable.columns.flatMap((x) => (x.name === c ? [{ column: c, normalize: false }] : k.filter((d) => d.column === x.name)))));
  const normalize = (c: string) => setKey((k) => k.map((d) => (d.column === c ? { ...d, normalize: !d.normalize } : d)));
  const same = canonicalJson(key) === canonicalJson(table.dedupe);
  const correctable = correctableKeyColumns(keyTable, key);
  const reason = !key.length ? "Choose at least one column." : key.length > DEDUPE_MAX ? `A key takes at most ${DEDUPE_MAX} columns.` : same ? "This is the key the table has." : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (reason || busy) return;
    setBusy(true);
    setError(null);
    setClashes(null);
    try {
      const r = await api<ImportDedupeDto>(feedUrl(feed.id, "table/dedupe"), { method: "PUT", body: JSON.stringify({ dedupe: key }) });
      if (!r.changed) { setClashes(r.clashes); return; }
      toast(`Changed the dedupe key of ${table.name} to ${dedupeText(key)}.`);
      await onChanged();
      onClose();
    } catch (x) {
      setError(errorText(x));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="md:max-w-160" onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(opener.current); }}>
        <form noValidate onSubmit={(e) => void submit(e)} className="contents">
          <DialogHeader>
            <DialogTitle>Change dedupe key</DialogTitle>
            <DialogDescription>{KEY_PURPOSE}</DialogDescription>
          </DialogHeader>
          <DialogBody className="grid gap-4">
            <ul aria-label="Columns of the key" className="scroll-quiet grid max-h-80 divide-y divide-line overflow-y-auto">
              {keyTable.columns.map((c) => {
                const part = inKey(c.name);
                const text = c.type === "varchar" || c.type === "char";
                return (
                  <li key={c.name} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-1.5">
                    <span className="flex min-w-40 items-center gap-2">
                      <Checkbox id={`dk-${c.name}`} checked={!!part} label={`${c.name} in the dedupe key`} onToggle={() => toggle(c.name)} />
                      <label htmlFor={`dk-${c.name}`} className="cursor-pointer font-mono text-mono text-fg">{c.name}</label>
                    </span>
                    {part && text && (
                      <span className="flex items-center gap-2">
                        <Checkbox id={`dk-${c.name}-n`} checked={part.normalize} label={`Compare ${c.name} trimmed, in any case`} onToggle={() => normalize(c.name)} />
                        <label htmlFor={`dk-${c.name}-n`} className="cursor-pointer text-body-sm text-fg-2">Trimmed, any case</label>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
            {memberKey && <p className="text-caption text-fg-3"><span className="font-mono">{SOURCE_MEMBER}</span> is the zip member a row came from: in the key, each member keeps its own rows of one key.</p>}
            <p className="text-body-sm text-fg-2">New key: <span className="font-mono text-mono">{key.length ? dedupeText(key) : "none"}</span></p>
            {correctable.length > 0 ? <Notice tone="warn">{correctable.join(", ")} {correctable.length === 1 ? "is" : "are"} in the key. {CORRECTABLE}</Notice>
              : <p className="text-caption text-fg-3">{CORRECTABLE}</p>}
            {clashes && (
              <Notice tone="warn" live lines={clashes.map((c) => ({ key: c.key.join("|"), text: `${c.key.map((v) => v ?? "empty").join(" / ")}: ${plural(c.rows, "row", "rows")} (${c.dates.join(", ") || `no ${batchDateTerm(feed.kind).lower}`})` }))}>
                The rows already in the table, deleted ones included, aren&apos;t unique under this key{clashes.length >= 10 ? ` (the first ${formatNumber(clashes.length)} keys)` : ""}, so nothing changed. Add a column that tells them apart.
              </Notice>
            )}
            {error && <p role="alert" className="rounded-md bg-down-soft px-3 py-2 text-body-sm text-down-ink">{error}</p>}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
            <BlockedButton type="submit" reason={reason} disabled={busy} aria-busy={busy || undefined}>
              {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Change key
            </BlockedButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
