"use client";

import { useQuery } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { useState } from "react";
import { CategoryChip, Failure, Notice, Panel, StatusChip } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { EditIcon } from "@starterkit/ui/ui/icons";
import { Skeleton } from "@starterkit/ui/ui/skeleton";
import { BRAND } from "@starterkit/shared/brand";
import type { ReconSpec } from "@starterkit/shared/contracts/recon";
import type { ResultColumnsDto } from "@starterkit/shared/contracts/results";
import { api } from "@/lib/client/api";
import { statusChip } from "@/lib/shared/categories";
import { resultColumns } from "@/lib/shared/queries-recon";
import { columnValue, fieldText, formatSummary } from "./result-columns-model";

// the editor (its field picker reads both sides' sources) loads on Edit: the recon page sits near its budget
const ResultColumnsEditor = dynamic(() => import("./result-columns-editor"), { ssr: false, loading: () => <Skeleton className="h-40" /> });

const MISSING = statusChip("missing", "Field not in the source");

/**
 * The recon's Operation result columns (outside the versioned spec: a save applies at once, no approval), in order;
 * a column whose field the source no longer has stays and says so. Edit for a config maker or space admin.
 */
export function ResultColumnsPanel({ spaceId, configId, spec, canEdit }: { spaceId: string; configId: string; spec: ReconSpec; canEdit: boolean }) {
  const cq = resultColumns(spaceId, configId);
  const q = useQuery({ queryKey: cq.key, queryFn: () => api<ResultColumnsDto>(cq.url) });
  const [editing, setEditing] = useState(false);
  const sides = [spec.sides[0].label, spec.sides[1].label] as const;
  const missing = new Set((q.data?.missing ?? []).map(columnValue));
  return (
    <div id="result-columns" className="scroll-mt-20"><Panel title="Operation result columns" description="The columns of this recon's Operation result table, in order. A change applies at once, without approval."
      actions={canEdit && q.data && !editing ? <Button variant="edit" size="sm" onClick={() => setEditing(true)}><Icon icon={EditIcon} />Edit columns</Button> : undefined}>
      {q.error && !q.data ? <Failure title="Couldn't load the columns" error={q.error} source={BRAND.name} onRetry={() => void q.refetch()} />
        : !q.data ? <Skeleton className="h-24" />
        : editing ? <ResultColumnsEditor spaceId={spaceId} configId={configId} spec={spec} value={q.data} onDone={() => setEditing(false)} />
        : (
          <div className="grid gap-3">
            {q.data.isDefault && <Notice>These are the default columns: no one has changed them yet.</Notice>}
            <ol aria-label="Columns in order" className="grid gap-2">
              {q.data.columns.map((c, i) => (
                // one line per column: its place, heading, where it comes from; then its format and flags
                <li key={columnValue(c)} className="grid min-w-0 grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2 gap-y-1 rounded-md border border-line bg-card px-3 py-2.5 md:grid-cols-[1.5rem_minmax(0,1fr)_auto] md:items-center">
                  <span className="tabular text-caption text-fg-3 md:row-span-1">{i + 1}</span>
                  <span className="grid min-w-0 gap-0.5">
                    <span className="truncate font-medium text-fg">{c.label}</span>
                    <span className="truncate text-body-sm text-fg-3">{c.kind === "recon" ? "Recon" : `${sides[c.kind === "a" ? 0 : 1]} · ${fieldText(c.field)}`} · {formatSummary(c.format)}</span>
                  </span>
                  <span className="col-start-2 flex flex-wrap items-center gap-2 md:col-start-auto md:justify-end">
                    {c.kind !== "recon" && c.customer && <CategoryChip slot="neutral" label="Customer data" />}
                    {missing.has(columnValue(c)) && <StatusChip health={MISSING.health} label={MISSING.label} />}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
    </Panel></div>
  );
}
