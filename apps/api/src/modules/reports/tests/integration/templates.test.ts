// Report templates (on screen: report designs): created empty, a draft that saves itself, sent: active at once (no
// approval, owner 11 Dec 2026), renamed at any time, deleted while no file was made from them, else retired.
import { beforeEach, describe, expect, it } from "bun:test";
import type { ReportDto, ReportTemplateDto, ReportVersionDto } from "@starterkit/shared/contracts/reports";
import { columnFor, emptySpec } from "@starterkit/shared/report-spec";
import type { SpaceRole } from "@starterkit/shared/spaces";
import { eq } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { db } from "../../../../kernel/db";
import { reconConfigs } from "../../../recon";
import { activity } from "../../../audit";
import { spaceMembers, spaces, withSpace } from "../../../spaces";
import { users } from "../../../users";
import { reportFiles, reportVersions } from "../../index";

let A: string, B: string, cfg: string, mk: string, ck: string, op: string;
const base = (s = A) => `/v1/spaces/${s}/reports`;
const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
const status = async (r: Promise<Response>) => (await r).status;

beforeEach(async () => {
  await resetData();
  await db.delete(spaces);
  A = Bun.randomUUIDv7(); B = Bun.randomUUIDv7(); cfg = Bun.randomUUIDv7();
  await db.insert(spaces).values([{ id: A, code: `a${A.slice(-10)}`, name: "Treasury" }, { id: B, code: `b${B.slice(-10)}`, name: "Ops" }]);
  await db.insert(reconConfigs).values({ id: cfg, spaceId: A, code: "ksei", name: "KSEI vs Core" });
  const grant = async (u: string, role: SpaceRole, s = A) => { const [x] = await db.select({ id: users.id }).from(users).where(eq(users.username, u)); await db.insert(spaceMembers).values({ spaceId: s, userId: x!.id, role }); };
  await grant("admin", "config_maker"); await grant("viewer", "config_checker"); await grant("google", "operator");
  mk = await signIn("admin"); ck = await signIn("viewer"); op = await signIn("google");
});

const errorOf = async (r: Promise<Response>) => ((await (await r).json()) as { error: { message: string } }).error.message;
const create = (token = mk) => call("POST", `${base()}/templates`, { token, body: { configId: cfg, name: "KSEI daily recap" } });
/** A template whose draft has one column (an empty design can't be sent). */
async function made() {
  const t = await json<ReportTemplateDto>(create());
  const v0 = (await json<{ items: ReportVersionDto[] }>(call("GET", `${base()}/templates/${t.id}/versions`, { token: mk }))).items[0]!;
  const v = await json<ReportVersionDto>(call("PATCH", `${base()}/templates/${t.id}/versions/${v0.id}`, { token: mk, body: { spec: { ...v0.spec, columns: [columnFor("c1", "recon:businessDate", "Business date")] } } }));
  return { t, v };
}

