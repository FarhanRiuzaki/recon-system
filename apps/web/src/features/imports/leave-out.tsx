"use client";

// Rows to leave out (owner, 8 Dec: MERCHTXNR's QR rows have no auth code, and only its card rows are reconciled): a
// file feed's rules under Table and mapping, each a column of the table as edited; a mapped row whose column is empty
// isn't loaded (leftOutBy). Saved with the table and mapping; the preview below reads them as edited.
import { EditorRow } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, RemoveIcon } from "@starterkit/ui/ui/icons";
import { Select } from "@starterkit/ui/ui/select";
import type { LeaveOutRule } from "@starterkit/shared/import-files";
import { nextLeaveOutColumn } from "./file-model";

export function LeaveOutEditor({ rules, columns, onChange, readOnly, error, idPrefix = "lo" }: {
  rules: readonly LeaveOutRule[];
  /** The table's columns as edited. */
  columns: readonly string[];
  onChange: (rules: LeaveOutRule[]) => void;
  readOnly: boolean;
  error: string | null;
  idPrefix?: string;
}) {
  const next = nextLeaveOutColumn(rules, columns);
  const set = (i: number, column: string) => onChange(rules.map((r, j) => (j === i ? { ...r, column } : r)));
  if (readOnly) {
    return rules.length
      ? <ul aria-label="Rows to leave out" className="grid gap-1">{rules.map((r) => <li key={r.column} className="text-body-sm text-fg-2">Leave out a row when <span className="font-mono text-mono text-fg">{r.column}</span> is empty</li>)}</ul>
      : <p className="text-body-sm text-fg-3">No rule: every mapped row is loaded.</p>;
  }
  return (
    <div className="grid gap-3">
      {rules.length ? (
        <ul aria-label="Rows to leave out" className="grid gap-2">
          {rules.map((r, i) => {
            const id = `${idPrefix}-${i}`;
            // a column another rule names can't be chosen again; one taken out of the table stays listed, marked
            const options = columns.filter((c) => c === r.column || !rules.some((x) => x.column === c));
            const gone = !columns.includes(r.column);
            return (
              <li key={i}>
                <EditorRow lead={<label htmlFor={id} className="flex min-h-8 items-center text-body-sm text-fg">Leave out when</label>}
                  trailing={<Button type="button" size="icon" variant="remove" aria-label={`Remove the rule on ${r.column}`} onClick={() => onChange(rules.filter((_, j) => j !== i))}><Icon icon={RemoveIcon} /></Button>}>
                  <span className="flex min-h-8 flex-wrap items-center gap-2">
                    <Select id={id} value={r.column} aria-invalid={gone || undefined} onChange={(e) => set(i, e.target.value)} className="font-mono md:w-64">
                      {gone && <option value={r.column}>{r.column} (not in the table)</option>}
                      {options.map((c) => <option key={c} value={c}>{c}</option>)}
                    </Select>
                    <span className="text-body-sm text-fg-2">is empty</span>
                  </span>
                </EditorRow>
              </li>
            );
          })}
        </ul>
      ) : <p className="text-body-sm text-fg-3">No rule: every mapped row is loaded.</p>}
      {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
      <div>
        <Button type="button" variant="create" disabled={!next} title={next ? undefined : columns.length ? "Every column has a rule." : "Add the table's columns first."}
          onClick={() => next && onChange([...rules, { column: next, when: "empty" }])}><Icon icon={AddIcon} />Add a rule</Button>
      </div>
    </div>
  );
}
