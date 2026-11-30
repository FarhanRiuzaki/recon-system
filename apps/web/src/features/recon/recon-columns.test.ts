import { describe, expect, it } from "vitest";
import { reconCaption } from "./recon-columns";

describe("reconCaption: the list's second line says the recon's state as its chip does", () => {
  it("names the published version, else the open version's state", () => {
    // no code: a slug is a machine value (audit P10, §5.4)
    expect(reconCaption({ publishedVersion: 2, draftStatus: null })).toBe("Version 2");
    // a version waiting behind the live one says so, as the sources list does (owner, 22 Nov)
    expect(reconCaption({ publishedVersion: 2, draftStatus: "in_review" })).toBe("Version 2 · a new version in review");
    expect(reconCaption({ publishedVersion: 2, draftStatus: "draft" })).toBe("Version 2 · a new version drafted");
    expect(reconCaption({ publishedVersion: null, draftStatus: "in_review" })).toBe("In review");
    expect(reconCaption({ publishedVersion: null, draftStatus: "draft" })).toBe("Draft");
  });
});

import type { LiveReconDto, ReconRowDto } from "@starterkit/shared/contracts/recon";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { byCategoryColumns, keepCategoryChoice, reconColumns } from "./recon-columns";

describe("the recons list's live columns (owner, 22 Nov: as the sources list)", () => {
  const row: ReconRowDto = { id: "r1", spaceId: "s", code: "bifast", name: "BI-FAST", status: "active", publishedVersion: 1, draftStatus: null, category: null, createdAt: "2026-11-01T00:00:00.000Z" };
  const live: LiveReconDto = {
    id: "r1", name: "BI-FAST", sides: [{ label: "Core", sourceId: "a" }, { label: "Switch", sourceId: "b" }], schedule: { business_date_offset: 0, from: "00:00", to: "23:59", every_minutes: 2 },
    date: "2026-11-22", state: "open", runId: "x", runAt: null, lastSuccessAt: "2026-11-22T00:00:00.000Z", stale: false, alertedAt: null, running: null, openBreaks: 7,
    day: { date: "2026-11-22", passes: { 1: { matched: 90, suggested: 4, broken: 0, brokenRefs: 0 } }, open: { a: 6, b: 2 }, breaks: { a: 0, b: 0 }, items: { a: 100, b: 98 }, closed: false },
  };
  const health = (state: "healthy" | "down") => ({ state, businessDate: "2026-11-22", lagSeconds: null, completeThrough: null, reason: null, missingDate: null, lastError: null, lastReadAt: null });
  const index = { recons: new Map([["r1", live]]), sources: new Map([["a", { id: "a", name: "Core banking", kind: "db_watermark" as const, health: health("healthy"), rowsToday: 100 }], ["b", { id: "b", name: "Switch settle", kind: "file_inbox" as const, health: health("down"), rowsToday: 98 }]]) };
  const cell = (key: string, l: typeof index | null = index) => renderToStaticMarkup(createElement("div", null, reconColumns("s", l).find((c) => c.key === key)!.cell(row)));
  it("the sources with a bad one named, how often it runs, the day, match rate, waiting and open breaks", () => {
    expect(cell("sides")).toContain("Core banking");
    expect(cell("sides")).toContain("Down");
    // a database apart from a file at a glance (owner, 22 Nov), its word for a screen reader
    expect(cell("sides")).toContain("Database");
    expect(cell("sides")).toContain("File");
    expect(cell("schedule")).toContain("Every 2 min");
    expect(cell("today")).toContain("Source down");
    expect(cell("rate")).toContain("90%");
    expect(cell("waiting")).toContain("4 suggested");
    expect(cell("breaks")).toContain("7");
  });
  it("a dash while Today loads or for a recon without an approved version", () => {
    for (const k of ["sides", "schedule", "today", "lastRun", "rate", "waiting", "breaks"]) expect(cell(k, null)).toContain("—");
  });
});

describe("the recons list's column set (audit §5.4)", () => {
  it("seven shown at 1440 in order, as before recon categories (owner, 30 Nov); category, waiting, runs and created start hidden; no header info buttons", () => {
    const cols = reconColumns("s", null);
    expect(cols.filter((c) => !c.defaultHidden).map((c) => c.key)).toEqual(["name", "state", "sides", "today", "rate", "breaks", "lastRun"]);
    expect(cols.filter((c) => c.defaultHidden).map((c) => c.key)).toEqual(["category", "schedule", "waiting", "createdAt"]);
    expect(cols.some((c) => c.help)).toBe(false);
  });
  it("By category shows the Category column whatever the viewer chose; off, the columns are the defaults", () => {
    const cols = reconColumns("s", null);
    expect(byCategoryColumns(cols, false)).toBe(cols);
    const on = byCategoryColumns(cols, true);
    expect(on.filter((c) => !c.defaultHidden).map((c) => c.key)).toEqual(["name", "category", "state", "sides", "today", "rate", "breaks", "lastRun"]);
    expect(on.find((c) => c.key === "category")?.hideable).toBe(false);
  });
  it("a column choice made while By category is on keeps Category as the viewer had it", () => {
    expect(keepCategoryChoice({ shown: ["createdAt"], hidden: ["rate"] }, undefined)).toEqual({ shown: ["createdAt"], hidden: ["rate"] });
    expect(keepCategoryChoice(null, undefined)).toBeNull();
    expect(keepCategoryChoice({ shown: ["category"], hidden: [] }, undefined)).toBeNull();
    expect(keepCategoryChoice(null, { shown: ["category"], hidden: [] })).toEqual({ shown: ["category"], hidden: [] });
  });
});
