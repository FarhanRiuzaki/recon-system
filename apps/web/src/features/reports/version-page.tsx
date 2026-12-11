"use client";

// A report design's version (VersionLayout, like a recon's or a source's): its settings as they were. No decision: a
// version is active as soon as it is sent (owner 11 Dec 2026).
import { DetailNotFound } from "@/components/detail-not-found";
import { PageHeader } from "@/components/shell/page-header";
import { VersionLayout } from "@/components/version-layout";
import { DesignView } from "./designer-page";
import { VERSION_STATUS_LABEL } from "./report-text";
import { reportsHref, useTemplate } from "./use-reports";

export function VersionPage({ spaceId, templateId, versionId }: { spaceId: string; templateId: string; versionId: string }) {
  const { template, versions } = useTemplate(spaceId, templateId);
  const v = versions.data?.items.find((x) => x.id === versionId);
  const t = template.data;
  const trail = [{ label: "Reports", href: reportsHref(spaceId, "/templates") }, ...(t ? [{ label: t.name, href: reportsHref(spaceId, `/templates/${encodeURIComponent(templateId)}`) }] : [])];
  if (versions.data && !v) return <DetailNotFound title="Version not found" noun="report version" list={{ href: reportsHref(spaceId, `/templates/${encodeURIComponent(templateId)}`), label: t?.name ?? "Report design" }} />;
  if (!v || !t) return <VersionLayout header={<PageHeader title="Report version" trail={trail} />} />;
  return (
    <VersionLayout
      header={<PageHeader title={`${t.name} · version ${v.version}`} crumb={`Version ${v.version}`} trail={trail} description={`${VERSION_STATUS_LABEL[v.status]}${v.madeBy ? ` · made by ${v.madeBy.name}` : ""}`} />}
      settings={<DesignView spaceId={spaceId} templateId={templateId} version={v} />} />
  );
}
