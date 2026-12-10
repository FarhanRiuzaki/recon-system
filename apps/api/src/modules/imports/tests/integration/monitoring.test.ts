// Import Monitoring by exception (DEC-067, spec 2026-11-30 §6): D-1 at a glance, Needs attention worst first and the
// badge, the recons table grouped by Recon category (derived: feed table → published source → recon, only in the
// caller's spaces), its two sections, a feed's page and the Connections panel.
import { beforeEach, describe, expect, it } from "bun:test";
import type { Page } from "@starterkit/shared/contracts/common";
import {
  ImportFeedMonitorQuery, type ImportIssuesDto, ImportMonitorFeedQuery, ImportMonitorReconQuery, ImportMonitorSectionQuery, type ImportMonitorSectionsDto, type ImportMonitoringDto,
} from "@starterkit/shared/contracts/imports";
import type { ReconCategoryDto } from "@starterkit/shared/contracts/recon-categories";
import { CONNECTION_FAILED } from "@starterkit/shared/imports";
import { and, eq } from "drizzle-orm";
import { call, platformAdmin, resetData, signIn } from "../../../../../test/helpers/app";
import { historyRow, resetStaging } from "../../../../../test/helpers/staging";
import { encryptSecret } from "../../../../kernel/crypto";
import { db } from "../../../../kernel/db";
import { sourcePulls } from "../../../ingest";
import { rolePermissions, roles } from "../../../rbac";
import { reconConfigs, reconSourceUses } from "../../../recon";
import { sources, sourceVersions } from "../../../sources";
import { spaceMembers, spaces } from "../../../spaces";
import { users } from "../../../users";
import type { Ctx } from "../../../auth";
import { connectionHealth, feedListFacets, feedListPage, feedMonitor, issues, monitoring, reconFacets, reconPage, sections as sectionsOf } from "../../monitoring";
import { jakartaAt } from "../../rules";
import { importChecks, importConnections, importFeeds, importHeartbeat, importRuns } from "../../schema";

// 2026-11-05 10:00 WIB: D-1 = 2026-11-04, due 2026-11-05 07:00 WIB (06:30 + 30 min) = 00:00Z
const NOW = new Date("2026-11-05T03:00:00Z");
const SLOT = jakartaAt("2026-11-05", "06:30");
const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
const table = (name: string) => ({ name, columns: [{ name: "x", type: "varchar", required: false }], dedupe: [{ column: "x", normalize: false }] });
const spec = (historySource: string, more: object = {}) => ({
  kind: "db_host", historySource, batchPrefix: "HISTORY_TLHIST", startDate: "2026-11-04", due: { time: "06:30", graceMinutes: 30 },
  schedule: { crons: ["30 6 * * *"], maxMinutes: 30 }, ...more,
});

let A: string, B: string;
/** Session tokens (the routes: guard, 400, 404, what a response never names) and the same users as a ctx at NOW. */
let sa: string, inA: string, none: string;
let as: Record<"sa" | "inA" | "none" | "member", Ctx>;
/** `username` as a ctx; `perms` default to import.view (every feed), as the three import.view holders of these tests have. */
const ctxOf = async (username: string, roles: string[] = [], perms: string[] = ["import.view", "monitoring.view"]) =>
  ({ user: { id: (await db.select({ id: users.id }).from(users).where(eq(users.username, username)))[0]!.id, roles }, perms: new Set(perms) }) as unknown as Ctx;
/** A member of A (Operator there) without import.view: Monitoring through monitoring.view, their spaces' feeds only. */
let member: string;
const feed: Record<"kai" | "garuda" | "indo" | "orphan" | "notable", string> = { kai: "", garuda: "", indo: "", orphan: "", notable: "" };
let biller: string;
const recon: Record<"kai" | "misc" | "indo", string> = { kai: "", misc: "", indo: "" };

