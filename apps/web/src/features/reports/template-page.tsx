"use client";

// A report design (like a recon's page): its active version's settings, its reports, its versions. Edit draft opens
// the designer (making the next draft from the active version when none is open). Rename is at hand at any time; ⋯
// holds Delete while no report uses it, else Retire (a report keeps its design).
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { mayDo } from "@starterkit/shared/spaces";
import { BlockedButton, Panel, StatusChip } from "@starterkit/ui/ds";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { EditIcon } from "@starterkit/ui/ui/icons";
import { toast } from "@starterkit/ui/ui/toast";
import dynamic from "next/dynamic";
import { DetailNotFound } from "@/components/detail-not-found";
import { PageHeader } from "@/components/shell/page-header";
import { errorText, isNotFound } from "@/lib/client/api";
import { statusTone } from "@/lib/shared/categories";
import { reportTemplate, reportVersions } from "@/lib/shared/queries-reports";
import { EDIT_DRAFT_REASON, TEMPLATE_STATUS_LABEL, VERSION_STATUS_LABEL } from "./report-text";
import { DesignView } from "./designer-page";
import { reportsHref, useSpaceCan, useTemplate, useTemplateActions } from "./use-reports";

const RenameDialog = dynamic(() => import("./rename-dialog").then((m) => m.RenameDialog), { ssr: false });

export function TemplatePage({ spaceId, templateId }: { spaceId: string; templateId: string }) {
  const router = useRouter();
  const qc = useQueryClient();
  // set once this page deleted the design: stop fetching it (no 404 flash), drop it from the cache when the page goes away
  const [deleted, setDeleted] = useState(false);
  const { template, versions } = useTemplate(spaceId, templateId, !deleted);
  const act = useTemplateActions(spaceId, templateId);
  useEffect(() => () => {
    if (!deleted) return;
    qc.removeQueries({ queryKey: reportTemplate(spaceId, templateId).key });
    qc.removeQueries({ queryKey: reportVersions(spaceId, templateId).key });
  }, [deleted, qc, spaceId, templateId]);
  const can = useSpaceCan(spaceId);
  const [renaming, setRenaming] = useState(false);
  const t = template.data;
  if (template.error && isNotFound(template.error)) return <DetailNotFound title="Report design not found" noun="report design" list={{ href: reportsHref(spaceId, "/templates"), label: "Report designs" }} />;
  if (!t) return <PageHeader title="Report design" trail={[{ label: "Reports", href: reportsHref(spaceId, "/templates") }]} />;
  const vs = versions.data?.items ?? [];
  const active = vs.find((v) => v.status === "active");
  const open = vs.find((v) => v.status === "draft");
  const shown = active ?? open;
  const edit = async () => {
    try {
      const v = open ?? await act.newDraft();
      router.push(reportsHref(spaceId, `/templates/${encodeURIComponent(templateId)}/draft?version=${encodeURIComponent(v.id)}`));
    } catch (e) { toast.error(errorText(e)); }
  };
  const editor = mayDo(can, "editReports");
  return (
    <div className="grid gap-section">
      <PageHeader title={t.name} trail={[{ label: "Reports", href: reportsHref(spaceId, "/templates") }]}
        status={<StatusChip health={statusTone(t.status)} label={`${TEMPLATE_STATUS_LABEL[t.status]}${t.activeVersion ? ` · v${t.activeVersion}` : ""}`} />}
        description={`${t.recon.name}${open && active ? ` · draft v${open.version} open` : ""}`}
        actions={<>
          {t.status === "retired" ? null : editor ? <Button variant="edit" onClick={() => void edit()}><Icon icon={EditIcon} />Edit draft</Button> : <BlockedButton variant="edit" reason={EDIT_DRAFT_REASON}><Icon icon={EditIcon} />Edit draft</BlockedButton>}
        </>}
        more={editor ? [
          { label: "Rename", onSelect: () => setRenaming(true) },
          ...(!t.inUse ? [{ label: "Delete report design", destructive: true as const, confirm: {
            title: "Delete this report design?", description: "No report uses it, so nothing else refers to it.", impact: ["The design, its versions and its test samples are deleted. This can't be undone."],
            actionLabel: "Delete report design", onConfirm: async () => {
              await act.remove();
              // leave first and stop this page's queries, so it never refetches itself into "doesn't exist"
              setDeleted(true);
              router.push(reportsHref(spaceId, "/templates"));
              toast(`Deleted “${t.name}”.`);
              await act.refreshOthers();
            },
          } }] : t.status !== "retired" ? [{ label: "Retire report design", destructive: true as const, confirm: {
            title: "Retire this report design?", description: "The reports that use it make no more files. The files already made stay and can still be downloaded.",
            impact: ["A report uses it, so it can't be deleted: delete the report first, or retire the design."],
            actionLabel: "Retire report design", onConfirm: async () => { await act.retire(); toast("Retired the report design."); },
          } }] : []),
        ] : undefined} />
      <div className="grid gap-section xl:grid-cols-2">
        {shown ? <div className="xl:col-span-2"><DesignView spaceId={spaceId} templateId={templateId} version={shown} /></div> : null}
        <Panel title="Reports and versions">
          <ul className="grid gap-list text-body-sm">
            <li><Link className="text-primary hover:underline" href={reportsHref(spaceId, `?template=${encodeURIComponent(templateId)}`)}>See the reports that use it</Link></li>
            {vs.map((v) => (
              <li key={v.id} className="flex min-w-0 flex-wrap items-center gap-2">
                <Link className="font-medium text-fg hover:underline" href={reportsHref(spaceId, `/templates/${encodeURIComponent(templateId)}/versions/${encodeURIComponent(v.id)}`)}>Version {v.version}</Link>
                <StatusChip health={statusTone(v.status)} label={VERSION_STATUS_LABEL[v.status]} />
                {v.madeBy && <span className="min-w-0 truncate text-fg-3">{v.madeBy.name}</span>}
              </li>
            ))}
          </ul>
        </Panel>
      </div>
      {renaming && <RenameDialog noun="report design" name={t.name} rename={act.rename} onClose={() => setRenaming(false)} />}
    </div>
  );
}
