import { describe, expect, it } from "vitest";
import type { ImportAttentionDto, ImportCalendarDayDto } from "@starterkit/shared/contracts/imports";
import { appDayStart } from "@starterkit/ui/lib/format";
import { batchDateTerm } from "@starterkit/shared/import-files";
import { readyText, reconGroup } from "./monitor-recons";
import { arrivalText, attentionHref, clockText, datesLabel, dueAfter, MIXED_TERM, datesOf, dayBlock, dayNote, monitorFeedHref, monthNav, monthWeeks, pathParts, pickDays, planOf, punctualityText, shiftMonth, stripText, summaryText, summaryTitle } from "./monitoring-model";
import { completeText } from "./attention-panel";

const F = { id: "f1", name: "GL balances" };
const item = (a: Partial<ImportAttentionDto>): ImportAttentionDto => ({
  kind: "missing", feed: F, path: { category: "Treasury", recon: "Nostro daily", moreRecons: 0, feed: "GL balances" },
  dates: [], since: "2026-11-30T01:00:00.000Z", message: "m", action: "open", runId: null, target: null, ...a,
});

describe("attentionHref: where a Needs attention item leads (the panel only points)", () => {
  it("missing, failed and late dates: the feed's page with them chosen on its calendar", () => {
    expect(attentionHref(item({ action: "run", dates: ["2026-11-27", "2026-11-29"] }))).toBe("/imports/monitoring/f1?dates=2026-11-27%2C2026-11-29");
    expect(attentionHref(item({ kind: "failed", action: "retry", dates: ["2026-11-29"] }))).toBe("/imports/monitoring/f1?dates=2026-11-29");
    expect(attentionHref(item({ kind: "late", action: "open", dates: ["2026-11-29"] }))).toBe("/imports/monitoring/f1?dates=2026-11-29");
  });
  it("a stuck run: the feed's Runs log (Release is in its menu); a held lock or a scheduler issue: the feed's page", () => {
    expect(attentionHref(item({ kind: "stuck", action: "release", runId: "r1" }))).toBe("/imports/monitoring/f1#logs");
    expect(attentionHref(item({ kind: "lock_left", action: "release", dates: ["2026-11-29"] }))).toBe(monitorFeedHref("f1"));
    expect(attentionHref(item({ kind: "connection_failing", action: "open" }))).toBe(monitorFeedHref("f1"));
  });
  it("a database's refusals: the Connections panel; the worker: nowhere (the item says what to check)", () => {
    expect(attentionHref(item({ kind: "refusals", feed: null, action: "open", target: "staging" }))).toBe("#connections");
    expect(attentionHref(item({ kind: "worker_down", feed: null, action: "open" }))).toBeNull();
  });
  it("datesOf reads the page's ?dates= once: real-looking dates only, at most 62", () => {
    expect(datesOf("2026-11-27,x,2026-11-29")).toEqual(["2026-11-27", "2026-11-29"]);
    expect(datesOf(null)).toEqual([]);
  });
});