beforeEach(async () => {
  await resetData();
  await resetStaging();
  await db.delete(importFeeds);
  await db.delete(importConnections);
  await db.delete(spaces); // the demo seed's spaces, sources and recons go with them
  A = Bun.randomUUIDv7();
  B = Bun.randomUUIDv7();
  await db.insert(spaces).values([{ id: A, code: "treasury", name: "Treasury" }, { id: B, code: "ctop", name: "CTOP" }]);
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.username, "admin"));
  await db.insert(spaceMembers).values({ spaceId: A, userId: admin!.id, role: "operator" });
  sa = await signIn("superadmin");
  inA = await signIn("admin"); // import.view, a member of A only
  none = await platformAdmin(); // Admin's permissions (import.view), no space
  const [viewer] = await db.select({ id: users.id }).from(users).where(eq(users.username, "viewer"));
  await db.insert(spaceMembers).values({ spaceId: A, userId: viewer!.id, role: "operator" });
  member = await signIn("viewer");
  as = { sa: await ctxOf("superadmin", ["Superadmin"]), inA: await ctxOf("admin"), none: await ctxOf("platform"), member: await ctxOf("viewer", [], ["monitoring.view"]) };

  for (const k of Object.keys(feed) as (keyof typeof feed)[]) feed[k] = Bun.randomUUIDv7();
  const on = { schedulerOn: true, schedulerChangedAt: new Date("2026-11-01T00:00:00Z") };
  await db.insert(importFeeds).values([
    { id: feed.kai, name: "KAI host", spec: spec("KAI_TLHIST", { startDate: "2026-11-03", table: table("stg_kai_host") }), ...on },
    { id: feed.garuda, name: "Garuda host", spec: spec("GARUDA_TLHIST", { table: table("stg_garuda_host") }), ...on },
    { id: feed.indo, name: "Indovision host", spec: spec("INDOVISION_TLHIST", { table: table("stg_indovision_host") }), ...on },
    { id: feed.orphan, name: "Orphan host", spec: spec("ORPHAN_TLHIST", { table: table("stg_orphan_host") }) },
    { id: feed.notable, name: "Notable host", spec: spec("NOTABLE_TLHIST") },
  ]);
  // KAI on time both days (06:10 and 06:00 WIB); Garuda late (08:30 WIB); Indovision failed; Orphan, Notable missing
  await historyRow({ source: "KAI_TLHIST", date: "2026-11-03", status: "IMPORTED", rows: 2, createdAt: "2026-11-03T23:10:00Z" });
  await historyRow({ source: "KAI_TLHIST", date: "2026-11-04", status: "IMPORTED", rows: 3, createdAt: "2026-11-04T23:00:00Z" });
  await historyRow({ source: "GARUDA_TLHIST", date: "2026-11-04", status: "IMPORTED", rows: 1, createdAt: "2026-11-05T01:30:00Z" });
  await historyRow({ source: "INDOVISION_TLHIST", date: "2026-11-04", status: "FAILED", error: "Validation failed: 1 of 3 rows invalid.", createdAt: "2026-11-04T23:30:00Z" });
  // the 06:30 runs: KAI done, Garuda couldn't reach staging, Indovision failed otherwise
  const run = (feedId: string, status: string, message: string | null) => ({
    id: Bun.randomUUIDv7(), feedId, trigger: "schedule", status, scheduledFor: SLOT, startedAt: SLOT, heartbeatAt: SLOT, finishedAt: SLOT, message,
  });
  await db.insert(importRuns).values([
    run(feed.kai, "done", "No date to do."),
    run(feed.garuda, "failed", `${CONNECTION_FAILED} The staging database's access rules (pg_hba.conf) refused this host, so it couldn't connect (28000).`),
    run(feed.indo, "failed", "The target table stg_indovision_host doesn't exist in the staging database: create or adopt it."),
  ]);
  await db.delete(importHeartbeat);
  await db.insert(importHeartbeat).values({ key: "worker", at: new Date(NOW.getTime() - 60_000) });

  // sources: A reads KAI (a table, schema-qualified) and Garuda (a snapshot query); B reads Indovision
  const source = async (spaceId: string, code: string, kind: string, input: object) => {
    const id = Bun.randomUUIDv7();
    await db.insert(sources).values({ id, spaceId, code, name: code.toUpperCase(), kind });
    await db.insert(sourceVersions).values({ id: Bun.randomUUIDv7(), spaceId, sourceId: id, version: 1, status: "published", spec: { input: { kind, ...input } } });
    return id;
  };
  const sKai = await source(A, "kai", "db_watermark", { table: "public.stg_kai_host" });
  const sGaruda = await source(A, "garuda", "db_snapshot", { query: "SELECT * FROM stg_garuda_host WHERE business_date = :business_date" });
  const sIndo = await source(B, "indo", "db_watermark", { table: '"STG_INDOVISION_HOST"' });
  await source(A, "draft_only", "db_watermark", { table: "stg_orphan_host" }).then((id) => db.update(sourceVersions).set({ status: "draft" }).where(eq(sourceVersions.sourceId, id)));

  biller = (await json<ReconCategoryDto>(call("POST", "/v1/recon-categories", { token: sa, body: { name: "Biller" } }))).id;
  const mk = async (spaceId: string, code: string, categoryId: string | null, reads: [string, string][]) => {
    const id = Bun.randomUUIDv7();
    await db.insert(reconConfigs).values({ id, spaceId, code, name: code.toUpperCase(), categoryId });
    for (const [sourceSpaceId, sourceId] of reads) await db.insert(reconSourceUses).values({ spaceId, configId: id, sourceSpaceId, sourceId, field: "amount_minor", configName: code });
    return id;
  };
  recon.kai = await mk(A, "kai", biller, [[A, sKai], [A, sGaruda]]);
  recon.misc = await mk(A, "misc", null, [[A, sGaruda]]);
  recon.indo = await mk(B, "paytv", biller, [[B, sIndo]]);
});

