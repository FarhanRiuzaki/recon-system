import { describe, expect, it } from "bun:test";
import { CONCURRENCY, QUEUES, WORKER_GROUPS, workerPlan } from "../../jobs";

const all = Object.values(QUEUES);

describe("a worker's queues (WORKER_QUEUES, owner 4 Dec 2026: one worker per group)", () => {
  it("every queue is in exactly one group, so the four group workers together take every queue once", () => {
    const grouped = Object.values(WORKER_GROUPS).flat();
    expect([...grouped].sort()).toEqual([...all].sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  it("empty takes every queue at the default concurrency (one worker for all, as dev and tests run it)", () => {
    expect(workerPlan("", "")).toEqual({ queues: all, concurrency: CONCURRENCY });
    expect(workerPlan(" , ", "").queues).toEqual(all);
  });

  it("a group takes its queues; groups and queue names mix, each queue once", () => {
    expect(workerPlan("files", "").queues.sort()).toEqual([...WORKER_GROUPS.files].sort());
    expect(workerPlan("recon, reports.make", "").queues.sort()).toEqual([...WORKER_GROUPS.recon, QUEUES.reportsMake].sort());
    expect(workerPlan("files,imports.run", "").queues).toHaveLength(WORKER_GROUPS.files.length);
  });

  it("WORKER_CONCURRENCY overrides a queue's jobs at once; the rest keep CONCURRENCY", () => {
    const p = workerPlan("files", "imports.run=3, ingest.file = 1");
    expect(p.concurrency["imports.run"]).toBe(3);
    expect(p.concurrency["ingest.file"]).toBe(1);
    expect(p.concurrency["recon.tick"]).toBe(CONCURRENCY["recon.tick"]);
  });

  it("a word it can't read stops the worker at start, naming the key and the word", () => {
    expect(() => workerPlan("file", "")).toThrow('WORKER_QUEUES: "file" is neither a group');
    for (const bad of ["imports.run", "imports.run=0", "imports.run=33", "nope=2", "imports.run=x"]) {
      expect(() => workerPlan("", bad)).toThrow(`WORKER_CONCURRENCY: "${bad}"`);
    }
  });
});
