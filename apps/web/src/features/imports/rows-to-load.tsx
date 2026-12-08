"use client";

// Rows to load (owner, 8 Dec): a file feed's rules under Table and mapping, on the table's columns as edited. "Keep only
// rows where" (every rule holds) and "Leave out rows where" (any rule holds); each rule a column, a condition fit for
// its type (text: empty, one of, starts with a BIN …; a number or a date also in order) and its values. Saved with the
// table and mapping; the preview below reads them as edited.
import { EditorRow } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, RemoveIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Select } from "@starterkit/ui/ui/select";
import { Textarea } from "@starterkit/ui/ui/textarea";
import { OP_LABEL, OP_VALUES, opsFor, ROW_RULES_MAX, type RowRuleOp, ruleText } from "@starterkit/shared/import-row-rules";
import { newRuleDraft, type RuleColumn, type RuleDraft, ruleDraftProblem, ruleOfDraft, splitValues, withRuleColumn } from "./file-model";

type ListProps = {
  /** "keep": every rule must hold; "out": any rule leaves the row out. */
  kind: "keep" | "out";
  rules: readonly RuleDraft[];
  columns: readonly RuleColumn[];
  onChange: (rules: RuleDraft[]) => void;
  readOnly: boolean;
  /** Show each rule's problem (after a save was refused). */
  checked: boolean;
  idPrefix: string;
};

const TITLE = { keep: "Keep only rows where", out: "Leave out rows where" } as const;
const HINT = { keep: "A row is loaded only when every rule holds.", out: "A row is left out when any one rule holds." } as const;
const JOIN = { keep: "and", out: "or" } as const;

