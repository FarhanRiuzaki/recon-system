"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Disclosure, Field, FormFooter, Panel, RequiredNote } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { Textarea } from "@starterkit/ui/ui/textarea";
import { toast } from "@starterkit/ui/ui/toast";
import type { ImportFeedDto, ImportFeedSpec } from "@starterkit/shared/contracts/imports";
import { BATCH_PREFIX, codeRulesFromQuery, defaultHistorySource, HISTORY_SOURCE, labelOf, RUN_TIME } from "@starterkit/shared/imports";
import { PageHeader } from "@/components/shell/page-header";
import { api, errorText } from "@/lib/client/api";
import { HostConnectionDialog } from "./host-connection-dialog";
import { feedHref } from "./import-model";
import { LeaveGuard } from "./leave-guard";
import { QueryTest } from "./query-test";
import { useHostConnection } from "./source-tab";
import { IMPORTS_KEY } from "./use-imports";

const READY = "SELECT TOP (1) 1 AS loaded FROM [dbo].[HISTORY_TLHIST] WHERE JULIAN_MIS_DATE = :julian_mis_date";
const PLACEHOLDER = "SELECT JULIAN_MIS_DATE, TLBTCD, TLBF04, …, RMAPID\nFROM [dbo].[HISTORY_TLHIST]\nWHERE JULIAN_MIS_DATE = :julian_mis_date\n  AND (TLBTCD IN (4624, 4625) OR (TLBTCD IN (4785, 4788) AND RMAPID = 'PAY TICKET KAI'))";

/**
 * /imports/feeds/new (owner 27 Nov: query first, then the table's fields): the name, the query with Test query, the
 * first MIS date; history source, batch prefix, readiness query and due time default under Advanced. The code rules
 * are read from the query's TLBTCD lists (unverified until checked). Next: Table and mapping.
 */
