"use client";

import { useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { useState } from "react";
import { BlockedButton, EmptyState, Facts, Failure, FormFooter, Panel, StaleNotice } from "@starterkit/ui/ds";
import { formatNumber } from "@starterkit/ui/lib/format";
import { Reveal } from "@starterkit/ui/motion";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { EditIcon, NetworkIcon, SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Skeleton } from "@starterkit/ui/ui/skeleton";
import { toast } from "@starterkit/ui/ui/toast";
import { BRAND } from "@starterkit/shared/brand";
import type { ImportConnectionDto } from "@starterkit/shared/contracts/imports";
import { canonicalJson, codeRulesFromQueries, labelOf } from "@starterkit/shared/imports";
import { errorText } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { IMPORTS_KEY } from "@/lib/shared/queries";
import { saveSpec } from "./feed-api";
import { useHostConnection } from "./host-connection";
import { LeaveGuard } from "./leave-guard";
import { QueryCards } from "./query-cards";
import { type CardDraft, cardsOf, copiedCards, OVERLAP_REASON, overlapProblem, queriesOf, validateCards, withOneCard } from "./query-cards-model";
import { QueryField, QueryText } from "./query-field";
import { QueryTest } from "./query-test";
import { cardLabel, namesText } from "./table-model";
import type { HostFeed } from "./import-model";

export { useHostConnection } from "./host-connection";

// The connection dialog opens on a click only: it loads then, not with the page (bundle budget, DEC-040).
const HostConnectionDialog = dynamic(() => import("./host-connection-dialog").then((m) => m.HostConnectionDialog), { ssr: false });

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
 * the feed's query cards (owner 27 Nov: one per group of transaction codes that read alike, each with its own Test
 * query), its one readiness query, and Save queries: refused while two cards read the same code, and the code rules
 * read again from every card (a code kept keeps its verified flag); a card added takes the first card's mapping. A
 * reader without `import.manage` sees the cards and the readiness query as text, and can still test each card.
 */
export function SourceTab({ feed }: { feed: HostFeed }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const manage = can("import.manage");
  const conn = useHostConnection();
  const saved = feed.spec.queries ?? [];
  const [initial] = useState(() => cardsOf(feed.spec));
  const [editing, setEditing] = useState(false);
  const [cards, setCards] = useState<CardDraft[]>(initial);
  const [ready, setReady] = useState(feed.spec.readinessQuery ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const readyDirty = ready !== (feed.spec.readinessQuery ?? "");
  const dirty = readyDirty || canonicalJson(cards) !== canonicalJson(initial);
  const problems = validateCards(cards, { optional: true });
  const overlap = overlapProblem(cards);
  const shown = checked ? problems : {};

  async function save() {
    if (busy) return;
    if (Object.keys(problems).length) {
      setChecked(true);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('#src-cards [aria-invalid="true"]')?.focus());
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const queries = queriesOf(cards, saved);
      const copied = copiedCards(cards, saved);
      // the code rules follow every card's lists of transaction codes; a code kept keeps its verified flag
      const { codeRules } = codeRulesFromQueries(queries ?? [], labelOf(feed.spec.historySource), feed.spec.codeRules?.rules ?? []);
      await saveSpec(feed, { queries, readinessQuery: ready.trim() || undefined, codeRules });
      toast(copied.length
        ? `Saved the queries. ${namesText(copied.map((c) => cardLabel(c, cards.indexOf(c))))} ${copied.length === 1 ? "maps" : "map"} as ${saved.find((q) => q.mapping)!.name} does for now: check ${copied.length === 1 ? "its" : "their"} sources under Table and mapping.`
        : "Saved the queries.");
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
  /** A card's own test: the saved card while it and the readiness query are as saved, else the card as edited, alone. */
  const test = (c: CardDraft, i: number) => {
    const asSaved = !readyDirty && canonicalJson(saved.find((q) => q.id === c.id)?.query ?? null) === canonicalJson(c.query);
    return (
      <QueryTest id={`src-${c.id}-test`} queryId={c.id} cardName={cards.length > 1 ? cardLabel(c, i) : undefined}
        spec={asSaved ? undefined : withOneCard({ ...feed.spec, readinessQuery: ready }, c, i)} feedId={asSaved ? feed.id : undefined}
        onNoConnection={manage ? () => setEditing(true) : undefined} />
    );
  };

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
      <Panel cards title="Query cards" count={cards.length}
        description="One plain SELECT per card, for one MIS date: filter on :julian_mis_date (YYYYDDD) or :mis_date. Each card reads a group of transaction codes that read alike and has its own sources in Table and mapping; a code belongs to one card only.">
        <div id="src-cards">
          <QueryCards cards={cards} onChange={setCards} idPrefix="src" errors={shown} test={test} readOnly={!manage} until="save the queries"
            hasMapping={(id) => !!saved.find((q) => q.id === id)?.mapping?.length} />
        </div>
      </Panel>
      <Panel title="Readiness query" description="One for the feed, whatever its cards: run before them for each MIS date.">
        {manage ? <QueryField id="feed-ready" label="Readiness query" note={READY_NOTE} value={ready} onChange={setReady} rows={3} />
          : <QueryText label="Readiness query" value={ready} />}
      </Panel>
      {manage && (
        <div className="grid gap-3">
          {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
          <FormFooter sticky={false}
            primary={
              <BlockedButton type="button" reason={!dirty ? "Change a query to save." : overlap ? OVERLAP_REASON : null} disabled={busy} aria-busy={busy || undefined}
                onBlockedPress={overlap ? () => document.getElementById("src-queries")?.focus() : undefined} onClick={() => void save()}>
                {busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Save queries
              </BlockedButton>
            }
            cancel={dirty ? (
              <Button type="button" variant="ghost" disabled={busy} onClick={() => { setCards(initial); setReady(feed.spec.readinessQuery ?? ""); setChecked(false); setError(null); }}>Discard changes</Button>
            ) : undefined} />
        </div>
      )}
      <LeaveGuard dirty={manage && dirty && !busy} what="the queries" />
      {editing && <HostConnectionDialog connection={conn.data ?? null} onClose={() => setEditing(false)} />}
    </div>
  );
}
