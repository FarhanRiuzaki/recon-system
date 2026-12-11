"use client";

// The reports feature's one data hook file (AGENTS.md §7): the caller's roles in the space, the active designs the Add
// report dialog offers, a report and its dates' state, and the actions (add, rename, delete, make a file, retry,
// download links).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { SpaceRowDto } from "@starterkit/shared/contracts/spaces";
import type { Page } from "@starterkit/shared/contracts/common";
import type {
  ReportDatabaseBody, ReportDatabaseDto, ReportDatabaseTestBody, ReportDatesDto, ReportDeliveryBody, ReportDestinationBody, ReportDestinationDto, ReportDestinationTestBody, ReportDestinationTestDto, ReportDto, ReportFieldsDto, ReportFileDto, ReportSendDto, ReportSpec, ReportTemplateDto,
  ReportVersionDto, SendReportFileBody,
} from "@starterkit/shared/contracts/reports";
import type { ConnectionTestDto } from "@starterkit/shared/contracts/sources";
import type { ReportDataset } from "@starterkit/shared/reports";
import { mayDo, type SpaceCan } from "@starterkit/shared/spaces";
import { api, retryUnlessNotFound } from "@/lib/client/api";
import { spaceDetail } from "@/lib/shared/queries";
import { REPORTS_KEY, reportDeliverySummary, reportItem, reportTemplate, reportVersions } from "@/lib/shared/queries-reports";

export const reportsApi = (spaceId: string, rest = "") => `/api/spaces/${encodeURIComponent(spaceId)}/reports${rest}`;
export const reportsHref = (spaceId: string, rest = "") => `/spaces/${encodeURIComponent(spaceId)}/reports${rest}`;

export function useSpaceCan(spaceId: string) {
  const { key, url } = spaceDetail(spaceId);
  return useQuery({ queryKey: key, queryFn: () => api<SpaceRowDto>(url) }).data?.can ?? [];
}

/** The space's active report designs (the Add report dialog's choices). */
export function useActiveTemplates(spaceId: string) {
  const url = reportsApi(spaceId, "/templates?pageSize=100&status=active");
  return useQuery({ queryKey: [...REPORTS_KEY, "active", spaceId], queryFn: () => api<Page<ReportTemplateDto>>(url) });
}

/** The space's report designs by name (the Reports list's design filter). */
export function useTemplateOptions(spaceId: string) {
  const url = reportsApi(spaceId, "/templates?pageSize=100");
  return useQuery({ queryKey: [...REPORTS_KEY, "options", spaceId], queryFn: () => api<Page<ReportTemplateDto>>(url) }).data?.items;
}

/** The space's recons by name (the Reports list's recon filter; a space keeps far fewer than 100). */
export function useReconOptions(spaceId: string) {
  return useQuery({ queryKey: [...REPORTS_KEY, "recons", spaceId], queryFn: () => api<Page<{ id: string; name: string }>>(`/api/spaces/${encodeURIComponent(spaceId)}/recons?pageSize=100`) }).data?.items;
}

/** The space's connections by name (a report's delivery and Send again pick from them); only for who may deliver. */
export function useDestinationOptions(spaceId: string, enabled: boolean) {
  const url = reportsApi(spaceId, "/destinations?pageSize=100");
  return useQuery({ queryKey: [...REPORTS_KEY, "destination-options", spaceId], queryFn: () => api<Page<ReportDestinationDto>>(url), enabled });
}

/** How many files of the space couldn't be made at sign-off or sent (the Reports page's alert). */
export function useDeliverySummary(spaceId: string) {
  const s = reportDeliverySummary(spaceId);
  return useQuery({ queryKey: s.key, queryFn: () => api<{ failed: number; reports: number }>(s.url) }).data;
}

/** One report; `enabled` false once the page deleted it (no refetch into a 404). */
export function useReport(spaceId: string, id: string, enabled = true) {
  const r = reportItem(spaceId, id);
  return useQuery({ queryKey: r.key, queryFn: () => api<ReportDto>(r.url), retry: retryUnlessNotFound, enabled });
}