describe("GET /v1/imports/monitoring", () => {
  it("D-1 at a glance over every feed, and Needs attention worst first with each item's path as the caller may see it", async () => {
    const m = await monitoring(as.sa, NOW);
    expect([m.date, m.feeds, m.workerAlive]).toEqual(["2026-11-04", 5, true]);
    expect(m.summary).toEqual({ waiting: 0, not_ready: 0, imported: 1, late: 1, missing: 2, failed: 1, rerun: 0 });
    expect(m.attention.map((i) => [i.kind, i.feed?.name ?? null, i.action])).toEqual([
      ["missing", "Notable host", "run"], ["missing", "Orphan host", "run"], ["failed", "Indovision host", "retry"],
      ["connection_failing", "Garuda host", "open"], ["last_run_failed", "Indovision host", "open"], ["late", "Garuda host", "open"],
    ]);
    const item = (kind: string, name: string) => m.attention.find((i) => i.kind === kind && i.feed?.name === name)!;
    expect(item("missing", "Orphan host")).toMatchObject({ dates: ["2026-11-04"], since: "2026-11-05T00:00:00.000Z", path: { category: null, recon: null, moreRecons: 0, feed: "Orphan host" } });
    expect(item("failed", "Indovision host")).toMatchObject({ dates: ["2026-11-04"], message: "1 date failed. Validation failed: 1 of 3 rows invalid.", path: { category: "Biller", recon: "PAYTV" } });
    expect(item("connection_failing", "Garuda host")).toMatchObject({ since: SLOT.toISOString(), path: { category: "Biller", recon: "KAI", moreRecons: 1 } });
    expect(item("connection_failing", "Garuda host").message).toContain("staging database");
    expect(item("last_run_failed", "Indovision host").message).toBe("The last run failed: The target table stg_indovision_host doesn't exist in the staging database: create or adopt it.");
    expect(item("late", "Garuda host")).toMatchObject({ dates: ["2026-11-04"], message: "2026-11-04 arrived at 08:30, after its due time 07:00." });
    expect(m.connections.map((c) => c.target)).toEqual(["staging", "dwh"]);
  });

  it("the route: import.view; a viewer of space A only never sees B's recon or its name; the badge is the list's length for anyone", async () => {
    expect((await call("GET", "/v1/imports/monitoring")).status).toBe(401);
    expect((await call("GET", "/v1/imports/monitoring", { token: await signIn("google") })).status).toBe(403);
    const r = await call("GET", "/v1/imports/monitoring", { token: inA });
    expect(r.status).toBe(200);
    expect(await r.text()).not.toContain("PAYTV");
    const m: ImportMonitoringDto = await monitoring(as.inA, NOW);
    expect(JSON.stringify(m)).not.toContain("PAYTV");
    expect(m.attention.find((i) => i.kind === "failed")!.path).toEqual({ category: null, recon: null, moreRecons: 0, feed: "Indovision host" });
    expect(m.attention.find((i) => i.kind === "late")!.path).toEqual({ category: "Biller", recon: "KAI", moreRecons: 1, feed: "Garuda host" });
    for (const token of [sa, inA, none]) expect((await json<ImportIssuesDto>(call("GET", "/v1/imports/issues", { token }))).count).toBeGreaterThan(0);
    expect(await issues(as.sa, NOW)).toEqual({ count: 6 });
    // the next successful run clears connection failing and last run failed
    const later = new Date(SLOT.getTime() + 60_000);
    await db.insert(importRuns).values([feed.garuda, feed.indo].map((feedId) => ({ id: Bun.randomUUIDv7(), feedId, trigger: "manual", status: "done", startedAt: later, heartbeatAt: later, finishedAt: later })));
    expect(await issues(as.sa, NOW)).toEqual({ count: 4 });
  });
});

