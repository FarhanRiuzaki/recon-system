import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.SESSION_SECRET = "s".repeat(40);
  process.env.INTERNAL_API_TOKEN = "i".repeat(40);
});
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void (value ? jar.set(name, value) : jar.delete(name)),
  }),
  headers: async () => new Headers({ "user-agent": "Browser/1" }),
}));

import type { QueryKey } from "@tanstack/react-query";
import { UserListQuery } from "@starterkit/shared/contracts/users";
import { readTable, tableRequest, text } from "@/lib/shared/table-state";
import { ACTIVITY, AUTH_LOG, DASHBOARD_KEY, ME_KEY, MY_SESSIONS, PERMISSIONS_TABLE, roleKey, roleOptions, ROLES, SPACE_MEMBERS, spaceDetail, spaceOptions, SUPERADMINS, type TableDef, userDetail, USERS, userSessions, userSpaces } from "@/lib/shared/queries";
import { IMPORT_MONITOR_FEEDS, IMPORT_MONITOR_RECONS, importChecks, importFeedMonitor, importHistory, importMonitoring, importMonitorSections, importRuns, importTimeline } from "@/lib/shared/queries-imports";
import { fakeApi, pathOf, sealCookie, TEST_TOKEN } from "@/test/session";
import { importFeedMonitorReads, importMonitoringReads, Prefetch, prefetchState, reads, type Read, table, toSearch } from "./prefetch";

const sp = (qs: string) => toSearch(Object.fromEntries(new URLSearchParams(qs)));
/** The key useTableQuery builds for `table` at URL state `qs`, and the request it would send. */
const tableKey = <F extends Record<string, string>>(t: TableDef<F>, qs: string) => {
  const { url } = tableRequest(t.path, readTable(new URLSearchParams(qs), t.spec), t.spec, t.params);
  return { key: [t.key, url] as const, url };
};
/** A fake API that answers each GET with `{ at: <path the API got> }`, or the status `statusOf` gives. */
const echoApi = (statusOf: (path: string) => number = () => 200) =>
  fakeApi((r) => {
    const status = statusOf(pathOf(r));
    return status === 200 ? Response.json({ at: pathOf(r) }) : Response.json({ error: { code: "x", message: "x" } }, { status });
  });
const dataAt = async (rs: Read[], key: QueryKey) =>
  (await prefetchState(TEST_TOKEN, rs)).queries.find((q) => JSON.stringify(q.queryKey) === JSON.stringify(key))?.state.data;
