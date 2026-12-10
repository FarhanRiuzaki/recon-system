// Import Monitoring by exception (DEC-067, docs/superpowers/specs/2026-11-30-recon-categories-and-monitoring-design.md
// §6): the first screen answers "is there anything to do?". Built on monitor.ts `snapshot` (one read of every feed's
// dates and scheduler) and derive.ts (a feed's recons as the caller may see them).
//
// - GET /v1/imports/monitoring: each feed's latest date's state (D-1, or today for a file feed due on its own File
//   date: latestDateOf), Needs attention worst first, the Connections panel.
// - GET /v1/imports/issues: the badge = Needs attention's length (the same items; no recon names needed to count them).
// - GET /v1/imports/monitoring/recons (+ /facets): pages over recons the caller may see that read a feed, grouped by
//   Recon category; each with all its feeds. Paged in memory: the rows are derived across modules and the staging
//   database (no one table to page in SQL), and bounded by the recons of the caller's spaces that read a feed.
// - GET /v1/imports/monitoring/by-feed (+ /facets): every feed, one row each, with the recons the caller may see that
//   read it (Monitoring "By feed"); paged in memory as the recons are (feeds are few).
// - GET /v1/imports/monitoring/feeds: the two sections outside the table ("Not in a recon you can see", "No source reads
//   it yet"); feeds are few, so it answers both whole.
// - GET /v1/imports/monitoring/feeds/:id: one feed's page (its month calendar, punctuality, recons).
import type { FacetsDto, Page } from "@starterkit/shared/contracts/common";
import type {
  ImportAttentionDto, ImportCalendarDayDto, ImportConnectionHealthDto, ImportFeedMonitorDto, ImportFeedMonitorQuery, ImportFeedPath, ImportIssuesDto,
  ImportMonitorFeedDto, ImportMonitorFeedQuery, ImportMonitorFeedRowDto, ImportMonitorReconDto, ImportMonitorReconQuery, ImportMonitorSectionQuery, ImportMonitorSectionsDto, ImportMonitoringDto,
} from "@starterkit/shared/contracts/imports";
import { UNCATEGORIZED } from "@starterkit/shared/contracts/recon-categories";
import { ARRIVED_STATES, BAD_SCHEDULER_STATES, DATE_STATES, type DateState, MONITOR_DAYS, PUNCTUALITY_DAYS, type SchedulerState } from "@starterkit/shared/imports";
import { appDayStart, formatDate, shiftDate } from "@starterkit/ui/lib/format";
import { and, eq, gte, lte } from "drizzle-orm";
import { db } from "../../kernel/db";
import { type DbTarget, sameTarget } from "../../kernel/db-retry";
import { notFound } from "../../kernel/errors";
import { seesEveryFeed } from "@starterkit/shared/permissions";
import type { Ctx } from "../auth";
import { pullRefusals } from "../ingest";
import { hostTarget } from "./connections";
import { byCategoryThenName, type Derived, derive, type FeedRecon } from "./derive";
import { type FeedSnap, snapshot, type Snapshot } from "./monitor";
import { batchDateTerm } from "@starterkit/shared/import-files";
import { attentionOrder, dueOf, hhmm, punctuality, refusedOften, stateRank, worstState } from "./rules";
import { runBlocked } from "./actions";
import { importFeeds, importRuns } from "./schema";
import { stagingSet, stagingTarget } from "./staging/pool";

const HOUR = 3_600_000;
const DB_NAME = { staging: "The staging database", dwh: "The DWH", file: "The file feeds' servers" } as const;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---- One feed as Monitoring shows it.

/** The date snap of `date`, or undefined (before the feed's start date, or outside the window). */
const at = (f: FeedSnap, date: string) => f.dates.find((d) => d.date === date);

/** A feed's last `n` dates, oldest first, ending at its latest date. */
const lastDates = (f: FeedSnap, n: number) => Array.from({ length: n }, (_, i) => shiftDate(f.latest, i - (n - 1)));