describe("GET /v1/imports/monitoring/recons", () => {
  const page = (who: keyof typeof as, q: object = {}) => reconPage(as[who], ImportMonitorReconQuery.parse(q), NOW);
  const names = async (who: keyof typeof as, q: object = {}) => (await page(who, q)).items.map((r) => r.name);

  it("one row per recon the caller may see, grouped by category, the group and recon with the worst D-1 first; each with all its feeds", async () => {
    const p = await page("sa");
    expect([p.total, p.page, p.pageSize]).toEqual([3, 1, 15]);
    expect(p.items.map((r) => [r.name, r.category?.name ?? null, r.state, r.ready, r.feeds.map((f) => f.name)])).toEqual([
      ["PAYTV", "Biller", "failed", false, ["Indovision host"]],
      ["KAI", "Biller", "late", true, ["Garuda host", "KAI host"]],
      ["MISC", null, "late", true, ["Garuda host"]],
    ]);
    expect(p.items[1]!.space).toEqual({ id: A, name: "Treasury" });
    const kai = p.items[1]!.feeds.find((f) => f.name === "KAI host")!;
    expect(kai).toMatchObject({ table: "stg_kai_host", current: { date: "2026-11-04", state: "imported", at: "2026-11-04T23:00:00.000Z", due: "2026-11-05T00:00:00.000Z" } });
    expect(kai.strip).toHaveLength(14);
    expect(kai.strip.slice(-3)).toEqual([{ date: "2026-11-02", state: null }, { date: "2026-11-03", state: "imported" }, { date: "2026-11-04", state: "imported" }]);
    // punctuality: two dates on time, at 06:10 and 06:00 WIB on D + 1
    expect([kai.lastArrivalAt, kai.punctuality]).toEqual(["2026-11-04T23:00:00.000Z", { counted: 2, onTime: 2, share: 1, medianMinutes: 365 }]);
    expect(kai.scheduler).toMatchObject({ state: "ok", lastRun: { status: "done", message: "No date to do.", refused: { staging: 0, dwh: 0 } } });
    expect(await names("sa", { sort: "-name" })).toEqual(["MISC", "PAYTV", "KAI"]);
    expect(await names("sa", { sort: "name" })).toEqual(["KAI", "PAYTV", "MISC"]);
    expect((await page("sa", { page: 2 })).items).toEqual([]);
  });

  it("only the caller's spaces: A's member sees A's recons; a session without a space sees none; the route never names B's recon to A", async () => {
    expect(await names("inA")).toEqual(["KAI", "MISC"]);
    expect(await names("none")).toEqual([]);
    expect((await call("GET", "/v1/imports/monitoring/recons")).status).toBe(401);
    expect((await call("GET", "/v1/imports/monitoring/recons", { token: await signIn("google") })).status).toBe(403);
    const r = await call("GET", "/v1/imports/monitoring/recons", { token: inA });
    expect(r.status).toBe(200);
    expect(await r.text()).not.toContain("PAYTV");
    expect(await (await call("GET", "/v1/imports/monitoring/recons/facets", { token: inA })).text()).not.toContain(recon.indo);
  });

  it("filters: category (none = Uncategorized), state and scheduler on any of the recon's feeds, q on recon, category or feed name; facets", async () => {
    expect(await names("sa", { category: "none" })).toEqual(["MISC"]);
    expect(await names("sa", { category: [biller, "none"] })).toEqual(["PAYTV", "KAI", "MISC"]);
    expect(await names("sa", { state: "failed" })).toEqual(["PAYTV"]);
    expect(await names("sa", { state: "imported" })).toEqual(["KAI"]);
    expect(await names("sa", { scheduler: "connection_failing" })).toEqual(["KAI", "MISC"]);
    expect(await names("sa", { q: "garuda" })).toEqual(["KAI", "MISC"]);
    expect(await names("sa", { q: "bill" })).toEqual(["PAYTV", "KAI"]);
    expect(await reconFacets(as.sa, ImportMonitorReconQuery.parse({}), NOW)).toEqual({
      category: { [biller]: 2, none: 1 },
      state: { failed: 1, imported: 1, late: 2 },
      scheduler: { last_run_failed: 1, ok: 1, connection_failing: 2 },
    });
    expect((await reconFacets(as.sa, ImportMonitorReconQuery.parse({ state: "failed" }), NOW)).category).toEqual({ [biller]: 1 });
    for (const qs of ["state=x", "scheduler=x", "category=x", "sort=code", "pageSize=7"]) expect([qs, (await call("GET", `/v1/imports/monitoring/recons?${qs}`)).status]).toEqual([qs, 400]);
    expect((await call("GET", "/v1/imports/monitoring/recons?state=failed&state=late&scheduler=ok&scheduler=stuck", { token: sa })).status).toBe(200);
  });
});

