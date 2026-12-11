"use client";

// The report designer (spec 2026-11-26, owner: "sebebas user … drag and drop … in detail micro"): Data (left), the
// report as the file will be on real rows (centre), the settings of what is selected (right). Every edit is a pure
// function of the design (spec-model); it saves itself a moment later (one save at a time), undo/redo walk it, and the
// preview is rendered by the API with the file's own code. A draft is edited by a config maker; any other version, or
// anyone else, sees it read only.
import { DndContext, type DragEndEvent, type DragMoveEvent, DragOverlay, type DragStartEvent, KeyboardSensor, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import type { ReportSpec, ReportVersionDto } from "@starterkit/shared/contracts/reports";
import { REPORT_LOOKUPS_MAX, type ReportFormat } from "@starterkit/shared/reports";
import { mayDo } from "@starterkit/shared/spaces";
import { BRAND } from "@starterkit/shared/brand";
import { BlockedButton, Failure, type ListedField, Notice, Panel, Segmented, TypeBadge } from "@starterkit/ui/ds";
import { useDelayedFlag } from "@starterkit/ui/motion";
import { DetailNotFound } from "@/components/detail-not-found";
import { LoadingShape } from "@/components/route-skeleton";
import { REPORT_DESIGNER_SHAPE } from "./shapes";
import { appDate } from "@starterkit/ui/lib/format";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { SpinnerIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { toast } from "@starterkit/ui/ui/toast";
import { PageHeader } from "@/components/shell/page-header";
import { errorText, isNotFound } from "@/lib/client/api";
import { useLeaveGuard } from "@/lib/client/use-leave-guard";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { DataPane, type DragItem, type Special } from "./data-pane";
import { KEYBOARD_CODES, placement, pointerXOf } from "./drop-model";
import { InspectorPane } from "./inspector-pane";
import { type DropMark, ReportCanvas, type Selected } from "./report-canvas";
import { EDIT_DRAFT_REASON, FORMAT_LABEL, LOOKUP_REASON, sampleLine } from "./report-text";

const LookupDialog = dynamic(() => import("./lookup-dialog").then((m) => m.LookupDialog), { ssr: false });
import { serialSaver } from "./saver";
import {
  addColumn, addGroup, columnOfField, draftProblem, history, type History, keyAction, moveColumn, removeColumn, replaceField, sendProblem, setFormat, specialColumn,
} from "./spec-model";
import { lookupGroups, lookupUses, putLookup, removeLookup } from "./lookup-model";
import { reportsApi, reportsHref, useFields, usePreview, useSampleState, useSpaceCan, useTemplate, useTemplateActions } from "./use-reports";

const SAVE_DELAY_MS = 800;
const yesterday = () => appDate(Date.now() - 86_400_000);

/** The fields of the dataset as a map by ref (labels, types, customer data). */
function useFieldMap(spaceId: string, templateId: string, spec: ReportSpec | null) {
  const q = useFields(spaceId, templateId, spec?.dataset ?? "results");
  // the recon's fields, then each lookup's columns (DEC-072 stage 4): the design's own, so they follow its edits at once
  const lookups = spec?.lookups;
  const data = useMemo(() => (q.data ? { groups: [...q.data.groups, ...lookupGroups({ lookups })] } : undefined), [q.data, lookups]);
  const map = useMemo(() => new Map((data?.groups ?? []).flatMap((g) => g.fields.map((f) => [f.ref, f as ListedField] as const))), [data]);
  return { data, own: q.data, map };
}

/** A stored version's design, read only: the preview of its date (a version page, the template's overview). */
export function DesignView({ spaceId, templateId, version }: { spaceId: string; templateId: string; version: ReportVersionDto }) {
  const [date, setDate] = useState(yesterday);
  const fields = useFieldMap(spaceId, templateId, version.spec);
  const preview = usePreview(spaceId, templateId, version.id, version.spec, date, false);
  return (
    <Panel title="Design" description={`${FORMAT_LABEL[version.spec.output.format]} · preview on real rows, ${preview.data?.masking === "full" ? "full customer data" : "customer data masked"}`}
      actions={<Input type="date" aria-label="Preview date" className="h-8 w-40" value={date} onChange={(e) => setDate(e.target.value)} />}>
      <DndContext>
        <ReportCanvas spec={version.spec} change={() => undefined} readOnly preview={preview} date={date} fields={fields.map} selected={{ kind: "report" }} select={() => undefined}
          drop={null} dragging={null} onAddField={() => undefined} />
      </DndContext>
    </Panel>
  );
}

export function DesignerPage({ spaceId, templateId, versionId: asked }: { spaceId: string; templateId: string; versionId: string | null }) {
  const router = useRouter();
  const { template, versions } = useTemplate(spaceId, templateId);
  const act = useTemplateActions(spaceId, templateId);
  const held = useSpaceCan(spaceId);
  const canEdit = mayDo(held, "editReports");
  // a lookup reads another database: changing one takes the permission to see a lookup's server too (owner 11 Dec)
  const [lookupEdit, setLookupEdit] = useState<string | "new" | null>(null);
  const [lookupGone, setLookupGone] = useState<string | null>(null);
  const v = versions.data?.items.find((x) => (asked ? x.id === asked : x.status === "draft"));
  const versionId = v?.id ?? "";
  const readOnly = !v || v.status !== "draft" || !canEdit;

  // the design and its history (null until the version loads), the name, what is selected, the preview date
  const skeleton = useDelayedFlag(!template.data || !versions.data);
  const [hist, setHist] = useState<History | null>(null);
  const [loadedFor, setLoadedFor] = useState("");
  if (v && loadedFor !== v.id) { setLoadedFor(v.id); setHist(history.start(v.spec)); }
  const spec = hist?.now ?? null;
  const [name, setName] = useState<string | null>(null);
  const shownName = name ?? template.data?.name ?? "";
  const [selected, setSelected] = useState<Selected>({ kind: "report" });
  // below desktop the side panes fold; pressing a column or a section opens its settings
  const [dataOpen, setDataOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const select = (s: Selected) => { setSelected(s); if (s.kind !== "report") setSettingsOpen(true); };
  const [date, setDate] = useState(yesterday);
  const fields = useFieldMap(spaceId, templateId, spec);
  const preview = usePreview(spaceId, templateId, versionId, spec, date, !readOnly);

  // saving: a moment after the last change, one save at a time (serialSaver), the latest last
  const [save, setSave] = useState<"saved" | "saving" | "failed">("saved");
  const [savedJson, setSavedJson] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const saver = useMemo(() => serialSaver<{ spec: ReportSpec; name: string }>(async (b) => {
    setSave("saving");
    try { await act.save(versionId, { spec: b.spec, ...(b.name.trim() ? { name: b.name.trim() } : {}) }); setSavedJson(JSON.stringify(b)); setSaveError(null); setSave("saved"); } catch (e) { setSaveError(errorText(e)); setSave("failed"); }
  }), [act, versionId]);
  const current = useMemo(() => (spec ? { spec, name: shownName } : null), [spec, shownName]);
  useEffect(() => {
    if (readOnly || !current || !v) return;
    const now = JSON.stringify(current);
    // what the API would refuse waits (the header says why) instead of failing the save
    if (now === (savedJson || JSON.stringify({ spec: v.spec, name: template.data?.name ?? "" })) || draftProblem(current.spec)) return;
    const t = setTimeout(() => saver.push(current), SAVE_DELAY_MS);
    return () => clearTimeout(t);
  }, [current, readOnly, saver, savedJson, v, template.data?.name]);

  /** One edit of the design; `said` = a toast with Undo (for what a person may not have meant). */
  /** One edit; `key` groups typing in one field into one undo step; a toast's Undo undoes its own edit only while it is the latest. */
  const change = (fn: (s: ReportSpec) => ReportSpec, said?: string, key?: string) => {
    if (readOnly) return;
    let after: ReportSpec | null = null;
    setHist((h) => { if (!h) return h; const n = history.push(h, fn(h.now), key); after = n.now; return n; });
    if (said) toast.undo(said, () => setHist((h) => (h && after && h.now === after ? history.undo(h) : h)));
  };
  const undo = () => setHist((h) => (h ? history.undo(h) : h));
  const redo = () => setHist((h) => (h ? history.redo(h) : h));

  const addField = (f: ListedField, at?: number) => change((s) => addColumn(s, columnOfField(s, f), at), `Added “${f.label}”`);
  const addSpecial = (k: Special, at?: number) => change((s) => addColumn(s, specialColumn(s, k), at));

  // keys: undo, redo, Delete the selected column, Alt+arrows move it
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    const el = document.activeElement as HTMLElement | null;
    const typing = !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);
    const a = keyAction({ key: e.key, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey, typing, selected: selected.kind === "column" });
    if (!a || readOnly) return;
    e.preventDefault();
    if (a === "undo") return undo();
    if (a === "redo") return redo();
    if (selected.kind !== "column" || !spec) return;
    const i = spec.columns.findIndex((c) => c.id === selected.id);
    if (a === "remove") { change((s) => removeColumn(s, selected.id), `Removed “${spec.columns[i]?.header ?? ""}”`); select({ kind: "report" }); }
    if (a === "left" && i > 0) change((s) => moveColumn(s, selected.id, i - 1));
    if (a === "right" && i < spec.columns.length - 1) change((s) => moveColumn(s, selected.id, i + 2));
  });
  useEffect(() => {
    const on = (e: KeyboardEvent) => onKey(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // drag and drop: fields and "build your own" in, column headers to move
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { keyboardCodes: KEYBOARD_CODES }));
  const [dragging, setDragging] = useState<DragItem | null>(null);
  const [drop, setDrop] = useState<DropMark>(null);
  const markOf = (e: DragMoveEvent | DragEndEvent): DropMark => {
    const over = e.over;
    if (!over || !dragging) return null;
    if (over.id === "end") return { end: true };
    const columnId = (over.data.current as { columnId?: string } | undefined)?.columnId;
    if (!columnId) return null;
    return { columnId, at: placement(pointerXOf(e.activatorEvent, e.delta.x, over.rect), over.rect, dragging.kind === "column" ? "column" : "field") };
  };
  const onDragEnd = (e: DragEndEvent) => {
    const item = dragging;
    const mark = markOf(e);
    setDragging(null); setDrop(null);
    if (!item || !spec || readOnly) return;
    if (e.over?.id === "group") { if (item.kind === "field") change((s) => addGroup(s, item.field.ref), `Grouped by ${item.field.label}`); return; }
    if (!mark) return;
    const at = "end" in mark ? spec.columns.length : spec.columns.findIndex((c) => c.id === mark.columnId) + (mark.at === "after" ? 1 : 0);
    if (item.kind === "column") { if (!("end" in mark) && mark.columnId === item.id) return; change((s) => moveColumn(s, item.id, at), `Moved “${item.label}”`); return; }
    if (item.kind === "field" && "columnId" in mark && mark.at === "replace") { change((s) => replaceField(s, mark.columnId, item.field), `“${item.field.label}” now fills the column`); return; }
    if (item.kind === "field") addField(item.field, at); else addSpecial(item.special, at);
  };

  // leaving with a change not stored yet (the 800 ms wait, a failed save, a draft the API would refuse) asks first
  const dirty = !readOnly && !!current && !!v && JSON.stringify(current) !== (savedJson || JSON.stringify({ spec: v.spec, name: template.data?.name ?? "" }));
  const guard = useLeaveGuard(dirty);

  // Test with real data: the edits stored first, then a masked sample of the preview date for the worker to make
  const [sampleId, setSampleId] = useState<string | undefined>(undefined);
  const sample = useSampleState(spaceId, sampleId);
  const line = sampleLine(sample);
  const [busy, setBusy] = useState(false);
  const flush = async () => { await saver.flush(); if (current && !readOnly) await act.save(versionId, { spec: current.spec, ...(current.name.trim() ? { name: current.name.trim() } : {}) }); };
  const test = async () => {
    try { await flush(); setSampleId((await act.test(versionId, { from: date, to: date })).sampleId); toast("Making a sample file of the preview date."); } catch (e) { toast.error(errorText(e)); }
  };
  const submit = async () => {
    setBusy(true);
    try {
      await flush();
      const r = await act.submit(versionId);
      toast(`Version ${r.version} is active.`);
      router.push(reportsHref(spaceId, `/templates/${encodeURIComponent(templateId)}`));
    } catch (e) { toast.error(errorText(e)); setBusy(false); }
  };

  // the five states: not found, failed (with retry), loading in the designer's shape, a version asked that isn't there
  const listHref = reportsHref(spaceId, "/templates");
  if (template.error && isNotFound(template.error)) return <DetailNotFound title="Report design not found" noun="report design" list={{ href: listHref, label: "Report designs" }} />;
  const failed = (!template.data && template.error) || (!versions.data && versions.error);
  if (failed) return (
    <div className="grid gap-section"><PageHeader title="Report design" trail={[{ label: "Reports", href: listHref }]} />
      <Panel><Failure title="Couldn't load the report design" error={failed} source={BRAND.name} onRetry={() => { void template.refetch(); void versions.refetch(); }} /></Panel></div>
  );
  if (versions.data && !v) return <DetailNotFound title="No draft open" noun="report draft" list={{ href: reportsHref(spaceId, `/templates/${encodeURIComponent(templateId)}`), label: template.data?.name ?? "Report design" }} />;
  if (!spec || !v || !template.data) return <LoadingShape sections={REPORT_DESIGNER_SHAPE} shown={skeleton} />;
  const blocked = sendProblem(spec) ?? (preview.data?.problems[0]?.message ?? null);
  const waiting = !readOnly ? draftProblem(spec) : null;
  const saveLine = waiting ? <span className="text-degraded-ink">Not saved yet: {waiting}</span> : save === "saving" ? "Saving…" : save === "failed" ? <span className="text-down-ink">Not saved{saveError ? `: ${saveError}` : ""} · <button type="button" className="underline" onClick={() => setSavedJson("")}>Retry</button></span> : "Saved";
  const idx = new Map((preview.data?.columns ?? []).map((c, i) => [c.id, i]));
  const firstRow = preview.data?.lines.find((l) => l.kind === "row");
  return (
    <div className="grid gap-section">
      <PageHeader title={`${shownName || template.data.name} · ${v.status === "draft" ? "draft" : "version"} ${v.version}`} crumb={`${v.status === "draft" ? "Draft" : "Version"} ${v.version}`}
        trail={[{ label: "Reports", href: reportsHref(spaceId, "/templates") }, { label: template.data.name, href: reportsHref(spaceId, `/templates/${encodeURIComponent(templateId)}`) }]}
        description={<>{template.data.recon.name} · {readOnly ? (!canEdit ? EDIT_DRAFT_REASON : "Read only") : saveLine}</>}
        actions={readOnly ? undefined : <>
          <Button type="button" variant="ghost" size="sm" disabled={!hist?.past.length} onClick={undo} aria-keyshortcuts="Control+Z">Undo</Button>
          <Button type="button" variant="ghost" size="sm" disabled={!hist?.future.length} onClick={redo} aria-keyshortcuts="Control+Shift+Z">Redo</Button>
          <Button type="button" variant="secondary" onClick={() => void test()}>Test with real data</Button>
          {blocked ? <BlockedButton reason={blocked}>Activate version</BlockedButton>
            : <Button type="button" disabled={busy} aria-busy={busy || undefined} onClick={() => void submit()}>{busy && <Icon icon={SpinnerIcon} className="motion-safe:animate-spin" />}Activate version</Button>}
        </>} />
      {sampleId && <Notice tone={sample?.status === "failed" ? "warn" : "progress"} live>
        {line.link ? <a className="font-medium underline" href={reportsApi(spaceId, `/samples/${encodeURIComponent(sampleId)}`)} download>{line.text}</a> : line.text} (kept 24 hours)
      </Notice>}
      <DndContext sensors={sensors} onDragStart={(e: DragStartEvent) => setDragging((e.active.data.current as DragItem | undefined) ?? null)}
        onDragMove={(e) => setDrop(markOf(e))} onDragOver={(e) => setDrop(markOf(e))} onDragEnd={onDragEnd} onDragCancel={() => { setDragging(null); setDrop(null); }}>
        {/* desktop: Data · the report · Settings side by side; tablet and phone: stacked with the report in the middle,
            Data and Settings each folded behind Show/Hide (Panel collapsible, CSS only) */}
        <div className="grid items-start gap-section xl:grid-cols-[16rem_minmax(0,1fr)_18rem]">
          <div className="min-w-0 xl:sticky xl:top-3">
            <DataPane open={dataOpen} onOpenChange={setDataOpen} dataset={spec.dataset} readOnly={readOnly} fields={fields.data} used={new Set(spec.columns.flatMap((c) => (c.content.kind === "field" ? [c.content.ref] : [])))}
              onDataset={(d) => change((s) => ({ ...s, dataset: d }), `Rows from ${d === "results" ? "results" : d === "items" ? "every item" : "the daily recap"}. Columns on fields that data lacks show empty.`)}
              onAdd={(f) => addField(f)} onAddSpecial={(k) => addSpecial(k)}
              lookups={{ list: spec.lookups ?? [], blocked: mayDo(held, "viewLookupServers") ? null : LOOKUP_REASON, full: (spec.lookups ?? []).length >= REPORT_LOOKUPS_MAX,
                onEdit: (n) => setLookupEdit(n ?? "new"), onRemove: setLookupGone }} />
          </div>
          <Panel title="Report" description={spec.output.masking !== "full" ? "The file as it will be, on real rows (customer data masked)." : preview.data?.masking === "full" ? "The file as it will be, on real rows, with full customer data." : "The file as it will be, on real rows. Masked here: seeing full customer data takes the permission to download it."} className="min-w-0"
            actions={<div className="flex min-w-0 flex-wrap items-center gap-2">
              <Segmented label="File format" value={spec.output.format} options={(Object.keys(FORMAT_LABEL) as ReportFormat[]).map((f) => ({ value: f, label: f === "txt" ? "Text" : FORMAT_LABEL[f] }))}
                onChange={(f) => change((s) => setFormat(s, f))} />
              <Input type="date" aria-label="Preview date" className="h-8 w-40" value={date} onChange={(e) => setDate(e.target.value)} />
              {preview.loading && <Icon icon={SpinnerIcon} className="size-4 text-fg-3 motion-safe:animate-spin" aria-label="Loading the preview" />}
            </div>}>
            <ReportCanvas spec={spec} change={change} readOnly={readOnly} preview={preview} date={date} fields={fields.map} selected={selected} select={select}
              drop={drop} dragging={dragging} onAddField={(f) => addField(f)} />
          </Panel>
          <div className="min-w-0 xl:sticky xl:top-3">
            <Panel title="Settings" bodyClassName="grid min-w-0 grid-cols-1 gap-list" collapsible={{ open: settingsOpen, onOpenChange: setSettingsOpen, what: "settings" }}>
              <InspectorPane spec={spec} selected={selected} select={select} change={change} fields={fields.map} readOnly={readOnly} name={shownName} onName={setName}
                preview={{
                  cell: (id) => { const i = idx.get(id); return i === undefined || !firstRow ? null : firstRow.cells[i] ?? ""; },
                  problem: (id) => preview.data?.problems.find((p) => p.columnId === id)?.message.replace(/^[^:]*: /, "") ?? null,
                }} />
            </Panel>
          </div>
        </div>
        {lookupEdit && (
          <LookupDialog key={lookupEdit} spaceId={spaceId} saved={lookupEdit === "new" ? null : (spec.lookups ?? []).find((l) => l.name === lookupEdit) ?? null}
            taken={(spec.lookups ?? []).map((l) => l.name).filter((n) => n !== lookupEdit)} fields={fields.own?.groups ?? []} addDatabase={mayDo(held, "connectSource")}
            onClose={() => setLookupEdit(null)}
            onSave={(l) => { const was = lookupEdit === "new" ? undefined : lookupEdit; change((s) => putLookup(s, l, was), was ? `Changed lookup “${l.name}”` : `Added lookup “${l.name}”. Its columns are in the Data pane.`); setLookupEdit(null); }} />
        )}
        {lookupGone && (
          <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setLookupGone(null); }} auditFields={false} reasons={[]} destructive title={`Remove lookup ${lookupGone}`}
            description={lookupUses(spec, lookupGone) ? "The columns, filters, groups and header lines that read it are removed with it." : "Nothing in the design reads it yet."}
            impact={[lookupUses(spec, lookupGone) === 1 ? "1 part of the design that reads it is removed." : `${lookupUses(spec, lookupGone)} parts of the design that read it are removed.`, "Undo brings it back while you stay on this page."]} actionLabel="Remove lookup"
            onConfirm={async () => { const n = lookupGone; change((s) => removeLookup(s, n), `Removed lookup “${n}”`); select({ kind: "report" }); setLookupGone(null); }} />
        )}
        {guard.leaving && (
          <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) guard.stay(); }} auditFields={false} reasons={[]} destructive title="Leave without saving"
            onCloseAutoFocus={(e) => { e.preventDefault(); guard.restoreFocus(); }}
            description={waiting ? `The last change isn't saved: ${waiting}` : save === "failed" ? "The last change wasn't saved: the save failed." : "The last change is still saving."}
            impact={["Changes not saved yet are discarded."]} actionLabel="Leave page" onConfirm={async () => guard.leave()} />
        )}
        <DragOverlay dropAnimation={null}>
          {dragging && <span className="inline-flex items-center gap-2 rounded-ctl border border-line bg-card px-3 py-1.5 text-body-sm shadow-overlay">
            <TypeBadge type={dragging.kind === "field" ? dragging.field.type : dragging.kind === "special" ? "formula" : "text"} />
            {dragging.kind === "field" ? dragging.field.label : dragging.label}
          </span>}
        </DragOverlay>
      </DndContext>
    </div>
  );
}
