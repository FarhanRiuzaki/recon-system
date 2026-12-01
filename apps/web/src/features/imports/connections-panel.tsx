"use client";

import { Panel, RelativeTime, StatusChip } from "@starterkit/ui/ds";
import { formatNumber, formatPercent } from "@starterkit/ui/lib/format";
import { InfraIcon } from "@starterkit/ui/ui/icons";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@starterkit/ui/ui/table";
import type { ImportConnectionHealthDto, ImportConnectionWindow } from "@starterkit/shared/contracts/imports";
import { CONNECTION_DESCRIPTION, CONNECTION_LEGEND, CONNECTIONS_FLOOR, CONNECTIONS_NOTE, connectionChip, connectionHealth, DB_LABEL } from "./import-model";
import { CONNECTIONS_ID } from "./monitoring-model";

const WINDOWS = [["lastHour", "Last hour"], ["day", "Last 24 hours"], ["week", "Last 7 days"]] as const;
const share = (w: ImportConnectionWindow) => (w.attempts ? formatPercent(w.refused / w.attempts) : "–");

/**
 * Connections (spec §6.9): per database (staging, then the DWH, then the file feeds' servers together) the attempts refused over the last hour, 24 hours and 7
 * days, the share refused and when the last refusal was, so a refusal a retry got past stays measured. A database that
 * refuses often is also a Needs attention item, whose Show connections lands here (`#connections`).
 */
export function ConnectionsPanel({ connections }: { connections: readonly ImportConnectionHealthDto[] }) {
  return (
    <section id={CONNECTIONS_ID} aria-label="Connections" className="grid min-w-0 scroll-mt-20">
      <Panel icon={InfraIcon} title="Connections" description={CONNECTIONS_NOTE} legend={CONNECTION_LEGEND}
        footnote={<span className="text-caption text-fg-3">{CONNECTIONS_FLOOR}</span>}>
        <div className="grid gap-6 md:grid-cols-2">
          {connections.map((c) => <Database key={c.target} c={c} />)}
        </div>
      </Panel>
    </section>
  );
}

function Database({ c }: { c: ImportConnectionHealthDto }) {
  const health = connectionHealth(c);
  const title = DB_LABEL[c.target];
  return (
    <div className="grid min-w-0 content-start gap-3">
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-title-3 text-fg">{title}</h3>
          <StatusChip {...connectionChip(health)} description={CONNECTION_DESCRIPTION[health]} />
        </div>
        {/* host and database names are data (never the login): mono, cut anywhere */}
        <p className="text-caption wrap-anywhere text-fg-3">
          {c.target === "file" ? "Every file feed's own server, together" : c.host ? <span className="font-mono">{c.host}{c.database ? ` / ${c.database}` : ""}</span> : "Not set up yet"}
        </p>
      </div>
      <div className="scroll-quiet overflow-x-auto rounded-md border border-line">
        <Table aria-label={`${title} connection attempts`}>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead><span className="sr-only">Window</span></TableHead>
              <TableHead className="text-right">Refused</TableHead>
              <TableHead className="text-right">Attempts</TableHead>
              <TableHead className="text-right">Share refused</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {WINDOWS.map(([k, label]) => (
              <TableRow key={k} className="hover:bg-transparent">
                <TableHead scope="row" className="h-(--row-h) border-b-line bg-card text-body-sm whitespace-nowrap text-fg-2">{label}</TableHead>
                <TableCell className="text-right tabular">
                  <span className={c[k].refused ? "font-medium text-fg" : "text-fg-3"}>{formatNumber(c[k].refused)}</span>
                </TableCell>
                <TableCell className="text-right tabular">{formatNumber(c[k].attempts)}</TableCell>
                <TableCell className="text-right tabular">{share(c[k])}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="text-body-sm text-fg-2">
        Last refused: {c.lastRefusedAt ? <RelativeTime at={Date.parse(c.lastRefusedAt)} /> : <span className="text-fg-3">none in the last 7 days</span>}
      </p>
    </div>
  );
}