describe("GET /v1/imports/monitoring/by-feed (Monitoring by feed)", () => {
  const page = (who: keyof typeof as, q: object = {}) => feedListPage(as[who], ImportMonitorFeedQuery.parse(q), NOW);
  const names = async (who: keyof typeof as, q: object = {}) => (await page(who, q)).items.map((f) => f.name);

  it("every feed, the worst D-1 first; each with the recons the caller may see that read it, or why none", async () => {
    const p = await page("sa");
    expect([p.total, p.page, p.pageSize]).toEqual([5, 1, 15]);
    expect(p.items.map((f) => [f.name, f.current.state, f.reach, f.recons.map((r) => r.name)])).toEqual([
      ["Notable host", "missing", "unread", []],
      ["Orphan host", "missing", "unread", []],
      ["Indovision host", "failed", "recons", ["PAYTV"]],
      ["Garuda host", "late", "recons", ["KAI", "MISC"]],
      ["KAI host", "imported", "recons", ["KAI"]],
    ]);
    expect(p.items[3]!.recons[0]).toEqual({ id: recon.kai, name: "KAI", space: { id: A, name: "Treasury" }, category: { id: biller, name: "Biller" } });
    expect(p.items[4]).toMatchObject({ table: "stg_kai_host", punctuality: { counted: 2, onTime: 2 } });
    expect(await names("sa", { sort: "name" })).toEqual(["Garuda host", "Indovision host", "KAI host", "Notable host", "Orphan host"]);
    // -worst: the best first, ties still A–Z
    expect(await names("sa", { sort: "-worst" })).toEqual(["KAI host", "Garuda host", "Indovision host", "Notable host", "Orphan host"]);
    expect(await names("sa", { sort: "-name" })).toEqual(["Orphan host", "Notable host", "KAI host", "Indovision host", "Garuda host"]);
    expect((await page("sa", { pageSize: 15, page: 2 })).items).toEqual([]);
  });

  it("only the caller's spaces name a recon: to A's member Indovision is in no recon they can see; the route never names B's recon", async () => {
    const p = await page("inA");
    expect(p.items.find((f) => f.name === "Indovision host")).toMatchObject({ reach: "hidden", recons: [] });
    expect((await page("none")).items.map((f) => f.reach)).toEqual(["unread", "unread", "hidden", "hidden", "hidden"]);
    expect((await call("GET", "/v1/imports/monitoring/by-feed")).status).toBe(401);
    expect((await call("GET", "/v1/imports/monitoring/by-feed", { token: await signIn("google") })).status).toBe(403);
    const r = await call("GET", "/v1/imports/monitoring/by-feed", { token: inA });
    expect(r.status).toBe(200);
    expect(await r.text()).not.toContain("PAYTV");
    expect(await (await call("GET", "/v1/imports/monitoring/by-feed/facets", { token: inA })).text()).not.toContain(recon.indo);
  });

  it("filters: category (one of its recons; none = an Uncategorized one), the feed's own D-1 and scheduler state, q on feed, recon or category; facets", async () => {
    expect(await names("sa", { category: biller })).toEqual(["Indovision host", "Garuda host", "KAI host"]);
    expect(await names("sa", { category: "none" })).toEqual(["Garuda host"]);
    expect(await names("sa", { state: "missing" })).toEqual(["Notable host", "Orphan host"]);
    expect(await names("sa", { scheduler: "connection_failing" })).toEqual(["Garuda host"]);
    expect(await names("sa", { q: "paytv" })).toEqual(["Indovision host"]);
    expect(await names("sa", { q: "bill" })).toEqual(["Indovision host", "Garuda host", "KAI host"]);
    const f = await feedListFacets(as.sa, ImportMonitorFeedQuery.parse({}), NOW);
    expect([f.category, f.state]).toEqual([{ [biller]: 3, none: 1 }, { missing: 2, failed: 1, late: 1, imported: 1 }]);
    expect((await feedListFacets(as.sa, ImportMonitorFeedQuery.parse({ state: "late" }), NOW)).category).toEqual({ [biller]: 1, none: 1 });
    for (const qs of ["state=x", "scheduler=x", "category=x", "sort=code", "pageSize=7"]) expect([qs, (await call("GET", `/v1/imports/monitoring/by-feed?${qs}`)).status]).toEqual([qs, 400]);
  });
});

describe("GET /v1/imports/monitoring/feeds (the sections)", () => {
  const sections = (who: keyof typeof as, q: object = {}) => sectionsOf(as[who], ImportMonitorSectionQuery.parse(q), NOW);
  const named = (s: ImportMonitorSectionsDto) => ({ hidden: s.hidden.map((f) => f.name), unread: s.unread.map((f) => f.name) });

  it("a feed no recon of the caller reads is Not in a recon you can see when some source reads it, else No source reads it yet", async () => {
    expect(named(await sections("sa"))).toEqual({ hidden: [], unread: ["Notable host", "Orphan host"] }); // a draft source reads nothing
    expect(named(await sections("inA"))).toEqual({ hidden: ["Indovision host"], unread: ["Notable host", "Orphan host"] });
    expect(named(await sections("none"))).toEqual({ hidden: ["Garuda host", "Indovision host", "KAI host"], unread: ["Notable host", "Orphan host"] });
    expect(named(await sections("none", { state: "late" }))).toEqual({ hidden: ["Garuda host"], unread: [] });
    expect(named(await sections("none", { q: "orph" }))).toEqual({ hidden: [], unread: ["Orphan host"] });
    const r = await call("GET", "/v1/imports/monitoring/feeds?state=missing", { token: inA });
    expect(r.status).toBe(200);
    expect(await r.text()).not.toContain("PAYTV");
    expect((await call("GET", "/v1/imports/monitoring/feeds?scheduler=nope", { token: sa })).status).toBe(400);
  });
});

