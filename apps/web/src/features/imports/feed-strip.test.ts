import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FeedStrip, Punctuality } from "./feed-strip";

describe("FeedStrip", () => {
  const strip = [{ date: "2026-11-27", state: null }, { date: "2026-11-28", state: "missing" as const }, { date: "2026-11-29", state: "imported" as const }];
  const html = renderToStaticMarkup(h(FeedStrip, { strip, kind: "db_host" }));
  it("is one image whose name says the dates in words", () => {
    expect(html).toMatch(/^<span role="img" aria-label="Last 3 MIS dates: 1 imported, 1 missing, 1 before its first MIS date. 29 Nov: Imported."/);
  });
  it("draws a tick per date whose height and fill name its state, in its status mark, with its date and state as a title", () => {
    const ticks = [...html.matchAll(/<span aria-hidden="true" title="([^"]*)"(?: data-tick="(\w+)")? class="([^"]*)"(?: style="([^"]*)")?><\/span>/g)];
    expect(ticks.map((t) => t[1])).toEqual(["27 Nov: before its first MIS date", "28 Nov: Missing", "29 Nov: Imported"]);
    // a file feed's dates are File dates; a list of both kinds says "date"
    expect(renderToStaticMarkup(h(FeedStrip, { strip, kind: "file" }))).toContain('aria-label="Last 3 file dates: 1 imported, 1 missing, 1 before its first file date.');
    expect(renderToStaticMarkup(h(FeedStrip, { strip }))).toContain('aria-label="Last 3 dates:');
    expect(ticks[0]![3]).toContain("h-px");
    // Missing: full and hollow (its border in the down mark); Imported: full and solid
    expect([ticks[1]![2], ticks[1]![3]!.split(" ").filter((c) => /^(h-|border$)/.test(c)), ticks[1]![4]]).toEqual(["missing", ["h-4", "border"], "border-color:var(--down-mark)"]);
    expect([ticks[2]![2], ticks[2]![3]!.split(" ").filter((c) => /^(h-|border$)/.test(c)), ticks[2]![4]]).toEqual(["imported", ["h-4"], "background-color:var(--healthy-mark)"]);
  });
});

describe("Punctuality", () => {
  it("the share, its basis and the median; before any date is judged, says so", () => {
    expect(renderToStaticMarkup(h(Punctuality, { p: { counted: 30, onTime: 27, share: 0.9, medianMinutes: 460 }, inline: true }))).toBe('<span>90% on time <span class="text-fg-3">· Median 07:40</span></span>');
    expect(renderToStaticMarkup(h(Punctuality, { p: { counted: 0, onTime: 0, share: null, medianMinutes: null } }))).toContain("Not judged yet");
  });
});