/** The /v1 path the API gets for the browser's /api URL. */
const v1 = (url: string) => ({ at: url.replace(/^\/api\//, "/v1/") });

beforeEach(() => jar.clear());
afterEach(() => vi.unstubAllGlobals());

describe("server prefetch = the API's answer to the browser hook's own URL, under the hook's key", () => {
  it("preserves repeated and JSON-looking literal roles from Next searchParams through the browser key", async () => {
    echoApi();
    const params = toSearch({ role: ["Design, Team", "日本", '["Admin"]', "Design, Team"], status: ["active", "inactive"] });
    const read = reads.users(params);
    expect(read.path).not.toBeNull();
    const wire = new URL(read.path!, "http://local").searchParams;
    expect(wire.getAll("role")).toEqual(["Design, Team", '["Admin"]', "日本"]);
    expect(wire.getAll("status")).toEqual(["active", "inactive"]);
    expect(read.key).toEqual(tableKey(USERS, params.toString()).key);
    expect(await dataAt([read], read.key)).toEqual(v1(read.path!));
  });
  it("a list with filter counts prefetches them too, at <list>/facets with the same filters", () => {
    const read = reads.users(toSearch({ status: ["active"], page: "2" }));
    expect(read.also?.map((r) => r.path)).toEqual(["/api/users/facets?status=active"]);
  });
  it("dashboard and profile", async () => {
    const seen = echoApi();
    expect(await dataAt([reads.dashboard()], DASHBOARD_KEY)).toEqual(v1("/api/dashboard"));
    expect(await dataAt([reads.me()], ME_KEY)).toEqual(v1("/api/me"));
    expect(seen.every((r) => r.method === "GET" && r.headers.get("authorization") === `Bearer ${TEST_TOKEN}`)).toBe(true);
  });

  it("users table at the URL's page, sort and filters, plus the role options and the Superadmin check", async () => {
    echoApi();
    const t = tableKey(USERS, "q=a&status=active&sort=-createdAt&page=2&pageSize=25");
    expect(t.url).toBe("/api/users?q=a&status=active&page=2&pageSize=25&sort=-createdAt");
    const rs = [reads.users(sp("q=a&status=active&sort=-createdAt&page=2&pageSize=25")), reads.roleOptions(), reads.superadmins()];
    expect(await dataAt(rs, t.key)).toEqual(v1(t.url));
    expect(await dataAt(rs, roleOptions().key)).toEqual(v1(roleOptions().url));
    expect(await dataAt(rs, SUPERADMINS.key)).toEqual(v1(SUPERADMINS.url));
  });

  it("user detail, that user's sessions and spaces; own sessions", async () => {
    echoApi();
    const id = "0199f0a0-0000-7000-8000-000000000002";
    const t = tableKey(userSessions(id), "sort=device");
    expect(reads.userSpaces(id)).toEqual({ key: ["spaces", "user", id], path: `/api/users/${id}/spaces?pageSize=100` });
    const rs = [reads.user(id), reads.userSessions(id, sp("sort=device")), reads.mySessions(sp("")), reads.userSpaces(id)];
    expect(await dataAt(rs, userDetail(id).key)).toEqual(v1(`/api/users/${id}`));
    expect(await dataAt(rs, userSpaces(id).key)).toEqual(v1(`/api/users/${id}/spaces?pageSize=100`));
    expect(await dataAt(rs, t.key)).toEqual(v1(t.url));
    expect(await dataAt(rs, tableKey(MY_SESSIONS, "").key)).toEqual(v1(tableKey(MY_SESSIONS, "").url));
  });

  it("roles table, one role, permissions table", async () => {
    echoApi();
    const id = "0199f0a0-0000-7000-8000-00000000000a";
    const roles = tableKey(ROLES, "q=adm");
    const perms = tableKey(PERMISSIONS_TABLE, "module=user&sort=-name");
    const rs = [reads.roles(sp("q=adm")), reads.role(id), reads.permissions(sp("module=user&sort=-name"))];
    expect(await dataAt(rs, roles.key)).toEqual(v1(roles.url));
    expect(await dataAt(rs, roleKey(id))).toEqual(v1(`/api/roles/${id}`));
    expect(await dataAt(rs, perms.key)).toEqual(v1(perms.url));
  });

  it("audit logs: the range preset becomes the same from/to the browser sends", async () => {
    echoApi();
    const act = tableKey(ACTIVITY, "range=30d&action=user.update");
    const auth = tableKey(AUTH_LOG, "event=login_failed");
    expect(act.url).toMatch(/^\/api\/audit\/activity\?action=user\.update&from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}&page=1/);
    const rs = [reads.activity(sp("range=30d&action=user.update")), reads.authLog(sp("event=login_failed"))];
    expect(await dataAt(rs, act.key)).toEqual(v1(act.url));
    expect(await dataAt(rs, auth.key)).toEqual(v1(auth.url));
  });

  it("spaces: the switcher's list, one space and its members, under the keys useSpaces, useSpace and the members table use", async () => {
    echoApi();
    const id = "0199f0a0-0000-7000-8000-00000000000c";
    const members = tableKey(SPACE_MEMBERS(id), "sort=-name");
    expect(reads.spaceOptions()).toEqual({ key: ["spaces", "options"], path: "/api/spaces?pageSize=100" });
    expect(reads.space(id)).toEqual({ key: ["spaces", "detail", id], path: `/api/spaces/${id}` });
    const rs = [reads.spaceOptions(), reads.space(id), reads.spaceMembers(id, sp("sort=-name"))];
    expect(await dataAt(rs, spaceOptions().key)).toEqual(v1("/api/spaces?pageSize=100"));
    expect(await dataAt(rs, spaceDetail(id).key)).toEqual(v1(`/api/spaces/${id}`));
    expect(await dataAt(rs, members.key)).toEqual(v1(members.url));
  });

  it("monitoring: the overview, the recons table and its counts at the URL's filters, the sections under the same filters, the timeline and the category names", () => {
    const url = toSearch({ state: ["missing", "failed"], q: "nostro", category: "none", page: "2" });
    const recons = tableKey(IMPORT_MONITOR_RECONS, "state=missing&state=failed&q=nostro&category=none&page=2");
    const list = importMonitoringReads(url);
    expect(list.map((r) => r.key)).toEqual([importMonitoring.key, recons.key, importMonitorSections(url).key, importTimeline.key, reads.reconCategoryOptions().key]);
    expect(list[1]).toEqual(expect.objectContaining({ path: recons.url, also: [expect.objectContaining({ path: expect.stringMatching(/^\/api\/imports\/monitoring\/recons\/facets\?/) })] }));
    // the sections take the table's search, state and scheduler, never its page or category
    expect(list[2]!.path).toBe("/api/imports/monitoring/feeds?q=nostro&state=failed&state=missing");
    // the browser builds the same key from the same URL
    expect(importMonitorSections(new URLSearchParams(url.toString())).key).toEqual(list[2]!.key);
    expect(importMonitoringReads(sp(""))[2]!.path).toBe("/api/imports/monitoring/feeds");
    // by feed: that table and its counts at the same filters; no sections (every feed is in the table)
    const feeds = tableKey(IMPORT_MONITOR_FEEDS, "view=feed&state=missing&sort=name");
    const byFeed = importMonitoringReads(sp("view=feed&state=missing&sort=name"));
    expect(byFeed.map((r) => r.key)).toEqual([importMonitoring.key, feeds.key, importTimeline.key, reads.reconCategoryOptions().key]);
    expect(byFeed[1]).toEqual(expect.objectContaining({ path: "/api/imports/monitoring/by-feed?state=missing&page=1&pageSize=15&sort=name", also: [expect.objectContaining({ path: "/api/imports/monitoring/by-feed/facets?state=missing" })] }));
  });

  it("a feed's page under monitoring: the feed at the URL's month and the log the URL names, at its sort and page", () => {
    const feed = "0199f0a0-0000-7000-8000-0000000000f1";
    expect(importFeedMonitorReads(feed, sp(""))).toEqual([
      { key: importFeedMonitor(feed).key, path: `/api/imports/monitoring/feeds/${feed}` },
      expect.objectContaining({ key: tableKey(importRuns(feed), "").key }),
    ]);
    const checks = tableKey(importChecks(feed), "log=checks&sort=at&month=2026-10");
    expect(importFeedMonitorReads(feed, sp("log=checks&sort=at&month=2026-10"))).toEqual([
      { key: importFeedMonitor(feed, "2026-10").key, path: `/api/imports/monitoring/feeds/${feed}?month=2026-10` },
      expect.objectContaining({ key: checks.key, path: checks.url }),
    ]);
    // a month that isn't one reads the default month; a log that isn't one reads the runs
    expect(importFeedMonitorReads(feed, sp("month=2026-13&log=bogus"))[0]!.path).toBe(`/api/imports/monitoring/feeds/${feed}`);
    const history = tableKey(importHistory(feed), "log=history&page=2");
    expect(importFeedMonitorReads(feed, sp("log=history&page=2"))[1]).toEqual(expect.objectContaining({ key: history.key, path: history.url }));
  });

  it("all reads are sent at once, not one after another", async () => {
    let open = 0;
    let most = 0;
    fakeApi(async () => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 20));
      open--;
      return Response.json({});
    });
    await prefetchState(TEST_TOKEN, [reads.users(sp("")), reads.roleOptions(), reads.superadmins()]);
    expect(most).toBe(3);
  });
});