/**
 * A feed in Monitoring: its latest date (D-1, or today when due on its own File date), the last MONITOR_DAYS dates
 * ending there, its last arrival and its punctuality (PUNCTUALITY_DAYS).
 */
export function feedDto(snap: Snapshot, f: FeedSnap): ImportMonitorFeedDto {
  const d1 = at(f, f.latest);
  const strip = lastDates(f, MONITOR_DAYS).map((date) => ({ date, state: at(f, date)?.state ?? null }));
  const judged = f.dates.filter((d) => d.date > shiftDate(f.latest, -PUNCTUALITY_DAYS));
  const lastArrival = judged.map((d) => d.arrival).filter((a): a is Date => a !== null).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  return {
    id: f.id, name: f.name, kind: f.spec.kind, historySource: f.spec.historySource, table: f.table, schedulerOn: f.schedulerOn, scheduler: f.scheduler,
    current: {
      date: f.latest, state: d1?.state ?? null, at: d1?.arrival?.toISOString() ?? null,
      due: (d1?.due ?? dueOf(f.latest, f.spec.due)).toISOString(),
    },
    strip, lastArrivalAt: lastArrival?.toISOString() ?? null, punctuality: punctuality(judged, snap.now),
  };
}

// ---- Needs attention.

/** A feed's path as the caller may see it (no recon at all when `derived` is null: the badge counts without names). */
function pathOf(f: FeedSnap | null, derived: Derived | null): ImportFeedPath {
  if (!f) return { category: null, recon: null, moreRecons: 0, feed: null };
  const recons = derived?.reconsOf.get(f.id) ?? [];
  const first = recons[0];
  return { category: first?.category?.name ?? null, recon: first?.name ?? null, moreRecons: Math.max(0, recons.length - 1), feed: f.name };
}

/** Needs attention, worst first (spec §6.2): every feed's issues, the worker, the databases refusing connections often. */
export function attention(snap: Snapshot, connections: ImportConnectionHealthDto[], derived: Derived | null): ImportAttentionDto[] {
  const items: ImportAttentionDto[] = [];
  const add = (f: FeedSnap | null, i: Omit<ImportAttentionDto, "feed" | "path" | "runId" | "target" | "dates"> & Partial<Pick<ImportAttentionDto, "runId" | "target" | "dates">>) =>
    items.push({ feed: f ? { id: f.id, name: f.name } : null, path: pathOf(f, derived), dates: [], runId: null, target: null, ...i });
  if (!snap.workerAlive && snap.feeds.some((f) => f.schedulerOn)) {
    add(null, { kind: "worker_down", since: null, message: "The import worker hasn't checked in for over 3 minutes, so no scheduled run can start.", action: "open" });
  }
  for (const f of snap.feeds) {
    // each feed's own last MONITOR_DAYS dates, up to its latest date
    const recent = new Set(lastDates(f, MONITOR_DAYS));
    const dates = f.dates.filter((d) => recent.has(d.date));
    // a file feed's batch date is its File date (owner, 1 Dec); a host feed's says "date" as before
    const what = f.spec.kind === "file" ? batchDateTerm("file").lower : "date";
    const missing = dates.filter((d) => d.state === "missing");
    if (missing.length) {
      add(f, {
        kind: "missing", dates: missing.map((d) => d.date), since: missing[0]!.due.toISOString(), action: "run",
        message: `${plural(missing.length, what)} past due and not loaded: ${missing.map((d) => d.date).join(", ")}.`,
      });
    }
    const failed = dates.filter((d) => d.state === "failed");
    if (failed.length) {
      add(f, {
        kind: "failed", dates: failed.map((d) => d.date), since: (failed[0]!.at ?? failed[0]!.due).toISOString(), action: "retry",
        message: `${plural(failed.length, what)} failed. ${failed.at(-1)!.message ?? "Open the date for the error."}`,
      });
    }
    const s = f.scheduler;
    if ((BAD_SCHEDULER_STATES as readonly SchedulerState[]).includes(s.state)) {
      add(f, {
        kind: s.state as ImportAttentionDto["kind"], since: s.since, message: s.message ?? "", runId: s.runId,
        dates: s.state === "lock_left" && s.lockDate ? [s.lockDate] : [], action: s.state === "stuck" || s.state === "lock_left" ? "release" : "open",
      });
    }
    // a file feed's file sent again after the day its date was loaded: left as loaded until someone runs the date
    const changed = dates.filter((d) => d.changedAt);
    if (changed.length) {
      const days = changed.map((d) => formatDate(appDayStart(d.date))).join(", ");
      add(f, {
        kind: "file_changed", dates: changed.map((d) => d.date), since: changed[0]!.changedAt!.toISOString(), action: "run",
        message: `The file of ${days} changed on the server after it was loaded; run the ${changed.length === 1 ? what : `${what}s`} to load the new version.`,
      });
    }
    const d1 = at(f, f.latest);
    if (d1?.state === "late" && d1.arrival) {
      add(f, { kind: "late", dates: [f.latest], since: d1.due.toISOString(), action: "open", message: `${f.latest} arrived at ${hhmm(d1.arrival)}, after its due time ${hhmm(d1.due)}.` });
    }
  }
  for (const c of connections.filter((x) => x.often)) {
    add(null, {
      kind: "refusals", target: c.target, since: c.lastRefusedAt, action: "open",
      message: `${DB_NAME[c.target]} refuses connections often: ${c.lastHour.refused} of ${plural(c.lastHour.attempts, "attempt")} in the last hour.`,
    });
  }
  return items.sort((a, b) => attentionOrder({ kind: a.kind, since: a.since, feedName: a.feed?.name ?? null }, { kind: b.kind, since: b.since, feedName: b.feed?.name ?? null }));
}

