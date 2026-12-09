"use client";

import { useEffect, useState } from "react";
import { Combobox, type ComboOption, EmptyState, ErrorSummary, Field, InfoTip, InputAffix, Notice, Panel, Segmented, StatTile, StatTiles, StatTileSkeletons, StatusChip, Switch } from "@starterkit/ui/ds";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { APP_TIME_ZONE_LABEL, formatNumber } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, CheckIcon, EditIcon, RemoveIcon, SearchIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Skeleton } from "@starterkit/ui/ui/skeleton";
import { Input } from "@starterkit/ui/ui/input";
import { PasswordInput } from "@starterkit/ui/ui/password-input";
import { Select } from "@starterkit/ui/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@starterkit/ui/ui/table";
import { Textarea } from "@starterkit/ui/ui/textarea";
import type { ConnectionTestDto, LookupConnectionDto, SourceLookup, SourcePreviewDto, SourceSpec } from "@starterkit/shared/contracts/sources";
import {
  KEY_NO, LOOKUP_BATCH, LOOKUP_ENGINES, LOOKUP_KEY_TYPE_LABEL, LOOKUP_KEY_TYPES, LOOKUP_KEYS_MAX, LOOKUP_NAME, LOOKUP_TEST_SECONDS, LOOKUP_TIMEOUT_DEFAULT_SECONDS, type LookupEngine,
  LOOKUPS_MAX, type LookupKeyType,
} from "@starterkit/shared/lookups";
import { CONNECT_TIMEOUT_DEFAULT } from "@starterkit/shared/sources";
import { api, errorText } from "@/lib/client/api";
import { type StatusMeaning, statusTone } from "@/lib/shared/categories";
import { lookupServers, TYPE_LABEL } from "../spec-draft";
import { sourceApi } from "../use-sources";
import { CountPanel } from "./count-panel";
import { PreviewResult } from "./fields";
import { ctl, type Preview } from "./model";
import {
  attrFor, identOf, KEY_NO_REASON, plainSql, lookupErrorLabel, lookupProblems, LOOKUP_USES, type LookupUse, lookupUseOf, newLookup, normIdent, removeLookup, renameLookup, rowFields, rowOf, rowRef,
  type SampleOutcome, sampleTestSummary, setUse, storedAs, syncLookup, withForm, withTimeout,
} from "./lookups-model";

const ENGINE_LABEL: Record<LookupEngine, string> = { postgres: "PostgreSQL", mssql: "SQL Server" };
const DEFAULT_PORT: Record<LookupEngine, string> = { postgres: "5432", mssql: "1433" };
const OUTCOME: Record<NonNullable<SourcePreviewDto["lookups"]>["rows"][number]["outcome"], { label: string; tone: StatusMeaning }> = {
  kept: { label: "Kept", tone: "ready" }, skipped: { label: "Skipped", tone: "skipped" }, left_out: { label: "Left out", tone: "skipped" }, quarantined: { label: "Quarantined", tone: "failed" },
};

export type LookupsStepProps = {
  spec: SourceSpec;
  setSpec: (fn: (s: SourceSpec) => SourceSpec) => void;
  err: (id: string) => string | undefined;
  /** Every error on this step's controls from Next or the API, by control: the error summary at the top lists them. */
  errors: Record<string, string>;
  /** Focuses a control of this step (the summary's links). */
  onOpen: (id: string) => void;
  /** Lookup names as typed, by the name stored, while they aren't valid yet (the spec keeps the last valid one). */
  typedNames: Record<string, string>;
  /** A name as typed for the lookup stored as `stored` (undefined: none pending, the stored one stands). */
  onTypedName: (stored: string, typed: string | undefined) => void;
  /** A source admin changes the lookups (they read other databases, as the source's own reading is theirs); anyone else reads them. */
  canChange: boolean;
  spaceId: string;
  sourceId: string;
  /** The source's lookup connections known here (the draft's, and those saved in this visit). */
  connections: LookupConnectionDto[];
  onConnection: (c: LookupConnectionDto) => void;
  preview: Preview;
  /** Runs the preview with the lookups (Test on the sample); null when there is no sample to run it on yet. */
  onTest: (() => void) | null;
  /**
   * Count all rows (a database source's version): the version, the preview's business date and the spec as sent (the
   * preview's: a watermark source's table or query, not both, owner 7 Dec); null for a file source.
   */
  count: { versionId: string; businessDate: string; spec: SourceSpec } | null;
};

/** The lookups' part of a test of a spec without lookups: nothing sent, nothing skipped, no row listed by a lookup. */
const NO_LOOKUPS: NonNullable<SourcePreviewDto["lookups"]> = { skipped: 0, each: [], rows: [] };

/** How long after the last keystroke a query's keys and columns are read again. */
const SYNC_DELAY_MS = 400;

/**
 * Step 3, Lookups (spec 2026-12-01 §6): optional. Each lookup asks another database, per row, by a key of the row's
 * values, and filters the rows (no match = skipped) or completes them with its columns. A lookup names its own
 * connection (saved here, kept by the source), the SQL it runs (written by the form, or by hand: then its keys and
 * columns are read from it), and whether a row without a match is skipped. "Test on the sample" runs them on the
 * preview's rows. A field is checked when it is left, by the contract's rules, and every error of Next or the API
 * stands at its field, listed by the summary at the top.
 */
