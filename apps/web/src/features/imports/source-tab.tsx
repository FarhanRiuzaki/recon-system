"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Facts, Field, Notice, Panel } from "@starterkit/ui/ds";
import { formatNumber } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { EditIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@starterkit/ui/ui/table";
import { Textarea } from "@starterkit/ui/ui/textarea";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportConnectionDto, ImportFeedDto, ImportFeedSpec, ImportPreviewDto } from "@starterkit/shared/contracts/imports";
import { api, errorText, isNotFound } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { hostConnection } from "@/lib/shared/queries-imports";
import { feedUrl, misDate, saveSpec } from "./feed-api";
import { HostConnectionDialog } from "./host-connection-dialog";
import { LeaveGuard } from "./leave-guard";

/** The host connection, or null before one is saved. */
export function useHostConnection() {
  return useQuery({ queryKey: hostConnection.key, queryFn: async () => {
    try { return await api<ImportConnectionDto>(hostConnection.url); } catch (e) { if (isNotFound(e)) return null; throw e; }
  } });
}

/** The Source tab: the shared host connection (read here, edited in its dialog), the two queries, and Preview. */
export function SourceTab({ feed }: { feed: ImportFeedDto }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const manage = can("import.manage");
  const conn = useHostConnection();
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState(feed.spec.query ?? "");
  const [ready, setReady] = useState(feed.spec.readinessQuery ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = query !== (feed.spec.query ?? "") || ready !== (feed.spec.readinessQuery ?? "");

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await saveSpec(feed, { query: query.trim() || undefined, readinessQuery: ready.trim() || undefined });
      toast("Saved the queries.");
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-section">
      <Panel title="Host connection" description="The DWH every host feed reads. Shared: a change applies to all of them."
        actions={manage ? <Button size="sm" variant="secondary" onClick={() => setEditing(true)}><Icon icon={EditIcon} />{conn.data ? "Edit host connection" : "Set host connection"}</Button> : undefined}>
        <div className="p-4">
          {conn.isLoading ? <span className="text-fg-3">Loading…</span> : conn.data ? (
            <Facts items={[
              { label: "Server", value: <span className="font-mono">{conn.data.host}:{conn.data.port}</span> },
              { label: "Database", value: <span className="font-mono">{conn.data.database}</span> },
              { label: "Login", value: <span className="font-mono">{conn.data.user}</span> },
              { label: "Host feeds", value: formatNumber(conn.data.usedBy) },
            ]} />
          ) : <Notice>No host connection yet. Host feeds read the DWH through it, so set it first.</Notice>}
        </div>
      </Panel>
      <Panel title="Queries" description="One plain SELECT each, for one MIS date: use :julian_mis_date (YYYYDDD, the clustered key) or :mis_date.">
        <div className="grid gap-4 p-4">
          <Field id="feed-query" label="Query" note="The rows of the feed for one MIS date. Their columns are what the mapping reads.">
            <Textarea id="feed-query" value={query} onChange={(e) => setQuery(e.target.value)} readOnly={!manage} rows={8} className="font-mono text-body-sm" spellCheck={false} />
          </Field>
          <Field id="feed-ready" label="Readiness query" note="Any row means the DWH has loaded the date; none is Not ready, checked again at the next run.">
            <Textarea id="feed-ready" value={ready} onChange={(e) => setReady(e.target.value)} readOnly={!manage} rows={3} className="font-mono text-body-sm" spellCheck={false} />
          </Field>
          {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
          {manage && <div><Button disabled={!dirty || busy} aria-busy={busy || undefined} onClick={() => void save()}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save queries</Button></div>}
        </div>
      </Panel>
      <PreviewPanel feed={feed} unsaved={dirty ? { query, readinessQuery: ready } : null} />
      <LeaveGuard dirty={dirty && !busy} what="the queries" />
      {editing && <HostConnectionDialog connection={conn.data ?? null} onClose={() => setEditing(false)} />}
    </div>
  );
}

/** Preview: one MIS date read as a run reads it (nothing written): ready or not, the rows, their count and hash. */
export function PreviewPanel({ feed, unsaved, mapped }: { feed: ImportFeedDto; unsaved?: Partial<ImportFeedSpec> | null; mapped?: boolean }) {
  const [date, setDate] = useState(misDate());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [p, setP] = useState<ImportPreviewDto | null>(null);
  async function run() {
    setBusy(true);
    setError(null);
    try {
      setP(unsaved
        ? await api<ImportPreviewDto>("/api/imports/feeds/preview", { method: "POST", body: JSON.stringify({ date, spec: { ...feed.spec, ...unsaved } }) })
        : await api<ImportPreviewDto>(feedUrl(feed.id, "preview"), { method: "POST", body: JSON.stringify({ date }) }));
    } catch (e) {
      setError(errorText(e));
      setP(null);
    } finally {
      setBusy(false);
    }
  }
  const columns = mapped ? feed.spec.table?.columns.map((c) => c.name) ?? [] : p?.columns ?? [];
  return (
    <Panel title={mapped ? "Preview mapped rows" : "Preview"} description="Reads one MIS date from the DWH as a run would. Nothing is written.">
      <div className="grid gap-4 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <Field id={`preview-date-${mapped ? "m" : "s"}`} label="MIS date"><Input id={`preview-date-${mapped ? "m" : "s"}`} type="date" value={date} onChange={(e) => setDate(e.target.value)} className="md:w-44" /></Field>
          <Button variant="secondary" disabled={busy || !date} aria-busy={busy || undefined} onClick={() => void run()}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Preview date</Button>
        </div>
        {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
        {p && !p.ready && <Notice live>Not ready: the DWH hasn&apos;t loaded this date yet, so nothing else was read.</Notice>}
        {p?.ready && <>
          <p role="status" className="text-body-sm text-fg-2">
            {formatNumber(p.total)}{p.capped ? "+" : ""} rows{p.total > p.rows.length ? `, the first ${formatNumber(p.rows.length)} shown` : ""}.{p.hash && <> Hash <span className="font-mono">{p.hash.slice(0, 12)}</span>.</>}
          </p>
          {p.unmapped.map((u) => <Notice key={u.reason} tone="warn">{formatNumber(u.rows)} rows can&apos;t be loaded: {u.reason}.</Notice>)}
          {p.total > 0 && (
            <div className="scroll-quiet max-h-96 overflow-auto rounded-md border border-line">
              <Table aria-label={mapped ? "Mapped rows" : "Rows"}>
                <TableHeader><TableRow>{mapped && <TableHead>Problems</TableHead>}{columns.map((c) => <TableHead key={c} className="font-mono">{c}</TableHead>)}</TableRow></TableHeader>
                <TableBody>
                  {(mapped ? p.mapped.map((m) => ({ values: m.values ?? {}, errors: m.errors })) : p.rows.map((r) => ({ values: r, errors: [] as string[] }))).map((r, i) => (
                    <TableRow key={i}>
                      {mapped && <TableCell className="min-w-48 whitespace-normal text-caption text-down-ink">{r.errors.join("; ")}</TableCell>}
                      {columns.map((c) => <TableCell key={c} className="font-mono text-body-sm">{r.values[c] ?? <span className="text-fg-3">NULL</span>}</TableCell>)}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </>}
      </div>
    </Panel>
  );
}