// ---- Connections (spec §6.9).

type Window = { attempts: number; refused: number };
const zero = (): Window => ({ attempts: 0, refused: 0 });

/**
 * Staging's, the DWH's and the file servers' connection attempts and refusals over the last hour, day and week, from
 * the import runs (refused_staging / refused_dwh / refused_file, plus one connection asked of staging per run, one of
 * the DWH per date a host feed's run read, one of a file server per date a file feed's run read) and the source pulls of
 * every space that connected to the same host and database (recon_pull_refusals: counts only; not the file servers).
 * The file servers are one row, there once a file feed exists: each file feed has its own, so no host is named.
 */
export async function connectionHealth(now: Date): Promise<ImportConnectionHealthDto[]> {
  const weekAgo = new Date(now.getTime() - 7 * 24 * HOUR);
  const [runs, dwh, fileFeeds] = await Promise.all([
    db.select({ startedAt: importRuns.startedAt, dates: importRuns.dates, refusedStaging: importRuns.refusedStaging, refusedDwh: importRuns.refusedDwh, refusedFile: importRuns.refusedFile, kind: importFeeds.kind })
      .from(importRuns).innerJoin(importFeeds, eq(importFeeds.id, importRuns.feedId)).where(and(gte(importRuns.startedAt, weekAgo), lte(importRuns.startedAt, now))),
    hostTarget(),
    db.select({ id: importFeeds.id }).from(importFeeds).where(eq(importFeeds.kind, "file")).limit(1),
  ]);
  const staging: DbTarget = stagingSet() ? stagingTarget() : { host: null, database: null };
  const files: DbTarget = { host: null, database: null };
  const targets = [{ target: "staging" as const, where: staging }, { target: "dwh" as const, where: dwh }, ...(fileFeeds.length ? [{ target: "file" as const, where: files }] : [])];
  // a staging database and a DWH that are one database (a test stand-in) would count each pull twice: the DWH's then has none
  const same = !!staging.host && sameTarget(staging, dwh);
  return Promise.all(targets.map(async ({ target, where }) => {
    const w = { lastHour: zero(), day: zero(), week: zero() };
    let last: Date | null = null;
    for (const r of runs) {
      const refused = target === "staging" ? r.refusedStaging : target === "dwh" ? r.refusedDwh : r.refusedFile;
      const asked = target === "staging" ? 1 : (target === "file") === (r.kind === "file") ? r.dates : 0;
      const age = now.getTime() - r.startedAt.getTime();
      for (const [win, ms] of [[w.lastHour, HOUR], [w.day, 24 * HOUR], [w.week, 7 * 24 * HOUR]] as const) {
        if (age <= ms) { win.attempts += asked + refused; win.refused += refused; }
      }
      if (refused > 0 && (!last || r.startedAt > last)) last = r.startedAt;
    }
    if (target !== "file" && !(target === "dwh" && same)) {
      const p = await pullRefusals(where, now);
      for (const [win, pw] of [[w.lastHour, p.lastHour], [w.day, p.day], [w.week, p.week]] as const) { win.attempts += pw.pulls + pw.refused; win.refused += pw.refused; }
      if (p.lastRefusedAt && (!last || p.lastRefusedAt > last)) last = p.lastRefusedAt;
    }
    return { target, host: where.host, database: where.database, ...w, lastRefusedAt: last?.toISOString() ?? null, often: refusedOften(w.lastHour) };
  }));
}

