"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Checkbox, Disclosure, Field, Notice, Panel, StatusChip } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, RemoveIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Select } from "@starterkit/ui/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@starterkit/ui/ui/table";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportAdoptDto, ImportCodeRules, ImportColumn, ImportFeedDto, ImportTable, ImportTableDdlDto } from "@starterkit/shared/contracts/imports";
import { canonicalJson, codeRulesFromQuery, COLUMN_TYPES, HOST_BILLER_COLUMNS, HOST_BILLER_DEDUPE, HOST_BILLER_MAPPING, labelOf } from "@starterkit/shared/imports";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { statusChips } from "@/lib/shared/categories";
import { feedUrl } from "./feed-api";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { LeaveGuard } from "./leave-guard";
import { QueryTest } from "./query-test";
import { IMPORTS_KEY } from "./use-imports";

const tableChip = statusChips<ImportFeedDto["tableState"]>({ missing: ["check", "Not created or adopted"], created: ["ready", "Created"], adopted: ["ready", "Adopted"] });
type Rule = ImportCodeRules["rules"][number];
/** One column of the new table and where its value comes from: a query column (`row.X`) or an expression. */
type Row = { name: string; type: ImportColumn["type"]; size: string; required: boolean; allowed: string; expr: string };
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const fromColumn = (expr: string) => /^row\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(expr.trim())?.[1] ?? null;
const sizeOf = (c: ImportColumn) => (c.type === "numeric" ? (c.precision ? `${c.precision},${c.scale ?? 0}` : "") : c.length ? String(c.length) : "");
function columnOf(r: Row): ImportColumn {
  const [p, s] = r.size.split(",").map((x) => Number(x.trim()));
  const size = r.type === "numeric" ? (r.size ? { precision: p, scale: s ?? 0 } : {}) : (r.type === "varchar" || r.type === "char") && r.size ? { length: p } : {};
  const allowed = r.allowed.split(",").map((x) => x.trim()).filter(Boolean);
  return { name: r.name.trim(), type: r.type, ...size, required: r.required, ...(allowed.length ? { allowed } : {}) };
}
const EMPTY: Row = { name: "", type: "varchar", size: "", required: false, allowed: "", expr: "" };

/**
 * Table and mapping (owner 27 Nov: query first, then the fields of the new table): one row per column of the
 * stg_<biller>_host table, its type, whether it is required, whether it is in the dedupe key, and its source: a column
 * of the query or an expression (CEL over row, code and out). Code rules come from the query. Then Create or Adopt.
 */
