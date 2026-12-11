"use client";

// Add or edit a lookup of a report design (DEC-072 stage 4): another database asked per row. The database is one the
// space registered (Reports · Connections); the keys are fields of the row, sent as the rows of `:keys`; the query is
// one SELECT (the API checks it is nothing else at every save and before every run) answering `k._k` and the columns
// named, which become fields of the Data pane. A row without a match keeps its place with those fields empty.
import { useState } from "react";
import type { ReportFieldsDto, ReportLookup } from "@starterkit/shared/contracts/reports";
import { LOOKUP_KEY_TYPE_LABEL, type LookupKeyType, LOOKUP_KEYS_MAX } from "@starterkit/shared/lookups";
import dynamic from "next/dynamic";
import Link from "next/link";
import { Checkbox, ErrorSummary, Field, Notice, RepeatableField } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@starterkit/ui/ui/dialog";
import { Input } from "@starterkit/ui/ui/input";
import { Select } from "@starterkit/ui/ui/select";
import { Textarea } from "@starterkit/ui/ui/textarea";
import { DB_ENGINE_LABEL } from "./database-model";
import { columnsOf, keyNameOf, LOOKUP_KEY_TYPES, type LookupDraft, lookupDraftOf, lookupOf, lookupProblems, newKey, starterQuery } from "./lookup-model";
import { reportsHref, useDatabaseOptions } from "./use-reports";

const DatabaseDialog = dynamic(() => import("./database-dialog").then((m) => m.DatabaseDialog), { ssr: false });
const LABELS = { name: "Name", database: "Database", keys: "Match on", columns: "Columns it brings", query: "Query", timeoutSeconds: "Timeout" };

