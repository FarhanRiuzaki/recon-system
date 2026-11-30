import { describe, expect, it } from "vitest";
import { watchedRun } from "./monitoring-model";
import { queuedText } from "./run-dialog";

describe("a run of chosen dates", () => {
  it("the toast of a run queued says what it plans for the dates; a dry run's names no plan (it writes nothing)", () => {
    expect(queuedText("KAI host", { dates: ["2026-11-27", "2026-11-28", "2026-11-29"], dryRun: false, plan: [
      { date: "2026-11-27", plan: "load" }, { date: "2026-11-28", plan: "retry" }, { date: "2026-11-29", plan: "reread" },
    ] })).toBe("KAI host: queued a run of 3 MIS dates (1 to load, 1 failed, to load again, 1 to read again). It starts as soon as the worker is free; this page follows it until it ends.");
    expect(queuedText("KAI host", { dates: ["2026-11-29"], dryRun: true, plan: [{ date: "2026-11-29", plan: "retry" }] }))
      .toBe("KAI host: queued a dry run of 29 Nov. It starts as soon as the worker is free; this page follows it until it ends.");
  });
  it("a watch follows the run of its job, whatever the clocks say", () => {
    const runs = [{ id: "s", jobId: null }, { id: "other", jobId: "j2" }, { id: "mine", jobId: "j1" }];
    expect(watchedRun(runs, "j1")?.id).toBe("mine");
    expect(watchedRun(runs, "j9")).toBeUndefined();
    expect(watchedRun(undefined, "j1")).toBeUndefined();
  });
});