export function CreateFeed() {
  const router = useRouter();
  const qc = useQueryClient();
  const conn = useHostConnection();
  const [connecting, setConnecting] = useState(false);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [startDate, setStartDate] = useState("");
  const [ready, setReady] = useState(READY);
  const [source, setSource] = useState<string | null>(null); // null = follow the name
  const [prefix, setPrefix] = useState("HISTORY_TLHIST");
  const [due, setDue] = useState("06:30");
  const [grace, setGrace] = useState("30");
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const historySource = source ?? defaultHistorySource(name);
  const problems: Record<string, string | null> = {
    name: name.trim() ? null : "Enter a feed name.",
    query: query.trim() ? null : "Write the query: one SELECT for one MIS date.",
    startDate: startDate ? null : "Choose the first MIS date the feed keeps complete.",
    historySource: HISTORY_SOURCE.test(historySource) ? null : "Use upper case letters, digits and _, like KAI_TLHIST.",
    batchPrefix: BATCH_PREFIX.test(prefix) ? null : "Use upper case letters, digits and _, like HISTORY_TLHIST.",
    due: RUN_TIME.test(due) && /^\d{1,3}$/.test(grace) ? null : "Use HH:MM for the due time and whole minutes for the grace.",
  };
  const err = (k: string) => (submitted ? problems[k] ?? undefined : undefined);
  const spec = (): ImportFeedSpec => ({
    kind: "db_host", historySource, batchPrefix: prefix, startDate: startDate || "2000-01-01", due: { time: due, graceMinutes: Number(grace) || 0 },
    query: query.trim(), readinessQuery: ready.trim() || READY, codeRules: codeRulesFromQuery(query, labelOf(historySource)),
    schedule: { times: ["06:30", "08:30"], maxMinutes: 30 }, revision: "none",
  });
  const dirty = !!(name || query || startDate);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (Object.values(problems).some(Boolean)) return;
    setBusy(true);
    setError(null);
    try {
      const f = await api<ImportFeedDto>("/api/imports/feeds", { method: "POST", body: JSON.stringify({ name: name.trim(), spec: spec() }) });
      toast(`Added ${f.name}. Next: its table and mapping.`);
      await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
      router.push(`${feedHref(f.id)}?tab=table`);
    } catch (x) {
      setError(errorText(x));
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-section">
      <PageHeader title="Add feed" description="Write the query that reads one MIS date from the DWH and test it. Its table and field mapping come next." trail={[{ label: "Feeds", href: "/imports/feeds" }]} />
      <Panel bodyClassName="md:p-6">
        <form noValidate onSubmit={(e) => void submit(e)} aria-label="Add feed" className="grid gap-5">
          <RequiredNote />
          <fieldset disabled={busy} className="contents">
            <Field id="nf-name" label="Name" required note="Unique across feeds, e.g. KAI host." error={err("name")}>
              <Input id="nf-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" className="md:w-96" />
            </Field>
            <Field id="nf-query" label="Query" required error={err("query")}
              note="One plain SELECT for one MIS date: filter on :julian_mis_date (YYYYDDD, HISTORY_TLHIST's key) or :mis_date. Only SELECT is ever sent to the DWH.">
              <Textarea id="nf-query" value={query} onChange={(e) => setQuery(e.target.value)} rows={9} placeholder={PLACEHOLDER} className="font-mono text-body-sm" spellCheck={false} />
            </Field>
            <QueryTest id="nf-test" spec={spec()} onNoConnection={() => setConnecting(true)} />
            <Field id="nf-start" label="First MIS date" required error={err("startDate")}
              note="The feed keeps every date from this one to yesterday complete; Monitoring watches the same dates. Earlier dates are never read.">
              <Input id="nf-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="md:w-44" />
            </Field>
            <Disclosure summary="Advanced: history, readiness and due time">
              <div className="grid gap-4 p-3">
                <Field id="nf-source" label="History source" error={err("historySource")}
                  note="How this feed's batches are named in import_file_history. For a feed import-host already loads, it must be its source (KAI_TLHIST, INDOVISION_TLHIST, GARUDA_TLHIST), so the history continues. Fixed once history has a batch.">
                  <Input id="nf-source" value={historySource} onChange={(e) => setSource(e.target.value)} className="font-mono md:w-72" />
                </Field>
                <Field id="nf-prefix" label="Batch prefix" error={err("batchPrefix")} note="A batch is named <prefix>:<date>; import-host's host feeds use HISTORY_TLHIST.">
                  <Input id="nf-prefix" value={prefix} onChange={(e) => setPrefix(e.target.value)} className="font-mono md:w-72" />
                </Field>
                <Field id="nf-ready" label="Readiness query" note="Any row means the DWH has loaded the date; none is Not ready, checked again at the next run.">
                  <Textarea id="nf-ready" value={ready} onChange={(e) => setReady(e.target.value)} rows={2} className="font-mono text-body-sm" spellCheck={false} />
                </Field>
                <div className="grid gap-4 md:grid-cols-2">
                  <Field id="nf-due" label="Due time" error={err("due")} note="MIS date D should be loaded by D + 1 at this time; later is Late, nothing is Missing.">
                    <Input id="nf-due" value={due} onChange={(e) => setDue(e.target.value)} inputMode="numeric" className="w-28" />
                  </Field>
                  <Field id="nf-grace" label="Grace" note="Minutes after the due time before a date counts as late or missing.">
                    <Input id="nf-grace" value={grace} onChange={(e) => setGrace(e.target.value)} inputMode="numeric" className="w-28" />
                  </Field>
                </div>
              </div>
            </Disclosure>
            {error && <p role="alert" className="text-body-sm text-down-ink">{error}</p>}
            <FormFooter className="md:-mx-6 md:-mb-6 md:px-6"
              primary={<Button type="submit" variant="create-solid" disabled={busy} aria-busy={busy || undefined}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Add feed</Button>}
              cancel={busy ? <Button type="button" variant="ghost" disabled>Cancel</Button> : <Button asChild variant="ghost"><Link href="/imports/feeds">Cancel</Link></Button>} />
          </fieldset>
        </form>
      </Panel>
      <LeaveGuard dirty={dirty && !busy} what="the new feed" />
      {connecting && <HostConnectionDialog connection={conn.data ?? null} onClose={() => setConnecting(false)} />}
    </div>
  );
}
