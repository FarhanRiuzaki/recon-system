import { describe, expect, it } from "vitest";
import { activeChild, centerScrollTop, crumbs, importsNavCount, isActive, isSubPage, NAV, navCount, navFor, navLinkName, navSpaceId, onItem, pagePerm, pagesFor, SOON_REASON, soonCaption, spaceEntry, type NavItem } from "./nav";
import { DEFAULT_PREFS, viewHref } from "./prefs";
import { PERMISSIONS } from "@starterkit/shared/permissions";

/** The Work and Setup items in order (every one a space page; nothing is soon). */
const WORK_SETUP = ["Today", "Unmatch", "Approvals", "Posting", "Reports", "Recons", "Sources", "Inbox files"];
const labels = (perms: Parameters<typeof navFor>[0]) => navFor(perms).flatMap((s) => s.items.map((i) => i.label));

describe("navFor", () => {
  it("a space page a role can't read is left out: Reports without report.view, Inbox files without inbox.view; unknown drops nothing (owner, 11 Dec)", () => {
    const labels = (can?: string[]) => navFor(new Set(), false, can as never).flatMap((g) => g.items.map((n) => n.label));
    expect(labels()).toEqual(expect.arrayContaining(["Reports", "Inbox files"]));
    expect(labels(["unmatch.work", "inbox.view"])).toContain("Inbox files");
    expect(labels(["unmatch.work", "inbox.view"])).not.toContain("Reports");
    expect(labels([])).toEqual(expect.arrayContaining(["Today", "Unmatch", "Sources", "Recons"]));
    expect(labels([])).not.toContain("Inbox files");
    expect(pagesFor(new Set(), false, [] as never).map((n) => n.label)).not.toContain("Reports");
  });
  it("user.view sees Dashboard, the coming-soon items, Members, Users, Profile only", () => {
    expect(labels(new Set(["user.view"]))).toEqual(["Dashboard", "Operation result", ...WORK_SETUP, "Members", "Workflows", "Users", "Profile"]);
  });

  it("no permissions: items without a permission only; empty groups disappear", () => {
    const sections = navFor(new Set());
    expect(sections.map((s) => s.id)).toEqual(["main", "work", "setup", "space", "personal"]);
    expect(labels(new Set())).toEqual(["Dashboard", "Operation result", ...WORK_SETUP, "Members", "Workflows", "Profile"]);
  });

  it("integration.view alone shows Open API under Access", () => {
    expect(labels(new Set(["integration.view"]))).toEqual(["Dashboard", "Operation result", ...WORK_SETUP, "Members", "Workflows", "Open API", "Profile"]);
  });

  it("all permissions: every item but the hidden template pages, groups in the designed order", () => {
    const all = NAV.filter((n) => !n.hidden).map((n) => n.label);
    expect(all).toEqual(["Dashboard", "Operation result", ...WORK_SETUP.slice(0, 6), "Recon categories", ...WORK_SETUP.slice(6), "Monitoring", "Feeds", "Members", "Workflows", "Users", "Roles", "Permissions", "Open API", "Activity log", "Sign-in log", "Profile"]);
    expect(labels(new Set(PERMISSIONS))).toEqual(all);
    expect(navFor(new Set(PERMISSIONS)).map((s) => s.id)).toEqual(["main", "work", "setup", "import", "space", "access", "audit", "personal"]);
  });

  it("the Import group (DEC-066): its own group under Setup, global, Monitoring first (monitoring.view, which import.view brings), Feeds with import.view; adding a feed needs import.manage", () => {
    const g = navFor(new Set(["import.view", "monitoring.view"])).find((x) => x.id === "import")!;
    expect([g.label, g.items.map((n) => [n.label, n.href, n.shortcut, n.space])]).toEqual(["Import", [["Monitoring", "/imports/monitoring", "G G", undefined], ["Feeds", "/imports/feeds", "G F", undefined]]]);
    expect(navFor(new Set()).some((x) => x.id === "import")).toBe(false);
    expect([pagePerm("/imports/monitoring"), pagePerm("/imports/feeds"), pagePerm("/imports/feeds/x"), pagePerm("/imports/feeds/new")]).toEqual(["monitoring.view", "import.view", "import.view", "import.manage"]);
    // a member with monitoring.view alone: Monitoring, no Feeds
    expect(navFor(new Set(["monitoring.view"])).find((x) => x.id === "import")!.items.map((n) => n.label)).toEqual(["Monitoring"]);
    // a feed's page under Monitoring: its nav page's permission, the Monitoring crumb links back
    expect(pagePerm("/imports/monitoring/x")).toBe("monitoring.view");
    expect(crumbs("/imports/monitoring/x", new Set(["monitoring.view"]))).toEqual([{ label: "Monitoring", href: "/imports/monitoring", icon: "monitoring" }]);
    expect(isSubPage("/imports/monitoring/x")).toBe(true);
    expect(crumbs("/imports/feeds/x", new Set(["import.view"]))).toEqual([{ label: "Feeds", href: "/imports/feeds", icon: "feeds" }]);
    // two sibling pages: opening a feed doesn't light Monitoring too (owner 27 Nov)
    const [monitoring, feeds] = g.items;
    expect([onItem("/imports/feeds/x", monitoring!), onItem("/imports/feeds/x", feeds!), onItem("/imports/monitoring", feeds!)]).toEqual([false, true, false]);
  });

  it("Recon categories (DEC-067): global, in Setup beside Recons, only for recon_category.manage, no shortcut letter left", () => {
    const n = NAV.find((x) => x.href === "/recon-categories")!;
    expect([n.label, n.group, n.perm, n.shortcut, n.space]).toEqual(["Recon categories", "setup", "recon_category.manage", "", undefined]);
    const setup = navFor(new Set(["recon_category.manage"])).find((x) => x.id === "setup")!;
    expect(setup.items.map((i) => i.label)).toEqual(["Recons", "Recon categories", "Sources", "Inbox files"]);
    expect(labels(new Set())).not.toContain("Recon categories");
    expect(pagePerm("/recon-categories")).toBe("recon_category.manage");
    expect(crumbs("/recon-categories", new Set(["recon_category.manage"]))).toEqual([{ label: "Recon categories", href: "/recon-categories", icon: "categories" }]);
    expect(crumbs("/recon-categories", new Set())).toEqual([]);
    // not lit on the Recons pages, nor Recons on it
    const recons = NAV.find((x) => x.href === "/recons")!;
    expect([onItem("/recon-categories", recons), onItem("/spaces/s/recons", n)]).toEqual([false, false]);
  });

  it("the Monitoring badge counts open import issues, a failure", () => {
    expect(importsNavCount("/imports/monitoring", 3)).toEqual({ value: 3, text: "3", name: "3 need attention", tone: "down" });
    expect(importsNavCount("/imports/monitoring", 0)?.name).toBe("");
    expect(importsNavCount("/imports/monitoring", undefined)).toBeNull();
    expect(importsNavCount("/imports/feeds", 3)).toBeNull();
  });

  it("Projects and Design system are not in the navigation, but their routes stay guarded and in the breadcrumb", () => {
    const all = labels(new Set(PERMISSIONS));
    expect(all).not.toContain("Projects");
    expect(all).not.toContain("Design system");
    expect(pagePerm("/projects")).toBe("project.view");
    expect(pagePerm("/projects/new")).toBe("project.create");
    expect(pagePerm("/ds/forms")).toBeNull();
    expect(crumbs("/projects", new Set(PERMISSIONS)).map((c) => c.label)).toEqual(["Projects"]);
    expect(crumbs("/projects", new Set())).toEqual([]);
  });

  it("coming-soon items: none now; one later is off the palette, has no page, and its group's caption names it", () => {
    expect(NAV.filter((n) => n.soon)).toEqual([]);
    const later: NavItem = { href: "/exports", label: "Exports", icon: "breaks", shortcut: "", group: "work", perm: null, soon: true };
    expect(pagesFor(new Set(PERMISSIONS)).some((n) => n.soon || n.hidden)).toBe(false);
    expect(SOON_REASON).toBe("Arrives in a later release.");
    expect(navFor(new Set()).map((s) => soonCaption(s.items))).toEqual([null, null, null, null, null]);
    expect(soonCaption([later])).toBe("Exports arrives in a later release.");
    expect(soonCaption([later, { ...later, label: "Reports" }])).toBe("Exports and Reports arrive in a later release.");
  });

  it("shortcuts are unique", () => {
    const keys = NAV.map((n) => n.shortcut).filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("space group", () => {
  it("in no space: the Space group is gone, other permitted items stay; a space.manage holder keeps it (Create space on /spaces)", () => {
    const admin = new Set(["user.view", "role.view", "space.view"] as const);
    expect(navFor(admin, true).flatMap((s) => s.items.map((i) => i.label))).toEqual(["Dashboard", ...WORK_SETUP.filter((l) => !["Sources", "Inbox files", "Recons", "Today", "Approvals", "Unmatch", "Posting", "Reports", "Operation result"].includes(l)), "Users", "Roles", "Profile"]);
    expect(navFor(new Set(), true).map((s) => s.id)).toEqual(["main", "personal"]); // Work and Setup hold only space pages
    expect(navFor(new Set(["space.manage"]), true).map((s) => s.id)).toContain("space");
    expect(navFor(new Set(), false).map((s) => s.id)).toContain("space");
  });

  it("in no space the palette, the G shortcuts and the shortcut list (pagesFor) leave out Members too, unless space.manage", () => {
    const labels = (perms: Set<"space.manage">, noSpace: boolean) => pagesFor(perms, noSpace).map((n) => n.label);
    expect(labels(new Set(), true)).not.toContain("Members");
    expect(labels(new Set(), false)).toContain("Members");
    expect(labels(new Set(["space.manage"]), true)).toContain("Members");
    expect(labels(new Set(), true)).not.toContain("Sources");
    expect(labels(new Set(), false)).toContain("Sources");
  });

  it("Sources is a link in Setup (G O) to the current space's sources, active there and below; Members isn't", () => {
    const src = NAV.find((n) => n.label === "Sources")!;
    expect([src.group, src.href, src.shortcut, src.soon, src.perm]).toEqual(["setup", "/sources", "G O", undefined, null]);
    const members = NAV.find((n) => n.label === "Members")!;
    const S = "/spaces/5b0c1f2e-0000-4000-8000-000000000000";
    for (const p of ["/sources", `${S}/sources`, `${S}/sources/x?tab=quarantine`]) expect([onItem(p, src), onItem(p, members)], p).toEqual([true, false]);
    for (const p of ["/spaces", `${S}/members`]) expect([onItem(p, src), onItem(p, members)], p).toEqual([false, true]);
    expect(onItem(`${S}/sourcesx`, src)).toBe(false);
    expect(crumbs(`${S}/sources`, new Set()).map((c) => [c.label, c.href])).toEqual([["Sources", "/sources"]]);
    expect([isSubPage(`${S}/sources`), isSubPage(`${S}/sources/x`)]).toEqual([false, true]);
    expect(pagePerm(`${S}/sources/x`)).toBeNull(); // membership: page.tsx asks the API
  });

  it("Recons is a link in Setup (G C) to the current space's recons, active there and below", () => {
    const r = NAV.find((n) => n.label === "Recons")!;
    expect([r.group, r.href, r.shortcut, r.soon, r.perm, r.space]).toEqual(["setup", "/recons", "G C", undefined, null, "recons"]);
    const S = "/spaces/5b0c1f2e-0000-4000-8000-000000000000";
    for (const p of ["/recons", `${S}/recons`, `${S}/recons/x/versions/y`]) expect(onItem(p, r), p).toBe(true);
    expect(onItem(`${S}/sources`, r)).toBe(false);
    expect(crumbs(`${S}/recons`, new Set()).map((c) => [c.label, c.href])).toEqual([["Recons", "/recons"]]);
    expect([isSubPage(`${S}/recons`), isSubPage(`${S}/recons/x`)]).toEqual([false, true]);
    expect(pagePerm(`${S}/recons/new`)).toBeNull(); // membership: page.tsx asks the API
    expect(pagesFor(new Set(), true).map((n) => n.label)).not.toContain("Recons");
  });

  it("Members and Workflows are in the Space group for every signed-in user and is active below /spaces/<id>/members", () => {
    const s = navFor(new Set()).find((x) => x.label === "Space");
    expect(s?.items.map((i) => [i.label, i.href, i.soon])).toEqual([["Members", "/spaces", undefined], ["Workflows", "/workflows", undefined]]);
    expect(isActive("/spaces", "/spaces")).toBe(true);
    expect(isActive("/spaces/5b0c1f2e-0000-4000-8000-000000000000/members", "/spaces")).toBe(true);
  });
});

describe("spaceEntry: where a space entry opens (the entry pages' redirect and the navigation's link)", () => {
  const A = { id: "a", roles: ["operator"] }, B = { id: "b", roles: [] }, C = { id: "c", roles: ["reviewer"] };
  it("the remembered space while it is listed, else the first; Sources and Recons only where the caller holds a role", () => {
    expect(spaceEntry("members", [A, B, C], "b")).toBe("/spaces/b/members");
    expect(spaceEntry("sources", [A, B, C], "b")).toBe("/spaces/a/sources");
    expect(spaceEntry("recons", [A, B, C], "c")).toBe("/spaces/c/recons");
    expect(spaceEntry("members", [B, A], "gone")).toBe("/spaces/b/members");
  });
  it("the space of the page being viewed wins over the remembered one (Members from Treasury stays in Treasury)", () => {
    expect(spaceEntry("members", [A, B, C], "b", "c")).toBe("/spaces/c/members");
    expect(spaceEntry("sources", [A, B, C], "c", "a")).toBe("/spaces/a/sources");
    expect(spaceEntry("sources", [A, B, C], "c", "b")).toBe("/spaces/c/sources"); // no role in b: falls back
  });
  it("none: null (the entry page explains, or sends to /spaces)", () => {
    expect(spaceEntry("members", [], null)).toBeNull();
    expect(spaceEntry("sources", [B], null)).toBeNull();
  });
});

describe("isActive / crumbs", () => {
  it("/ is active only on /; others match sub-paths", () => {
    expect(isActive("/users/u-1", "/")).toBe(false);
    expect(isActive("/users/u-1", "/users")).toBe(true);
    expect(isActive("/usersx", "/users")).toBe(false);
  });
  it("breadcrumb: the nav page the path belongs to, then nothing for unknown; a sub-page is one below its nav page", () => {
    const all = new Set(PERMISSIONS);
    expect(crumbs("/audit/activity", all).map((c) => [c.label, c.href])).toEqual([["Activity log", "/audit/activity"]]);
    expect(crumbs("/users/u-1", all).map((c) => c.label)).toEqual(["Users"]);
    expect(crumbs("/nope", all)).toEqual([]);
    expect([isSubPage("/users"), isSubPage("/users/u-1"), isSubPage("/me/security"), isSubPage("/"), isSubPage("/nope")]).toEqual([false, true, true, false, false]);
    // A space's page is its nav page itself (the space is in the switcher): the breadcrumb is just "Members".
    expect(crumbs("/spaces/s-1/members", all).map((c) => c.label)).toEqual(["Members"]);
    expect(crumbs("/spaces", all)).toEqual([]); // the no-space screen: no "Members" for a page the caller cannot open
    expect(isSubPage("/spaces/s-1/members")).toBe(false);
  });
  it("breadcrumb: a page the viewer can't open doesn't name itself", () => {
    expect(crumbs("/roles", new Set(["user.view"]))).toEqual([]);
    expect(crumbs("/roles/role-admin", new Set(["user.view"]))).toEqual([]);
    expect(crumbs("/users/u-1", new Set(["user.view"])).map((c) => c.label)).toEqual(["Users"]);
  });
});

describe("pagePerm", () => {
  it("is the nav page's permission, with the finer rules for creating and editing users", () => {
    expect(pagePerm("/")).toBeNull();
    expect(pagePerm("/me/security")).toBeNull();
    expect(pagePerm("/users?page=2")).toBe("user.view");
    expect(pagePerm("/users/u-1")).toBe("user.view");
    expect(pagePerm("/users/new")).toBe("user.create");
    expect(pagePerm("/users/u-1/edit/")).toBe("user.edit");
    expect(pagePerm("/roles/role-admin")).toBe("role.view");
    expect(pagePerm("/permissions")).toBe("permission.view");
    expect(pagePerm("/audit/auth")).toBe("audit.view");
    expect(pagePerm("/nope")).toBeNull();
    expect(pagePerm("/spaces/5b0c1f2e-0000-4000-8000-000000000000/members")).toBeNull(); // membership: page.tsx asks the API
  });
});

describe("nav children", () => {
  const users = NAV.find((n) => n.href === "/users")!;
  it("Users has one navigation entry; its status views remain URL filters and the remembered view is preserved", () => {
    expect(users.children).toBeUndefined();
    expect(users.shortcut).toBe("G U");
    expect(navFor(new Set(PERMISSIONS)).flatMap(s => s.items).filter(n => n.href === "/users")).toHaveLength(1);
    const query = "pageSize=25&role=Viewer&status=active&status=inactive";
    expect(viewHref(users.href, { ...DEFAULT_PREFS, views: { "/users": query } })).toBe(`/users?${query}`);
  });
  it("activeChild remains available for another module with named child views", () => {
    const item: NavItem = { ...users, children: [
      { href: "/users", label: "All", icon: "users" },
      { href: "/users?status=inactive", label: "Inactive", icon: "users" },
    ] };
    expect(activeChild(item, "/users", new URLSearchParams(""))?.label).toBe("All");
    expect(activeChild(item, "/users", new URLSearchParams("status=inactive&sort=-createdAt&page=2"))?.label).toBe("Inactive");
    expect(activeChild(item, "/users", new URLSearchParams("role=Admin"))?.label).toBe("All");
    expect(activeChild(item, "/users/u-1", new URLSearchParams(""))).toBeNull();
  });

  const ds = NAV.find((n) => n.href === "/ds")!;
  const none = new URLSearchParams("");
  it("Design system lists its eight pages in order, without icons", () => {
    expect(ds.children?.map((c) => [c.label, c.href])).toEqual([
      ["Overview", "/ds"], ["Foundations", "/ds/foundations"], ["Components", "/ds/components"], ["Forms", "/ds/forms"],
      ["Feedback", "/ds/feedback"], ["Data display", "/ds/data"], ["Illustrations", "/ds/visuals"], ["Motion", "/ds/motion"],
    ]);
    expect(ds.children?.some((c) => c.icon)).toBe(false);
    expect(NAV.filter((n) => n.children).map((n) => n.href)).toEqual(["/ds"]);
  });
  it("a sub-route child is active on its path and below it; the child on the parent's path only on that exact path", () => {
    expect(activeChild(ds, "/ds", none)?.label).toBe("Overview");
    expect(activeChild(ds, "/ds/", new URLSearchParams("q=button"))?.label).toBe("Overview");
    expect(activeChild(ds, "/ds/forms", none)?.label).toBe("Forms");
    expect(activeChild(ds, "/ds/forms/x", none)?.label).toBe("Forms");
    expect(activeChild(ds, "/ds/forms/?tab=a#ds-time", none)?.label).toBe("Forms");
    expect(activeChild(ds, "/ds/data", none)?.label).toBe("Data display");
    expect(activeChild(ds, "/ds/formsx", none)).toBeNull();
    expect(activeChild(ds, "/ds/affect", none)).toBeNull();
    expect(activeChild(ds, "/users", none)).toBeNull();
  });
  it("sub-route and query children mix: a sub-route child never matches on the parent's own path", () => {
    const item: NavItem = { ...users, children: [
      { href: "/users/archive", label: "Archive" },
      { href: "/users", label: "All" },
      { href: "/users?status=inactive", label: "Inactive" },
    ] };
    expect(activeChild(item, "/users", none)?.label).toBe("All");
    expect(activeChild(item, "/users", new URLSearchParams("status=inactive"))?.label).toBe("Inactive");
    expect(activeChild(item, "/users/archive/2024", new URLSearchParams("status=inactive"))?.label).toBe("Archive");
    expect(activeChild(item, "/users/u-1", none)).toBeNull();
  });
  it("the breadcrumb and the page permission of a child page are its nav page's", () => {
    expect(crumbs("/ds/forms", new Set()).map((c) => [c.label, c.href])).toEqual([["Design system", "/ds"]]);
    expect([isSubPage("/ds"), isSubPage("/ds/forms")]).toEqual([false, true]);
    expect(pagePerm("/ds/motion")).toBeNull();
  });
});

describe("navCount (the sidebar's live counts)", () => {
  const c = { unmatch: 37, approvals: 3, posting: 0, capped: false };
  it("Unmatch, Approvals and Posting carry a count, each with its tone; other pages none", () => {
    expect(navCount("breaks", c)).toEqual({ value: 37, text: "37", name: "37 open", tone: "neutral" });
    expect(navCount("approvals", c)).toEqual({ value: 3, text: "3", name: "3 waiting for you", tone: "progress" });
    expect(navCount("posting", { ...c, posting: 2 })).toEqual({ value: 2, text: "2", name: "2 need attention", tone: "down" });
    expect(navCount("today", c)).toBeNull();
    expect(navCount("results", c)).toBeNull();
    expect(navCount(undefined, c)).toBeNull();
    expect(navCount("breaks", undefined)).toBeNull();
  });
  it("0 is a count with no name (the badge hides); past 99 the badge says 99+ and the name the full number", () => {
    expect(navCount("posting", c)).toEqual({ value: 0, text: "0", name: "", tone: "down" });
    expect(navCount("breaks", { ...c, unmatch: 1234 })).toMatchObject({ text: "99+", name: "1,234 open" });
    expect(navCount("breaks", { ...c, unmatch: 1000, capped: true })).toMatchObject({ text: "99+", name: "1,000+ open" });
  });
  it("navLinkName adds the count to the item's name only when there is one", () => {
    expect(navLinkName("Unmatch", navCount("breaks", c))).toBe("Unmatch, 37 open");
    expect(navLinkName("Posting", navCount("posting", c))).toBe("Posting");
    expect(navLinkName("Today", null)).toBe("Today");
  });
});

describe("centerScrollTop (the current item in view in the sidebar's own scroll)", () => {
  const box = { scrollTop: 0, clientHeight: 400, scrollHeight: 1000 };
  it("null while the item is fully visible, edges included", () => {
    expect(centerScrollTop(box, { offsetTop: 0, offsetHeight: 32 })).toBeNull();
    expect(centerScrollTop(box, { offsetTop: 368, offsetHeight: 32 })).toBeNull();
    expect(centerScrollTop({ ...box, scrollTop: 300 }, { offsetTop: 300, offsetHeight: 32 })).toBeNull();
  });
  it("an item below or above the view, or cut at an edge, is centred", () => {
    expect(centerScrollTop(box, { offsetTop: 600, offsetHeight: 32 })).toBe(416);
    expect(centerScrollTop(box, { offsetTop: 380, offsetHeight: 32 })).toBe(196);
    expect(centerScrollTop({ ...box, scrollTop: 500 }, { offsetTop: 100, offsetHeight: 32 })).toBe(0);
  });
  it("stays within the scroll range: the last item can't be centred past the end", () => {
    expect(centerScrollTop(box, { offsetTop: 980, offsetHeight: 20 })).toBe(600);
  });
});

describe("navSpaceId", () => {
  const spaces = [{ id: "a", roles: ["viewer"] }, { id: "b", roles: [] }, { id: "c", roles: ["operator"] }];
  it("is the space the space pages link to: the viewed one, else the remembered, else the first with a role", () => {
    expect(navSpaceId(spaces, "c", null)).toBe("c");
    expect(navSpaceId(spaces, "c", "a")).toBe("a");
    expect(navSpaceId(spaces, "b", null)).toBe("a");
    expect(navSpaceId([], null, null)).toBeNull();
    expect(spaceEntry("breaks", spaces, "c", null)).toBe(`/spaces/${navSpaceId(spaces, "c", null)}/breaks`);
  });
});
