"use client";

import { useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Facts, Failure, Notice, Panel, SetupChecklist, StatusChip } from "@starterkit/ui/ds";
import { RouteTabs } from "@starterkit/ui/ds/navigation";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { APP_TIME_ZONE_LABEL } from "@starterkit/ui/lib/format";
import { ArrowRightIcon, UploadIcon } from "@starterkit/ui/ui/icons";
import { Icon } from "@starterkit/ui/ui/icon";
import { Button } from "@starterkit/ui/ui/button";
import { toast } from "@starterkit/ui/ui/toast";
import { BRAND } from "@starterkit/shared/brand";
import type { ImportFeedDto } from "@starterkit/shared/contracts/imports";
import { DetailNotFound } from "@/components/detail-not-found";
import { LoadingShape } from "@/components/route-skeleton";
import { PageHeader } from "@/components/shell/page-header";
import { api, isNotFound } from "@/lib/client/api";
import { useAuth } from "@/lib/client/auth-context";
import { feedUrl } from "./feed-api";
import { FeedForm } from "./feed-form";
import { type FileFeed, type HostFeed, isFileFeed, schedulerSwitch, schedulerSwitchChip } from "./import-model";
import { useFeedConnection } from "./file-connection-query";
import { IssuesNotice } from "./issues-notice";
import { monitorFeedHref } from "./monitoring-model";
import { ScheduleTab } from "./schedule-tab";
import { FEED_FORM_SHAPE } from "./shapes";
import { SourceTab, useHostConnection } from "./source-tab";
import { IMPORTS_KEY, useFeed } from "./use-imports";
import { batchDateTerm } from "@starterkit/shared/import-files";

// Table and mapping is the heaviest tab (its editor and code rules): it loads when opened, outside the page's first
// load (bundle budget, DEC-040), with a block of its height meanwhile
const TableMappingTab = dynamic(() => import("./table-mapping-tab").then((m) => m.TableMappingTab), { ssr: false, loading: () => <Panel><div className="h-96" /></Panel> });
// a file feed's tabs (spec 2026-12-01 §11), each loaded when opened, as Table and mapping is
const FileConnectionTab = dynamic(() => import("./file-connection").then((m) => m.FileConnectionTab), { ssr: false, loading: () => <Panel><div className="h-96" /></Panel> });
const FileSourceTab = dynamic(() => import("./file-source").then((m) => m.FileSourceTab), { ssr: false, loading: () => <Panel><div className="h-96" /></Panel> });
const FileTableTab = dynamic(() => import("./file-table-tab").then((m) => m.FileTableTab), { ssr: false, loading: () => <Panel><div className="h-96" /></Panel> });

const TABS = [
  { value: "settings", label: "Settings" }, { value: "query", label: "Query" }, { value: "table", label: "Table and mapping" },
  { value: "schedule", label: "Schedule" },
] as const;
/** A file feed's tabs: its own server, where its file is and how it is read, then the shared ones. */
const FILE_TABS = [
  { value: "settings", label: "Settings" }, { value: "connection", label: "Connection" }, { value: "file", label: "File" }, { value: "table", label: "Table and mapping" },
  { value: "schedule", label: "Schedule" },
] as const;
type Tab = (typeof TABS)[number]["value"] | (typeof FILE_TABS)[number]["value"];
// "source" was the Query tab's first name: an old link still opens it
const asTab = (v: string | null, file: boolean): Tab => {
  const tabs: readonly { value: Tab }[] = file ? FILE_TABS : TABS;
  return v === "source" && !file ? "query" : tabs.some((t) => t.value === v) ? (v as Tab) : "settings";
};

type Step = { id: string; label: string; description: string; done: boolean; tab: Tab; go: string };

