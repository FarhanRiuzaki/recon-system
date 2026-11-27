"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Checkbox, Field, Notice, Panel, StatusChip } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, RemoveIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Select } from "@starterkit/ui/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@starterkit/ui/ui/table";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportAdoptDto, ImportColumn, ImportFeedDto, ImportTable, ImportTableDdlDto } from "@starterkit/shared/contracts/imports";
import { COLUMN_TYPES, HOST_BILLER_COLUMNS, HOST_BILLER_DEDUPE } from "@starterkit/shared/imports";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { statusChips } from "@/lib/shared/categories";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { feedUrl, saveSpec } from "./feed-api";
import { LeaveGuard } from "./leave-guard";

const tableChip = statusChips<ImportFeedDto["tableState"]>({ missing: ["check", "Not created or adopted"], created: ["ready", "Created"], adopted: ["ready", "Adopted"] });
type Row = { name: string; type: ImportColumn["type"]; size: string; required: boolean; allowed: string };
const sizeOf = (c: ImportColumn) => (c.type === "numeric" ? (c.precision ? `${c.precision},${c.scale ?? 0}` : "") : c.length ? String(c.length) : "");
const rowOf = (c: ImportColumn): Row => ({ name: c.name, type: c.type, size: sizeOf(c), required: c.required, allowed: c.allowed?.join(", ") ?? "" });
function columnOf(r: Row): ImportColumn {
  const [p, s] = r.size.split(",").map((x) => Number(x.trim()));
  const size = r.type === "numeric" ? (r.size ? { precision: p, scale: s ?? 0 } : {}) : (r.type === "varchar" || r.type === "char") && r.size ? { length: p } : {};
  const allowed = r.allowed.split(",").map((x) => x.trim()).filter(Boolean);
  return { name: r.name.trim(), type: r.type, ...size, required: r.required, ...(allowed.length ? { allowed } : {}) };
}

