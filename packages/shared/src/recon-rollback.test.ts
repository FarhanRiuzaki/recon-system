import { describe, expect, it } from "vitest";
import { rerunRange, rollbackRuns, type RollbackRun } from "./recon-rollback";

const run = (id: string, from: string, carry: number | null, to = from): RollbackRun => ({ id, from, to, carry });
const ids = (runs: RollbackRun[]) => rollbackRuns(runs).map((r) => r.id);

describe("which runs a rollback undoes (owner, 8 Dec)", () => {
  it("only on its own day: the date's own runs, never another date's", () => {
    // 9 Dec run three times, then 10 and 11: rolling back 9's second run undoes it and 9's third only
    const runs = [run("9b", "2026-12-09", 0), run("9c", "2026-12-09", 0), run("10", "2026-12-10", 0), run("11", "2026-12-11", 0)];
    expect(ids(runs)).toEqual(["9b", "9c"]);
    expect(rerunRange(rollbackRuns(runs))).toEqual({ from: "2026-12-09", to: "2026-12-09" });
  });
  it("up to day + N: the runs whose carry over reads the date, and those reading theirs in turn", () => {
    // carry 1: 10 reads 9; 11 reads 10, which is undone, so it goes too; 13 reads 12 only and stands
    expect(ids([run("9", "2026-12-09", 1), run("10", "2026-12-10", 1), run("11", "2026-12-11", 1), run("13", "2026-12-13", 1)])).toEqual(["9", "10", "11"]);
    // carry 2 from 9: 11 reads 9; carry 0 on 10 reads 10 only, which nothing undone read
    expect(ids([run("9", "2026-12-09", 0), run("10", "2026-12-10", 0), run("11", "2026-12-11", 2)])).toEqual(["9", "11"]);
  });
  it("always: every later run of a date at or after it, and any whose dates it read; a run of an earlier date reads none of a later one", () => {
    expect(ids([run("9", "2026-12-09", null), run("10", "2026-12-10", null), run("20", "2026-12-20", 0)])).toEqual(["9", "10"]);
    // the run rolled back read every date before its own: a later run of 8 read some of what it changed
    expect(ids([run("9", "2026-12-09", null), run("8", "2026-12-08", 0)])).toEqual(["9", "8"]);
    // a run of 8 reads nothing of 9, whatever its carry over
    expect(ids([run("9", "2026-12-09", 0), run("8", "2026-12-08", null)])).toEqual(["9"]);
  });
  it("a run over several dates counts all of them; its rerun spans the runs undone", () => {
    const runs = [run("m", "2026-12-08", 0, "2026-12-10"), run("10", "2026-12-10", 0), run("11", "2026-12-11", 0)];
    expect(ids(runs)).toEqual(["m", "10"]);
    expect(rerunRange(rollbackRuns(runs))).toEqual({ from: "2026-12-08", to: "2026-12-10" });
    expect(rollbackRuns([])).toEqual([]);
  });
});