export function TableMappingTab({ feed }: { feed: ImportFeedDto }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const manage = can("import.manage");
  const t = feed.spec.table;
  const fixed = feed.tableState !== "missing";
  const initialRows: Row[] = (t?.columns ?? []).map((c) => ({
    name: c.name, type: c.type, size: sizeOf(c), required: c.required, allowed: c.allowed?.join(", ") ?? "",
    expr: feed.spec.mapping?.find((m) => m.column === c.name)?.expr ?? "",
  }));
  const [name, setName] = useState(t?.name ?? "");
  const [rows, setRows] = useState<Row[]>(initialRows);
  const [dedupe, setDedupe] = useState<ImportTable["dedupe"]>(t?.dedupe ?? []);
  const [rules, setRules] = useState<Rule[]>(feed.spec.codeRules?.rules ?? codeRulesFromQuery(feed.spec.query ?? "", labelOf(feed.spec.historySource))?.rules ?? []);
  const [queryColumns, setQueryColumns] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adopt, setAdopt] = useState<ImportAdoptDto | null>(null);
  const [ddl, setDdl] = useState<string | null>(null);
  const [extra, setExtra] = useState<Row>(EMPTY);
  const table: ImportTable = { name: name.trim(), columns: rows.map(columnOf), dedupe };
  const mapping = rows.map((r) => ({ column: r.name.trim(), expr: r.expr }));
  const codeRules = rules.length ? { column: "TLBTCD", rules } : null;
  const draft = { table, mapping, codeRules };
  const saved = { table: t ?? null, mapping: feed.spec.mapping ?? null, codeRules: feed.spec.codeRules ?? null };
  // jsonb reorders keys: compare without key order, else a saved definition still reads as changed (and Create/Adopt never show)
  const dirty = canonicalJson(rows.length || name ? draft : { table: null, mapping: null, codeRules }) !== canonicalJson(saved);
  const edit = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const editRule = (i: number, patch: Partial<Rule>) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  async function act(kind: string, fn: () => Promise<unknown>, done: string) {
    setBusy(kind);
    setError(null);
    try {
      await fn();
      toast(done);
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }
  const save = () => act("save", () => api(feedUrl(feed.id), { method: "PATCH", body: JSON.stringify({ spec: { ...feed.spec, ...draft } }) }), feed.tableState === "missing" ? "Saved. Next: create the table, or adopt the one that already exists." : "Saved the table and mapping.");
  const create = () => act("create", () => api(feedUrl(feed.id, "table"), { method: "POST" }), `Created ${t?.name} in the staging database.`);
  const doAdopt = () => act("adopt", async () => {
    const r = await api<ImportAdoptDto>(feedUrl(feed.id, "table/adopt"), { method: "POST" });
    setAdopt(r);
    if (!r.matches) throw new Error("The table differs from this definition; nothing changed.");
  }, `Adopted ${t?.name}.`);
  const showDdl = () => act("ddl", async () => setDdl((await api<ImportTableDdlDto>(feedUrl(feed.id, "table/ddl"))).sql), "Showing the create statements.");
  const addColumn = () => act("column", () => api(feedUrl(feed.id, "table/columns"), { method: "POST", body: JSON.stringify({ column: columnOf({ ...extra, required: false }) }) }), `Added ${extra.name}.`);
  /** One column per query column, named in lower case, as text, taken as it is. */
  const fromQuery = () => { setRows(queryColumns.map((c) => ({ ...EMPTY, name: c.toLowerCase(), expr: IDENT.test(c) ? `row.${c}` : `row[${JSON.stringify(c)}]` }))); setDedupe([]); };
  /** import-host's stg_<biller>_host layout and its mapping (KAI, INDOVISION, GARUDA). */
  const hostLayout = () => {
    setRows(HOST_BILLER_COLUMNS.map((c) => ({ name: c.name, type: c.type, size: sizeOf(c), required: c.required, allowed: c.allowed?.join(", ") ?? "", expr: HOST_BILLER_MAPPING.find((m) => m.column === c.name)?.expr ?? "" })));
    setDedupe(HOST_BILLER_DEDUPE.map((d) => ({ ...d })));
  };
  /** A start replaces the columns: asked first once there are some (they may hold edits). */
  const [replacing, setReplacing] = useState<"query" | "host" | "empty" | null>(null);
  const apply = (k: "query" | "host" | "empty") => {
    if (k === "query") fromQuery();
    else if (k === "host") hostLayout();
    else { setRows([]); setDedupe([]); }
  };
  const start = (k: "query" | "host" | "empty") => (rows.length ? setReplacing(k) : apply(k));
  const readCodes = () => setRules(codeRulesFromQuery(feed.spec.query ?? "", labelOf(feed.spec.historySource), rules)?.rules ?? []);
  const btn = (kind: string, label: string, onClick: () => void, variant: "default" | "secondary" = "secondary", disabled = false) => (
    <Button variant={variant} disabled={!!busy || disabled} aria-busy={busy === kind || undefined} onClick={onClick}>{busy === kind && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{label}</Button>
  );
  const ro = !manage;

  return (
    <div className="grid gap-section">
      <Panel title="Query columns" description="Test the saved query on a MIS date: its columns become the sources you can pick below.">
        <div className="p-4"><QueryTest id="tm-query" feedId={feed.id} onColumns={setQueryColumns} /></div>
      </Panel>
      <Panel title="Table and mapping" actions={<StatusChip {...tableChip(feed.tableState)} />}
        description="The new staging table in recon_engine_import: one row per column, and where its value comes from. Every table also gets file_history_id, uuid, created_at and updated_at.">
        <div className="grid gap-4 p-4">
          {fixed && <Notice>The table is {feed.tableState}: its columns stay as they are. A source can still change; add an optional column below. Changing a column sends the table back to be adopted again.</Notice>}
          <Field id="tm-name" label="Table name" note="stg_<biller>_host, lower case, e.g. stg_kai_host."><Input id="tm-name" value={name} onChange={(e) => setName(e.target.value)} readOnly={ro || fixed} className="font-mono md:w-96" /></Field>
          {manage && !fixed && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-body-sm text-fg-2">{rows.length ? "Start again from:" : "Start from:"}</span>
              <Button variant="secondary" disabled={!queryColumns.length} onClick={() => start("query")}>The query&apos;s columns</Button>
              <Button variant="secondary" onClick={() => start("host")}>The host-biller layout</Button>
              {rows.length > 0 && <Button variant="caution" onClick={() => start("empty")}>Clear all columns</Button>}
              {!queryColumns.length && <span className="text-caption text-fg-3">Test the query above to start from its columns.</span>}
            </div>
          )}
          {rows.length > 0 && (
            <div className="scroll-quiet overflow-x-auto rounded-md border border-line">
              <Table aria-label="Columns and their sources">
                <TableHeader><TableRow>
                  <TableHead>Column</TableHead><TableHead>Type</TableHead><TableHead>Size</TableHead><TableHead>Required</TableHead><TableHead>Dedupe key</TableHead>
                  <TableHead>Source</TableHead>{manage && !fixed && <TableHead><span className="sr-only">Remove</span></TableHead>}
                </TableRow></TableHeader>
                <TableBody>
                  {rows.map((r, i) => {
                    const inKey = dedupe.find((d) => d.column === r.name);
                    const col = fromColumn(r.expr);
                    const pick = col !== null && (queryColumns.includes(col) || !queryColumns.length) ? col : r.expr.trim() === "" ? "" : "__expr";
                    return (
                      <TableRow key={i}>
                        <TableCell><Input aria-label="Column name" value={r.name} onChange={(e) => edit(i, { name: e.target.value })} readOnly={ro || fixed} className="w-44 font-mono" /></TableCell>
                        <TableCell><Select aria-label="Type" value={r.type} disabled={ro || fixed} onChange={(e) => edit(i, { type: e.target.value as Row["type"] })}>{COLUMN_TYPES.map((x) => <option key={x}>{x}</option>)}</Select></TableCell>
                        <TableCell><Input aria-label="Size" value={r.size} onChange={(e) => edit(i, { size: e.target.value })} readOnly={ro || fixed} placeholder={r.type === "numeric" ? "18,2" : ""} className="w-20" /></TableCell>
                        <TableCell><Checkbox checked={r.required} onToggle={() => edit(i, { required: !r.required })} readOnly={ro || fixed} label={`${r.name} is required`} /></TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Checkbox checked={!!inKey} readOnly={ro || fixed} label={`${r.name} in the dedupe key`} onToggle={() => setDedupe((d) => (inKey ? d.filter((x) => x.column !== r.name) : [...d, { column: r.name, normalize: false }]))} />
                          {inKey && <Checkbox checked={inKey.normalize} readOnly={ro || fixed} label="Trimmed, any case" onToggle={() => setDedupe((d) => d.map((x) => (x.column === r.name ? { ...x, normalize: !x.normalize } : x)))} />}
                        </TableCell>
                        <TableCell className="min-w-96">
                          <div className="grid gap-1.5">
                            <Select aria-label={`Source of ${r.name}`} value={pick} disabled={ro}
                              onChange={(e) => edit(i, { expr: e.target.value === "__expr" ? (r.expr || `row.${queryColumns[0] ?? "X"}`) : e.target.value ? `row.${e.target.value}` : "" })}>
                              <option value="">Empty (NULL)</option>
                              {(queryColumns.length ? queryColumns : col ? [col] : []).map((c) => <option key={c} value={c}>{c}</option>)}
                              <option value="__expr">Expression…</option>
                            </Select>
                            {pick === "__expr" && (
                              <Input aria-label={`Expression for ${r.name}`} value={r.expr} onChange={(e) => edit(i, { expr: e.target.value })} readOnly={ro} className="font-mono text-body-sm" spellCheck={false} />
                            )}
                          </div>
                        </TableCell>
                        {manage && !fixed && <TableCell><Button size="icon" variant="remove" aria-label={`Remove ${r.name || "column"}`} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}><Icon icon={RemoveIcon} /></Button></TableCell>}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          {manage && !fixed && rows.length > 0 && <div><Button variant="create" onClick={() => setRows((rs) => [...rs, EMPTY])}><Icon icon={AddIcon} />Add column</Button></div>}
          <p className="text-caption text-fg-3">An expression is CEL: row.X is a query column as text; code.source_type and code.transaction_type come from the code rules; out.X is a column above. e.g. scale(row.TLBF04, -2), pad_left(row.TLBF16, &quot;0&quot;, 12).</p>
          <Disclosure summary={`Code rules (${rules.length ? `${rules.filter((r) => r.verified).length} of ${rules.length} codes verified` : "none: every row is loaded"})`}>
            <div className="grid gap-3 p-3">
              <p className="text-body-sm text-fg-2">Read from the query&apos;s TLBTCD lists. A code not verified yet fails its date until its mapping is checked on real rows (Test mapping below): then tick it.</p>
              {rules.length > 0 && (
                <div className="scroll-quiet overflow-x-auto rounded-md border border-line">
                  <Table aria-label="Code rules">
                    <TableHeader><TableRow><TableHead>TLBTCD</TableHead><TableHead>Source type</TableHead><TableHead>Transaction type</TableHead><TableHead>Verified</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {rules.map((r, i) => (
                        <TableRow key={r.code}>
                          <TableCell className="font-mono">{r.code}</TableCell>
                          <TableCell><Input aria-label="Source type" value={r.sourceType} onChange={(e) => editRule(i, { sourceType: e.target.value })} readOnly={ro} className="w-24" /></TableCell>
                          <TableCell><Input aria-label="Transaction type" value={r.transactionType} onChange={(e) => editRule(i, { transactionType: e.target.value })} readOnly={ro} placeholder="from RMAPID" className="w-40" /></TableCell>
                          <TableCell><Checkbox checked={r.verified} readOnly={ro} onToggle={() => editRule(i, { verified: !r.verified })} label={`Code ${r.code} verified`} /></TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
              {manage && <div><Button variant="secondary" onClick={readCodes}>Read codes from the query again</Button></div>}
            </div>
          </Disclosure>
          {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
          {adopt && !adopt.matches && <Notice tone="warn" lines={adopt.differences.map((d) => ({ key: d, text: d }))}>The table differs from this definition:</Notice>}
          {manage && (
            <div className="flex flex-wrap gap-2">
              {btn("save", "Save table and mapping", () => void save(), "default", !dirty)}
              {t && !dirty && btn("ddl", "Show create statements", () => void showDdl())}
              {t && !fixed && !dirty && btn("create", "Create table", () => void create())}
              {t && !dirty && btn("adopt", "Adopt existing table", () => void doAdopt())}
            </div>
          )}
        </div>
      </Panel>
      {manage && fixed && (
        <Panel title="Add a column" description="One optional column, added to the table and to this definition (the table may already have rows). Map its source above after.">
          <div className="flex flex-wrap items-end gap-3 p-4">
            <Field id="tm-add" label="Column"><Input id="tm-add" value={extra.name} onChange={(e) => setExtra({ ...extra, name: e.target.value })} className="w-44 font-mono" /></Field>
            <Field id="tm-add-type" label="Type"><Select id="tm-add-type" value={extra.type} onChange={(e) => setExtra({ ...extra, type: e.target.value as Row["type"] })}>{COLUMN_TYPES.map((x) => <option key={x}>{x}</option>)}</Select></Field>
            <Field id="tm-add-size" label="Size"><Input id="tm-add-size" value={extra.size} onChange={(e) => setExtra({ ...extra, size: e.target.value })} className="w-20" /></Field>
            {btn("column", "Add column", () => void addColumn(), "secondary", !extra.name.trim())}
          </div>
        </Panel>
      )}
      {t && (
        <Panel title="Test mapping" description="The query's rows for a MIS date as the table would get them, with each row's problems. Nothing is written.">
          <div className="p-4"><QueryTest id="tm-mapped" spec={dirty ? { ...feed.spec, ...draft } : undefined} feedId={dirty ? undefined : feed.id} mapped /></div>
        </Panel>
      )}
      <LeaveGuard dirty={dirty && !busy} what="the table and mapping" />
      {replacing && (
        <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setReplacing(null); }} auditFields={false} reasons={[]} destructive
          title={replacing === "empty" ? "Clear all columns" : replacing === "host" ? "Start again from the host-biller layout" : "Start again from the query's columns"}
          description={`The ${rows.length} columns below, their sources and the dedupe key are replaced${replacing === "empty" ? " by none" : ""}. Nothing is saved until you save the table and mapping.`}
          impact={["Edits to the columns below are lost.", "The code rules stay as they are."]}
          actionLabel={replacing === "empty" ? "Clear columns" : "Replace columns"} onConfirm={async () => { apply(replacing); setReplacing(null); }} />
      )}
      {ddl && (
        <Dialog open onOpenChange={(o) => { if (!o) setDdl(null); }}>
          <DialogContent>
            <DialogHeader><DialogTitle>Create statements</DialogTitle><DialogDescription>What Create runs in the staging database, in one transaction.</DialogDescription></DialogHeader>
            <DialogBody><pre className="scroll-quiet max-h-[60vh] overflow-auto rounded-md bg-tray p-3 font-mono text-caption whitespace-pre">{ddl}</pre></DialogBody>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