export function LookupsStep(p: LookupsStepProps) {
  const { spec, setSpec, canChange } = p;
  const list = spec.lookups ?? [];
  const add = () => setSpec((s) => ({ ...s, lookups: [...(s.lookups ?? []), newLookup(s)] }));
  const full = list.length >= LOOKUPS_MAX;
  // checked as the user leaves a field, then as they type in it (the same rules as Next and the save)
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const leave = (id: string) => setLeft((x) => (x.has(id) ? x : new Set(x).add(id)));
  const live = Object.fromEntries(lookupProblems(spec, p.typedNames).map((x) => [x.id, x.reason]));
  const err = (id: string) => p.err(id) ?? (left.has(id) ? live[id] : undefined);
  const summary = Object.fromEntries(Object.entries(p.errors).map(([id, why]) => [id.slice("src-".length), why]));
  const labels = Object.fromEntries(Object.keys(p.errors).map((id) => [id.slice("src-".length), lookupErrorLabel(spec, id)]));
  return (
    <div id="src-lookups" tabIndex={-1} className="grid gap-section outline-none">
      <ErrorSummary errors={summary} idPrefix="src" labels={labels} />
      <Panel title="Lookups" description={list.length ? `${list.length} of ${LOOKUPS_MAX} · asked per row, while the rows are read` : "Optional · no lookups: every row is read as it comes"}
        actions={canChange && list.length > 0 && (
          <Button type="button" variant="create" size="sm" onClick={add} disabled={full} title={full ? `A source takes ${LOOKUPS_MAX} lookups at most.` : undefined}><Icon icon={AddIcon} />Add a lookup</Button>
        )}>
        {list.length === 0 ? (
          <EmptyState icon={SearchIcon} title="No lookups"
            description="Most sources need none. Add one to load only the rows another database confirms, or to complete each row with a value from there, such as who authorised it."
            action={canChange ? <Button type="button" variant="create" onClick={add}><Icon icon={AddIcon} />Add a lookup</Button> : undefined} />
        ) : (
          <p className="flex items-center gap-1 text-body-sm text-fg-2">
            Each lookup asks its database once per batch of up to 500 rows. A query that fails stops the pull, and the next one tries again.
            <InfoTip label="Lookups">
              The values a stored row used are kept with it, so why it was loaded can be answered later. A lookup&rsquo;s columns can fill the record here,
              and Rows to load in Fields and mapping can test them.
            </InfoTip>
          </p>
        )}
      </Panel>
      {list.map((l, i) => <LookupCard key={i} i={i} l={l} {...p} err={err} leave={leave} />)}
      {/* without lookups too (owner, 7 Dec): the sample's outcome and Count all rows check a source before its first pull */}
      <TestPanel {...p} />
    </div>
  );
}

type Conn = { engine: LookupEngine; host: string; port: string; database: string; user: string; password: string; tls: boolean; connectTimeoutSeconds: number };
const EMPTY: Conn = { engine: "postgres", host: "", port: DEFAULT_PORT.postgres, database: "", user: "", password: "", tls: true, connectTimeoutSeconds: CONNECT_TIMEOUT_DEFAULT };
const connOf = (c: LookupConnectionDto | undefined): Conn => (c ? {
  engine: c.engine, host: c.server?.host ?? "", port: c.server ? String(c.server.port) : DEFAULT_PORT[c.engine], database: c.server?.database ?? "", user: c.server?.user ?? "",
  password: "", tls: c.options.tls, connectTimeoutSeconds: c.options.connectTimeoutSeconds,
} : EMPTY);

/** A row value's type beside it in the picker: the field's, or Computed for a computed column. */
const typeHint = (s: SourceSpec, name: string) => { const t = s.fields.find((f) => f.name === name)?.type; return t ? TYPE_LABEL[t] : "Computed"; };

/** Columns typed into a Columns field: each as the lookup names it (`norm`), `_k` refused with its reason, each once. */
function typedColumns(values: readonly string[], norm: (v: string) => string): { columns: string[]; refused: string | null } {
  const all = values.map(norm).filter(Boolean);
  const columns = [...new Set(all.filter((c) => c.toLowerCase() !== KEY_NO))];
  return { columns, refused: columns.length < new Set(all).size ? KEY_NO_REASON : null };
}