/** Each date of `from`..`to` for a report: whether its recon ran and whether it is signed off (the Download dialog's notices). */
export function useReportDates(spaceId: string, id: string, from: string, to: string, enabled: boolean) {
  const url = reportsApi(spaceId, `/items/${encodeURIComponent(id)}/dates?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  return useQuery({ queryKey: [...REPORTS_KEY, "dates", spaceId, id, from, to], queryFn: () => api<ReportDatesDto>(url), enabled, staleTime: 30_000 });
}

/** A file as the worker makes it: asked every 2 s until it is ready or failed. */
export function useReportFile(spaceId: string, fileId: string | null) {
  return useQuery({
    queryKey: [...REPORTS_KEY, "file", spaceId, fileId ?? ""], enabled: !!fileId,
    queryFn: () => api<ReportFileDto>(reportsApi(spaceId, `/files/${encodeURIComponent(fileId!)}`)),
    refetchInterval: (q) => (q.state.data && q.state.data.status !== "queued" && q.state.data.status !== "making" ? false : 2000),
  });
}

/** A file's download link: a file with full customer data has its own route (its narrower roles). */
export const downloadHref = (spaceId: string, f: Pick<ReportFileDto, "id" | "masking">) => reportsApi(spaceId, `/files/${encodeURIComponent(f.id)}/${f.masking === "full" ? "download-full" : "download"}`);

/** The space's report databases by name (a lookup's database select; the Connections page lists them paged). */
export function useDatabaseOptions(spaceId: string, enabled = true) {
  const url = reportsApi(spaceId, "/databases?pageSize=100");
  return useQuery({ queryKey: [...REPORTS_KEY, "database-options", spaceId], queryFn: () => api<Page<ReportDatabaseDto>>(url), enabled });
}
/** Report databases: add, change, delete and try one (DEC-072 stage 4), for who may connect the space to a database. */
export function useDatabaseActions(spaceId: string) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: REPORTS_KEY });
  const at = (rest = "") => reportsApi(spaceId, `/databases${rest}`);
  return {
    add: (b: ReportDatabaseBody) => api<ReportDatabaseDto>(at(), { method: "POST", body: JSON.stringify(b) }).then(async (d) => { await refresh(); return d; }),
    update: (id: string, b: ReportDatabaseBody) => api<ReportDatabaseDto>(at(`/${encodeURIComponent(id)}`), { method: "PATCH", body: JSON.stringify(b) }).then(async (d) => { await refresh(); return d; }),
    remove: (id: string) => api<{ ok: true }>(at(`/${encodeURIComponent(id)}`), { method: "DELETE" }).then(refresh),
    test: (b: ReportDatabaseTestBody) => api<ConnectionTestDto>(at("/test"), { method: "POST", body: JSON.stringify(b) }),
  };
}
/** Who sees the Connections tab: who may deliver reports (the servers) or connect the space to a database (the databases). */
export const seesConnections = (held: readonly SpaceCan[]) => mayDo(held, "deliverReports") || mayDo(held, "connectSource");

export function useReportActions(spaceId: string) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: REPORTS_KEY });
  return {
    add: (b: { templateId: string; name: string }) => api<ReportDto>(reportsApi(spaceId, "/items"), { method: "POST", body: JSON.stringify(b) }).then(async (r) => { await refresh(); return r; }),
    rename: (id: string, name: string) => api<ReportDto>(reportsApi(spaceId, `/items/${encodeURIComponent(id)}`), { method: "PATCH", body: JSON.stringify({ name }) }).then(async (r) => { await refresh(); return r; }),
    /** DELETE …/items/:id; the caller refreshes (a detail page leaves first: `refreshOthers`). */
    remove: (id: string) => api<{ ok: true }>(reportsApi(spaceId, `/items/${encodeURIComponent(id)}`), { method: "DELETE" }),
    refreshOthers: (id: string) => qc.invalidateQueries({ queryKey: REPORTS_KEY, predicate: (q) => !q.queryKey.includes(id) }),
    addDestination: (b: ReportDestinationBody) => api<ReportDestinationDto>(reportsApi(spaceId, "/destinations"), { method: "POST", body: JSON.stringify(b) }).then(async (d) => { await refresh(); return d; }),
    updateDestination: (id: string, b: ReportDestinationBody) => api<ReportDestinationDto>(reportsApi(spaceId, `/destinations/${encodeURIComponent(id)}`), { method: "PATCH", body: JSON.stringify(b) }).then(async (d) => { await refresh(); return d; }),
    removeDestination: (id: string) => api<{ ok: true }>(reportsApi(spaceId, `/destinations/${encodeURIComponent(id)}`), { method: "DELETE" }).then(refresh),
    testDestination: (b: ReportDestinationTestBody) => api<ReportDestinationTestDto>(reportsApi(spaceId, "/destinations/test"), { method: "POST", body: JSON.stringify(b) }),
    setDelivery: (id: string, b: ReportDeliveryBody) => api<{ ok: true }>(reportsApi(spaceId, `/items/${encodeURIComponent(id)}/delivery`), { method: "PUT", body: JSON.stringify(b) }).then(refresh),
    sendAgain: (fileId: string, b: SendReportFileBody) => api<ReportSendDto>(reportsApi(spaceId, `/files/${encodeURIComponent(fileId)}/send`), { method: "POST", body: JSON.stringify(b) }).then(async (s) => { await refresh(); return s; }),
    make: (b: { reportId: string; from: string; to: string }) => api<ReportFileDto>(reportsApi(spaceId, "/files"), { method: "POST", body: JSON.stringify(b) }).then(async (f) => { await refresh(); return f; }),
    retry: (id: string) => api<ReportFileDto>(reportsApi(spaceId, `/files/${encodeURIComponent(id)}/retry`), { method: "POST" }).then(async (f) => { await refresh(); return f; }),
    refresh,
  };
}

/** One template and its versions (newest first); `enabled` false once the page deleted it (no refetch into a 404). */
export function useTemplate(spaceId: string, id: string, enabled = true) {
  const t = reportTemplate(spaceId, id), v = reportVersions(spaceId, id);
  return {
    template: useQuery({ queryKey: t.key, queryFn: () => api<ReportTemplateDto>(t.url), retry: retryUnlessNotFound, enabled }),
    versions: useQuery({ queryKey: v.key, queryFn: () => api<Page<ReportVersionDto>>(v.url), enabled }),
  };
}

/** The design on one date's first rows as the API renders them (preview = file): lines of cells, the sections, Text lines. */
export type Preview = {
  /** How the rows show customer data (Full only for a design set to Full and a viewer who may download full data). */ masking?: "masked" | "full";
  columns: { id: string; header: string }[]; lines: { kind: "row" | "group" | "subtotal" | "total"; cells: string[]; marks: ("red" | "bold" | null)[] }[];
  sheet: { title: string | null; header: { label: string; value: string }[] | null; footer: { text: string; stamp: string | null; pageNumbers: boolean } | null; columnHeaders: boolean };
  text: string[] | null; problems: { columnId: string; message: string }[]; /** What the lookups did on these rows: to know, never blocking. */ notes?: string[]; rows: number;
};

/** The template's actions (each refreshes the reports queries). */
export function useTemplateActions(spaceId: string, id: string) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: REPORTS_KEY });
  const v = (vid: string, rest = "") => reportsApi(spaceId, `/templates/${encodeURIComponent(id)}/versions/${encodeURIComponent(vid)}${rest}`);
  const post = <T,>(url: string, body?: object) => api<T>(url, { method: "POST", ...(body ? { body: JSON.stringify(body) } : {}) }).then(async (r) => { await refresh(); return r; });
  // one object per template (the draft's autosave effect depends on it); its helpers are rebuilt from the same two ids
  return useMemo(() => ({
    save: (vid: string, b: { name?: string; spec: ReportSpec }) => api<ReportVersionDto>(v(vid), { method: "PATCH", body: JSON.stringify(b) }),
    submit: (vid: string) => post<ReportVersionDto>(v(vid, "/submit")),
    newDraft: () => post<ReportVersionDto>(reportsApi(spaceId, `/templates/${encodeURIComponent(id)}/versions`)),
    retire: () => post<ReportTemplateDto>(reportsApi(spaceId, `/templates/${encodeURIComponent(id)}/retire`)),
    rename: (name: string) => api<ReportTemplateDto>(reportsApi(spaceId, `/templates/${encodeURIComponent(id)}`), { method: "PATCH", body: JSON.stringify({ name }) }).then(async (r) => { await refresh(); return r; }),
    /** DELETE …/templates/:id. The page leaves and stops its own queries before the lists refresh (`refreshOthers`). */
    remove: () => api<{ ok: true }>(reportsApi(spaceId, `/templates/${encodeURIComponent(id)}`), { method: "DELETE" }),
    refreshOthers: () => qc.invalidateQueries({ queryKey: REPORTS_KEY, predicate: (q) => !q.queryKey.includes(id) }),
    test: (vid: string, b: { from: string; to: string }) => api<{ sampleId: string }>(v(vid, "/test"), { method: "POST", body: JSON.stringify(b) }),
    refresh,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [spaceId, id]);
}

/** POST …/templates (New report design). */
export const createTemplate = (spaceId: string, b: { configId: string; name: string }) =>
  api<ReportTemplateDto>(reportsApi(spaceId, "/templates"), { method: "POST", body: JSON.stringify(b) });

/** A Test's sample file as the worker makes it: asked every 2 s until ready or failed. */
export function useSampleState(spaceId: string, sampleId: string | undefined) {
  return useQuery({
    queryKey: [...REPORTS_KEY, "sample", spaceId, sampleId ?? ""], enabled: !!sampleId,
    queryFn: () => api<{ status: string; error: string | null }>(reportsApi(spaceId, `/samples/${encodeURIComponent(sampleId!)}/state`)),
    refetchInterval: (q) => (q.state.data && ["ready", "failed", "removed"].includes(q.state.data.status) ? false : 2000),
  }).data;
}

/** The fields a design of the template can use, for one dataset (the Data pane). */
export function useFields(spaceId: string, templateId: string, dataset: ReportDataset) {
  const url = reportsApi(spaceId, `/templates/${encodeURIComponent(templateId)}/fields?dataset=${dataset}`);
  return useQuery({ queryKey: [...REPORTS_KEY, "fields", spaceId, templateId, dataset], queryFn: () => api<ReportFieldsDto>(url), staleTime: 60_000 });
}

/**
 * The live preview: the design (`draft`: unsaved, the maker's) on `date`, asked 400 ms after the last change; the last
 * answer stays on screen while the next one loads, and an older answer never replaces a newer one.
 */
export function usePreview(spaceId: string, templateId: string, versionId: string, spec: ReportSpec | null, date: string, draft: boolean) {
  const [state, setState] = useState<{ data: Preview | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: false });
  const body = spec && date ? JSON.stringify(draft ? { date, spec } : { date }) : null;
  useEffect(() => {
    if (!body || !versionId) return;
    let live = true;
    const t = setTimeout(() => {
      setState((s) => ({ ...s, loading: true }));
      const url = reportsApi(spaceId, `/templates/${encodeURIComponent(templateId)}/versions/${encodeURIComponent(versionId)}/${draft ? "preview-draft" : "preview"}`);
      api<Preview>(url, { method: "POST", body }).then((data) => { if (live) setState({ data, error: null, loading: false }); },
        (e: unknown) => { if (live) setState((s) => ({ ...s, error: e instanceof Error ? e.message : "The preview didn't load.", loading: false })); });
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [spaceId, templateId, versionId, body, draft]);
  return state;
}