export function LookupDialog({ spaceId, saved, taken, fields, addDatabase, onSave, onClose }: {
  spaceId: string; saved: ReportLookup | null; /** The names of the design's other lookups. */ taken: readonly string[];
  /** The row's own fields a key may read (no lookup's). */ fields: ReportFieldsDto["groups"]; /** Whether the person may add a database here. */ addDatabase: boolean;
  onSave: (l: ReportLookup) => void; onClose: () => void;
}) {
  const options = useDatabaseOptions(spaceId);
  const list = options.data?.items ?? [];
  const [d, setD] = useState<LookupDraft>(() => lookupDraftOf(saved));
  const [tried, setTried] = useState(false);
  const [adding, setAdding] = useState(false);
  const problems = lookupProblems(d, taken);
  const shown = tried ? problems : {};
  const set = (patch: Partial<LookupDraft>) => setD((x) => ({ ...x, ...patch }));
  const setKey = (id: string, patch: Partial<LookupDraft["keys"][number]>) => set({ keys: d.keys.map((k) => (k.id === id ? { ...k, ...patch } : k)) });
  const cols = columnsOf(d.columns);
  const engine = list.find((x) => x.id === d.database)?.engine;
  const submit = () => {
    setTried(true);
    if (Object.keys(problems).length) return;
    onSave(lookupOf(d));
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-160">
        <form onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); submit(); }} noValidate>
          <DialogHeader>
            <DialogTitle>{saved ? `Edit lookup ${saved.name}` : "Add lookup"}</DialogTitle>
            <DialogDescription>Values another database holds, joined to each row by a key. A row without a match stays in the report with these columns empty.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="grid min-w-0 gap-4">
              {tried && Object.keys(shown).length > 0 && <ErrorSummary errors={shown} idPrefix="lk" labels={LABELS} />}
              <div className="grid gap-4 md:grid-cols-2">
                <Field id="lk-name" label="Name" required error={shown.name} note={saved ? "Fixed: the design's columns read it by this name." : "Lower case, such as core or branch_ref."}>
                  <Input id="lk-name" value={d.name} readOnly={!!saved} maxLength={32} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" onChange={(e) => set({ name: e.target.value })} />
                </Field>
                <Field id="lk-database" label="Database" required error={shown.database}>
                  <Select id="lk-database" value={d.database} onChange={(e) => set({ database: e.target.value })}>
                    <option value="">{options.isPending ? "Loading databases…" : list.length ? "Pick a database" : "No database yet"}</option>
                    {list.map((x) => <option key={x.id} value={x.id}>{x.name} · {DB_ENGINE_LABEL[x.engine]}</option>)}
                  </Select>
                </Field>
              </div>
              <p className="text-body-sm text-fg-2">
                {addDatabase ? <button type="button" className="cursor-pointer text-primary hover:underline" onClick={() => setAdding(true)}>Add a database</button>
                  : <>Databases are added under <Link className="text-primary hover:underline" href={reportsHref(spaceId, "/connections")}>Reports, then Connections</Link>, by who may connect this space to a database.</>}
              </p>
              <RepeatableField legend="Match on" rows={d.keys} max={LOOKUP_KEYS_MAX} addLabel="Add key"
                onAdd={() => set({ keys: [...d.keys, newKey()] })} onRemove={(id) => set({ keys: d.keys.length > 1 ? d.keys.filter((x) => x.id !== id) : [newKey()] })}
                render={(id, i) => {
                  const k = d.keys.find((x) => x.id === id)!;
                  return (
                    <div className="grid items-end gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_9rem]">
                      <Field id={`lk-key-${k.id}`} label={i ? `Field ${i + 1}` : "Field of the row"}>
                        <Select id={`lk-key-${k.id}`} value={k.ref} onChange={(e) => setKey(k.id, { ref: e.target.value, as: k.as && k.as !== keyNameOf(k.ref) ? k.as : keyNameOf(e.target.value) })}>
                          <option value="">Pick a field</option>
                          {fields.map((g) => <optgroup key={g.label} label={g.label}>{g.fields.map((f) => <option key={f.ref} value={f.ref}>{f.label}</option>)}</optgroup>)}
                        </Select>
                      </Field>
                      <Field id={`lk-as-${k.id}`} label="Key name">
                        <Input id={`lk-as-${k.id}`} value={k.as} maxLength={63} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" onChange={(e) => setKey(k.id, { as: e.target.value })} />
                      </Field>
                      <Field id={`lk-type-${k.id}`} label="Sent as">
                        <Select id={`lk-type-${k.id}`} value={k.type} onChange={(e) => setKey(k.id, { type: e.target.value as LookupKeyType })}>
                          {LOOKUP_KEY_TYPES.map((t) => <option key={t} value={t}>{LOOKUP_KEY_TYPE_LABEL[t]}</option>)}
                        </Select>
                      </Field>
                    </div>
                  );
                }} />
              {shown.keys && <p id="lk-keys" role="alert" className="text-body-sm text-down-ink">{shown.keys}</p>}
              <Field id="lk-columns" label="Columns it brings" required error={shown.columns} note="The names the query answers, with commas between: branch, holder_name. Each becomes a field of the Data pane.">
                <Input id="lk-columns" value={d.columns} autoComplete="off" spellCheck={false} autoCapitalize="none" className="font-mono" onChange={(e) => set({ columns: e.target.value })} />
              </Field>
              {cols.length > 0 && (
                <fieldset className="grid min-w-0 gap-2">
                  <legend className="mb-1 text-label text-fg">Customer data</legend>
                  <p className="text-body-sm text-fg-2">Tick the columns that hold customer data: a masked file masks them, as it does a source&apos;s.</p>
                  <div className="flex flex-wrap gap-x-5 gap-y-2">
                    {cols.map((c) => <Checkbox key={c} label={c} checked={d.customer.includes(c)} onToggle={() => set({ customer: d.customer.includes(c) ? d.customer.filter((x) => x !== c) : [...d.customer, c] })} />)}
                  </div>
                </fieldset>
              )}
              <Field id="lk-query" label="Query" required error={shown.query}
                note={`One SELECT${engine ? ` for ${DB_ENGINE_LABEL[engine]}` : ""}. :keys holds the rows' keys (alias it k); answer k._k and each column above. Nothing but SELECT is ever sent.`}>
                <Textarea id="lk-query" value={d.query} rows={7} spellCheck={false} autoCapitalize="none" className="font-mono text-mono" onChange={(e) => set({ query: e.target.value })} />
              </Field>
              {!d.query.trim() && <div><Button type="button" variant="ghost" size="sm" onClick={() => set({ query: starterQuery(d) })}>Write a starting query</Button></div>}
              <Field id="lk-timeoutSeconds" label="Timeout (seconds)" error={shown.timeoutSeconds} note="How long one batch of rows may take in a file. The preview waits 5 seconds.">
                <Input id="lk-timeoutSeconds" value={d.timeoutSeconds} inputMode="numeric" maxLength={3} autoComplete="off" className="md:w-28" onChange={(e) => set({ timeoutSeconds: e.target.value })} />
              </Field>
              <Notice>Several rows for one key: the first the database answers is used, and the preview says so. Answer one row per key to choose which, such as MAX(…) with GROUP BY k._k.</Notice>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit">{saved ? "Save lookup" : "Add lookup"}</Button>
          </DialogFooter>
        </form>
        {adding && <DatabaseDialog spaceId={spaceId} saved={null} onClose={(made) => { setAdding(false); if (made) set({ database: made.id }); }} />}
      </DialogContent>
    </Dialog>
  );
}