function LookupCard({ i, l, spec, setSpec, err, leave, canChange, spaceId, sourceId, connections, onConnection, typedNames, onTypedName }: LookupsStepProps & {
  i: number; l: SourceLookup; leave: (id: string) => void;
}) {
  const at = (path: string) => ctl(`lookups.${i}.${path}`);
  const set = (fn: (l: SourceLookup) => SourceLookup) => setSpec((s) => ({ ...s, lookups: (s.lookups ?? []).map((x, j) => (j === i ? fn(x) : x)) }));
  const stored = connections.find((c) => c.id === l.connection);
  const servers = lookupServers(connections);
  const nameText = typedNames[l.name] ?? l.name;
  const [refused, setRefused] = useState<string | null>(null);
  const mode = l.form ? "form" : "sql";
  // SQL mode: the keys and columns are read from the query a moment after the last keystroke (and at once when it is
  // left, and when the step opens on a stored draft); a read that changes nothing changes nothing
  const sync = () => { if (canChange && !l.form && syncLookup(spec, i) !== spec) setSpec((s) => syncLookup(s, i)); };
  useEffect(() => {
    if (!canChange || l.form) return;
    const t = setTimeout(sync, SYNC_DELAY_MS);
    return () => clearTimeout(t);
    // the query (and the mode) is what is read
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [l.query, mode, canChange]);
  const fields: ComboOption[] = rowFields(spec).map((n) => ({ value: rowRef(n), label: rowRef(n), hint: typeHint(spec, n) }));
  const setKeys = (keys: SourceLookup["keys"], match?: string[]) => set((x) => {
    const next = { ...x, keys };
    return x.form ? withForm(next, { ...x.form, match: match ?? keys.map((k, j) => x.form!.match[j] ?? rowOf(k.from) ?? k.as) }) : next;
  });
  const columnsOf = (cols: string[]) => cols.map((c) => ({ value: c, label: c }));

  const keysPart = (
    <section aria-labelledby={`${at("keys")}-title`} className="grid gap-3">
      <h3 id={`${at("keys")}-title`} className="text-title-3 text-fg">Keys sent</h3>
      <p className="text-body-sm text-fg-2">
        {l.form
          ? <>The row values the lookup finds its row by, in order. Its query reads them from <code className="font-mono text-mono">:keys</code>, one column each.</>
          : <>Read from the query: each <code className="font-mono text-mono">k.&lt;name&gt;</code> it uses is a key. Check the row value each one sends, and its type.</>}
      </p>
      <ol id={at("keys")} tabIndex={-1} className="grid gap-2 outline-none">
        {l.keys.map((k, j) => {
          const why = err(at(`keys.${j}.as`)) ?? err(at(`keys.${j}.from`)) ?? err(at(`keys.${j}.type`)) ?? err(ctl(`lookups.${i}.keys.${j}`));
          return (
            <li key={j} className="grid gap-1">
              <div className="grid gap-2 rounded-md bg-tray px-3 py-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_10rem_auto] md:items-center">
                <Input id={at(`keys.${j}.as`)} aria-label={`Key ${j + 1}: column name in :keys`} className="font-mono" value={k.as} autoComplete="off" spellCheck={false}
                  readOnly={!l.form} title={!l.form ? `Named by the query: k.${k.as}` : undefined} onBlur={() => leave(at(`keys.${j}.as`))}
                  onChange={(e) => setKeys(l.keys.map((x, m) => (m === j ? { ...x, as: normIdent(e.target.value) } : x)))} />
                <Combobox id={at(`keys.${j}.from`)} label={`Key ${j + 1}: row value sent`} options={fields} value={k.from ? { value: k.from, label: k.from } : null}
                  placeholder="Choose the row value" onBlur={() => leave(at(`keys.${j}.from`))}
                  onCreate={(text) => ({ value: text.trim(), label: text.trim() })}
                  onChange={(o) => setKeys(l.keys.map((x, m) => (m === j ? { ...x, from: o?.value ?? "", ...(l.form && o && (x.as.startsWith("key") || !x.as) ? { as: identOf(rowOf(o.value) ?? x.as) } : {}) } : x)))} />
                <Select id={at(`keys.${j}.type`)} aria-label={`Key ${j + 1}: sent as`} value={k.type ?? "text"} onChange={(e) => setKeys(l.keys.map((x, m) => (m === j ? withType(x, e.target.value as LookupKeyType) : x)))}>
                  {LOOKUP_KEY_TYPES.map((t) => <option key={t} value={t}>{LOOKUP_KEY_TYPE_LABEL[t]}</option>)}
                </Select>
                {l.form ? (
                  <Button type="button" variant="remove" size="icon-sm" aria-label={`Remove key ${j + 1}`} disabled={l.keys.length === 1}
                    onClick={() => setKeys(l.keys.filter((_, m) => m !== j), l.form?.match.filter((_, m) => m !== j))}><Icon icon={RemoveIcon} /></Button>
                ) : <span aria-hidden="true" />}
              </div>
              {why ? <p role="alert" className="text-caption text-down-ink">{why}</p>
                : !k.from.trim() && <p className="text-caption text-degraded-ink">No field of this source is named {k.as}. Choose the row value to send.</p>}
            </li>
          );
        })}
      </ol>
      {canChange && l.form && l.keys.length < LOOKUP_KEYS_MAX && (
        <span><Button type="button" variant="create" size="sm" onClick={() => {
          const used = new Set(l.keys.map((k) => rowOf(k.from)));
          const next = rowFields(spec).find((n) => !used.has(n)) ?? rowFields(spec)[0] ?? "key";
          setKeys([...l.keys, { as: identOf(next, `key_${l.keys.length + 1}`), from: rowRef(next) }]);
        }}><Icon icon={AddIcon} />Add a key</Button></span>
      )}
    </section>
  );

  const queryPart = (
    <section aria-labelledby={`${at("query")}-title`} className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`${at("query")}-title`} className="text-title-3 text-fg">What it asks</h3>
        {l.form ? (
          <Segmented label="Write the lookup with" value={mode} options={[{ value: "form", label: "Form" }, { value: "sql", label: "SQL" }]}
            onChange={(m) => { if (m === "sql") set((x) => ({ ...x, form: undefined })); }} />
        ) : (
          <span className="text-caption text-fg-3">Written in SQL</span>
        )}
      </div>
      {l.form ? <FormPart l={l} at={at} err={err} leave={leave} set={set} columnsOf={columnsOf} refused={refused} onRefused={setRefused} /> : (
        <>
          <Field id={at("query")} label="Query" required error={err(at("query"))}
            note={`One SELECT reading :keys as a table k, answering k._k and the columns it brings, one row per key: SELECT k._k, MAX(t.auth_by) AS auth_by FROM :keys k JOIN dbo.auth_log t ON t.auth_code = k.auth_code GROUP BY k._k.`}>
            <Textarea id={at("query")} rows={7} className="font-mono text-mono" value={l.query} spellCheck={false}
              onBlur={() => { leave(at("query")); sync(); }} onChange={(e) => { const q = plainSql(e.target.value); set((x) => ({ ...x, query: q })); }} />
          </Field>
          <TimeoutField id={at("timeoutSeconds")} l={l} set={set} error={err(at("timeoutSeconds"))} leave={leave} />
          <Field id={at("columns")} label="Columns it brings" error={err(at("columns")) ?? refused ?? undefined}
            note="Read from the query's SELECT list, k._k and the keys left out. Name an expression with AS to list it. None: the lookup only tells whether a row matches.">
            <Combobox multiple id={at("columns")} label="Columns it brings" options={[]} value={columnsOf(l.columns)} placeholder="Type a column name and press Enter"
              onBlur={() => leave(at("columns"))} onCreate={(text) => ({ value: normIdent(text), label: normIdent(text) })}
              onChange={(v) => { const t = typedColumns(v.map((o) => o.value), normIdent); setRefused(t.refused); set((x) => ({ ...x, columns: t.columns })); }} />
          </Field>
          {canChange && <p className="text-caption text-fg-3">The form can&rsquo;t show a query edited by hand. Remove the lookup and add it again to start from the form.</p>}
        </>
      )}
      {mode === "form" && (
        <>
          <details id={at("query")} tabIndex={-1} open={!!err(at("query"))} className="rounded-md bg-tray px-3 py-2 outline-none">
            <summary className="cursor-pointer text-body-sm text-fg-2">The SQL the form writes</summary>
            <pre className="mt-2 overflow-x-auto whitespace-pre font-mono text-mono text-fg-2 scroll-quiet">{l.query}</pre>
          </details>
          {err(at("query")) && <p role="alert" className="text-body-sm text-down-ink">{err(at("query"))}</p>}
          <TimeoutField id={at("timeoutSeconds")} l={l} set={set} error={err(at("timeoutSeconds"))} leave={leave} />
        </>
      )}
    </section>
  );

  return (
    <Panel title={`Lookup ${l.name}`} description={stored ? servers.get(stored.id) : "Its connection isn't saved yet"}
      actions={canChange && (
        // an edit of the draft, as removing a condition (Rows to load): nothing stored goes; Leave or Back keeps the saved draft
        <Button type="button" variant="remove" size="icon-sm" aria-label={`Remove lookup ${l.name}`} title={`Remove lookup ${l.name}`} onClick={() => { onTypedName(l.name, undefined); setSpec((s) => removeLookup(s, l.name)); }}><Icon icon={RemoveIcon} /></Button>
      )} bodyClassName="grid gap-5">
      <fieldset disabled={!canChange} className="grid min-w-0 gap-5">
        <div className="grid gap-4 md:grid-cols-2">
          <Field id={at("name")} label="Name" required error={err(at("name"))} note={`Conditions and stored values read it as lookup.${LOOKUP_NAME.test(nameText) ? nameText : l.name}.<column>.`}>
            <Input id={at("name")} value={nameText} className="font-mono" autoComplete="off" spellCheck={false} onBlur={() => leave(at("name"))}
              onChange={(e) => {
                const v = normIdent(e.target.value);
                const free = !(spec.lookups ?? []).some((x, j) => j !== i && x.name === v);
                // a valid, free name is the lookup's at once (what reads it follows); anything else waits as typed
                if (v === l.name || !(LOOKUP_NAME.test(v) && free)) { onTypedName(l.name, v === l.name ? undefined : v); return; }
                onTypedName(l.name, undefined);
                setSpec((s) => renameLookup(s, l.name, v));
              }} />
          </Field>
          <div className="grid content-start gap-2">
            <span className="text-label text-fg">Without a match</span>
            <span className="inline-flex items-center gap-2">
              <Switch id={at("required")} checked={l.required} aria-describedby={`${at("required")}-note`} onChange={(e) => set((x) => ({ ...x, required: e.target.checked }))} />
              <label htmlFor={at("required")} className="text-body text-fg">Skip the row</label>
            </span>
            <span id={`${at("required")}-note`} className="text-caption text-fg-3">
              {l.required
                ? `A row the lookup finds nothing for isn't loaded; it is counted in the pull.${spec.mutable ? " Read again without a match, a row voids the record it had." : ""}`
                : "A row the lookup finds nothing for is loaded with its lookup values empty."}
            </span>
            {err(at("required")) && <p role="alert" className="text-body-sm text-down-ink">{err(at("required"))}</p>}
          </div>
        </div>

        <ConnectionPart key={l.connection || `new-${i}`} id={at("connection")} error={err(at("connection"))} stored={stored} summary={stored ? servers.get(stored.id) ?? null : null} spaceId={spaceId} sourceId={sourceId} canChange={canChange}
          onSaved={(c) => { onConnection(c); set((x) => ({ ...x, connection: c.id })); }} />

        {/* the form starts from the keys; SQL written by hand starts from the query, which names the keys */}
        {l.form ? <>{keysPart}{queryPart}</> : <>{queryPart}{keysPart}</>}

        {/* owner, 9 Dec: a pull waits until the lookup's data for the date is there */}
        <section aria-labelledby={`${at("ready")}-title`} className="grid gap-2">
          <h3 id={`${at("ready")}-title`} className="text-title-3 text-fg">Before each pull</h3>
          <Field id={at("ready")} label="Ready when" optional error={err(at("ready"))}
            note={`One SELECT on the lookup's connection with :business_date, the date the source waits for (yesterday, ${APP_TIME_ZONE_LABEL}). No row: the pull waits, reads nothing and shows it in yellow; the next pull checks again. Such as SELECT TOP 1 1 FROM dbo.auth_log WHERE tran_date = :business_date. Left empty: each pull reads at once.`}>
            <Textarea id={at("ready")} rows={3} className="font-mono text-mono" value={l.ready ?? ""} spellCheck={false}
              onBlur={() => leave(at("ready"))} onChange={(e) => { const q = plainSql(e.target.value); set((x) => ({ ...x, ready: q.trim() ? q : undefined })); }} />
          </Field>
        </section>

        {l.columns.length > 0 && (
          <section aria-labelledby={`${at("use")}-title`} className="grid gap-2">
            <h3 id={`${at("use")}-title`} className="text-title-3 text-fg">Use the values</h3>
            <p className="text-body-sm text-fg-2">Each column can fill a field of the record or be stored with it; left as Not used, Rows to load in Fields and mapping can still test it.</p>
            <ul className="grid gap-2">
              {l.columns.map((c) => {
                const use = lookupUseOf(spec, l.name, c);
                return (
                  <li key={c} className="grid gap-2 md:grid-cols-[minmax(0,14rem)_minmax(0,18rem)_minmax(0,1fr)] md:items-center">
                    <label htmlFor={at(`use.${c}`)} className="font-mono text-mono text-fg">lookup.{l.name}.{c}</label>
                    <Select id={at(`use.${c}`)} value={use} onChange={(e) => setSpec((s) => setUse(s, l.name, c, e.target.value as LookupUse))}>
                      {LOOKUP_USES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                    </Select>
                    {use === "attr" && <span className="text-caption text-fg-3">as <span className="font-mono">{storedAs(spec, l.name, c) ?? attrFor(l.name, c)}</span></span>}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </fieldset>
    </Panel>
  );
}

/**
 * The lookup's query timeout (owner, 3 Dec): whole seconds, 5–300, shown as 60 when the spec leaves it out. Typed as
 * text, so clearing the field to type another number doesn't snap back to 60; left empty it reads 60 again.
 */
function TimeoutField({ id, l, set, error, leave }: {
  id: string; l: SourceLookup; set: (fn: (l: SourceLookup) => SourceLookup) => void; error: string | undefined; leave: (id: string) => void;
}) {
  const stored = String(l.timeoutSeconds ?? LOOKUP_TIMEOUT_DEFAULT_SECONDS);
  // the text as typed while it still says what the spec holds ("" and "060" too); a change from outside (another
  // lookup removed above this one) shows the stored value
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed !== null && withTimeout(l, typed).timeoutSeconds === l.timeoutSeconds ? typed : stored;
  return (
    <div className="max-w-md">
      <Field id={id} label="Query timeout" error={error}
        note={`How long one batch of up to ${LOOKUP_BATCH} rows may take; the test on the sample waits at most ${LOOKUP_TEST_SECONDS} s.`}>
        <InputAffix id={id} suffix="seconds" inputMode="numeric" className="w-36" value={text} autoComplete="off"
          onBlur={() => { leave(id); setTyped(null); }}
          onChange={(e) => { const t = e.target.value.replace(/\D/g, "").slice(0, 4); setTyped(t); set((x) => withTimeout(x, t)); }} />
      </Field>
    </div>
  );
}

/** A key's type; a date or number key read from a typed column keeps its row expression. */
const withType = (k: SourceLookup["keys"][number], t: LookupKeyType) => {
  const { type: _drop, ...rest } = k;
  return t === "text" ? rest : { ...rest, type: t };
};

function FormPart({ l, at, err, leave, set, columnsOf, refused, onRefused }: {
  l: SourceLookup; at: (p: string) => string; err: (id: string) => string | undefined; leave: (id: string) => void; set: (fn: (l: SourceLookup) => SourceLookup) => void;
  columnsOf: (c: string[]) => ComboOption[]; refused: string | null; onRefused: (why: string | null) => void;
}) {
  const form = l.form!;
  const setForm = (patch: Partial<typeof form>) => set((x) => withForm(x, { ...x.form!, ...patch }));
  return (
    <div className="grid gap-4">
      <Field id={at("form.table")} label="Table" required error={err(at("form.table"))} note="table or schema.table in the lookup's database, such as dbo.auth_log.">
        <Input id={at("form.table")} className="font-mono" value={form.table} autoComplete="off" spellCheck={false} onBlur={() => leave(at("form.table"))} onChange={(e) => setForm({ table: e.target.value.trim() })} />
      </Field>
      <div className="grid gap-2">
        <span className="text-label text-fg">Matched by</span>
        <ul className="grid gap-2">
          {l.keys.map((k, j) => (
            <li key={j} className="grid gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-mono text-fg-2">t.</span>
                <Input id={at(`form.match.${j}`)} aria-label={`Table column key ${k.as} matches`} className="w-56 font-mono" value={form.match[j] ?? ""} autoComplete="off" spellCheck={false} onBlur={() => leave(at(`form.match.${j}`))}
                  onChange={(e) => setForm({ match: l.keys.map((_, m) => (m === j ? e.target.value.trim() : form.match[m] ?? "")) })} />
                <span className="text-body-sm text-fg-2">= key</span>
                <span className="font-mono text-mono text-fg">{k.as}</span>
              </div>
              {err(at(`form.match.${j}`)) && <p role="alert" className="text-caption text-down-ink">{err(at(`form.match.${j}`))}</p>}
            </li>
          ))}
        </ul>
      </div>
      <Field id={at("form.columns")} label="Columns to bring" error={err(at("form.columns")) ?? err(at("columns")) ?? refused ?? undefined} note="The table's columns each row gets, named in lower case. None: the lookup only tells whether a row matches.">
        <Combobox multiple id={at("form.columns")} label="Columns to bring" options={[]} value={columnsOf(form.columns)} placeholder="Type a column name and press Enter"
          onBlur={() => leave(at("form.columns"))} onCreate={(text) => ({ value: text.trim(), label: text.trim() })}
          onChange={(v) => { const t = typedColumns(v.map((o) => o.value), (c) => c.trim()); onRefused(t.refused); setForm({ columns: t.columns }); }} />
      </Field>
      <div className="grid gap-4 md:grid-cols-2">
        <Field id={at("form.where")} label="Only table rows where" optional error={err(at("form.where"))} note="SQL on the table t, such as t.status = 'A'.">
          <Input id={at("form.where")} className="font-mono" value={form.where ?? ""} autoComplete="off" spellCheck={false}
            onChange={(e) => setForm({ where: e.target.value || undefined })} />
        </Field>
        <Field id={at("form.pick")} label="Several table rows for one key" note={form.pick === "max" ? "Each column takes its highest value." : "The pull stops with an error: nothing is picked at random."}>
          <Select id={at("form.pick")} value={form.pick} onChange={(e) => setForm({ pick: e.target.value as "one" | "max" })} disabled={!form.columns.length}>
            <option value="one">Refuse them</option>
            <option value="max">Take the highest value</option>
          </Select>
        </Field>
      </div>
    </div>
  );
}

/** The lookup's connection: saved (its server, Change), or the form to type, test and use one. */
function ConnectionPart({ id, error, stored, summary, spaceId, sourceId, canChange, onSaved }: {
  id: string; error: string | undefined; stored: LookupConnectionDto | undefined; summary: string | null; spaceId: string; sourceId: string; canChange: boolean;
  onSaved: (c: LookupConnectionDto) => void;
}) {
  const [editing, setEditing] = useState(!stored);
  const [c, setC] = useState<Conn>(() => connOf(stored));
  const [busy, setBusy] = useState<null | "test" | "save">(null);
  const [tested, setTested] = useState<ConnectionTestDto | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const put = (patch: Partial<Conn>) => { setC((x) => ({ ...x, ...patch })); setTested(null); setFailed(null); };
  // a stored password goes again only with the same engine, host, port, database and user (REC-F2a)
  const sv = stored?.server;
  const same = !!sv && stored!.engine === c.engine && sv.host === c.host.trim() && String(sv.port) === c.port && sv.database === c.database.trim() && sv.user === c.user.trim();
  const body = () => ({
    engine: c.engine, host: c.host.trim(), port: Number(c.port), database: c.database.trim(), user: c.user.trim(),
    ...(c.password ? { password: c.password } : same ? { from: stored!.id } : {}), options: { tls: c.tls, connectTimeoutSeconds: c.connectTimeoutSeconds },
  });
  const missing = !c.host.trim() || !c.port || !c.database.trim() || !c.user.trim() || (!c.password && !same);
  async function run(kind: "test" | "save") {
    setBusy(kind);
    setFailed(null);
    try {
      if (kind === "test") setTested(await api<ConnectionTestDto>(sourceApi(spaceId, sourceId, "/lookup-connections/test"), { method: "POST", body: JSON.stringify(body()) }));
      else {
        const made = await api<LookupConnectionDto>(sourceApi(spaceId, sourceId, "/lookup-connections"), { method: "POST", body: JSON.stringify(body()) });
        onSaved(made);
        setEditing(false);
        setC((x) => ({ ...x, password: "" }));
      }
    } catch (e) {
      setFailed(errorText(e));
    } finally {
      setBusy(null);
    }
  }
  const f = (name: string) => `${id}-${name}`;
  if (!editing && stored) {
    return (
      <section aria-labelledby={f("title")} className="grid gap-2 outline-none" id={id} tabIndex={-1}>
        <h3 id={f("title")} className="text-title-3 text-fg">Connection</h3>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-body text-fg">
          <span className="min-w-0 break-words">{summary} · TLS {stored.options.tls ? "on" : "off"}</span>
          {canChange && <Button type="button" variant="link" size="sm" onClick={() => { setEditing(true); requestAnimationFrame(() => document.getElementById(f("host"))?.focus()); }}>
            <Icon icon={EditIcon} />Change<span className="sr-only"> connection</span>
          </Button>}
        </p>
        {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
      </section>
    );
  }
  return (
    <section aria-labelledby={f("title")} className="grid gap-4 outline-none" id={id} tabIndex={-1}>
      <h3 id={f("title")} className="text-title-3 text-fg">Connection</h3>
      <Notice>Use a read-only account. The app sends only one checked SELECT at a time, in a read-only transaction on PostgreSQL.</Notice>
      <Segmented label="Engine" value={c.engine} options={LOOKUP_ENGINES.map((e) => ({ value: e, label: ENGINE_LABEL[e] }))}
        onChange={(engine) => put({ engine, port: c.port === DEFAULT_PORT[c.engine] || !c.port ? DEFAULT_PORT[engine] : c.port })} />
      <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-4 md:grid-cols-[minmax(0,1fr)_9rem]">
        <Field id={f("host")} label="Host" required><Input id={f("host")} className="font-mono" value={c.host} autoComplete="off" spellCheck={false} onChange={(e) => put({ host: e.target.value })} /></Field>
        <Field id={f("port")} label="Port" required><Input id={f("port")} inputMode="numeric" className="font-mono" value={c.port} autoComplete="off" onChange={(e) => put({ port: e.target.value.replace(/\D/g, "") })} /></Field>
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <Field id={f("database")} label="Database" required><Input id={f("database")} className="font-mono" value={c.database} autoComplete="off" spellCheck={false} onChange={(e) => put({ database: e.target.value })} /></Field>
        <Field id={f("user")} label="Username" required note="A read-only account."><Input id={f("user")} className="font-mono" value={c.user} autoComplete="off" spellCheck={false} onChange={(e) => put({ user: e.target.value })} /></Field>
        <Field id={f("password")} label="Password" required={!same} note={same ? "Left empty: the saved password." : undefined}>
          <PasswordInput id={f("password")} value={c.password} autoComplete="off" onChange={(e) => put({ password: e.target.value })} />
        </Field>
      </div>
      <span className="inline-flex items-center gap-2">
        <Switch id={f("tls")} checked={c.tls} onChange={(e) => put({ tls: e.target.checked })} />
        <label htmlFor={f("tls")} className="text-body text-fg">Encrypt the connection (TLS)</label>
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" disabled={missing || busy !== null} aria-busy={busy === "test" || undefined} onClick={() => void run("test")}>
          {busy === "test" && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Test
        </Button>
        <Button type="button" disabled={missing || busy !== null || !tested?.ok} aria-busy={busy === "save" || undefined} title={!tested?.ok ? "Test the connection first." : undefined} onClick={() => void run("save")}>
          {busy === "save" && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Use this connection
        </Button>
        {stored && <Button type="button" variant="ghost" disabled={busy !== null} onClick={() => { setEditing(false); setC(connOf(stored)); setTested(null); setFailed(null); }}>Cancel</Button>}
      </div>
      {tested && (
        <p role="status" className={`flex items-start gap-1.5 text-body-sm ${tested.ok ? "text-healthy-ink" : "text-down-ink"}`}>
          {tested.ok && <Icon icon={CheckIcon} className="mt-0.5 size-4 shrink-0" />}{tested.message}
        </p>
      )}
      {(failed ?? error) && <p role="alert" className="text-body-sm text-down-ink">{failed ?? error}</p>}
      {!tested && !failed && <p className="text-caption text-fg-3">Test the connection, then use it. A changed connection is saved as a new one, so the published version keeps its own until this one is approved.</p>}
    </section>
  );
}

/** The row list's filter on Test on the sample: every listed row, or one outcome. */
type RowFilter = "all" | SampleOutcome;

/**
 * Test on the sample (spec §6; owner, 3 Dec: say clearly how many rows passed): one sentence and a tile per outcome at
 * the top, each lookup's keys sent and found, the quarantine reasons with their counts, then the sample rows with their
 * lookup values, filtered by outcome. Five states: loading (the tiles' and rows' shape), empty (until the test runs),
 * error (with Test again), stale (an error over the last result) and data.
 */
function TestPanel({ spec, preview, onTest, count, spaceId, sourceId }: LookupsStepProps) {
  const result = preview.result;
  const list = spec.lookups ?? [];
  // a spec without lookups runs the sample through its conditions and mapping alone: no keys sent, no row skipped
  const r = result?.lookups ?? (result && !list.length && !preview.columnsOnly ? NO_LOOKUPS : undefined);
  const [filter, setFilter] = useState<RowFilter>("all");
  const loading = useDelayedFlag(preview.pending && !r);
  const busy = useDelayedFlag(preview.pending && !!r);
  const sum = result && r ? sampleTestSummary(spec, { ...result, lookups: r }) : null;
  const rows = r ? (filter === "all" ? r.rows : r.rows.filter((x) => x.outcome === filter)) : [];
  const share = (n: number) => (result?.lines ? n / result.lines : 0);
  const testButton = (
    <Button type="button" variant="secondary" size="sm" disabled={!onTest || preview.pending} aria-busy={preview.pending || undefined} onClick={() => onTest?.()}
      title={!onTest ? "Read a sample in Fields and mapping first." : undefined}>
      {preview.pending && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Test on the sample
    </Button>
  );
  const day = count?.businessDate ? ` of ${count.businessDate}` : "";
  const what = list.length ? `Runs the lookups on the preview's rows${day}` : `Runs the preview's rows${day} through the conditions and the mapping`;
  return (
    <Panel title="Test on the sample" description={sum ? `${day ? `Rows${day} · ` : ""}Nothing is stored` : `${what} · nothing is stored`}
      actions={testButton} bodyClassName="grid gap-4">
      {preview.error && (
        <div className="grid gap-2">
          <p role="alert" className="text-body-sm text-down-ink">{preview.error}</p>
          {r && <p className="text-caption text-fg-3">The result below is from the last test that finished.</p>}
        </div>
      )}
      {!r && !preview.error && !loading && <p className="text-body-sm text-fg-2">Run the test to see how many sample rows each lookup finds, and which are kept.</p>}
      {loading && (
        <div aria-busy="true" className="grid gap-4">
          <StatTiles><StatTileSkeletons count={4} progress /></StatTiles>
          <Skeleton className="h-24 w-full" />
        </div>
      )}
      {sum && result && r && (
        <div aria-busy={busy || undefined} className={busy ? "grid gap-4 opacity-60 transition-opacity duration-(--dur-fast)" : "grid gap-4"}>
          <p role="status" className="text-body text-fg">{sum.sentence}.</p>
          <StatTiles>
            <StatTile label="Sample rows" value={formatNumber(result.lines)} progress={1} caption="Read for the test" />
            <StatTile label="Kept" value={formatNumber(result.ok)} progress={share(result.ok)} caption="Become records" />
            {!list.length ? null : sum.skippedBy.length ? sum.skippedBy.map((x) => (
              <StatTile key={x.name ?? ""} label={`Skipped by ${x.name ?? "a lookup"}`} value={formatNumber(x.count)} progress={share(x.count)} caption="No match" />
            )) : <StatTile label="Skipped, no match" value="0" progress={0} caption="No row skipped" />}
            {result.skipped > 0 && <StatTile label="Left out by the conditions" value={formatNumber(result.skipped)} progress={share(result.skipped)} caption="Not loaded" />}
            <StatTile label="Quarantined" value={formatNumber(result.quarantined)} progress={share(result.quarantined)} caption={result.quarantined ? "Reasons below" : "No row quarantined"} />
          </StatTiles>
        </div>
      )}
      {/* all rows, counted on the server: under the sample's summary, in one place whatever the test shows, so a count keeps its state */}
      {count && <CountPanel spaceId={spaceId} sourceId={sourceId} versionId={count.versionId} spec={count.spec} businessDate={count.businessDate} />}
      {sum && result && r && (
        <div aria-busy={busy || undefined} className={busy ? "grid gap-4 opacity-60 transition-opacity duration-(--dur-fast)" : "grid gap-4"}>
          <div className={list.length ? "grid gap-4 md:grid-cols-2" : "grid gap-4"}>
            {list.length > 0 && <section aria-labelledby="src-lookups-test-keys" className="grid content-start gap-2">
              <h3 id="src-lookups-test-keys" className="text-title-3 text-fg">Keys per lookup</h3>
              <ul className="grid gap-1 text-body-sm text-fg-2">
                {r.each.map((e) => (
                  <li key={e.name} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-mono text-mono text-fg">{e.name}</span>
                    <span className="tabular-nums">{formatNumber(e.sent)} sent · {formatNumber(e.matched)} found{e.sent ? ` · ${formatNumber(Math.round((e.matched / e.sent) * 100))}%` : ""}</span>
                  </li>
                ))}
              </ul>
            </section>}
            <section aria-labelledby="src-lookups-test-reasons" className="grid content-start gap-2">
              <h3 id="src-lookups-test-reasons" className="text-title-3 text-fg">Why rows were quarantined</h3>
              {sum.reasons.length ? (
                <ul className="grid gap-1 text-body-sm text-fg-2">
                  {sum.reasons.map((x) => (
                    <li key={x.reason} className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 break-words text-fg">{x.reason}</span><span className="shrink-0 tabular-nums">× {formatNumber(x.count)}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-body-sm text-fg-2">No row was quarantined.</p>}
              {sum.reasonsPartial && <p className="text-caption text-fg-3">Counted over the first {formatNumber(result.quarantine.length)} quarantined rows.</p>}
            </section>
          </div>
          {!list.length && (
            <section aria-labelledby="src-lookups-test-rows" className="grid gap-2">
              <h3 id="src-lookups-test-rows" className="text-title-3 text-fg">Sample records</h3>
              <PreviewResult preview={{ ...preview, pending: false, error: null }} file={!count} all />
            </section>
          )}
          {list.length > 0 && <section aria-labelledby="src-lookups-test-rows" className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="src-lookups-test-rows" className="text-title-3 text-fg">Sample rows</h3>
              <div className="min-w-0 max-w-full overflow-x-auto scroll-quiet">
                <Segmented label="Show rows" value={filter} onChange={setFilter} options={[
                  { value: "all", label: "All", count: r.rows.length }, { value: "kept", label: "Kept", count: sum.counts.kept },
                  { value: "skipped", label: "Skipped", count: sum.counts.skipped }, { value: "left_out", label: "Left out", count: sum.counts.left_out },
                  { value: "quarantined", label: "Quarantined", count: sum.counts.quarantined },
                ]} />
              </div>
            </div>
            {r.rows.length < result.lines - result.deleted && <p className="text-caption text-fg-3">The first {formatNumber(r.rows.length)} rows the lookups read are listed; rows quarantined before the lookups are counted above only.</p>}
            {rows.length === 0 ? <p className="text-body-sm text-fg-2">No listed row has this result. Choose another one to see its rows.</p> : (
              <div className="min-w-0 overflow-x-auto rounded-md border border-line scroll-quiet">
                <Table aria-label="Sample rows through the lookups">
                  <TableHeader><TableRow>
                    <TableHead>Row</TableHead><TableHead>Result</TableHead>
                    {list.flatMap((l) => (l.columns.length ? l.columns.map((c) => <TableHead key={`${l.name}.${c}`} className="font-mono">{l.name}.{c}</TableHead>) : [<TableHead key={l.name} className="font-mono">{l.name}</TableHead>]))}
                  </TableRow></TableHeader>
                  <TableBody>
                    {rows.map((row) => (
                      <TableRow key={row.line}>
                        <TableCell className="tabular-nums">{row.line}</TableCell>
                        <TableCell><StatusChip health={statusTone(OUTCOME[row.outcome].tone)} label={row.by ? `${OUTCOME[row.outcome].label} by ${row.by}` : OUTCOME[row.outcome].label} /></TableCell>
                        {list.flatMap((l) => {
                          const v = row.values[l.name];
                          if (!l.columns.length) return [<TableCell key={l.name} className="text-fg-2">{v ? "Found" : "No match"}</TableCell>];
                          return l.columns.map((c) => <TableCell key={`${l.name}.${c}`} className="max-w-56 truncate font-mono text-mono text-fg-2">{v ? (v[c] ?? "∅") : "No match"}</TableCell>);
                        })}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>}
        </div>
      )}
    </Panel>
  );
}