/** The Table tab: the target table's name, columns and dedupe key; Create it, or Adopt an existing one; add a column later. */
export function TableTab({ feed }: { feed: ImportFeedDto }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const manage = can("import.manage");
  const t = feed.spec.table;
  const fixed = feed.tableState !== "missing";
  const [name, setName] = useState(t?.name ?? "");
  const [rows, setRows] = useState<Row[]>(t?.columns.map(rowOf) ?? []);
  const [dedupe, setDedupe] = useState<ImportTable["dedupe"]>(t?.dedupe ?? []);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adopt, setAdopt] = useState<ImportAdoptDto | null>(null);
  const [ddl, setDdl] = useState<string | null>(null);
  const [extra, setExtra] = useState<Row>({ name: "", type: "varchar", size: "", required: false, allowed: "" });
  const draft: ImportTable = { name: name.trim(), columns: rows.map(columnOf), dedupe };
  const dirty = JSON.stringify(t ?? null) !== JSON.stringify(rows.length || name ? draft : null);
  const edit = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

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
  const save = () => act("save", () => saveSpec(feed, { table: draft }), "Saved the table definition.");
  const create = () => act("create", () => api(feedUrl(feed.id, "table"), { method: "POST" }), `Created ${t?.name} in the staging database.`);
  const doAdopt = () => act("adopt", async () => {
    const r = await api<ImportAdoptDto>(feedUrl(feed.id, "table/adopt"), { method: "POST" });
    setAdopt(r);
    if (!r.matches) throw new Error("The table differs from the definition; nothing changed.");
  }, `Adopted ${t?.name}.`);
  const showDdl = () => act("ddl", async () => setDdl((await api<ImportTableDdlDto>(feedUrl(feed.id, "table/ddl"))).sql), "Showing the statements.");
  const addColumn = () => act("column", () => api(feedUrl(feed.id, "table/columns"), { method: "POST", body: JSON.stringify({ column: columnOf({ ...extra, required: false }) }) }), `Added ${extra.name}.`);
  const template = () => { setRows(HOST_BILLER_COLUMNS.map((c) => rowOf({ ...c }))); setDedupe(HOST_BILLER_DEDUPE.map((d) => ({ ...d }))); };
  const btn = (kind: string, label: string, onClick: () => void, variant: "default" | "secondary" = "secondary", disabled = false) => (
    <Button variant={variant} disabled={!!busy || disabled} aria-busy={busy === kind || undefined} onClick={onClick}>{busy === kind && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{label}</Button>
  );

  return (
    <div className="grid gap-section">
      <Panel title="Target table" description="Where the feed loads in the staging database (recon_engine_import). Every table gets file_history_id, uuid, created_at and updated_at on its own."
        actions={<StatusChip {...tableChip(feed.tableState)} />}>
        <div className="grid gap-4 p-4">
          {fixed && <Notice>The table is {feed.tableState}. Its columns can&apos;t change here any more; add an optional column below. Changing the definition sends it back to be adopted again.</Notice>}
          <Field id="tbl-name" label="Table name" note="stg_<biller>_host, lower case."><Input id="tbl-name" value={name} onChange={(e) => setName(e.target.value)} readOnly={!manage || fixed} className="font-mono md:w-96" /></Field>
          <div className="scroll-quiet overflow-x-auto rounded-md border border-line">
            <Table aria-label="Columns">
              <TableHeader><TableRow><TableHead>Column</TableHead><TableHead>Type</TableHead><TableHead>Size</TableHead><TableHead>Required</TableHead><TableHead>Allowed values</TableHead><TableHead>Dedupe key</TableHead>{manage && !fixed && <TableHead><span className="sr-only">Remove</span></TableHead>}</TableRow></TableHeader>
              <TableBody>
                {rows.map((r, i) => {
                  const inKey = dedupe.find((d) => d.column === r.name);
                  return (
                    <TableRow key={i}>
                      <TableCell><Input aria-label="Column name" value={r.name} onChange={(e) => edit(i, { name: e.target.value })} readOnly={!manage || fixed} className="w-44 font-mono" /></TableCell>
                      <TableCell><Select aria-label="Type" value={r.type} disabled={!manage || fixed} onChange={(e) => edit(i, { type: e.target.value as Row["type"] })}>{COLUMN_TYPES.map((x) => <option key={x}>{x}</option>)}</Select></TableCell>
                      <TableCell><Input aria-label="Size" value={r.size} onChange={(e) => edit(i, { size: e.target.value })} readOnly={!manage || fixed} placeholder={r.type === "numeric" ? "18,2" : ""} className="w-20" /></TableCell>
                      <TableCell><Checkbox checked={r.required} onToggle={() => edit(i, { required: !r.required })} readOnly={!manage || fixed} label={`${r.name} is required`} /></TableCell>
                      <TableCell><Input aria-label="Allowed values" value={r.allowed} onChange={(e) => edit(i, { allowed: e.target.value })} readOnly={!manage || fixed} placeholder="D, C" className="w-32" /></TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Checkbox checked={!!inKey} readOnly={!manage || fixed} label={`${r.name} in the dedupe key`} onToggle={() => setDedupe((d) => (inKey ? d.filter((x) => x.column !== r.name) : [...d, { column: r.name, normalize: false }]))} />
                        {inKey && <Checkbox checked={inKey.normalize} readOnly={!manage || fixed} label="Compare trimmed, any case" onToggle={() => setDedupe((d) => d.map((x) => (x.column === r.name ? { ...x, normalize: !x.normalize } : x)))} />}
                      </TableCell>
                      {manage && !fixed && <TableCell><Button size="icon" variant="remove" aria-label={`Remove ${r.name || "column"}`} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}><Icon icon={RemoveIcon} /></Button></TableCell>}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          {manage && !fixed && (
            <div className="flex flex-wrap gap-2">
              <Button variant="create" onClick={() => setRows((rs) => [...rs, { name: "", type: "varchar", size: "", required: false, allowed: "" }])}><Icon icon={AddIcon} />Add column</Button>
              {!rows.length && <Button variant="secondary" onClick={template}>Use the host-biller layout</Button>}
            </div>
          )}
          {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
          {adopt && !adopt.matches && <Notice tone="warn" lines={adopt.differences.map((d) => ({ key: d, text: d }))}>The table differs from this definition:</Notice>}
          {manage && (
            <div className="flex flex-wrap gap-2">
              {!fixed && btn("save", "Save table definition", () => void save(), "default", !dirty)}
              {t && btn("ddl", "Show statements", () => void showDdl())}
              {t && !fixed && !dirty && btn("create", "Create table", () => void create())}
              {t && !dirty && btn("adopt", "Adopt existing table", () => void doAdopt())}
            </div>
          )}
        </div>
      </Panel>
      {manage && fixed && (
        <Panel title="Add a column" description="One optional column, added to the table and to this definition (the table may already have rows).">
          <div className="flex flex-wrap items-end gap-3 p-4">
            <Field id="add-col" label="Column"><Input id="add-col" value={extra.name} onChange={(e) => setExtra({ ...extra, name: e.target.value })} className="w-44 font-mono" /></Field>
            <Field id="add-type" label="Type"><Select id="add-type" value={extra.type} onChange={(e) => setExtra({ ...extra, type: e.target.value as Row["type"] })}>{COLUMN_TYPES.map((x) => <option key={x}>{x}</option>)}</Select></Field>
            <Field id="add-size" label="Size"><Input id="add-size" value={extra.size} onChange={(e) => setExtra({ ...extra, size: e.target.value })} className="w-20" /></Field>
            {btn("column", "Add column", () => void addColumn(), "secondary", !extra.name.trim())}
          </div>
        </Panel>
      )}
      <LeaveGuard dirty={dirty && !busy} what="the table" />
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