// ---- The endpoints.

/**
 * What the caller sees of Monitoring (owner, 10 Dec): with `import.view` (a Superadmin holds it) every feed, the
 * worker and the connections; with `monitoring.view` alone only the feeds that a recon of their own spaces reads
 * (derive.ts never widens space access), with neither the connections nor the feeds outside their recons.
 */
type Scope = { all: boolean; snap: Snapshot; derived: Derived };
async function scoped(ctx: Ctx, snap: Snapshot): Promise<Scope> {
  const derived = await derive(ctx, snap.feeds);
  if (seesEveryFeed(ctx.perms)) return { all: true, snap, derived };
  return { all: false, snap: { ...snap, feeds: snap.feeds.filter((f) => derived.reconsOf.get(f.id)?.length) }, derived };
}

/**
 * Feed `id` as the caller may watch it: anyone with `import.view` (the route's own read answers an unknown id); a
 * member with `monitoring.view` only a feed that a recon of their spaces reads, else 404 as for an unknown feed. For
 * the read-only details of a feed's page (a date, its history, runs and checks).
 */
export async function watchedFeed(ctx: Ctx, id: string): Promise<string> {
  if (seesEveryFeed(ctx.perms)) return id;
  const [f] = await db.select({ id: importFeeds.id, spec: importFeeds.spec }).from(importFeeds).where(eq(importFeeds.id, id));
  const table = (f?.spec as { table?: { name?: string } } | undefined)?.table?.name?.toLowerCase() ?? null;
  if (!f || !(await derive(ctx, [{ id, table }])).reconsOf.get(id)?.length) throw notFound("import feed");
  return id;
}

/** GET /v1/imports/monitoring. */
export async function monitoring(ctx: Ctx, now = new Date()): Promise<ImportMonitoringDto> {
  const { all, snap, derived } = await scoped(ctx, await snapshot(now));
  // the connections name hosts and databases: only for who sees every feed
  const connections = all ? await connectionHealth(now) : [];
  const summary = Object.fromEntries(DATE_STATES.map((s) => [s, 0])) as Record<DateState, number>;
  for (const f of snap.feeds) {
    const d = at(f, f.latest);
    if (d) summary[d.state]++;
  }
  // each feed counts at its own latest date (D-1, or today when due on its own File date): one date when they agree
  const latest = new Set(snap.feeds.map((f) => f.latest));
  return {
    now: now.toISOString(), date: latest.size === 1 ? [...latest][0]! : null, workerAlive: snap.workerAlive, feeds: snap.feeds.length, summary,
    attention: attention(snap, connections, derived), connections,
  };
}

/**
 * GET /v1/imports/issues (the Monitoring badge): how many Needs attention items there are, the same list Monitoring shows
 * the caller (every feed's, or those of their spaces' recons). 0 when staging isn't set up.
 */
