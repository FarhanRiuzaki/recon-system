"use client";

import { useState } from "react";
import { Field, Notice } from "@starterkit/ui/ds";
import { formatNumber } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@starterkit/ui/ui/table";
import type { ImportFeedSpec, ImportPreviewDto } from "@starterkit/shared/contracts/imports";
import { ApiError, api, errorText } from "@/lib/client/api";
import { feedUrl, misDate } from "./feed-api";

/**
 * Runs a query for one MIS date as a run would read it (POST …/preview), nothing written: Not ready, or the rows
 * (the first 50), their count and hash. `spec` is the feed as edited; `feedId` previews the saved feed instead.
 * `onColumns` hands the query's columns to a mapping editor; `mapped` shows the rows as the table would get them.
 */
export function QueryTest({ spec, feedId, mapped, onColumns, onNoConnection, id }: {
  spec?: ImportFeedSpec; feedId?: string; mapped?: boolean; onColumns?: (columns: string[]) => void; onNoConnection?: () => void; id: string;
}) {
  const [date, setDate] = useState(misDate());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; noConnection: boolean } | null>(null);
  const [p, setP] = useState<ImportPreviewDto | null>(null);
  async function run() {
    setBusy(true);
    setError(null);
    try {
      const r = spec
        ? await api<ImportPreviewDto>("/api/imports/feeds/preview", { method: "POST", body: JSON.stringify({ date, spec }) })
        : await api<ImportPreviewDto>(feedUrl(feedId!, "preview"), { method: "POST", body: JSON.stringify({ date }) });
      setP(r);
      if (r.ready && r.columns.length) onColumns?.(r.columns);
    } catch (e) {
      setP(null);
      setError({ text: errorText(e), noConnection: e instanceof ApiError && e.code === "invalid_state" && /host connection/i.test(e.message) });
    } finally {
      setBusy(false);
    }
  }
  const columns = mapped ? Object.keys(p?.mapped.find((m) => m.values)?.values ?? {}) : p?.columns ?? [];
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field id={`${id}-date`} label="MIS date"><Input id={`${id}-date`} type="date" value={date} onChange={(e) => setDate(e.target.value)} className="md:w-44" /></Field>
        <Button variant="secondary" disabled={busy || !date || (!!spec && !spec.query)} aria-busy={busy || undefined} onClick={() => void run()}>
          {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{mapped ? "Test mapping" : "Test query"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-body-sm text-down-ink">
          {error.text}{error.noConnection && onNoConnection && <> <Button variant="link" size="sm" onClick={onNoConnection}>Set host connection</Button></>}
        </p>
      )}
      {p && !p.ready && <Notice live>Not ready: the DWH hasn&apos;t loaded this date yet, so the query wasn&apos;t run. Pick an earlier date.</Notice>}
      {p?.ready && <>
        <p role="status" className="text-body-sm text-fg-2">
          {formatNumber(p.total)}{p.capped ? "+" : ""} rows{p.total > p.rows.length ? `, the first ${formatNumber(p.rows.length)} shown` : ""}; {formatNumber(p.columns.length)} columns.
          {p.hash && <> Hash <span className="font-mono">{p.hash.slice(0, 12)}</span>.</>}
        </p>
        {mapped && p.unmapped.map((u) => <Notice key={u.reason} tone="warn">{formatNumber(u.rows)} rows can&apos;t be loaded: {u.reason}.</Notice>)}
        {p.total === 0 && <Notice>The DWH has this date, but the query gives no row: a day without transactions, or a filter to check.</Notice>}
        {p.total > 0 && (
          <div className="scroll-quiet max-h-96 overflow-auto rounded-md border border-line">
            <Table aria-label={mapped ? "Mapped rows" : "Query rows"}>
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
  );
}
