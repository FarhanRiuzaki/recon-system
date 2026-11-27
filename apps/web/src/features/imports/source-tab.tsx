"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Facts, Field, Notice, Panel } from "@starterkit/ui/ds";
import { formatNumber } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { EditIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Textarea } from "@starterkit/ui/ui/textarea";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportConnectionDto, ImportFeedDto } from "@starterkit/shared/contracts/imports";
import { codeRulesFromQuery, labelOf } from "@starterkit/shared/imports";
import { api, errorText, isNotFound } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { hostConnection } from "@/lib/shared/queries-imports";
import { saveSpec } from "./feed-api";
import { HostConnectionDialog } from "./host-connection-dialog";
import { QueryTest } from "./query-test";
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
      // the code rules follow the query's TLBTCD lists; a code kept keeps its verified flag
      const codeRules = codeRulesFromQuery(query, labelOf(feed.spec.historySource), feed.spec.codeRules?.rules ?? []);
      await saveSpec(feed, { query: query.trim() || undefined, readinessQuery: ready.trim() || undefined, codeRules });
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
      <Panel title="Test the query" description="Runs it for one MIS date as a run would read it: nothing is written.">
        <div className="p-4"><QueryTest id="src-test" spec={dirty ? { ...feed.spec, query, readinessQuery: ready } : undefined} feedId={dirty ? undefined : feed.id} onNoConnection={() => setEditing(true)} /></div>
      </Panel>
      <LeaveGuard dirty={dirty && !busy} what="the queries" />
      {editing && <HostConnectionDialog connection={conn.data ?? null} onClose={() => setEditing(false)} />}
    </div>
  );
}
