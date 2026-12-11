// Reports (DEC-072): a report is a report design put to use under a name. Add, rename and delete take report.generate;
// a report with files stays as their record; another space never reaches it; its dates say whether the recon ran and
// whether a date is signed off.
import { columnFor } from "@starterkit/shared/report-spec";
import { beforeEach, describe, expect, it } from "bun:test";
import type { Page } from "@starterkit/shared/contracts/common";
import type { ReportDatesDto, ReportDto, ReportTemplateDto, ReportVersionDto } from "@starterkit/shared/contracts/reports";
import type { SpaceRole } from "@starterkit/shared/spaces";
import { eq } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { db } from "../../../../kernel/db";
import { activity } from "../../../audit";
import { reconDays, reconRuns } from "../../../engine";
import { reconConfigs } from "../../../recon";
import { spaceMembers, spaces, withSpace } from "../../../spaces";
import { users } from "../../../users";
import { reportFiles } from "../../index";

let A: string, B: string, cfg: string, mk: string, op: string, vw: string, T: ReportTemplateDto, V: ReportVersionDto;
const base = (s = A) => `/v1/spaces/${s}/reports`;
const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
const status = async (r: Promise<Response>) => (await r).status;
const errorOf = async (r: Promise<Response>) => ((await (await r).json()) as { error: { message: string } }).error.message;
const add = (name = "For the regulator", token = mk) => call("POST", `${base()}/items`, { token, body: { templateId: T.id, name } });
const actions = async (action: string) => db.select({ before: activity.before, after: activity.after, label: activity.targetLabel }).from(activity).where(eq(activity.action, action));

beforeEach(async () => {
  await resetData();
  await db.delete(spaces);
  A = Bun.randomUUIDv7(); B = Bun.randomUUIDv7(); cfg = Bun.randomUUIDv7();
  await db.insert(spaces).values([{ id: A, code: `a${A.slice(-10)}`, name: "Treasury" }, { id: B, code: `b${B.slice(-10)}`, name: "Ops" }]);
  await db.insert(reconConfigs).values({ id: cfg, spaceId: A, code: "ksei", name: "KSEI vs Core" });
  const grant = async (u: string, role: SpaceRole, s = A) => { const [x] = await db.select({ id: users.id }).from(users).where(eq(users.username, u)); await db.insert(spaceMembers).values({ spaceId: s, userId: x!.id, role }); };
  await grant("admin", "config_maker"); await grant("google", "operator"); await grant("apple", "viewer");
  mk = await signIn("admin"); op = await signIn("google"); vw = await signIn("apple");
  T = await json<ReportTemplateDto>(call("POST", `${base()}/templates`, { token: mk, body: { configId: cfg, name: "KSEI daily recap" } }));
  const v0 = (await json<{ items: ReportVersionDto[] }>(call("GET", `${base()}/templates/${T.id}/versions`, { token: mk }))).items[0]!;
  V = await json<ReportVersionDto>(call("PATCH", `${base()}/templates/${T.id}/versions/${v0.id}`, { token: mk, body: { spec: { ...v0.spec, columns: [columnFor("c1", "recon:businessDate", "Business date")] } } }));
});