export async function issues(ctx: Ctx, now = new Date()): Promise<ImportIssuesDto> {
  const snap = await snapshot(now, { days: MONITOR_DAYS }).catch((e: unknown) => {
    if ((e as { code?: string }).code === "invalid_state") return null;
    throw e;
  });
  if (!snap) return { count: 0 };
  const mine = await scoped(ctx, snap);
  return { count: attention(mine.snap, mine.all ? await connectionHealth(now) : [], null).length };
}

type Filters = Pick<ImportMonitorReconQuery, "q" | "state" | "scheduler" | "category">;
const has = <T extends string>(sel: readonly T[] | undefined, v: T | null) => !sel?.length || (v !== null && sel.includes(v));
const like = (q: string | undefined) => {
  const t = q?.trim().toLowerCase();
  return t ? (s: string | null | undefined) => !!s && s.toLowerCase().includes(t) : null;
};

/** A feed's latest date's state and scheduler state against the filters. */
const feedMatches = (f: ImportMonitorFeedDto, q: Pick<Filters, "state" | "scheduler">) => has(q.state, f.current.state) && has(q.scheduler, f.scheduler.state);

type Row = ImportMonitorReconDto & { rank: number };

/** Every recon the caller may see that reads a feed, with its feeds. */
async function reconRows(ctx: Ctx, now: Date): Promise<Row[]> {
  const { snap, derived } = await scoped(ctx, await snapshot(now));
  const recons = new Map<string, { recon: FeedRecon; feeds: ImportMonitorFeedDto[] }>();
  for (const f of snap.feeds) {
    const dto = feedDto(snap, f);
    for (const r of derived.reconsOf.get(f.id) ?? []) {
      const e = recons.get(r.id) ?? { recon: r, feeds: [] };
      e.feeds.push(dto);
      recons.set(r.id, e);
    }
  }
  return [...recons.values()].map(({ recon: r, feeds }) => {
    const state = worstState(feeds.map((f) => f.current.state)) ?? "waiting";
    return {
      id: r.id, name: r.name, space: r.space, category: r.category, categoryPosition: r.categoryPosition, state, rank: stateRank(state),
      ready: feeds.every((f) => f.current.state !== null && (ARRIVED_STATES as readonly DateState[]).includes(f.current.state)), feeds,
    };
  });
}

/** The rows `q` keeps, each filter but `skip`. */
function filtered(rows: Row[], q: Filters, skip?: "state" | "scheduler" | "category"): Row[] {
  const text = like(q.q);
  return rows.filter((r) => (!text || text(r.name) || text(r.category?.name) || r.feeds.some((f) => text(f.name)))
    && (skip === "category" || has(q.category, r.category?.id ?? UNCATEGORIZED))
    && (skip === "state" || !q.state?.length || r.feeds.some((f) => has(q.state, f.current.state)))
    && (skip === "scheduler" || !q.scheduler?.length || r.feeds.some((f) => has(q.scheduler, f.scheduler.state))));
}

/** Monitoring's order (IMPORT_MONITOR_RECON_SORTS): grouped by category; `worst` puts the group and the recon holding the worst state first. */
function ordered(rows: Row[], sort: string | undefined): Row[] {
  const s = sort ?? "worst";
  const key = s.replace(/^-/, "");
  const group = (r: Row) => r.category?.id ?? UNCATEGORIZED;
  const groupRank = new Map<string, number>();
  for (const r of rows) groupRank.set(group(r), Math.min(groupRank.get(group(r)) ?? Infinity, r.rank));
  const byPlace = (a: Row, b: Row) => (a.categoryPosition ?? Infinity) - (b.categoryPosition ?? Infinity);
  const out = [...rows].sort((a, b) => (key === "worst" ? groupRank.get(group(a))! - groupRank.get(group(b))! : 0)
    || byPlace(a, b) || (key === "worst" ? a.rank - b.rank : 0) || byCategoryThenName(a, b));
  return s.startsWith("-") ? out.reverse() : out;
}