describe("GET /v1/imports/monitoring/feeds/{id}", () => {
  const feedPage = (token: string, id: string, qs = "") => call("GET", `/v1/imports/monitoring/feeds/${id}?${qs}`, { token });
  const feedAt = (who: keyof typeof as, id: string, q: object = {}) => feedMonitor(as[who], id, ImportFeedMonitorQuery.parse(q), NOW);

  it("a feed's month calendar (null before its start and after D-1), its recons the caller may see, or that it is hidden", async () => {
    const r = await feedAt("sa", feed.garuda, { month: "2026-11" });
    expect(r.recons.map((x) => [x.name, x.category?.name ?? null, x.space.name])).toEqual([["KAI", "Biller", "Treasury"], ["MISC", null, "Treasury"]]);
    expect(r.days).toHaveLength(30);
    expect(r.days.filter((d) => d.state !== null).map((d) => [d.date, d.state, d.rows])).toEqual([["2026-11-04", "late", 1]]);
    const kai = await feedAt("sa", feed.kai);
    expect([kai.month, kai.days.slice(1, 5).map((d) => d.state)]).toEqual(["2026-11", [null, "imported", "imported", null]]);
    expect((await feedAt("sa", feed.kai, { month: "2026-10" })).days.every((d) => d.state === null)).toBe(true);
    expect((await feedAt("sa", feed.kai, { month: "2026-12" })).days).toHaveLength(31);
    // these feeds have no query yet: the calendar's Run says why up front
    expect(kai.runBlocked).toMatch(/^The feed can't load yet: /);
    expect(await feedAt("inA", feed.indo)).toMatchObject({ recons: [], hidden: true });
    const hidden = await feedPage(inA, feed.indo);
    expect(hidden.status).toBe(200);
    expect(await hidden.text()).not.toContain("PAYTV");
    expect((await feedAt("sa", feed.orphan)).hidden).toBe(false);
    expect((await feedPage(sa, feed.kai, "month=2026-13")).status).toBe(400);
    expect((await feedPage(sa, "x")).status).toBe(404);
    expect((await feedPage(sa, Bun.randomUUIDv7())).status).toBe(404);
    expect((await feedPage(await signIn("google"), feed.kai)).status).toBe(403);
  });
});

describe("a file feed due on its own File date (due.days 0, owner 2 Dec): watched up to today", () => {
  // today = 2026-11-05: its File date is due at 09:00 + 30 min WIB = 02:30Z; NOW is 10:00 WIB, BEFORE 08:00 WIB
  const BEFORE = new Date("2026-11-05T01:00:00Z");
  const TODAY = "2026-11-05";
  let merch: string;
  beforeEach(async () => {
    merch = Bun.randomUUIDv7();
    await db.insert(importFeeds).values({
      id: merch, name: "MERCHTXNR", kind: "file",
      spec: { kind: "file", historySource: "MERCHTXNR", startDate: "2026-11-03", due: { time: "09:00", graceMinutes: 30, days: 0 } },
    });
    // 3 and 4 Nov arrived on their own day, on time
    await historyRow({ source: "MERCHTXNR", date: "2026-11-03", status: "IMPORTED", rows: 4, createdAt: "2026-11-03T01:40:00Z" });
    await historyRow({ source: "MERCHTXNR", date: "2026-11-04", status: "IMPORTED", rows: 5, createdAt: "2026-11-04T01:40:00Z" });
  });
  const feedIn = async (now: Date) => (await feedListPage(as.sa, ImportMonitorFeedQuery.parse({ pageSize: 100 }), now)).items.find((f) => f.id === merch)!;

  it("before its due time today's File date is Waiting (Not ready after a look without the file), never Missing; after it, Missing and in Needs attention", async () => {
    const early = await feedIn(BEFORE);
    expect(early.current).toMatchObject({ date: TODAY, state: "waiting", due: "2026-11-05T02:30:00.000Z" });
    expect(early.strip.at(-1)).toEqual({ date: TODAY, state: "waiting" });
    expect(early.strip.at(-2)).toEqual({ date: "2026-11-04", state: "imported" });
    // the host feeds keep D-1: the summary counts each feed at its own latest date and names no one date
    const m = await monitoring(as.sa, BEFORE);
    expect(m.date).toBeNull();
    expect(m.summary.waiting).toBe(1);
    expect(m.attention.some((i) => i.feed?.id === merch)).toBe(false);
    await db.insert(importChecks).values({ id: Bun.randomUUIDv7(), feedId: merch, fileDate: TODAY, at: new Date("2026-11-05T00:30:00Z"), trigger: "schedule", result: "not_ready", message: "No file." });
    expect((await feedIn(BEFORE)).current.state).toBe("not_ready");
    // past 09:30 WIB without the file: missing, in Needs attention with today's File date
    expect((await feedIn(NOW)).current.state).toBe("missing");
    const late = await monitoring(as.sa, NOW);
    expect(late.attention.find((i) => i.feed?.id === merch)).toMatchObject({ kind: "missing", dates: [TODAY], since: "2026-11-05T02:30:00.000Z", message: "1 file date past due and not loaded: 2026-11-05." });
    // the host feeds are unchanged: D-1 (4 Nov), their states as before
    expect((await feedIn(NOW)).punctuality).toMatchObject({ counted: 3, onTime: 2 });
    const garuda = (await feedListPage(as.sa, ImportMonitorFeedQuery.parse({}), NOW)).items.find((f) => f.id === feed.garuda)!;
    expect(garuda.current).toMatchObject({ date: "2026-11-04", state: "late" });
  });

  it("loaded today by its due time: Imported; after it: Late", async () => {
    await historyRow({ source: "MERCHTXNR", date: TODAY, status: "IMPORTED", rows: 6, createdAt: "2026-11-05T02:00:00Z" }); // 09:00 WIB
    expect((await feedIn(NOW)).current).toMatchObject({ date: TODAY, state: "imported" });
    await resetStaging();
    await historyRow({ source: "MERCHTXNR", date: TODAY, status: "IMPORTED", rows: 6, createdAt: "2026-11-05T02:45:00Z" }); // 09:45 WIB
    expect((await feedIn(NOW)).current.state).toBe("late");
  });

  it("its calendar runs to today (choosable), tomorrow has no state; a host feed's stops at yesterday", async () => {
    const r = await feedMonitor(as.sa, merch, ImportFeedMonitorQuery.parse({}), BEFORE);
    expect([r.date, r.month]).toEqual([TODAY, "2026-11"]);
    expect(r.days.slice(2, 6).map((d) => [d.date, d.state])).toEqual([["2026-11-03", "imported"], ["2026-11-04", "imported"], [TODAY, "waiting"], ["2026-11-06", null]]);
    const host = await feedMonitor(as.sa, feed.garuda, ImportFeedMonitorQuery.parse({}), BEFORE);
    expect(host.date).toBe("2026-11-04");
    expect(host.days.find((d) => d.date === TODAY)!.state).toBeNull();
  });
});

describe("Connections (spec §6.9): refused attempts persisted by runs and pulls", () => {
  it("per database, the last hour, day and week from the runs and the pulls that connected there; often when ≥ 20 % of ≥ 5 attempts", async () => {
    await db.delete(importRuns);
    await db.insert(importConnections).values({
      id: Bun.randomUUIDv7(), scope: "host", engine: "mssql", secretEnc: encryptSecret("p"),
      options: { engine: "mssql", host: "dwh01", port: 1433, database: "HISTORY", user: "u", tls: false, connectTimeoutSeconds: 5, statementTimeoutSeconds: 60 },
    });
    const ago = (ms: number) => new Date(NOW.getTime() - ms);
    const MIN = 60_000;
    const run = (startedAt: Date, dates: number, refusedStaging: number, refusedDwh: number) => ({
      id: Bun.randomUUIDv7(), feedId: feed.kai, trigger: "schedule", status: "done", startedAt, heartbeatAt: startedAt, finishedAt: startedAt, dates, refusedStaging, refusedDwh,
    });
    await db.insert(importRuns).values([run(ago(10 * MIN), 2, 2, 1), run(ago(30 * MIN), 0, 0, 0), run(ago(180 * MIN), 1, 1, 0), run(ago(3 * 1440 * MIN), 0, 0, 0)]);
    const staging = new URL(process.env.STAGING_DATABASE_URL!);
    const [src] = await db.select({ id: sources.id, spaceId: sources.spaceId }).from(sources).limit(1);
    const pull = (startedAt: Date, refused: number, targetHost: string, targetDatabase: string) => ({
      id: Bun.randomUUIDv7(), spaceId: src!.spaceId, sourceId: src!.id, startedAt, finishedAt: startedAt, status: "new", refused, targetHost, targetDatabase,
    });
    await db.insert(sourcePulls).values([
      pull(ago(20 * MIN), 1, staging.hostname.toUpperCase(), staging.pathname.slice(1)), // the host in any case
      pull(ago(2 * 1440 * MIN), 2, "dwh01", "HISTORY"),
      pull(ago(5 * MIN), 5, "elsewhere", "other"), // another database: not counted
    ]);
    const c = await connectionHealth(NOW);
    expect(c).toEqual([
      {
        target: "staging", host: staging.hostname, database: staging.pathname.slice(1),
        lastHour: { attempts: 6, refused: 3 }, day: { attempts: 8, refused: 4 }, week: { attempts: 9, refused: 4 }, lastRefusedAt: ago(10 * MIN).toISOString(), often: true,
      },
      {
        target: "dwh", host: "dwh01", database: "HISTORY",
        lastHour: { attempts: 3, refused: 1 }, day: { attempts: 4, refused: 1 }, week: { attempts: 7, refused: 3 }, lastRefusedAt: ago(10 * MIN).toISOString(), often: false,
      },
    ]);
    const m = await monitoring(as.sa, NOW);
    expect(m.attention.filter((i) => i.kind === "refusals")).toEqual([{
      kind: "refusals", feed: null, path: { category: null, recon: null, moreRecons: 0, feed: null }, dates: [], since: ago(10 * MIN).toISOString(),
      message: "The staging database refuses connections often: 3 of 6 attempts in the last hour.", action: "open", runId: null, target: "staging",
    }]);
    // the runs log shows them
    const runs = await json<Page<{ refused: { staging: number; dwh: number; file: number } }>>(call("GET", `/v1/imports/feeds/${feed.kai}/runs`, { token: sa }));
    expect(runs.items.map((r) => r.refused)).toEqual([{ staging: 2, dwh: 1, file: 0 }, { staging: 0, dwh: 0, file: 0 }, { staging: 1, dwh: 0, file: 0 }, { staging: 0, dwh: 0, file: 0 }]);
  });
});

describe("monitoring.view through a role in a space (owner, 10 Dec): only the feeds one's spaces' recons read", () => {
  const names = (xs: { name: string }[]) => xs.map((x) => x.name).sort();

  it("the member sees the feeds of A's recons and nothing else: no other feed, no section, no connection, no item about them", async () => {
    const all = await feedListPage(as.sa, ImportMonitorFeedQuery.parse({ pageSize: "100" }), NOW);
    const mine = all.items.filter((f) => f.recons.some((r) => r.space.id === A));
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.length).toBeLessThan(all.items.length);
    const seen = await feedListPage(as.member, ImportMonitorFeedQuery.parse({ pageSize: "100" }), NOW);
    expect(names(seen.items)).toEqual(names(mine));
    expect(seen.items.every((f) => f.reach === "recons" && f.recons.every((r) => r.space.id === A))).toBe(true);
    const m = await monitoring(as.member, NOW);
    expect(m.feeds).toBe(mine.length);
    expect(m.connections).toEqual([]);
    const feedNames = new Set(mine.map((f) => f.name));
    expect(m.attention.every((i) => i.feed === null ? i.kind === "worker_down" : feedNames.has(i.feed.name))).toBe(true);
    expect(await sectionsOf(as.member, ImportMonitorSectionQuery.parse({}), NOW)).toEqual({ hidden: [], unread: [] });
    const recons = await reconPage(as.member, ImportMonitorReconQuery.parse({ pageSize: "100" }), NOW);
    expect(recons.items.every((r) => r.space.id === A)).toBe(true);
    // the badge counts what they see: fewer than everything
    expect((await issues(as.member, NOW)).count).toBe(m.attention.length);
    expect((await issues(as.member, NOW)).count).toBeLessThan((await issues(as.sa, NOW)).count);
  });

  it("a feed outside their recons is 404 like an unknown one; one of theirs opens", async () => {
    expect((await feedMonitor(as.member, feed.kai, ImportFeedMonitorQuery.parse({}), NOW)).feed.name).toBe("KAI host");
    for (const id of [feed.indo, feed.orphan, feed.notable]) {
      const e = (await feedMonitor(as.member, id, ImportFeedMonitorQuery.parse({}), NOW).catch((x: unknown) => x)) as { code?: string };
      expect(e.code, id).toBe("not_found");
    }
  });

  it("the routes: a member's role opens Monitoring and its badge, never Feeds or the connections; no membership, no Monitoring", async () => {
    for (const path of ["/v1/imports/monitoring", "/v1/imports/issues", "/v1/imports/monitoring/recons", "/v1/imports/monitoring/by-feed", "/v1/imports/monitoring/feeds", `/v1/imports/monitoring/feeds/${feed.kai}`]) {
      expect((await call("GET", path, { token: member })).status, path).toBe(200);
    }
    expect((await call("GET", `/v1/imports/monitoring/feeds/${feed.indo}`, { token: member })).status).toBe(404);
    // a watched feed's read-only details open; another feed's are 404
    for (const tail of ["runs", "history", "checks", "dates/2026-11-04"]) {
      expect((await call("GET", `/v1/imports/feeds/${feed.kai}/${tail}`, { token: member })).status, tail).toBe(200);
      expect((await call("GET", `/v1/imports/feeds/${feed.indo}/${tail}`, { token: member })).status, tail).toBe(404);
      expect((await call("GET", `/v1/imports/feeds/${feed.indo}/${tail}`, { token: none })).status, tail).toBe(200);
    }
    for (const path of ["/v1/imports/feeds", `/v1/imports/feeds/${feed.kai}`, "/v1/imports/connections/host", `/v1/imports/feeds/${feed.kai}/connection`, `/v1/imports/feeds/${feed.kai}/table/ddl`]) {
      expect((await call("GET", path, { token: member })).status, path).toBe(403);
    }
    const body = await (await call("GET", "/v1/imports/monitoring", { token: member })).text();
    expect(body).not.toContain("Indovision");
    // the permission is the role's: taken from Operator on the Roles page, Monitoring closes on the next request
    const [op] = await db.select({ id: roles.id }).from(roles).where(eq(roles.key, "operator"));
    await db.delete(rolePermissions).where(and(eq(rolePermissions.roleId, op!.id), eq(rolePermissions.permission, "monitoring.view")));
    expect((await call("GET", "/v1/imports/monitoring", { token: member })).status).toBe(403);
    expect((await call("GET", "/v1/imports/monitoring", { token: await signIn("google") })).status).toBe(403);
    // import.view still sees every feed
    expect((await json<ImportMonitoringDto>(call("GET", "/v1/imports/monitoring", { token: none }))).feeds).toBe(5);
  });
});