describe("reports", () => {
  it("an operator adds a report of a design; a viewer can't (403); a bad body is 400, an unknown design 404; logged", async () => {
    expect(await status(add("X", vw))).toBe(403);
    expect(await status(call("POST", `${base()}/items`, { token: op, body: { templateId: T.id, name: " " } }))).toBe(400);
    expect(await status(call("POST", `${base()}/items`, { token: op, body: { templateId: Bun.randomUUIDv7(), name: "X" } }))).toBe(404);
    const r = await json<ReportDto>(add("For the regulator", op));
    expect(r).toMatchObject({ name: "For the regulator", templateId: T.id, template: "KSEI daily recap", templateStatus: "draft", configId: cfg, recon: "KSEI vs Core", files: 0, last: null });
    expect(await actions("report.create")).toEqual([{ before: null, after: { name: "For the regulator", templateId: T.id, template: "KSEI daily recap" }, label: "For the regulator" }]);
    // one design, many reports
    expect(await status(add("For the bank"))).toBe(201);
  });

  it("the list pages by name, searches, and narrows by design and recon; a viewer reads it; a sort outside the whitelist is 400", async () => {
    await add("Zeta"); await add("Alpha");
    const names = async (q = "") => (await json<Page<ReportDto>>(call("GET", `${base()}/items${q}`, { token: vw }))).items.map((r) => r.name);
    expect(await names()).toEqual(["Alpha", "Zeta"]);
    expect(await names("?sort=-name")).toEqual(["Zeta", "Alpha"]);
    expect(await names("?q=zet")).toEqual(["Zeta"]);
    expect(await names(`?template=${T.id}&recon=${cfg}`)).toEqual(["Alpha", "Zeta"]);
    expect(await names(`?recon=${Bun.randomUUIDv7()}`)).toEqual([]);
    expect(await status(call("GET", `${base()}/items?sort=createdBy`, { token: vw }))).toBe(400);
    expect(await status(call("GET", `${base()}/items?pageSize=7`, { token: vw }))).toBe(400);
  });

  it("another space never reaches a report: read, rename, delete and dates are 403 there, an unknown or non-UUID id 404 here", async () => {
    const r = await json<ReportDto>(add());
    for (const [m, p] of [["GET", ""], ["PATCH", ""], ["DELETE", ""], ["GET", "/dates?from=2026-12-01&to=2026-12-01"]] as const)
      expect(await status(call(m, `${base(B)}/items/${r.id}${p}`, { token: mk, body: m === "PATCH" ? { name: "Y" } : undefined }))).toBe(403);
    expect(await status(call("GET", `${base()}/items/${Bun.randomUUIDv7()}`, { token: mk }))).toBe(404);
    expect(await status(call("GET", `${base()}/items/nope`, { token: mk }))).toBe(404);
    expect((await json<ReportDto>(call("GET", `${base()}/items/${r.id}`, { token: vw }))).name).toBe("For the regulator");
  });

  it("rename: logged with before and after; the same name writes nothing; a viewer can't; an empty name is 400", async () => {
    const r = await json<ReportDto>(add());
    expect(await status(call("PATCH", `${base()}/items/${r.id}`, { token: vw, body: { name: "Y" } }))).toBe(403);
    expect(await status(call("PATCH", `${base()}/items/${r.id}`, { token: mk, body: { name: "" } }))).toBe(400);
    expect((await json<ReportDto>(call("PATCH", `${base()}/items/${r.id}`, { token: mk, body: { name: "For the regulator" } }))).name).toBe("For the regulator");
    expect(await actions("report.rename")).toEqual([]);
    expect((await json<ReportDto>(call("PATCH", `${base()}/items/${r.id}`, { token: op, body: { name: "OJK monthly" } }))).name).toBe("OJK monthly");
    expect(await actions("report.rename")).toEqual([{ before: { name: "For the regulator" }, after: { name: "OJK monthly" }, label: "OJK monthly" }]);
  });

  it("delete: gone and logged while no file was made for it; with a file (also a removed one) it stays, 409 with why", async () => {
    const [a, b] = [await json<ReportDto>(add("A")), await json<ReportDto>(add("B"))];
    expect(await status(call("DELETE", `${base()}/items/${a.id}`, { token: vw }))).toBe(403);
    expect(await json<{ ok: true }>(call("DELETE", `${base()}/items/${a.id}`, { token: op }))).toEqual({ ok: true });
    expect(await status(call("GET", `${base()}/items/${a.id}`, { token: mk }))).toBe(404);
    expect(await status(call("DELETE", `${base()}/items/${a.id}`, { token: mk }))).toBe(404);
    expect(await actions("report.delete")).toEqual([{ before: { name: "A", templateId: T.id }, after: null, label: "A" }]);
    await withSpace({ spaceIds: [A], userId: null }, (tx) => tx.insert(reportFiles).values({ id: Bun.randomUUIDv7(), spaceId: A, reportId: b.id, templateId: T.id, versionId: V.id, configId: cfg, fromDate: "2026-12-01", toDate: "2026-12-01", format: "csv", masking: "masked", status: "removed", fileName: "x.csv" }));
    expect((await json<ReportDto>(call("GET", `${base()}/items/${b.id}`, { token: mk }))).files).toBe(1);
    const refused = call("DELETE", `${base()}/items/${b.id}`, { token: mk });
    expect(await status(refused)).toBe(409);
    expect(await errorOf(call("DELETE", `${base()}/items/${b.id}`, { token: mk }))).toBe("Files were made for this report, so it stays as their record.");
    expect((await actions("report.delete")).length).toBe(1);
  });

  it("a file can't be asked for a report whose design has no active version, nor without a report", async () => {
    const r = await json<ReportDto>(add());
    expect(await status(call("POST", `${base()}/files`, { token: mk, body: { reportId: r.id, from: "2026-12-01", to: "2026-12-01" } }))).toBe(409);
    expect(await status(call("POST", `${base()}/files`, { token: mk, body: { templateId: T.id, from: "2026-12-01", to: "2026-12-01" } }))).toBe(400);
    expect(await status(call("POST", `${base()}/files`, { token: mk, body: { reportId: Bun.randomUUIDv7(), from: "2026-12-01", to: "2026-12-01" } }))).toBe(404);
  });

  it("dates: ran only where a real run that succeeded covers the date, final only where it is signed off; a bad range is 400", async () => {
    const r = await json<ReportDto>(add());
    const run = (mode: string, statusOf: string, from: string, to: string) => db.insert(reconRuns).values({ id: Bun.randomUUIDv7(), spaceId: A, configId: cfg, configVersionId: Bun.randomUUIDv7(), mode, dateFrom: from, dateTo: to, status: statusOf });
    await run("manual", "succeeded", "2026-12-01", "2026-12-02");
    await run("simulation", "succeeded", "2026-12-03", "2026-12-03");
    await run("manual", "failed", "2026-12-04", "2026-12-04");
    await db.insert(reconDays).values({ spaceId: A, configId: cfg, businessDate: "2026-12-01", status: "signed", preparedAt: new Date(), signedAt: new Date(), signedBy: Bun.randomUUIDv7() });
    const d = await json<ReportDatesDto>(call("GET", `${base()}/items/${r.id}/dates?from=2026-12-01&to=2026-12-04`, { token: vw }));
    expect(d.dates).toEqual([
      { date: "2026-12-01", ran: true, final: true }, { date: "2026-12-02", ran: true, final: false },
      { date: "2026-12-03", ran: false, final: false }, { date: "2026-12-04", ran: false, final: false },
    ]);
    expect(await status(call("GET", `${base()}/items/${r.id}/dates?from=2026-12-04&to=2026-12-01`, { token: vw }))).toBe(400);
    expect(await status(call("GET", `${base()}/items/${r.id}/dates?from=2026-08-01&to=2026-12-01`, { token: vw }))).toBe(400);
    expect(await status(call("GET", `${base()}/items/${r.id}/dates?from=x&to=2026-12-01`, { token: vw }))).toBe(400);
  });
});