/** GET /v1/imports/monitoring/recons: one page of recons (whole, with all their feeds). */
export async function reconPage(ctx: Ctx, q: ImportMonitorReconQuery, now = new Date()): Promise<Page<ImportMonitorReconDto>> {
  const rows = ordered(filtered(await reconRows(ctx, now), q), q.sort);
  const items = rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize).map(({ rank: _rank, ...r }) => r);
  return { items, total: rows.length, page: q.page, pageSize: q.pageSize };
}

/** GET /v1/imports/monitoring/recons/facets: per filter value, how many recons the list would show (its own filter left out). */
export async function reconFacets(ctx: Ctx, q: ImportMonitorReconQuery, now = new Date()): Promise<FacetsDto> {
  const rows = await reconRows(ctx, now);
  const count = (skip: "state" | "scheduler" | "category", values: (r: Row) => string[]) => {
    const out: Record<string, number> = {};
    for (const r of filtered(rows, q, skip)) for (const v of new Set(values(r))) out[v] = (out[v] ?? 0) + 1;
    return out;
  };
  return {
    category: count("category", (r) => [r.category?.id ?? UNCATEGORIZED]),
    state: count("state", (r) => r.feeds.map((f) => f.current.state).filter((s): s is DateState => s !== null)),
    scheduler: count("scheduler", (r) => r.feeds.map((f) => f.scheduler.state)),
  };
}

// ---- By feed (DEC-067): every feed, flat.

type FeedListRow = ImportMonitorFeedRowDto & { rank: number };
type FeedFilters = Pick<ImportMonitorFeedQuery, "q" | "state" | "scheduler" | "category">;

/** Every feed with its recons the caller may see (derive.ts) and, without one, why (`reach`). */
async function feedListRows(ctx: Ctx, now: Date): Promise<FeedListRow[]> {
  const { snap, derived } = await scoped(ctx, await snapshot(now));
  return snap.feeds.map((f) => {
    const dto = feedDto(snap, f);
    const recons = derived.reconsOf.get(f.id) ?? [];
    return {
      ...dto, recons: recons.map((r) => ({ id: r.id, name: r.name, space: r.space, category: r.category })),
      reach: recons.length ? "recons" : f.table && derived.readAnywhere.has(f.table) ? "hidden" : "unread",
      rank: stateRank(dto.current.state),
    } satisfies FeedListRow;
  });
}

/** The feeds `q` keeps, each filter but `skip`: a feed's category is any of its recons' (none = in no category filter). */
function feedsFiltered(rows: FeedListRow[], q: FeedFilters, skip?: "state" | "scheduler" | "category"): FeedListRow[] {
  const text = like(q.q);
  return rows.filter((f) => (!text || text(f.name) || f.recons.some((r) => text(r.name) || text(r.category?.name)))
    && (skip === "category" || !q.category?.length || f.recons.some((r) => q.category!.includes(r.category?.id ?? UNCATEGORIZED)))
    && (skip === "state" || has(q.state, f.current.state))
    && (skip === "scheduler" || has(q.scheduler, f.scheduler.state)));
}

const byFeedName = (a: FeedListRow, b: FeedListRow) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** GET /v1/imports/monitoring/by-feed: one page of feeds; `worst` (default) = the worst latest date first, then A–Z; `name` = A–Z. */
export async function feedListPage(ctx: Ctx, q: ImportMonitorFeedQuery, now = new Date()): Promise<Page<ImportMonitorFeedRowDto>> {
  const s = q.sort ?? "worst";
  const dir = s.startsWith("-") ? -1 : 1;
  // "-worst" = the best first, ties still A–Z; "-name" = Z–A
  const rows = feedsFiltered(await feedListRows(ctx, now), q)
    .sort(s.replace(/^-/, "") === "worst" ? (a, b) => dir * (a.rank - b.rank) || byFeedName(a, b) : (a, b) => dir * byFeedName(a, b));
  const items = rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize).map(({ rank: _rank, ...r }) => r);
  return { items, total: rows.length, page: q.page, pageSize: q.pageSize };
}