function RuleList({ kind, rules, columns, onChange, readOnly, checked, idPrefix }: ListProps) {
  const headingId = `${idPrefix}-title`;
  const set = (i: number, d: RuleDraft) => onChange(rules.map((r, j) => (j === i ? d : r)));
  const full = rules.length >= ROW_RULES_MAX;
  return (
    <section aria-labelledby={headingId} className="grid gap-3">
      <div>
        <h3 id={headingId} className="text-body font-medium text-fg">{TITLE[kind]}</h3>
        <p className="text-caption text-fg-3">{HINT[kind]}</p>
      </div>
      {!rules.length ? (
        <p className="text-body-sm text-fg-3">No rule.</p>
      ) : readOnly ? (
        <ul aria-label={TITLE[kind]} className="grid gap-1">
          {rules.map((r, i) => <li key={i} className="font-mono text-mono text-fg-2">{i > 0 && <span className="font-sans text-fg-3">{JOIN[kind]} </span>}{ruleText(ruleOfDraft(r))}</li>)}
        </ul>
      ) : (
        <ul aria-label={TITLE[kind]} className="grid gap-3">
          {rules.map((r, i) => {
            const id = `${idPrefix}-${i}`;
            const col = columns.find((c) => c.name === r.column);
            const problem = checked ? ruleDraftProblem(r, columns) : null;
            const shape = OP_VALUES[r.when];
            const n = shape === "list" ? splitValues(r.text).length : 0;
            const valueType = col?.kind === "date" ? "date" : "text";
            const inputMode = col?.kind === "number" ? "decimal" as const : undefined;
            return (
              <li key={i}>
                <EditorRow lead={<span className="flex min-h-8 items-center text-body-sm text-fg-3">{i === 0 ? "Where" : JOIN[kind]}</span>}
                  trailing={<Button type="button" size="icon" variant="remove" aria-label={`Remove rule ${i + 1} of ${TITLE[kind].toLowerCase()}`} onClick={() => onChange(rules.filter((_, j) => j !== i))}><Icon icon={RemoveIcon} /></Button>}>
                  <div className="grid gap-2">
                    <div className="flex flex-wrap items-start gap-2">
                      <Select id={`${id}-column`} aria-label={`Column of rule ${i + 1}`} value={r.column} aria-invalid={(!col && checked) || undefined} className="font-mono md:w-56"
                        onChange={(e) => { const c = columns.find((x) => x.name === e.target.value); if (c) set(i, withRuleColumn(r, c)); }}>
                        {!col && <option value={r.column}>{r.column} (not in the table)</option>}
                        {columns.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                      </Select>
                      <Select id={`${id}-when`} aria-label={`Condition of rule ${i + 1}`} value={r.when} className="md:w-48"
                        onChange={(e) => set(i, { ...r, when: e.target.value as RowRuleOp })}>
                        {opsFor(col?.kind ?? "text").map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}
                      </Select>
                      {shape === "one" && (
                        <Input id={`${id}-value`} aria-label={`Value of rule ${i + 1}`} type={valueType} inputMode={inputMode} value={r.text} autoComplete="off" spellCheck={false}
                          aria-invalid={!!problem || undefined} className="md:w-44" onChange={(e) => set(i, { ...r, text: e.target.value })} />
                      )}
                      {shape === "two" && (
                        <span className="flex flex-wrap items-center gap-2">
                          <Input id={`${id}-value`} aria-label={`First value of rule ${i + 1}`} type={valueType} inputMode={inputMode} value={r.text} autoComplete="off" spellCheck={false}
                            aria-invalid={!!problem || undefined} className="md:w-40" onChange={(e) => set(i, { ...r, text: e.target.value })} />
                          <span className="text-body-sm text-fg-2">and</span>
                          <Input id={`${id}-to`} aria-label={`Last value of rule ${i + 1}`} type={valueType} inputMode={inputMode} value={r.to} autoComplete="off" spellCheck={false}
                            aria-invalid={!!problem || undefined} className="md:w-40" onChange={(e) => set(i, { ...r, to: e.target.value })} />
                        </span>
                      )}
                    </div>
                    {shape === "list" && (
                      <div className="grid gap-1">
                        <Textarea id={`${id}-value`} aria-label={`Values of rule ${i + 1}`} value={r.text} rows={2} spellCheck={false} placeholder="1005, 1006"
                          aria-invalid={!!problem || undefined} aria-describedby={`${id}-help`} className="min-h-16 font-mono text-mono" onChange={(e) => set(i, { ...r, text: e.target.value })} />
                        <p id={`${id}-help`} className="text-caption text-fg-3">
                          {n ? `${n} ${n === 1 ? "value" : "values"}. ` : ""}Separate values with commas or new lines; any one of them counts. Compared trimmed, in any case.
                        </p>
                      </div>
                    )}
                    {problem && <p role="alert" className="text-body-sm text-down-ink">{problem}</p>}
                  </div>
                </EditorRow>
              </li>
            );
          })}
        </ul>
      )}
      {!readOnly && (
        <div>
          <Button type="button" variant="create" disabled={!columns.length || full} title={!columns.length ? "Add the table's columns first." : full ? `At most ${ROW_RULES_MAX} rules.` : undefined}
            onClick={() => columns[0] && onChange([...rules, newRuleDraft(columns[0])])}><Icon icon={AddIcon} />Add a rule</Button>
        </div>
      )}
    </section>
  );
}

/** Both lists, keep first. */
export function RowsToLoadEditor({ keep, out, columns, onChange, readOnly, checked, idPrefix = "rtl" }: {
  keep: readonly RuleDraft[]; out: readonly RuleDraft[]; columns: readonly RuleColumn[];
  onChange: (keep: RuleDraft[], out: RuleDraft[]) => void; readOnly: boolean; checked: boolean; idPrefix?: string;
}) {
  if (readOnly && !keep.length && !out.length) return <p className="text-body-sm text-fg-3">No rule: every mapped row is loaded.</p>;
  return (
    <div className="grid gap-section">
      <RuleList kind="keep" rules={keep} columns={columns} onChange={(k) => onChange(k, [...out])} readOnly={readOnly} checked={checked} idPrefix={`${idPrefix}-keep`} />
      <RuleList kind="out" rules={out} columns={columns} onChange={(o) => onChange([...keep], o)} readOnly={readOnly} checked={checked} idPrefix={`${idPrefix}-out`} />
    </div>
  );
}
