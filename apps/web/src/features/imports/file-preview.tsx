"use client";

// Preview a date (owner, 1 Dec: under Table and mapping): a file feed's File date read and mapped as a run would, nothing
// written (POST …/preview, spec 2026-12-01 §11): the file on its server (or a saved feed's kept copy of the date's
// imported version), read through the format, shown as the table gets its rows (through the mapping, each row's
// problems) or as read; no file yet, several files, lines the format can't read and a report's checks are said as such.
import { useState } from "react";
import { BlockedButton, Field, Notice, Segmented } from "@starterkit/ui/ds";
import { formatNumber } from "@starterkit/ui/lib/format";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@starterkit/ui/ui/table";
import type { ImportFileConnectionTyped, ImportFileFeedSpec, ImportPreviewDto } from "@starterkit/shared/contracts/imports";
import { api, errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { feedUrl, misDate } from "./feed-api";
import { reportCheckText } from "./file-model";
import { MembersRead } from "./package-fields";

type Props = {
  id: string;
  /** The spec to read: with `feedId`, the saved feed's as edited (its saved server); without, a new feed's through `connection` (as typed). */
  spec?: ImportFileFeedSpec;
  connection?: ImportFileConnectionTyped;
  feedId?: string;
  mapped?: boolean;
  /** Why it can't read now (no location or format yet), or null. */
  blocked?: string | null;
};

export function FilePreview({ id, spec, connection, feedId, mapped, blocked: given = null }: Props) {
  const { can } = useAuth();
  // a file's rows hold card numbers in full (spec 2026-12-01 §10): only someone who manages imports reads them
  const blocked = can("import.manage") ? given : "Only someone who manages imports reads a file's rows: they hold card numbers in full.";
  const [date, setDate] = useState(misDate());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [p, setP] = useState<ImportPreviewDto | null>(null);
  const [view, setView] = useState<"mapped" | "read">(mapped ? "mapped" : "read");
  const label = "Preview the date";

  async function go() {
    setBusy(true);
    setError(null);
    try {
      // a saved feed reads through its saved server, an edited spec of it included; a new feed through its server as typed
      setP(feedId
        ? await api<ImportPreviewDto>(feedUrl(feedId, "file-preview"), { method: "POST", body: JSON.stringify({ date, ...(spec ? { spec } : {}) }) })
        : await api<ImportPreviewDto>("/api/imports/feeds/preview", { method: "POST", body: JSON.stringify({ date, spec, ...(connection ? { connection } : {}) }) }));
    } catch (e) {
      setP(null);
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const asMapped = view === "mapped" && !!p?.mapped.length;
  const columns = asMapped ? Object.keys(p?.mapped.find((m) => m.values)?.values ?? {}) : p?.columns ?? [];
  return (
    <div className="grid">
      <div className="flex flex-wrap items-end gap-3">
        <Field id={`${id}-date`} label="File date"><Input id={`${id}-date`} type="date" value={date} onChange={(e) => setDate(e.target.value)} className="md:w-44" /></Field>
        <BlockedButton type="button" variant="secondary" reason={blocked} disabled={busy} aria-busy={busy || undefined} onClick={() => void go()}>
          {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}{label}
        </BlockedButton>
      </div>
      {error && <p role="alert" className="mt-3 text-body-sm text-down-ink">{error}</p>}
      <div role="status" className="grid gap-3 [&:not(:empty)]:mt-3">
        {p && !p.ready && <Notice>{p.note ?? "The file isn't on the server for this date."}</Notice>}
        {p?.ready && (
          <p className="text-body-sm text-fg-2">
            {p.file && <><span className="font-mono text-mono text-fg">{p.file.path}</span>, {formatNumber(p.file.size)} bytes{p.file.kept ? " (the copy kept from its run)" : ""}: </>}
            {formatNumber(p.total)}{p.capped ? "+" : ""} {p.total === 1 ? "row" : "rows"}{p.total > p.rows.length ? `, the first ${formatNumber(p.rows.length)} shown` : ""}.
            {p.hash && <> SHA-256 <span className="font-mono">{p.hash.slice(0, 12)}</span>.</>}
          </p>
        )}
        {p?.ready && p.members && p.members.length > 0 && <MembersRead members={p.members} />}
        {p?.ready && p.members && (p.membersTotal ?? 0) > p.members.length && (
          <p className="text-caption text-fg-3">The preview reads the first {formatNumber(p.members.length)} of the {formatNumber(p.membersTotal!)} members the pattern picks; a run reads them all.</p>
        )}
        {p?.ready && p.unmapped.map((u) => <Notice key={u.reason} tone="warn">{u.reason}</Notice>)}
        {p?.ready && mapped && p.leftOut?.map((l) => (
          <Notice key={l.reason}>{formatNumber(l.rows)} {l.rows === 1 ? "row is" : "rows are"} left out: {l.reason} (Rows to leave out). The table doesn&apos;t get {l.rows === 1 ? "it" : "them"}, so {l.rows === 1 ? "it isn't" : "they aren't"} among the mapped rows.</Notice>
        ))}
        {p?.ready && p.report && p.report.problems.map((x) => <Notice key={x} tone="warn">{x}</Notice>)}
        {p?.ready && p.report && !p.report.problems.length && <Notice>{reportCheckText(p.report, p.capped)}</Notice>}
        {p?.ready && p.total === 0 && <Notice>The file is there and empty: a day without transactions loads as 0 rows.</Notice>}
        {p?.ready && mapped && p.total > 0 && !p.mapped.length && <Notice>Map the table&apos;s columns to see the rows as the table would get them.</Notice>}
        {p?.ready && mapped && p.mapped.length > 0 && (
          <Segmented label="Rows" value={view} onChange={setView} options={[{ value: "mapped", label: "As the table gets them" }, { value: "read", label: "As read from the file" }]} />
        )}
      </div>
      {p?.ready && p.total > 0 && columns.length > 0 && (
        <div className="scroll-quiet mt-3 max-h-96 overflow-auto rounded-md border border-line">
          <Table aria-label={asMapped ? "Mapped rows" : "File rows"}>
            <TableHeader><TableRow>{asMapped && <TableHead>Problems</TableHead>}{columns.map((c) => <TableHead key={c} className="font-mono">{c}</TableHead>)}</TableRow></TableHeader>
            <TableBody>
              {(asMapped ? p.mapped.map((m) => ({ values: m.values ?? {}, errors: m.errors })) : p.rows.map((r) => ({ values: r, errors: [] as string[] }))).map((r, i) => (
                <TableRow key={i}>
                  {asMapped && <TableCell className="min-w-48 whitespace-normal text-caption text-down-ink">{r.errors.join("; ")}</TableCell>}
                  {columns.map((c) => <TableCell key={c} className="font-mono text-body-sm whitespace-pre">{r.values[c] ?? <span className="text-fg-3">NULL</span>}</TableCell>)}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
