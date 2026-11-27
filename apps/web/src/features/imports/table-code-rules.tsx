"use client";

import { Checkbox, EditorRow, Field, StatusChip } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { RefreshIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { statusChip, type StatusChipData } from "@/lib/shared/categories";
import type { CodeRule } from "./table-model";

const verifiedChip = (v: boolean) => (v ? statusChip("ready", "Verified") : statusChip("check", "Not verified"));

/** The code rules at a glance (the panel header): every code verified, or how many still fail their date. */
export function rulesChip(rules: readonly CodeRule[]): StatusChipData | null {
  if (!rules.length) return null;
  const open = rules.filter((r) => !r.verified).length;
  return open ? statusChip("check", `${open} of ${rules.length} not verified`) : statusChip("ready", "All verified");
}

/** Where a code's rows come from and their transaction type, as read back. */
const ruleText = (r: CodeRule) => [r.sourceType || "No source type", r.transactionType || "Transaction type from the row's provider"].join(" · ");

/**
 * The code rules of a feed (one per value of the DWH's transaction code the query reads): its source type, its
 * transaction type ("" = taken from the row) and whether its mapping was checked on real rows. A code not verified yet
 * fails its date. `readOnly` reads them back as text; `onReadAgain` (null = hidden) reads the codes from the query again,
 * keeping what was set for the codes still there.
 */
export function CodeRulesEditor({ rules, onChange, readOnly = false, onReadAgain, idPrefix = "tm-rule" }: {
  rules: readonly CodeRule[];
  onChange: (code: string, patch: Partial<Omit<CodeRule, "code">>) => void;
  readOnly?: boolean;
  onReadAgain?: (() => void) | null;
  idPrefix?: string;
}) {
  return (
    <div className="grid gap-4">
      {!rules.length ? (
        <p className="text-body-sm text-fg-3">No codes yet: every row of the query is loaded. Codes show here once the query filters on the DWH&apos;s transaction code.</p>
      ) : readOnly ? (
        <ul aria-label="Code rules" className="grid divide-y divide-line">
          {rules.map((r) => (
            <li key={r.code} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 first:pt-0 last:pb-0">
              <span className="w-24 font-mono text-mono text-fg">{r.code}</span>
              <span className="min-w-0 flex-1 text-body-sm text-fg-2">{ruleText(r)}</span>
              <StatusChip {...verifiedChip(r.verified)} />
            </li>
          ))}
        </ul>
      ) : (
        <>
          <p className="text-body-sm text-fg-2">Leave the transaction type empty to take it from each row&apos;s provider name.</p>
          <ul aria-label="Code rules" className="grid divide-y divide-line">
            {rules.map((r) => {
              const id = `${idPrefix}-${r.code}`;
              return (
                <li key={r.code} className="py-3 first:pt-0 last:pb-0">
                  <EditorRow lead={
                    <span className="flex min-h-8 flex-wrap items-center gap-2">
                      <span className="font-mono text-mono text-fg"><span className="sr-only">Code </span>{r.code}</span>
                      <StatusChip {...verifiedChip(r.verified)} />
                    </span>
                  }>
                    <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto] md:items-end">
                      <Field id={`${id}-source`} label="Source type">
                        <Input id={`${id}-source`} value={r.sourceType} maxLength={40} autoComplete="off" spellCheck={false}
                          onChange={(e) => onChange(r.code, { sourceType: e.target.value })} />
                      </Field>
                      <Field id={`${id}-type`} label="Transaction type" optional>
                        <Input id={`${id}-type`} value={r.transactionType} maxLength={100} autoComplete="off" spellCheck={false} placeholder="From the row's provider"
                          onChange={(e) => onChange(r.code, { transactionType: e.target.value })} />
                      </Field>
                      <span className="flex h-8 items-center gap-2">
                        <Checkbox id={`${id}-verified`} checked={r.verified} label={`Code ${r.code} verified`} onToggle={() => onChange(r.code, { verified: !r.verified })} />
                        <label htmlFor={`${id}-verified`} className="cursor-pointer text-body-sm text-fg">Verified</label>
                      </span>
                    </div>
                  </EditorRow>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {!readOnly && onReadAgain && (
        <div><Button type="button" variant="secondary" onClick={onReadAgain}><Icon icon={RefreshIcon} />Read codes from the query again</Button></div>
      )}
    </div>
  );
}