describe("server prefetch keeps only 200 answers", () => {
  it("a read the API refuses (403), a record that doesn't exist (404) and an API failure (500) are left out", async () => {
    echoApi((p) => (p.startsWith("/v1/roles") ? 403 : p.startsWith("/v1/users/") ? 404 : p.startsWith("/v1/permissions") ? 500 : 200));
    const id = "0199f0a0-0000-7000-8000-000000000002";
    const state = await prefetchState(TEST_TOKEN, [reads.roles(sp("")), reads.role(id), reads.user(id), reads.permissions(sp("")), reads.users(sp(""))]);
    expect(state.queries.map((q) => q.queryKey)).toEqual([tableKey(USERS, "").key]);
  });

  it("no session: nothing is read (the layout sends the browser to sign-in)", async () => {
    const seen = echoApi();
    const el = await Prefetch({ reads: [reads.dashboard(), reads.me()], children: null });
    expect((el.props as { state: unknown }).state).toBeUndefined();
    await sealCookie(jar, { challenge: "pending" });
    expect(((await Prefetch({ reads: [reads.me()], children: null })).props as { state: unknown }).state).toBeUndefined();
    expect(seen).toEqual([]);
  });

  it("with a session: the cookie's token and the browser's user agent go with each read", async () => {
    const seen = echoApi();
    await sealCookie(jar);
    const el = await Prefetch({ reads: [reads.me()], children: null });
    expect((el.props as { state: { queries: unknown[] } }).state.queries).toHaveLength(1);
    expect([seen[0]!.headers.get("authorization"), seen[0]!.headers.get("x-client-ua")]).toEqual([`Bearer ${TEST_TOKEN}`, "Browser/1"]);
  });

  it("a request URL the route's schema rejects (its 400), or a path outside /api/[a-z0-9/_-], reads nothing", async () => {
    const seen = echoApi();
    // A table spec looser than the route: status takes any text, UserListQuery takes active | inactive only.
    const loose = { key: "users", path: "/api/users", spec: { sorts: ["name"], defaultSort: "name", filters: { status: text(20) } } } as const;
    const read = table(loose, sp("status=bogus"), UserListQuery);
    expect(read).toEqual({ key: ["users", "/api/users?status=bogus&page=1&pageSize=15&sort=name"], path: null });
    expect((await prefetchState(TEST_TOKEN, [read, reads.user("../dashboard"), reads.role("A.b")])).queries).toEqual([]);
    expect(seen).toEqual([]);
  });
});

it("raw exact Activity filters retain invalid presence so SSR never prefetches an unfiltered list", () => {
  for (const query of ["actorId=", "targetType=&targetId=", "targetType=user", "targetId=opaque", "actorId=invalid", `targetType=user&targetId=${"x".repeat(513)}`]) {
    const read = reads.activity(new URLSearchParams(`${query}&entry=incident`));
    expect(read.path).toBeNull();
    expect(String(read.key[1])).not.toContain("entry=");
    const expected = new URLSearchParams(query);
    const actual = new URL(String(read.key[1]), "http://local").searchParams;
    for (const key of ["actorId", "targetType", "targetId"]) {
      expect(actual.has(key)).toBe(expected.has(key));
      if (expected.has(key)) expect(actual.get(key)).toBe(expected.get(key));
    }
  }
  const raw = new URLSearchParams({ actorId: "00000000-0000-4000-8000-000000000000", targetType: " Legacy ", targetId: " \nopaque\t " });
  const read = reads.activity(raw);
  expect(read.path).not.toBeNull();
  expect(new URL(read.path!, "http://local").searchParams.get("targetId")).toBe(" \nopaque\t ");
});

