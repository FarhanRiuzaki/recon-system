"use client";

import { useEffect, useRef, useState } from "react";
import { BlockedButton, Field, Notice } from "@starterkit/ui/ds";
import { formatNumber } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@starterkit/ui/ui/table";
import type { ImportDbFeedSpec, ImportPreviewDto } from "@starterkit/shared/contracts/imports";
import { ApiError, api, errorText } from "@/lib/client/api";
import { feedUrl, misDate } from "./feed-api";
import { useHostConnection } from "./host-connection";

export type QueryTestProps = {
  /** Prefix of the control ids (`${id}-date`). */
  id: string;
  /** The feed as edited, not saved: POST /api/imports/feeds/preview. Takes precedence over `feedId`. */
  spec?: ImportDbFeedSpec;
  /** The saved feed: POST /api/imports/feeds/{feedId}/preview. */
  feedId?: string;
  /** The query card to read (and map through its mapping); the first card when left out. */
  queryId?: string;
  /** The card's name, said to a screen reader on the button when a page has one test per card. */
  cardName?: string;
  /** Show the rows as the table would get them (the mapping applied), with each row's problems. */
  mapped?: boolean;
  /** The query's columns after a ready test, for a mapping editor. */
  onColumns?: (columns: string[]) => void;
  /** Without a saved host connection: opens its dialog ("Set host connection"); left out, the reader is told who sets it. */
  onNoConnection?: () => void;
};

/** What a result belongs to: a result shows only while these are what is on screen (sources' QueryField does the same). */
export const testKey = (p: { date: string; spec?: ImportDbFeedSpec; feedId?: string; queryId?: string; mapped?: boolean }): string =>
  JSON.stringify([p.date, p.spec ?? null, p.spec ? null : (p.feedId ?? null), p.queryId ?? null, !!p.mapped]);

/** The card a test reads in a spec: `queryId`'s, or the first. */
const cardIn = (spec: ImportDbFeedSpec, queryId?: string) => (queryId ? spec.queries?.find((q) => q.id === queryId) : spec.queries?.[0]);

/** Why Test can't run now, or null. */
export function testBlock(p: { date: string; spec?: ImportDbFeedSpec; feedId?: string; queryId?: string; noConnection: boolean }): string | null {
  if (p.noConnection) return "Set the host connection first.";
  if (p.spec && (!cardIn(p.spec, p.queryId)?.query.trim() || !p.spec.readinessQuery?.trim())) return "Write the query and the readiness query first.";
  if (!p.spec && !p.feedId) return "Write the query first.";
  if (!p.date) return "Pick a MIS date first.";
  return null;
}

type Run = { key: string; busy: boolean; result?: ImportPreviewDto; error?: { text: string; code: string | null } };

/**
 * Test query (or Test mapping): runs the feed for one MIS date as a run would read it (POST …/preview), nothing
 * written: Not ready, or the rows (the first 50), their count and hash. A result is paired with the date and spec it
 * ran on, so editing either takes it off the screen. Results are announced through a status region that is always in
 * the DOM. Without a saved host connection (its GET is 404) the test is blocked and says how to set one.
 */
export function QueryTest({ spec, feedId, queryId, cardName, mapped, onColumns, onNoConnection, id }: QueryTestProps) {
  const conn = useHostConnection();
  const noConnection = conn.data === null;
  const [date, setDate] = useState(misDate());
  const [run, setRun] = useState<Run | null>(null);
  const key = testKey({ date, spec, feedId, queryId, mapped });
  const latest = useRef(key);
  useEffect(() => { latest.current = key; }, [key]);
  const mine = run?.key === key ? run : null;
  const busy = !!mine?.busy;
  const blocked = testBlock({ date, spec, feedId, queryId, noConnection });

  async function go() {
    const k = key;
    setRun({ key: k, busy: true });
    try {
      const r = spec
        ? await api<ImportPreviewDto>("/api/imports/feeds/preview", { method: "POST", body: JSON.stringify({ date, spec, queryId }) })
        : await api<ImportPreviewDto>(feedUrl(feedId!, "preview"), { method: "POST", body: JSON.stringify({ date, queryId }) });
      setRun({ key: k, busy: false, result: r });
      // a result for inputs no longer on screen hands nothing on
      if (latest.current === k && r.ready && r.columns.length) onColumns?.(r.columns);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : null;
      setRun({ key: k, busy: false, error: { text: errorText(e), code } });
      // a 409 may mean the host connection went away meanwhile: read it again, and its absence decides
      if (code === "invalid_state") void conn.refetch();
    }
  }

  const p = mine?.result;
  // the connection's absence is said once, above; the preview's own 409 about it adds nothing
  const error = mine?.error && !(noConnection && mine.error.code === "invalid_state") ? mine.error.text : null;
  const columns = mapped ? Object.keys(p?.mapped.find((m) => m.values)?.values ?? {}) : p?.columns ?? [];
  const label = mapped ? "Test mapping" : "Test query";
  return (
    <div className="grid">
      <div className="flex flex-wrap items-end gap-3">
        <Field id={`${id}-date`} label="MIS date"><Input id={`${id}-date`} type="date" value={date} onChange={(e) => setDate(e.target.value)} className="md:w-44" /></Field>
        <BlockedButton type="button" variant="secondary" reason={blocked} disabled={busy} aria-busy={busy || undefined} onClick={() => void go()}>
          {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{label}{cardName && <span className="sr-only"> ({cardName})</span>}
        </BlockedButton>
      </div>
      {noConnection && (
        <div className="mt-3">
          <Notice>
            No host connection yet: host feeds read the DWH through it.{" "}
            {onNoConnection ? <Button type="button" variant="link" size="sm" onClick={onNoConnection}>Set host connection</Button> : "Someone who manages imports sets it."}
          </Notice>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-body-sm text-down-ink">{error}</p>}
      {/* always in the DOM, so what lands in it is announced; empty, it takes no room */}
      <div role="status" className="grid gap-3 [&:not(:empty)]:mt-3">
        {p && !p.ready && <Notice>Not ready: the DWH hasn&apos;t loaded this date yet, so the query wasn&apos;t run. Pick an earlier date.</Notice>}
        {p?.ready && (
          <p className="text-body-sm text-fg-2">
            {formatNumber(p.total)}{p.capped ? "+" : ""} {p.total === 1 ? "row" : "rows"}{p.total > p.rows.length ? `, the first ${formatNumber(p.rows.length)} shown` : ""}; {formatNumber(p.columns.length)} {p.columns.length === 1 ? "column" : "columns"}.
            {p.hash && <> Hash <span className="font-mono">{p.hash.slice(0, 12)}</span>.</>}
          </p>
        )}
        {p?.ready && mapped && p.unmapped.map((u) => <Notice key={u.reason} tone="warn">{formatNumber(u.rows)} {u.rows === 1 ? "row" : "rows"} can&apos;t be loaded: {u.reason}.</Notice>)}
        {p?.ready && p.total === 0 && <Notice>The DWH has this date, but the query gives no rows: a day without transactions, or a filter to check.</Notice>}
      </div>
      {p?.ready && p.total > 0 && (
        <div className="scroll-quiet mt-3 max-h-96 overflow-auto rounded-md border border-line">
          <Table aria-label={`${mapped ? "Mapped rows" : "Query rows"}${cardName ? ` of ${cardName}` : ""}`}>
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
    </div>
  );
}
