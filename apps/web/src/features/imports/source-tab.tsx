"use client";

import { useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { useState } from "react";
import { BlockedButton, EmptyState, Facts, Failure, Panel, StaleNotice } from "@starterkit/ui/ds";
import { formatNumber } from "@starterkit/ui/lib/format";
import { Reveal } from "@starterkit/ui/motion";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { EditIcon, NetworkIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Skeleton } from "@starterkit/ui/ui/skeleton";
import { toast } from "@starterkit/ui/ui/toast";
import { BRAND } from "@starterkit/shared/brand";
import type { ImportConnectionDto, ImportFeedDto } from "@starterkit/shared/contracts/imports";
import { codeRulesFromQuery, labelOf } from "@starterkit/shared/imports";
import { errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { saveSpec } from "./feed-api";
import { useHostConnection } from "./host-connection";
import { LeaveGuard } from "./leave-guard";
import { QueryField, QueryText } from "./query-field";
import { QueryTest } from "./query-test";

export { useHostConnection } from "./host-connection";

// The connection dialog opens on a click only: it loads then, not with the page (bundle budget, DEC-040).
const HostConnectionDialog = dynamic(() => import("./host-connection-dialog").then((m) => m.HostConnectionDialog), { ssr: false });

const QUERY_NOTE = "The rows of the feed for one MIS date. Their columns are what the mapping reads.";
const READY_NOTE = "Any row means the DWH has loaded the date; none is Not ready, checked again at the next run.";

/** The host connection's settings as text (never its password). */
export function hostFacts(c: ImportConnectionDto) {
  return [
    { label: "Server", value: <span className="font-mono">{c.host}:{c.port}</span> },
    { label: "Database", value: <span className="font-mono">{c.database}</span> },
    { label: "Username", value: <span className="font-mono">{c.user}</span> },
    { label: "TLS", value: c.tls ? "On" : "Off" },
    { label: "Connect timeout", value: `${formatNumber(c.connectTimeoutSeconds)} s` },
    { label: "Statement timeout", value: `${formatNumber(c.statementTimeoutSeconds)} s` },
    { label: "Host feeds", value: formatNumber(c.usedBy) },
  ];
}

const FACTS_SHAPE = (
  <div aria-hidden="true" className="grid gap-2">{["w-2/5", "w-1/3", "w-1/4", "w-1/6", "w-1/5", "w-1/5", "w-1/6"].map((w, i) => <Skeleton key={i} className={`h-5 ${w}`} />)}</div>
);

/**
 * The Query step of a feed (spec §4.2): the shared host connection (read here, edited in its dialog by `import.manage`),
 * the feed's query and readiness query, and Test query. A reader without `import.manage` sees both as text.
 */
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
      // the code rules follow the query's lists of transaction codes; a code kept keeps its verified flag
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

  const connAction = manage && conn.data !== undefined
    ? <Button type="button" size="sm" variant="secondary" onClick={() => setEditing(true)}><Icon icon={EditIcon} />{conn.data ? "Edit host connection" : "Set host connection"}</Button>
    : undefined;

  return (
    <div className="grid gap-section">
      <Panel title="Host connection" description="The DWH every host feed reads. Shared: a change applies to all of them." actions={conn.data ? connAction : undefined}>
        {conn.error && conn.data === undefined ? (
          <Failure title="Couldn't load the host connection" error={conn.error} source={BRAND.name} onRetry={() => void conn.refetch()} />
        ) : (
          <Reveal loading={conn.isPending} skeleton={FACTS_SHAPE}>
            <div className="grid gap-3">
              {conn.error && <StaleNotice at={conn.dataUpdatedAt} source={BRAND.name} />}
              {conn.data ? <Facts items={hostFacts(conn.data)} /> : (
                <EmptyState icon={NetworkIcon} title="No host connection yet"
                  description={manage ? "Host feeds read the DWH through it. Set it to test and run this feed." : "Host feeds read the DWH through it. It shows here once someone who manages imports sets it."}
                  action={connAction} />
              )}
            </div>
          </Reveal>
        )}
      </Panel>
      <Panel title="Queries" description="One plain SELECT each, for one MIS date. Filter on :julian_mis_date (YYYYDDD) or :mis_date.">
        {manage ? (
          <div className="grid gap-4">
            <QueryField id="feed-query" label="Query" note={QUERY_NOTE} value={query} onChange={setQuery} rows={8} />
            <QueryField id="feed-ready" label="Readiness query" note={READY_NOTE} value={ready} onChange={setReady} rows={3} />
            {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
            <div>
              <BlockedButton type="button" reason={dirty ? null : "Change a query to save."} disabled={busy} aria-busy={busy || undefined} onClick={() => void save()}>
                {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save queries
              </BlockedButton>
            </div>
          </div>
        ) : (
          <Facts items={[
            { label: "Query", value: <QueryText label="Query" value={query} /> },
            { label: "Readiness query", value: <QueryText label="Readiness query" value={ready} /> },
          ]} />
        )}
      </Panel>
      <Panel title="Test the query" description="Runs it for one MIS date as a run would read it: nothing is written.">
        <QueryTest id="src-test" spec={dirty ? { ...feed.spec, query, readinessQuery: ready } : undefined} feedId={dirty ? undefined : feed.id}
          onNoConnection={manage ? () => setEditing(true) : undefined} />
      </Panel>
      <LeaveGuard dirty={dirty && !busy} what="the queries" />
      {editing && <HostConnectionDialog connection={conn.data ?? null} onClose={() => setEditing(false)} />}
    </div>
  );
}