describe("running dates: each date's plan from its state, the choice on a feed's calendar", () => {
  it("planOf: failed = retry; imported, late and rerun = revise; anything not loaded = load", () => {
    expect(([null, "waiting", "not_ready", "missing", "failed", "imported", "late", "rerun"] as const).map(planOf))
      .toEqual(["load", "load", "load", "load", "retry", "revise", "revise", "revise"]);
    expect([datesLabel([{ date: "2026-11-29" }]), datesLabel([{ date: "2026-11-28" }, { date: "2026-11-29" }])]).toEqual(["29 Nov", "2 MIS dates"]);
  });
  it("dayBlock: not due after yesterday, nothing before the first MIS date, a held batch released first; a day a recon signed off is choosable (owner, 2 Dec)", () => {
    expect(dayBlock({ date: "2026-11-30", state: null }, "2026-11-29", null)).toBe("Not due yet: 29 Nov is the newest MIS date.");
    expect(dayBlock({ date: "2026-11-01", state: null }, "2026-11-29", null)).toBe("Before the feed's first MIS date.");
    expect(dayBlock({ date: "2026-11-20", state: "missing" }, "2026-11-29", "2026-11-20")).toContain("Release it");
    expect(dayBlock({ date: "2026-11-20", state: "imported" }, "2026-11-29", null)).toBeNull();
  });
  it("pickDays: a press toggles a day; Shift chooses every choosable day from the last pressed; other months stay", () => {
    const days = ["01", "02", "03", "04", "05"].map((d, i) => ({ date: `2026-11-${d}`, state: i === 0 ? null : ("missing" as const) }));
    const ok = (x: { state: unknown }) => x.state !== null;
    const keep = new Map([["2026-10-31", "failed" as const]]);
    let s = pickDays(keep, days, "2026-11-02", null, false, ok);
    expect([...s.keys()]).toEqual(["2026-10-31", "2026-11-02"]);
    s = pickDays(s, days, "2026-11-05", "2026-11-02", true, ok);
    expect([...s.keys()].sort()).toEqual(["2026-10-31", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"]);
    s = pickDays(s, days, "2026-11-03", "2026-11-05", false, ok);
    expect(s.has("2026-11-03")).toBe(false);
    // a range over a day that can't run leaves it out; a press on one does nothing
    expect(pickDays(new Map(), days, "2026-11-01", null, false, ok).size).toBe(0);
    expect([...pickDays(new Map(), days, "2026-11-01", "2026-11-03", true, ok).keys()]).toEqual(["2026-11-02", "2026-11-03"]);
  });
});

describe("pathParts: Category › Recon › Feed as the viewer may see it", () => {
  it("the whole path; more recons counted on the recon; no category = Uncategorized", () => {
    expect(pathParts({ category: "Treasury", recon: "Nostro daily", moreRecons: 0, feed: "GL" })).toEqual(["Treasury", "Nostro daily", "GL"]);
    expect(pathParts({ category: null, recon: "Nostro daily", moreRecons: 2, feed: "GL" })).toEqual(["Uncategorized", "Nostro daily and 2 more", "GL"]);
  });
  it("no recon the viewer sees: the feed alone; no feed: nothing", () => {
    expect(pathParts({ category: null, recon: null, moreRecons: 0, feed: "GL" })).toEqual(["GL"]);
    expect(pathParts({ category: null, recon: null, moreRecons: 0, feed: null })).toEqual([]);
  });
});

describe("stripText: the strip's text alternative", () => {
  it("counts by state in the states' order, the dates before the first MIS date, then the newest date's state", () => {
    const strip = [
      { date: "2026-11-25", state: null }, { date: "2026-11-26", state: "imported" as const }, { date: "2026-11-27", state: "missing" as const },
      { date: "2026-11-28", state: "imported" as const }, { date: "2026-11-29", state: "late" as const },
    ];
    expect(stripText(strip)).toBe("Last 5 MIS dates: 2 imported, 1 late, 1 missing, 1 before its first MIS date. 29 Nov: Late.");
  });
  it("a strip of dates before the start says none", () => {
    expect(stripText([{ date: "2026-11-29", state: null }])).toBe("Last 1 MIS date: 1 before its first MIS date.");
  });
});

describe("punctuality: minutes after 00:00 on the day after the MIS date", () => {
  it("clockText: a time of day, and how many days later past 24 hours", () => {
    expect([clockText(0), clockText(460), clockText(1439), clockText(1440), clockText(1505), clockText(2 * 1440 + 30)])
      .toEqual(["00:00", "07:40", "23:59", "00:00, a day later", "01:05, a day later", "00:30, 2 days later"]);
  });
  it("punctualityText: the share on time, its basis and the median; nothing judged yet = null", () => {
    expect(punctualityText({ counted: 30, onTime: 27, share: 0.9, medianMinutes: 1500 })).toEqual({ share: "90% on time", basis: "27 of 30 MIS dates", median: "Median 01:00, a day later" });
    expect(punctualityText({ counted: 2, onTime: 0, share: 0, medianMinutes: null })?.median).toBe("No arrival yet");
    expect(punctualityText({ counted: 0, onTime: 0, share: null, medianMinutes: null })).toBeNull();
  });
});

describe("arrivalText: a feed's last arrival as the date and clock time (WIB)", () => {
  // 00:00 WIB of 2 Dec = 1 Dec 17:00 UTC
  it("always the short date with the time, today too; the date is WIB's", () => {
    expect(arrivalText("2026-12-02T02:42:00.000Z")).toBe("2 Dec, 09:42");
    expect(arrivalText("2026-12-01T17:00:00.000Z")).toBe("2 Dec, 00:00");
    expect(arrivalText("2026-12-01T16:59:00.000Z")).toBe("1 Dec, 23:59");
    expect(arrivalText("2026-12-01T02:42:00.000Z")).toBe("1 Dec, 09:42");
  });
});

describe("the month calendar", () => {
  const days = (month: string, n: number, state: ImportCalendarDayDto["state"] = "imported"): ImportCalendarDayDto[] =>
    Array.from({ length: n }, (_, i) => ({ date: `${month}-${String(i + 1).padStart(2, "0")}`, state, rows: null, at: null, message: null }));
  it("shiftMonth crosses years", () => {
    expect([shiftMonth("2026-01", -1), shiftMonth("2026-12", 1), shiftMonth("2026-11", 0)]).toEqual(["2025-12", "2027-01", "2026-11"]);
  });
  it("monthWeeks: Monday first, padded to whole weeks", () => {
    // 1 Nov 2026 is a Sunday: six empty days before it
    const w = monthWeeks(days("2026-11", 30));
    expect(w.map((x) => x.length)).toEqual([7, 7, 7, 7, 7, 7]);
    expect(w[0]!.slice(0, 6).every((x) => x === null)).toBe(true);
    expect(w[0]![6]!.date).toBe("2026-11-01");
    expect(w[5]![0]!.date).toBe("2026-11-30");
    expect(w[5]!.slice(1).every((x) => x === null)).toBe(true);
  });
  it("monthNav: no month past D-1's; none before the feed started", () => {
    expect(monthNav("2026-11", "2026-11-29", days("2026-11", 30))).toEqual({ prev: { month: "2026-10", reason: null }, next: { month: "2026-12", reason: "29 Nov is the newest MIS date." } });
    expect(monthNav("2026-10", "2026-11-29", days("2026-10", 31, null)).prev.reason).toBe("The feed's first MIS date is later than this month.");
    expect(monthNav("2026-10", "2026-11-29", days("2026-10", 31)).next.reason).toBeNull();
  });
  it("dayNote: rows and arrival, or the time it was looked at", () => {
    const iso = new Date(appDayStart("2026-11-30") + 7 * 3_600_000 + 12 * 60_000).toISOString();
    expect(dayNote({ rows: 1200, at: iso })).toBe("1,200 rows, 07:12");
    expect(dayNote({ rows: null, at: iso })).toBe("07:12");
    expect(dayNote({ rows: null, at: null })).toBeNull();
  });
});

describe("the recons table", () => {
  it("groups by category, Uncategorized under one key", () => {
    expect(reconGroup({ category: { id: "c1", name: "Treasury" } })).toEqual({ key: "c1", label: "Treasury" });
    expect(reconGroup({ category: null })).toEqual({ key: "none", label: "Uncategorized" });
  });
  it("ready, or how many feeds arrived (late counts as arrived)", () => {
    const feed = (state: string | null) => ({ current: { state } }) as never;
    expect(readyText({ ready: true, feeds: [feed("imported")] })).toBe("Ready");
    expect(readyText({ ready: false, feeds: [feed("imported"), feed("late"), feed("missing"), feed(null)] })).toBe("2 of 4 feeds arrived");
  });
});


describe("a feed's batch date in words (owner, 1 Dec: a host feed's MIS date, a file feed's File date, a mixed list's date)", () => {
  const file = batchDateTerm("file");
  it("calendar, run and punctuality texts take the feed's term", () => {
    expect(datesLabel([{ date: "2026-11-28" }, { date: "2026-11-29" }], file)).toBe("2 file dates");
    expect(datesLabel([{ date: "2026-11-28" }, { date: "2026-11-29" }])).toBe("2 MIS dates");
    expect(dayBlock({ date: "2026-12-05", state: null }, "2026-11-30", null, file)).toBe("Not due yet: 30 Nov is the newest file date.");
    expect(clockText(-30, file)).toBe("23:30 on the file date");
    expect(punctualityText({ counted: 30, onTime: 27, share: 0.9, medianMinutes: 460 }, MIXED_TERM)!.basis).toBe("27 of 30 dates");
  });

  it("when a date is due, from its due instant: the next day, the same day, days later", () => {
    expect(dueAfter("2026-11-29", "2026-11-30T08:00:00.000Z", file)).toBe("the day after the file date");
    expect(dueAfter("2026-11-29", "2026-11-29T08:00:00.000Z", file)).toBe("on the file date");
    expect(dueAfter("2026-11-29", "2026-12-01T08:00:00.000Z")).toBe("2 days after the MIS date");
  });
});

describe("due day 0 (owner, 2 Dec): a file feed watched up to today", () => {
  const file = batchDateTerm("file");
  it("the calendar: today (the feed's newest date, the API's `date`) is choosable, tomorrow not due yet; a host feed's newest stays yesterday", () => {
    const today = "2026-12-02";
    expect(dayBlock({ date: today, state: "waiting" }, today, null, file)).toBeNull();
    expect(dayBlock({ date: "2026-12-03", state: null }, today, null, file)).toBe("Not due yet: 2 Dec is the newest file date.");
    expect(dayBlock({ date: today, state: null }, "2026-12-01", null)).toBe("Not due yet: 1 Dec is the newest MIS date.");
    expect(monthNav("2026-12", today, [], file).next.reason).toBe("2 Dec is the newest file date.");
    expect(dueAfter(today, "2026-12-02T02:30:00.000Z", file)).toBe("on the file date");
  });
  it("the summary: one date names it; feeds whose latest dates differ are counted at their own and say so", () => {
    const summary = { waiting: 1, not_ready: 0, imported: 3, late: 0, missing: 0, failed: 0, rerun: 0 };
    expect([summaryTitle("2026-12-01"), summaryTitle(null)]).toEqual(["Date 1 Dec", "Latest dates"]);
    expect(summaryText(null)).toContain("today's for a file feed");
    expect(completeText({ summary, date: null })).toBe("3 of 4 feeds are complete for their latest dates; the others aren't due yet.");
    expect(completeText({ summary: { ...summary, waiting: 0 }, date: null })).toBe("All 3 feeds are complete for their latest dates.");
    expect(completeText({ summary: { ...summary, waiting: 0 }, date: "2026-12-01" })).toBe("All 3 feeds are complete for 1 Dec.");
    expect(completeText({ summary: { ...summary, waiting: 0, imported: 0 }, date: null })).toBe("No feed is due yet.");
  });
});