/** The setup steps of a file feed, in order (spec 2026-12-01 §11), each with the tab that does it. */
function fileSteps(feed: FileFeed, hasServer: boolean): Step[] {
  return [
    { id: "server", label: "Server", description: "The feed's own FTP or SFTP server, tested, its host key confirmed for SFTP.", done: hasServer, tab: "connection", go: "Set the server" },
    { id: "file", label: "Location and reading", description: "Where one File date's file is, and how it is read: its format and its columns.", done: !!feed.spec.location && !!feed.spec.read, tab: "file", go: "Set where the file is" },
    { id: "mapping", label: "Table and mapping", description: "The table's columns and which column of the file fills each.", done: !!feed.spec.table && !!feed.spec.mapping?.length, tab: "table", go: "Map the fields" },
    { id: "table", label: "Create or adopt the table", description: "Create it in the staging database, or use the one the earlier import job made.", done: feed.tableState !== "missing", tab: "table", go: "Create or adopt the table" },
    { id: "scheduler", label: "Turn the scheduler on", description: "Then it runs on its schedule; until then it loads only with Run now.", done: feed.schedulerOn, tab: "schedule", go: "Open the schedule" },
  ];
}

/** The setup steps of a feed, in order (owner 27 Nov: query first, then the table's fields), each with the tab that does it. */
function steps(feed: HostFeed, hasHost: boolean): Step[] {
  const rules = feed.spec.codeRules?.rules ?? [];
  const verified = rules.filter((r) => r.verified).length;
  const cards = feed.spec.queries ?? [];
  const many = cards.length > 1;
  return [
    { id: "host", label: "Host connection", description: "The DWH every host feed reads, set once for all of them.", done: hasHost, tab: "query", go: "Set host connection" },
    // done once every query card has its query, and every card its sources
    { id: "query", label: "Query", description: many ? `${cards.length} query cards, each one SELECT for one MIS date, tested on a date.` : "One SELECT for one MIS date, tested on a date.",
      done: cards.length > 0 && cards.every((q) => !!q.query.trim()), tab: "query", go: "Write the query" },
    { id: "mapping", label: "Table and mapping", description: many ? "The new table's columns and where each value comes from, in every query card." : "The new table's columns and where each value comes from.",
      done: !!feed.spec.table && cards.length > 0 && cards.every((q) => !!q.mapping?.length), tab: "table", go: "Map the fields" },
    { id: "table", label: "Create or adopt the table", description: "Create it in the staging database, or use the one the earlier import job made.", done: feed.tableState !== "missing", tab: "table", go: "Create or adopt the table" },
    // one code not verified still fails its dates, so the step is done only when all are
    { id: "codes", label: "Verify codes", description: rules.length ? `${verified} of ${rules.length} codes verified. A date with a code not verified fails until it is checked.` : "No code rules: every row the query gives is loaded.", done: verified === rules.length, tab: "table", go: "Check the codes" },
    { id: "scheduler", label: "Turn the scheduler on", description: "Then it runs on its schedule; until then it loads only with Run now.", done: feed.schedulerOn, tab: "schedule", go: "Open the schedule" },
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
  const fileConn = useFeedConnection(id, q.data?.kind === "file");
  const skeleton = useDelayedFlag(!q.data && !q.error);
  if (isNotFound(q.error)) return <DetailNotFound title="Feed" noun="feed" list={{ href: "/imports/feeds", label: "Feeds" }} />;
  if (q.error && !q.data) return <div className="grid gap-section"><PageHeader title="Feed" /><Panel><Failure title="Couldn't load this feed" error={q.error} source={BRAND.name} onRetry={() => void q.refetch()} /></Panel></div>;
  if (!q.data || skeleton) return <LoadingShape sections={FEED_FORM_SHAPE} shown={skeleton} />;
  const feed: ImportFeedDto = q.data;
  const file = isFileFeed(feed) ? feed : null;
  const host = isFileFeed(feed) ? null : (feed as HostFeed);
  const tab = asTab(params.get("tab"), !!file);
  const manage = can("import.manage");
  const setup = file ? fileSteps(file, !!fileConn.data) : steps(host!, !!conn.data);
  const allDone = setup.every((s) => s.done);
  const switchChip = schedulerSwitchChip(schedulerSwitch(feed.schedulerOn));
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
      <PageHeader title={feed.name} status={<StatusChip {...switchChip} label={`Scheduler ${switchChip.label.toLowerCase()}`} />}
        description={`History source ${feed.spec.historySource}${feed.spec.table ? ` · loads ${feed.spec.table.name}` : ""}`}
        trail={[{ label: "Feeds", href: "/imports/feeds" }]}
        // the page's action: run dates on the feed's calendar in Monitoring (DEC-067), as a source's Pull now
        actions={manage
          ? <Button asChild variant="secondary"><Link href={monitorFeedHref(feed.id)}>Run dates</Link></Button>
          : <Button asChild variant="link"><Link href={monitorFeedHref(feed.id)}>Open in Monitoring<Icon icon={ArrowRightIcon} /></Link></Button>}
        more={manage ? [{
          label: "Delete feed", destructive: true as const, reason: feed.schedulerOn ? "Turn the scheduler off first." : null,
          confirm: { title: `Delete ${feed.name}`, description: "Monitoring stops watching it.", impact: ["Its settings and its run and check logs are removed.", "Its staging table and history stay as they are.", "This can't be undone."], onConfirm: remove },
        }] : undefined} />
      {/* one page-level notice at a time (ui-standard §1): this feed's refresh failing comes before the section's issues */}
      {q.error ? <Notice tone="warn" live>Couldn&apos;t refresh this feed; showing the last loaded settings.</Notice> : <IssuesNotice />}
      <RouteTabs aria-label="Feed sections">
        {(file ? FILE_TABS : TABS).map((t) => <Link key={t.value} href={tabHref(t.value)} replace scroll={false} aria-current={tab === t.value ? "page" : undefined}>{t.label}</Link>)}
      </RouteTabs>
      {tab === "settings" && <>
        {file && fileConn.data?.engine === "ftp" && !fileConn.data.tls && (
          <Notice tone="warn">This feed&apos;s server speaks plain FTP: its password and files cross the network unencrypted. Turn on explicit TLS on the Connection tab if the server offers it.</Notice>
        )}
        {/* setup steps until the feed is complete; a reader sees them without the actions they can't take */}
        {!allDone && (
          <SetupChecklist title="Set up this feed" headingLevel={2} groups={[{ id: "setup", label: "Steps", tasks: setup.map((s) => ({ id: s.id, label: s.label, description: s.description, done: s.done, action: s.done || !manage ? undefined : { label: s.go, href: tabHref(s.tab) } })) }]}
            renderLink={(href, label) => <Link href={href} replace scroll={false}>{label}</Link>} />
        )}
        {manage ? <FeedForm key={feed.updatedAt} feed={feed} /> : (
          <Panel icon={UploadIcon} title="Settings">
            <Facts items={[
              { label: "History source", value: <span className="font-mono">{feed.spec.historySource}</span> },
              ...(host ? [{ label: "Batch prefix", value: <span className="font-mono">{host.spec.batchPrefix}</span> }] : []),
              { label: `First ${batchDateTerm(feed.kind).lower}`, value: feed.spec.startDate },
              { label: "Due", value: `The next day at ${feed.spec.due.time} (${APP_TIME_ZONE_LABEL}), plus ${feed.spec.due.graceMinutes} minutes` },
            ]} />
          </Panel>
        )}
      </>}
      {tab === "query" && host && <SourceTab key={feed.updatedAt} feed={host} />}
      {tab === "table" && host && <TableMappingTab key={`${feed.updatedAt}${feed.tableState}`} feed={host} />}
      {tab === "connection" && file && <FileConnectionTab feed={file} />}
      {tab === "file" && file && <FileSourceTab key={feed.updatedAt} feed={file} />}
      {tab === "table" && file && <FileTableTab key={`${feed.updatedAt}${feed.tableState}`} feed={file} />}
      {/* keyed on saves only: turning the scheduler on or off keeps unsaved schedule edits */}
      {tab === "schedule" && <ScheduleTab key={feed.updatedAt} feed={feed} />}
    </div>
  );
}