describe("report templates", () => {
  it("a new template opens an empty design as draft v1; an operator can't create (403)", async () => {
    const t = await json<ReportTemplateDto>(create());
    const v = (await json<{ items: ReportVersionDto[] }>(call("GET", `${base()}/templates/${t.id}/versions`, { token: mk }))).items[0]!;
    expect([t.name, t.dataset, t.format, t.status, t.recon.name]).toEqual(["KSEI daily recap", "results", "csv", "draft", "KSEI vs Core"]);
    expect([v.version, v.status, v.spec]).toEqual([1, "draft", emptySpec()]);
    expect(await status(create(op))).toBe(403);
  });

  it("a design is sent only with a column, and only when its formulas work; a draft saves a broken formula", async () => {
    const t = await json<ReportTemplateDto>(create());
    const v = (await json<{ items: ReportVersionDto[] }>(call("GET", `${base()}/templates/${t.id}/versions`, { token: mk }))).items[0]!;
    const send = () => call("POST", `${base()}/templates/${t.id}/versions/${v.id}/submit`, { token: mk });
    expect(await errorOf(send())).toBe("Add at least one column.");
    const broken = { ...v.spec, columns: [{ ...columnFor("c1", "a:amount_minor", "Diff"), content: { kind: "formula", cel: "a.amount_minor -" } }] };
    expect(await status(call("PATCH", `${base()}/templates/${t.id}/versions/${v.id}`, { token: mk, body: { spec: broken } }))).toBe(200);
    expect(await errorOf(send())).toStartWith("Diff: Can't parse it");
  });

  it("the draft saves; an operator is refused before the body is read; a version not in draft is 409", async () => {
    const { t, v } = await made();
    const spec = { ...v.spec, output: { ...v.spec.output, format: "txt" } };
    const saved = await json<ReportVersionDto>(call("PATCH", `${base()}/templates/${t.id}/versions/${v.id}`, { token: mk, body: { spec } }));
    expect(saved.spec.output.format).toBe("txt");
    expect(await status(call("PATCH", `${base()}/templates/${t.id}/versions/${v.id}`, { token: op, body: { nope: 1 } }))).toBe(403);
    await call("POST", `${base()}/templates/${t.id}/versions/${v.id}/submit`, { token: mk });
    expect(await status(call("PATCH", `${base()}/templates/${t.id}/versions/${v.id}`, { token: mk, body: { spec } }))).toBe(409);
  });

  it("a sent draft is active at once, also with full customer data; nothing waits in the approvals inbox and the approve route is gone", async () => {
    const { t, v } = await made();
    await call("PATCH", `${base()}/templates/${t.id}/versions/${v.id}`, { token: mk, body: { spec: { ...v.spec, output: { ...v.spec.output, masking: "full" } } } });
    const sent = await json<ReportVersionDto>(call("POST", `${base()}/templates/${t.id}/versions/${v.id}/submit`, { token: mk }));
    expect([sent.status, sent.spec.output.masking]).toEqual(["active", "full"]);
    expect((await json<ReportTemplateDto>(call("GET", `${base()}/templates/${t.id}`, { token: op }))).status).toBe("active");
    const inbox = await json<{ items: { kind: string }[] }>(call("GET", `/v1/spaces/${A}/approvals`, { token: ck }));
    expect(inbox.items).toEqual([]);
    expect(await status(call("POST", `${base()}/templates/${t.id}/versions/${v.id}/approve`, { token: ck, body: {} }))).toBe(404);
    expect(await status(call("POST", `${base()}/templates/${t.id}/versions/${v.id}/submit`, { token: mk }))).toBe(409);
    const [entry] = await db.select({ after: activity.after }).from(activity).where(eq(activity.action, "report.version.submit"));
    expect(entry!.after).toEqual({ version: 1, status: "active" });
  });

  it("a design that still names the old official flag is 400 (the contract is strict)", async () => {
    const { t, v } = await made();
    expect(await status(call("PATCH", `${base()}/templates/${t.id}/versions/${v.id}`, { token: mk, body: { spec: { ...v.spec, official: true } } }))).toBe(400);
  });

  it("a new draft over an active version supersedes it once sent", async () => {
    const o = await made();
    await call("POST", `${base()}/templates/${o.t.id}/versions/${o.v.id}/submit`, { token: mk });
    const v2 = await json<ReportVersionDto>(call("POST", `${base()}/templates/${o.t.id}/versions`, { token: mk }));
    expect([v2.version, v2.status]).toEqual([2, "draft"]);
    await call("POST", `${base()}/templates/${o.t.id}/versions/${v2.id}/submit`, { token: mk });
    const all = await json<{ items: ReportVersionDto[] }>(call("GET", `${base()}/templates/${o.t.id}/versions`, { token: mk }));
    expect(all.items.map((x) => [x.version, x.status])).toEqual([[2, "active"], [1, "superseded"]]);
  });

  it("the name changes at any time, whatever the state: draft, active, retired; logged once, not at all when it is the same", async () => {
    const { t, v } = await made();
    const rename = (name: unknown, token = mk, id = t.id, s = A) => call("PATCH", `${base(s)}/templates/${id}`, { token, body: { name } });
    expect((await json<ReportTemplateDto>(rename("  KSEI recap v2  "))).name).toBe("KSEI recap v2");
    await call("POST", `${base()}/templates/${t.id}/versions/${v.id}/submit`, { token: mk });
    expect((await json<ReportTemplateDto>(rename("KSEI active"))).status).toBe("active");
    await call("POST", `${base()}/templates/${t.id}/retire`, { token: mk });
    const last = await json<ReportTemplateDto>(rename("KSEI old"));
    expect([last.name, last.status]).toEqual(["KSEI old", "retired"]);
    expect((await rename("KSEI old")).status).toBe(200);
    const log = await db.select({ before: activity.before, after: activity.after }).from(activity).where(eq(activity.action, "report.template.rename")).orderBy(activity.at);
    expect(log.map((l) => [l.before, l.after])).toEqual([
      [{ name: "KSEI daily recap" }, { name: "KSEI recap v2" }], [{ name: "KSEI recap v2" }, { name: "KSEI active" }], [{ name: "KSEI active" }, { name: "KSEI old" }],
    ]);
  });

  it("rename: an operator is 403 before the body is read; an empty or too long name 400; another space's or an unknown design never the record", async () => {
    const { t } = await made();
    const rename = (name: unknown, token = mk, id = t.id, s = A) => call("PATCH", `${base(s)}/templates/${id}`, { token, body: { name } });
    expect(await status(call("PATCH", `${base()}/templates/${t.id}`, { token: op, body: { nope: 1 } }))).toBe(403);
    expect(await status(rename("   "))).toBe(400);
    expect(await status(rename("x".repeat(121)))).toBe(400);
    expect(await status(rename("Mine", mk, t.id, B))).toBe(403);
    expect(await status(rename("Mine", mk, Bun.randomUUIDv7()))).toBe(404);
    expect(await status(rename("Mine", mk, "not-a-uuid"))).toBe(404);
    expect((await json<ReportTemplateDto>(call("GET", `${base()}/templates/${t.id}`, { token: mk }))).name).toBe("KSEI daily recap");
    expect(await db.select().from(activity).where(eq(activity.action, "report.template.rename"))).toEqual([]);
  });

  it("a design no report uses is deleted with its versions, logged; an operator can't (403), nor through another space", async () => {
    const { t, v } = await made();
    await call("POST", `${base()}/templates/${t.id}/versions/${v.id}/submit`, { token: mk });
    expect((await json<ReportTemplateDto>(call("GET", `${base()}/templates/${t.id}`, { token: mk }))).inUse).toBe(false);
    expect(await status(call("DELETE", `${base()}/templates/${t.id}`, { token: op }))).toBe(403);
    expect(await status(call("DELETE", `${base(B)}/templates/${t.id}`, { token: mk }))).toBe(403);
    expect(await status(call("DELETE", `${base()}/templates/${Bun.randomUUIDv7()}`, { token: mk }))).toBe(404);
    expect(await json<{ ok: true }>(call("DELETE", `${base()}/templates/${t.id}`, { token: mk }))).toEqual({ ok: true });
    expect(await status(call("GET", `${base()}/templates/${t.id}`, { token: mk }))).toBe(404);
    expect(await db.select().from(reportVersions).where(eq(reportVersions.templateId, t.id))).toEqual([]);
    const [entry] = await db.select({ before: activity.before, label: activity.targetLabel }).from(activity).where(eq(activity.action, "report.template.delete"));
    expect([entry!.label, entry!.before]).toEqual(["KSEI daily recap", { name: "KSEI daily recap", configId: cfg }]);
    expect(await status(call("DELETE", `${base()}/templates/${t.id}`, { token: mk }))).toBe(404);
  });

  it("a design a report uses stays (409) until the report is deleted; a Test's sample doesn't hold it", async () => {
    const { t, v } = await made();
    await call("POST", `${base()}/templates/${t.id}/versions/${v.id}/submit`, { token: mk });
    const sample = { id: Bun.randomUUIDv7(), spaceId: A, templateId: t.id, versionId: v.id, configId: cfg, fromDate: "2026-12-01", toDate: "2026-12-01", format: "csv", masking: "masked", status: "ready", fileName: "x.csv", sample: true };
    await withSpace({ spaceIds: [A], userId: null }, (tx) => tx.insert(reportFiles).values(sample));
    expect((await json<ReportTemplateDto>(call("GET", `${base()}/templates/${t.id}`, { token: mk }))).inUse).toBe(false);
    const r = await json<ReportDto>(call("POST", `${base()}/items`, { token: mk, body: { templateId: t.id, name: "For the regulator" } }));
    expect((await json<ReportTemplateDto>(call("GET", `${base()}/templates/${t.id}`, { token: mk }))).inUse).toBe(true);
    expect(await status(call("DELETE", `${base()}/templates/${t.id}`, { token: mk }))).toBe(409);
    expect(await errorOf(call("DELETE", `${base()}/templates/${t.id}`, { token: mk }))).toBe("A report uses this report design. Retire it instead, or delete the report first.");
    expect(await db.select().from(activity).where(eq(activity.action, "report.template.delete"))).toEqual([]);
    expect(await status(call("DELETE", `${base()}/items/${r.id}`, { token: mk }))).toBe(200);
    expect((await call("DELETE", `${base()}/templates/${t.id}`, { token: mk })).status).toBe(200);
    expect(await withSpace({ spaceIds: [A], userId: null }, (tx) => tx.select().from(reportFiles).where(eq(reportFiles.id, sample.id)))).toEqual([]);
  });

  it("retired, a design takes no new report; another space never sees it", async () => {
    const { t, v } = await made();
    await call("POST", `${base()}/templates/${t.id}/versions/${v.id}/submit`, { token: mk });
    expect((await json<ReportTemplateDto>(call("POST", `${base()}/templates/${t.id}/retire`, { token: mk }))).status).toBe("retired");
    expect(await errorOf(call("POST", `${base()}/items`, { token: mk, body: { templateId: t.id, name: "Late" } }))).toBe("This report design is retired. Pick another one.");
    expect(await status(call("GET", `${base(B)}/templates/${t.id}`, { token: mk }))).toBe(403);
  });


});
