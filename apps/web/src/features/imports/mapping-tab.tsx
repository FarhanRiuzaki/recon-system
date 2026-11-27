"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Checkbox, Field, Notice, Panel } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, RemoveIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@starterkit/ui/ui/table";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportCodeRules, ImportFeedDto } from "@starterkit/shared/contracts/imports";
import { HOST_BILLER_MAPPING } from "@starterkit/shared/imports";
import { errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { saveSpec } from "./feed-api";
import { LeaveGuard } from "./leave-guard";
import { PreviewPanel } from "./source-tab";

type Rule = ImportCodeRules["rules"][number];

/**
 * The Mapping tab: each table column from one expression over `row` (the query's columns), `code` (the row's code rule)
 * and `out` (the columns before it); empty = NULL. The code rules gate rows: a code without a rule, or not verified,
 * fails its date until its mapping is checked on real rows.
 */
export function MappingTab({ feed }: { feed: ImportFeedDto }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const manage = can("import.manage");
  const columns = feed.spec.table?.columns ?? [];
  const initial = Object.fromEntries(columns.map((c) => [c.name, feed.spec.mapping?.find((m) => m.column === c.name)?.expr ?? ""]));
  const [exprs, setExprs] = useState<Record<string, string>>(initial);
  const [codeColumn, setCodeColumn] = useState(feed.spec.codeRules?.column ?? "");
  const [rules, setRules] = useState<Rule[]>(feed.spec.codeRules?.rules ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const codeRules = codeColumn.trim() ? { column: codeColumn.trim(), rules } : null;
  const dirty = JSON.stringify(exprs) !== JSON.stringify(initial) || JSON.stringify(codeRules) !== JSON.stringify(feed.spec.codeRules ?? null);
  const editRule = (i: number, patch: Partial<Rule>) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  if (!columns.length) return <Panel title="Mapping"><div className="p-4"><Notice>Define the target table first: the mapping fills its columns.</Notice></div></Panel>;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await saveSpec(feed, { mapping: columns.map((c) => ({ column: c.name, expr: exprs[c.name] ?? "" })), codeRules });
      toast("Saved the mapping.");
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const template = () => setExprs(Object.fromEntries(columns.map((c) => [c.name, HOST_BILLER_MAPPING.find((m) => m.column === c.name)?.expr ?? exprs[c.name] ?? ""])));

  return (
    <div className="grid gap-section">
      <Panel title="Columns" description="One expression per column (CEL). row.X is a query column as text; code.source_type and code.transaction_type come from the code rules; out.X is a column mapped above. Empty is NULL.">
        <div className="grid gap-4 p-4">
          <div className="scroll-quiet overflow-x-auto rounded-md border border-line">
            <Table aria-label="Column mapping">
              <TableHeader><TableRow><TableHead>Column</TableHead><TableHead>Expression</TableHead></TableRow></TableHeader>
              <TableBody>
                {columns.map((c) => (
                  <TableRow key={c.name}>
                    <TableCell className="font-mono whitespace-nowrap">{c.name}{c.required && <span className="text-fg-3"> *</span>}</TableCell>
                    <TableCell className="w-full"><Input aria-label={`Expression for ${c.name}`} value={exprs[c.name] ?? ""} onChange={(e) => setExprs({ ...exprs, [c.name]: e.target.value })}
                      readOnly={!manage} className="min-w-96 font-mono text-body-sm" spellCheck={false} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {manage && <div><Button variant="secondary" onClick={template}>Fill from the host-biller mapping</Button></div>}
        </div>
      </Panel>
      <Panel title="Code rules" description="Per value of the code column: where the row came from, its transaction type (empty takes it from the row) and whether its mapping was checked on real rows.">
        <div className="grid gap-4 p-4">
          <Field id="code-col" label="Code column" note="A query column, like TLBTCD. Empty: no gate, every row is mapped."><Input id="code-col" value={codeColumn} onChange={(e) => setCodeColumn(e.target.value)} readOnly={!manage} className="w-44 font-mono" /></Field>
          {codeColumn.trim() && (
            <div className="scroll-quiet overflow-x-auto rounded-md border border-line">
              <Table aria-label="Code rules">
                <TableHeader><TableRow><TableHead>Code</TableHead><TableHead>Source type</TableHead><TableHead>Transaction type</TableHead><TableHead>Verified</TableHead>{manage && <TableHead><span className="sr-only">Remove</span></TableHead>}</TableRow></TableHeader>
                <TableBody>
                  {rules.map((r, i) => (
                    <TableRow key={i}>
                      <TableCell><Input aria-label="Code" value={r.code} onChange={(e) => editRule(i, { code: e.target.value })} readOnly={!manage} className="w-24 font-mono" /></TableCell>
                      <TableCell><Input aria-label="Source type" value={r.sourceType} onChange={(e) => editRule(i, { sourceType: e.target.value })} readOnly={!manage} className="w-24" /></TableCell>
                      <TableCell><Input aria-label="Transaction type" value={r.transactionType} onChange={(e) => editRule(i, { transactionType: e.target.value })} readOnly={!manage} placeholder="from the row" className="w-40" /></TableCell>
                      <TableCell><Checkbox checked={r.verified} readOnly={!manage} onToggle={() => editRule(i, { verified: !r.verified })} label={`Code ${r.code} verified`} /></TableCell>
                      {manage && <TableCell><Button size="icon" variant="remove" aria-label={`Remove code ${r.code}`} onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}><Icon icon={RemoveIcon} /></Button></TableCell>}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {manage && codeColumn.trim() && <div><Button variant="create" onClick={() => setRules((rs) => [...rs, { code: "", sourceType: "HOST", transactionType: "", verified: false }])}><Icon icon={AddIcon} />Add code</Button></div>}
          {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
          {manage && <div><Button disabled={!dirty || busy} aria-busy={busy || undefined} onClick={() => void save()}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save mapping</Button></div>}
        </div>
      </Panel>
      <PreviewPanel feed={feed} mapped unsaved={dirty ? { mapping: columns.map((c) => ({ column: c.name, expr: exprs[c.name] ?? "" })), codeRules } : null} />
      <LeaveGuard dirty={dirty && !busy} what="the mapping" />
    </div>
  );
}
