"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Facts, Failure, Notice, Panel, SetupChecklist, StatusChip } from "@starterkit/ui/ds";
import { RouteTabs } from "@starterkit/ui/ds/navigation";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { UploadIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import { BRAND } from "@starterkit/shared/brand";
import type { ImportFeedDto } from "@starterkit/shared/contracts/imports";
import { DetailNotFound } from "@/components/detail-not-found";
import { LoadingShape } from "@/components/route-skeleton";
import { PageHeader } from "@/components/shell/page-header";
import { api, isNotFound } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { statusChips } from "@/lib/shared/categories";
import { feedUrl } from "./feed-api";
import { FeedForm } from "./feed-form";
import { IssuesNotice } from "./issues-notice";
import { ScheduleTab } from "./schedule-tab";
import { FEED_FORM_SHAPE } from "./shapes";
import { SourceTab, useHostConnection } from "./source-tab";
import { TableMappingTab } from "./table-mapping-tab";
import { IMPORTS_KEY, useFeed } from "./use-imports";

const TABS = [
  { value: "settings", label: "Settings" }, { value: "source", label: "Query" }, { value: "table", label: "Table and mapping" },
  { value: "schedule", label: "Schedule" },
] as const;
type Tab = (typeof TABS)[number]["value"];
const asTab = (v: string | null): Tab => (TABS.some((t) => t.value === v) ? (v as Tab) : "settings");
const onOff = statusChips<"on" | "off">({ on: ["on", "Scheduler on"], off: ["off", "Scheduler off"] });

/** The setup steps of a feed, in order (owner 27 Nov: query first, then the table's fields), each with the tab that does it. */
function steps(feed: ImportFeedDto, hasHost: boolean): { id: string; label: string; description: string; done: boolean; tab: Tab; go: string }[] {
  const rules = feed.spec.codeRules?.rules ?? [];
  const verified = rules.filter((r) => r.verified).length;
  return [
    { id: "host", label: "Host connection", description: "The DWH every host feed reads (shared).", done: hasHost, tab: "source", go: "Set host connection" },
    { id: "query", label: "Query", description: "One SELECT for one MIS date, tested on a date.", done: !!feed.spec.query, tab: "source", go: "Write the query" },
    { id: "mapping", label: "Table and mapping", description: "The new table's columns and where each value comes from.", done: !!feed.spec.table && !!feed.spec.mapping?.length, tab: "table", go: "Map the fields" },
    { id: "table", label: "Create or adopt the table", description: "Create it in recon_engine_import, or adopt the one import-host made.", done: feed.tableState !== "missing", tab: "table", go: "Create or adopt" },
    { id: "codes", label: "Verify codes", description: rules.length ? `${verified} of ${rules.length} codes verified. A date with an unverified code fails until it is checked.` : "No code rules: every row the query gives is loaded.", done: !rules.length || verified > 0, tab: "table", go: "Check the codes" },
    { id: "scheduler", label: "Turn the scheduler on", description: "Then it runs at its run times; until then it loads only when started by hand.", done: feed.schedulerOn, tab: "schedule", go: "Open the schedule" },
  ];
}

/** /imports/feeds/[feedId]: one feed's sections as route tabs (the tab in the URL). */
export function FeedPage({ id }: { id: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const qc = useQueryClient();
  const { can } = useAuth();
  const q = useFeed(id);
  const conn = useHostConnection();
  const skeleton = useDelayedFlag(!q.data && !q.error);
  if (isNotFound(q.error)) return <DetailNotFound title="Feed" noun="feed" list={{ href: "/imports/feeds", label: "Feeds" }} />;
  if (q.error && !q.data) return <div className="grid gap-section"><PageHeader title="Feed" /><Panel><Failure title="Couldn't load this feed" error={q.error} source={BRAND.name} onRetry={() => void q.refetch()} /></Panel></div>;
  if (!q.data || skeleton) return <LoadingShape sections={FEED_FORM_SHAPE} shown={skeleton} />;
  const feed: ImportFeedDto = q.data;
  const tab = asTab(params.get("tab"));
  // a tab's own list state (page, sort, filters) doesn't follow to another tab
  const tabHref = (t: Tab) => `${pathname}?${new URLSearchParams(t === "settings" ? {} : { tab: t })}`;
  async function remove() {
    await api(feedUrl(feed.id), { method: "DELETE" });
    toast(`Deleted ${feed.name}.`);
    await qc.invalidateQueries({ queryKey: IMPORTS_KEY });
    router.push("/imports/feeds");
  }
  return (
    <div className="grid gap-section">
      <PageHeader title={feed.name} status={<StatusChip {...onOff(feed.schedulerOn ? "on" : "off")} />}
        description={`History source ${feed.spec.historySource}${feed.spec.table ? ` · loads ${feed.spec.table.name}` : ""}`}
        trail={[{ label: "Feeds", href: "/imports/feeds" }]}
        more={can("import.manage") ? [{
          label: "Delete feed", destructive: true as const, reason: feed.schedulerOn ? "Turn the scheduler off first." : null,
          confirm: { title: `Delete ${feed.name}`, description: "Monitoring stops watching it.", impact: ["Its settings and its run and check logs are removed.", "Its staging table and history stay as they are.", "This can't be undone."], onConfirm: remove },
        }] : undefined} />
      <IssuesNotice />
      {q.error && <Notice tone="warn" live>Couldn&apos;t refresh this feed; showing the last loaded settings.</Notice>}
      <RouteTabs aria-label="Feed sections">
        {TABS.map((t) => <Link key={t.value} href={tabHref(t.value)} replace scroll={false} aria-current={tab === t.value ? "page" : undefined}>{t.label}</Link>)}
      </RouteTabs>
      {tab === "settings" && <>
        <SetupChecklist title="Set up this feed" headingLevel={2} groups={[{ id: "setup", label: "Steps", tasks: steps(feed, !!conn.data).map((s) => ({ id: s.id, label: s.label, description: s.description, done: s.done, action: s.done ? undefined : { label: s.go, href: tabHref(s.tab) } })) }]}
          renderLink={(href, label) => <Link href={href} replace scroll={false}>{label}</Link>} />
        {can("import.manage") ? <FeedForm key={feed.updatedAt} feed={feed} /> : (
          <Panel icon={UploadIcon} title="Monitoring settings">
            <div className="p-4"><Facts items={[
              { label: "History source", value: <span className="font-mono">{feed.spec.historySource}</span> },
              { label: "Batch prefix", value: <span className="font-mono">{feed.spec.batchPrefix}</span> },
              { label: "First MIS date", value: feed.spec.startDate },
              { label: "Due", value: `The next day at ${feed.spec.due.time}, plus ${feed.spec.due.graceMinutes} minutes` },
            ]} /></div>
          </Panel>
        )}
      </>}
      {tab === "source" && <SourceTab key={feed.updatedAt} feed={feed} />}
      {tab === "table" && <TableMappingTab key={`${feed.updatedAt}${feed.tableState}`} feed={feed} />}
      {tab === "schedule" && <ScheduleTab key={`${feed.updatedAt}${feed.schedulerOn}`} feed={feed} />}
    </div>
  );
}
