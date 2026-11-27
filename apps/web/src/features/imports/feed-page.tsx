"use client";

import { useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Facts, Failure, Notice, Panel, StatusChip } from "@starterkit/ui/ds";
import { RouteTabs } from "@starterkit/ui/ds/navigation";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { UploadIcon } from "@starterkit/ui/ui/icons";
import { Button } from "@starterkit/ui/ui/button";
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
import { FeedHistory, FeedMonitor } from "./feed-logs";
import { IssuesNotice } from "./issues-notice";
import { MappingTab } from "./mapping-tab";
import { ScheduleTab } from "./schedule-tab";
import { FEED_FORM_SHAPE } from "./shapes";
import { SourceTab } from "./source-tab";
import { TableTab } from "./table-tab";
import { IMPORTS_KEY, useFeed } from "./use-imports";

const TABS = [
  { value: "settings", label: "Settings" }, { value: "source", label: "Source" }, { value: "table", label: "Table" }, { value: "mapping", label: "Mapping" },
  { value: "schedule", label: "Schedule" }, { value: "monitor", label: "Monitor" }, { value: "history", label: "History" },
] as const;
type Tab = (typeof TABS)[number]["value"];
/** Opened on click only: the template and its shared layout load then, outside the page's first load. */
const TemplateDialog = dynamic(() => import("./template-dialog").then((m) => m.TemplateDialog), { ssr: false });
const asTab = (v: string | null): Tab => (TABS.some((t) => t.value === v) ? (v as Tab) : "settings");
const onOff = statusChips<"on" | "off">({ on: ["on", "Scheduler on"], off: ["off", "Scheduler off"] });

/** /imports/feeds/[feedId]: one feed's sections as route tabs (the tab in the URL). */
export function FeedPage({ id }: { id: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const qc = useQueryClient();
  const { can } = useAuth();
  const q = useFeed(id);
  const [template, setTemplate] = useState(false);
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
        {feed.missing.length > 0 && <Notice>Monitoring watches this feed from its history. To load data on its own it still needs: {feed.missing.join(" ")}</Notice>}
        {can("import.manage") && !feed.spec.query && (
          <Notice>A host biller like KAI, INDOVISION or GARUDA? <Button variant="link" size="sm" onClick={() => setTemplate(true)}>Fill from the host-biller template</Button></Notice>
        )}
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
      {tab === "table" && <TableTab key={`${feed.updatedAt}${feed.tableState}`} feed={feed} />}
      {tab === "mapping" && <MappingTab key={feed.updatedAt} feed={feed} />}
      {tab === "schedule" && <ScheduleTab key={`${feed.updatedAt}${feed.schedulerOn}`} feed={feed} />}
      {tab === "monitor" && <FeedMonitor feed={feed} />}
      {tab === "history" && <FeedHistory feed={feed} />}
      {template && <TemplateDialog feed={feed} onClose={() => setTemplate(false)} />}
    </div>
  );
}
