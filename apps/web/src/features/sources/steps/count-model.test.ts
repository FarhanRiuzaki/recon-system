// Count all rows' funnel model (count-model.ts): the steps in the pipeline's order with what each took away, the
// sentence, and a running count's progress.
import { describe, expect, it } from "vitest";
import type { SourceFunnelDto } from "@starterkit/shared/contracts/sources";
import { countProgress, counting, funnelSentence, funnelSteps } from "./count-model";

const funnel = (o: Partial<SourceFunnelDto> = {}): SourceFunnelDto => ({
  table: { name: "dbo.stg_txn", rows: 5000 }, tableNote: null, query: 3400, dated: null, deleted: 0, leftBefore: 0,
  lookups: [{ name: "lookup_1", skipped: 1200 }, { name: "lookup_2", skipped: 900 }], leftAfter: 0, quarantined: 0, kept: 1300, ...o,
});
const brief = (f: SourceFunnelDto) => funnelSteps(f).map((s) => [s.label, s.value, s.drop, s.caption]);

describe("funnelSteps", () => {
  it("rows in the table → after the query → after each lookup → kept, each with the drop from the step before", () => {
    expect(brief(funnel())).toEqual([
      ["Rows in the table", 5000, null, "dbo.stg_txn"],
      ["After the query", 3400, 1600, "−1,600 by its WHERE"],
      ["After lookup_1", 2200, 1200, "−1,200 without a match"],
      ["After lookup_2", 1300, 900, "−900 without a match"],
      ["Kept", 1300, 0, "None quarantined"],
    ]);
    expect(funnelSteps(funnel()).map((s) => s.share)).toEqual([1, 0.68, 0.44, 0.26, 0.26]);
  });

  it("deleted rows, Rows to load before and after the lookups and quarantined rows show where they occur", () => {
    const f = funnel({ deleted: 10, leftBefore: 90, lookups: [{ name: "auth", skipped: 0 }], leftAfter: 300, quarantined: 5, kept: 2995 });
    expect(brief(f)).toEqual([
      ["Rows in the table", 5000, null, "dbo.stg_txn"],
      ["After the query", 3400, 1600, "−1,600 by its WHERE"],
      ["After rows deleted at the source", 3390, 10, "−10 deleted at the source"],
      ["After Rows to load", 3300, 90, "−90 left out"],
      ["After auth", 3300, 0, "None without a match"],
      ["After Rows to load on lookup values", 3000, 300, "−300 left out"],
      ["Kept", 2995, 5, "−5 quarantined"],
    ]);
  });

  it("table mode has no query step; a table that can't be told is left out; one business date is a step of its own", () => {
    expect(brief(funnel({ query: null, table: { name: "t", rows: 3 }, lookups: [], kept: 3 }))).toEqual([["Rows in the table", 3, null, "t"], ["Kept", 3, 0, "None quarantined"]]);
    expect(brief(funnel({ table: null, tableNote: "The query joins more than one table, so the table it reads can't be told." }))[0]).toEqual(["After the query", 3400, null, "The source's own query"]);
    const dated = funnel({ query: null, dated: { date: "2026-11-02", rows: 2000 }, lookups: [{ name: "auth", skipped: 500 }], kept: 1500 });
    expect(brief(dated)).toEqual([
      ["Rows in the table", 5000, null, "dbo.stg_txn"], ["On 2 Nov", 2000, 3000, "−3,000 of other dates"], ["After auth", 1500, 500, "−500 without a match"], ["Kept", 1500, 0, "None quarantined"],
    ]);
  });

  it("an empty source: every step 0, no share", () => {
    expect(funnelSteps(funnel({ table: { name: "t", rows: 0 }, query: 0, lookups: [], kept: 0 })).map((s) => s.share)).toEqual([0, 0, 0]);
  });
});

describe("funnelSentence", () => {
  it("how many of the rows read would be loaded, with the share", () => {
    expect(funnelSentence(funnel())).toBe("1,300 of the 3,400 rows the query gives would be loaded (38%)");
    expect(funnelSentence(funnel({ query: null, lookups: [], kept: 5000 }))).toBe("5,000 of the 5,000 rows in the table would be loaded (100%)");
    expect(funnelSentence(funnel({ dated: { date: "2026-11-02", rows: 1 }, lookups: [], kept: 1 }))).toBe("1 of the 1 row of business date 2 Nov would be loaded (100%)");
    expect(funnelSentence(funnel({ query: 0, lookups: [], kept: 0 }))).toBe("No row was there to count, so nothing would be loaded");
  });
});

describe("countProgress", () => {
  it("waiting, counting the table and the query, then rows read of the query's", () => {
    expect(countProgress({ status: "queued", rowsDone: 0, rowsTotal: null })).toEqual({ text: "Waiting for the worker", value: null, max: 1 });
    expect(countProgress({ status: "running", rowsDone: 0, rowsTotal: null }).text).toBe("Counting the table and the query");
    expect(countProgress({ status: "running", rowsDone: 1500, rowsTotal: 3400 })).toEqual({ text: "1,500 of 3,400 rows read", value: 1500, max: 3400 });
    expect([counting({ status: "queued" }), counting({ status: "running" }), counting({ status: "done" }), counting(null)]).toEqual([true, true, false, false]);
  });
});
