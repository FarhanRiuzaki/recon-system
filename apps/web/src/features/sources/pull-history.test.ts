import { describe, expect, it } from "vitest";
import type { SourcePullDto } from "@starterkit/shared/contracts/sources";
import { countsOf, rollbackImpact } from "./pull-history";

const pull = (id: string, o: Partial<SourcePullDto> = {}): SourcePullDto => ({
  id, startedAt: "2026-11-25T10:00:00.000Z", finishedAt: "2026-11-25T10:00:01.000Z", status: "new", rows: 3, added: 3, quarantined: 0, leftOut: 0, deleted: 0,
  watermark: null, error: null, rolledBackAt: null, rollback: "available", refused: 0, lookupSkipped: 0, ...o,
});

describe("what rolling back a pull removes (Pull history)", () => {
  it("the pull and every later one that stored rows, newest first in the list; earlier ones and rolled back ones stay out", () => {
    const pulls = [
      pull("p5", { added: 2, quarantined: 1 }),
      pull("p4", { status: "nothing_new", rows: 3, added: 0, rollback: null }), // its look back read again: stored nothing
      pull("p3", { added: 4 }),
      pull("p2", { rolledBackAt: "2026-11-25T09:00:00.000Z", rollback: null }),
      pull("p1", { added: 51 }),
    ];
    expect(rollbackImpact(pulls[2]!, pulls)).toEqual({ pulls: 2, records: 6, quarantined: 1, deleted: 0 });
    expect(rollbackImpact(pulls[4]!, pulls)).toEqual({ pulls: 3, records: 57, quarantined: 1, deleted: 0 });
    expect(rollbackImpact(pulls[0]!, pulls)).toEqual({ pulls: 1, records: 2, quarantined: 1, deleted: 0 });
  });
});
describe("rows deleted at the source (the version's Deleted rows)", () => {
  it("a pull that only deleted rows is covered by a rollback, and its summary says how many", () => {
    const pulls = [pull("p2", { added: 0, deleted: 2, rows: 2 }), pull("p1", { added: 5 })];
    expect(rollbackImpact(pulls[0]!, pulls)).toEqual({ pulls: 1, records: 0, quarantined: 0, deleted: 2 });
    expect(countsOf(pulls[0]!)).toBe("2 deleted · 2 rows read");
    expect(countsOf(pull("p3", { added: 1, deleted: 1, rows: 2 }))).toBe("+1 record · 1 deleted · 2 rows read");
  });
});
describe("rows a required lookup found no match for (spec 2026-12-01)", () => {
  it("are said in the summary only when there are some", () => {
    expect(countsOf(pull("p1", { added: 2, lookupSkipped: 3, rows: 5 }))).toBe("+2 records · 3 with no lookup match · 5 rows read");
    expect(countsOf(pull("p2", { added: 3, rows: 3 }))).toBe("+3 records · 3 rows read");
  });
});