/** GET /v1/imports/monitoring/by-feed/facets: per filter value, how many feeds the list would show (its own filter left out). */
export async function feedListFacets(ctx: Ctx, q: ImportMonitorFeedQuery, now = new Date()): Promise<FacetsDto> {
  const rows = await feedListRows(ctx, now);
  const count = (skip: "state" | "scheduler" | "category", values: (r: FeedListRow) => string[]) => {
    const out: Record<string, number> = {};
    for (const r of feedsFiltered(rows, q, skip)) for (const v of new Set(values(r))) out[v] = (out[v] ?? 0) + 1;
    return out;
  };
  return {
    category: count("category", (r) => r.recons.map((x) => x.category?.id ?? UNCATEGORIZED)),
    state: count("state", (r) => (r.current.state ? [r.current.state] : [])),
    scheduler: count("scheduler", (r) => [r.scheduler.state]),
  };
}

/** GET /v1/imports/monitoring/feeds: the feeds no recon the caller may see reads, in two sections, by name. */
export async function sections(ctx: Ctx, q: ImportMonitorSectionQuery, now = new Date()): Promise<ImportMonitorSectionsDto> {
  // scoped to one's spaces: no feed is outside a recon one sees, so both sections are empty
  const { snap, derived } = await scoped(ctx, await snapshot(now));
  const text = like(q.q);
  const out: ImportMonitorSectionsDto = { hidden: [], unread: [] };
  for (const f of snap.feeds) {
    if (derived.reconsOf.get(f.id)?.length) continue;
    const dto = feedDto(snap, f);
    if ((text && !text(f.name)) || !feedMatches(dto, q)) continue;
    (f.table && derived.readAnywhere.has(f.table) ? out.hidden : out.unread).push(dto);
  }
  return out;
}

const MONTH_DAYS = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
const dayDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** GET /v1/imports/monitoring/feeds/:id: the feed, the recons the caller may see that read it, its month calendar. */
export async function feedMonitor(ctx: Ctx, id: string, q: ImportFeedMonitorQuery, now = new Date()): Promise<ImportFeedMonitorDto> {
  // a feed no recon of the caller's spaces reads doesn't exist for them (404, as an unknown id)
  const { snap, derived } = await scoped(ctx, await snapshot(now, { only: id }));
  const f = snap.feeds[0];
  if (!f) throw notFound("import feed");
  // the calendar stops at the feed's latest date (today for a feed due on its own File date)
  const month = q.month ?? f.latest.slice(0, 7);
  const first = `${month}-01`;
  const last = `${month}-${String(MONTH_DAYS(month)).padStart(2, "0")}`;
  const to = last < f.latest ? last : f.latest;
  const cal = to < first ? null : await snapshot(now, { only: id, to, days: dayDiff(first, to) + 1 });
  const [row] = await db.select({ id: importFeeds.id, kind: importFeeds.kind, spec: importFeeds.spec, tableState: importFeeds.tableState }).from(importFeeds).where(eq(importFeeds.id, id));
  const days: ImportCalendarDayDto[] = Array.from({ length: MONTH_DAYS(month) }, (_, i) => {
    const date = shiftDate(first, i);
    const d = cal?.feeds[0]?.dates.find((x) => x.date === date);
    return { date, state: d?.state ?? null, rows: d?.rows ?? null, at: d?.at?.toISOString() ?? null, message: d?.message ?? null };
  });
  const recons = derived.reconsOf.get(f.id) ?? [];
  return {
    now: now.toISOString(), date: f.latest, feed: feedDto(snap, f),
    recons: recons.map((r) => ({ id: r.id, name: r.name, space: r.space, category: r.category })),
    hidden: !recons.length && !!f.table && derived.readAnywhere.has(f.table), runBlocked: row ? await runBlocked(db, row) : null, month, days,
  };
}

