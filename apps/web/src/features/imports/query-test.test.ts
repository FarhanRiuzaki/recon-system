// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImportDbFeedSpec, ImportPreviewDto } from "@starterkit/shared/contracts/imports";
import { TooltipProvider } from "@starterkit/ui/ui/tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
const calls: { url: string; body?: string }[] = [];
let connection: "saved" | "none" = "saved";
let preview: () => ImportPreviewDto = () => READY;
vi.mock("@/lib/client/api", () => ({
  ApiError: FakeApiError,
  api: async (url: string, init?: { body?: string }) => {
    calls.push({ url, body: init?.body });
    if (url === "/api/imports/connections/host") {
      if (connection === "none") throw new FakeApiError(404, "not_found", "The host connection was not found.");
      return { id: "c1", host: "dwh.bank.local", port: 1433 };
    }
    if (connection === "none") throw new FakeApiError(409, "invalid_state", "Some wording that may change.");
    return preview();
  },
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isNotFound: (e: unknown) => e instanceof FakeApiError && e.status === 404,
}));
const { QueryTest, testBlock, testKey } = await import("./query-test");

const READY: ImportPreviewDto = {
  ready: true, columns: ["ACCT", "AMT"], rows: [{ ACCT: "1", AMT: "10" }, { ACCT: "2", AMT: null }], total: 2, capped: false,
  hash: "abcdef0123456789", mapped: [], unmapped: [],
};
const spec = (query: string, more: { id: string; name: string; query: string }[] = []) =>
  ({ queries: [{ id: "q1", name: "Query 1", query }, ...more], readinessQuery: "SELECT 1" }) as unknown as ImportDbFeedSpec;

let root: Root | null = null;
let qc: QueryClient;
const render = (props: Record<string, unknown>) =>
  act(async () => root!.render(h(QueryClientProvider, { client: qc }, h(TooltipProvider, null, h(QueryTest, { id: "t", ...props })))));
async function mount(props: Record<string, unknown>) {
  document.body.innerHTML = `<div id="root"></div>`;
  root = createRoot(document.getElementById("root")!);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await render(props);
  await settle();
}
const settle = () => act(() => new Promise((r) => setTimeout(r, 10)));
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!;
const status = () => document.querySelector('[role="status"]');
const table = () => document.querySelector('table[aria-label="Query rows"]');

beforeEach(() => { calls.length = 0; connection = "saved"; preview = () => READY; });
afterEach(async () => { await act(async () => root?.unmount()); root = null; });

describe("testKey and testBlock", () => {
  it("a result belongs to its date, spec and mode; the saved feed's id counts only without a spec", () => {
    const a = testKey({ date: "2026-11-01", spec: spec("SELECT a") });
    expect(testKey({ date: "2026-11-01", spec: spec("SELECT a") })).toBe(a);
    expect(testKey({ date: "2026-11-02", spec: spec("SELECT a") })).not.toBe(a);
    expect(testKey({ date: "2026-11-01", spec: spec("SELECT b") })).not.toBe(a);
    expect(testKey({ date: "2026-11-01", spec: spec("SELECT a"), mapped: true })).not.toBe(a);
    expect(testKey({ date: "2026-11-01", spec: spec("SELECT a"), feedId: "f1" })).toBe(a);
    expect(testKey({ date: "2026-11-01", feedId: "f1" })).not.toBe(testKey({ date: "2026-11-01", feedId: "f2" }));
    // each query card's test is its own
    expect(testKey({ date: "2026-11-01", feedId: "f1", queryId: "q1" })).not.toBe(testKey({ date: "2026-11-01", feedId: "f1", queryId: "q2" }));
  });

  it("says why Test can't run: no host connection, a query missing, no date", () => {
    expect(testBlock({ date: "2026-11-01", spec: spec("SELECT a"), noConnection: true })).toBe("Set the host connection first.");
    expect(testBlock({ date: "2026-11-01", spec: spec(" "), noConnection: false })).toBe("Write the query and the readiness query first.");
    expect(testBlock({ date: "", feedId: "f1", noConnection: false })).toBe("Pick a MIS date first.");
    expect(testBlock({ date: "2026-11-01", feedId: "f1", noConnection: false })).toBeNull();
    expect(testBlock({ date: "2026-11-01", noConnection: false })).toBe("Write the query first.");
    // the card tested is the one whose query counts
    const two = spec("SELECT a", [{ id: "q2", name: "Query 2", query: "" }]);
    expect(testBlock({ date: "2026-11-01", spec: two, queryId: "q1", noConnection: false })).toBeNull();
    expect(testBlock({ date: "2026-11-01", spec: two, queryId: "q2", noConnection: false })).toBe("Write the query and the readiness query first.");
  });
});

describe("QueryTest", () => {
  it("keeps its status region in the DOM before any result, then fills it", async () => {
    await mount({ spec: spec("SELECT a") });
    expect(status()).not.toBeNull();
    expect(status()!.textContent).toBe("");
    await act(async () => button("Test query").click());
    await settle();
    expect(status()!.textContent).toContain("2 rows; 2 columns.");
    expect(table()).not.toBeNull();
    expect(calls.at(-1)!.url).toBe("/api/imports/feeds/preview");
  });

  it("sends the query card it tests, with the spec as edited or for the saved feed", async () => {
    await mount({ spec: spec("SELECT a"), queryId: "q1" });
    await act(async () => button("Test query").click());
    await settle();
    expect(JSON.parse(calls.at(-1)!.body!)).toMatchObject({ queryId: "q1" });
    await act(async () => root?.unmount());
    await mount({ feedId: "f1", queryId: "q2", cardName: "DWH codes" });
    await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Test query (DWH codes)")!.click());
    await settle();
    expect(calls.at(-1)!.url).toBe("/api/imports/feeds/f1/preview");
    expect(JSON.parse(calls.at(-1)!.body!)).toEqual({ date: expect.any(String), queryId: "q2" });
    expect(document.querySelector('table[aria-label="Query rows of DWH codes"]')).not.toBeNull();
  });

  it("takes a result off the screen once the query it ran changes, and hands columns only for the query on screen", async () => {
    const onColumns = vi.fn();
    await mount({ spec: spec("SELECT a"), onColumns });
    await act(async () => button("Test query").click());
    await settle();
    expect(onColumns).toHaveBeenCalledWith(["ACCT", "AMT"]);
    await render({ spec: spec("SELECT a, b"), onColumns });
    expect(table()).toBeNull();
    expect(status()!.textContent).toBe("");
    // back to the query it ran: the result is its own again
    await render({ spec: spec("SELECT a"), onColumns });
    expect(table()).not.toBeNull();
  });

  it("a date changed takes the result off as well", async () => {
    await mount({ feedId: "f1" });
    await act(async () => button("Test query").click());
    await settle();
    expect(table()).not.toBeNull();
    const date = document.getElementById("t-date") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(date, "2026-10-01");
      date.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(table()).toBeNull();
  });

  it("knows there is no host connection from its 404, not from an error's wording, and offers to set it", async () => {
    connection = "none";
    const onNoConnection = vi.fn();
    await mount({ spec: spec("SELECT a"), onNoConnection });
    expect(document.body.textContent).toContain("No host connection yet");
    const test = button("Test query");
    expect(test.getAttribute("aria-disabled")).toBe("true");
    await act(async () => test.click());
    expect(calls.some((c) => c.url.endsWith("/preview"))).toBe(false);
    await act(async () => button("Set host connection").click());
    expect(onNoConnection).toHaveBeenCalled();
  });

  it("without onNoConnection (a reader), says who sets it", async () => {
    connection = "none";
    await mount({ feedId: "f1" });
    expect(document.body.textContent).toContain("Someone who manages imports sets it.");
    expect([...document.querySelectorAll("button")].some((b) => b.textContent === "Set host connection")).toBe(false);
  });

  it("a connection removed meanwhile: the preview's 409 reads the connection again, and its absence shows once", async () => {
    await mount({ spec: spec("SELECT a"), onNoConnection: () => {} });
    connection = "none";
    await act(async () => button("Test query").click());
    await settle();
    expect(document.body.textContent).toContain("No host connection yet");
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("an error of the query itself shows as an alert", async () => {
    preview = () => { throw new FakeApiError(400, "bad_request", "Only one SELECT statement is allowed."); };
    await mount({ spec: spec("SELECT a") });
    await act(async () => button("Test query").click());
    await settle();
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("Only one SELECT statement is allowed.");
  });

  it("Not ready lands in the status region", async () => {
    preview = () => ({ ...READY, ready: false, columns: [], rows: [], total: 0, hash: null });
    await mount({ spec: spec("SELECT a") });
    await act(async () => button("Test query").click());
    await settle();
    expect(status()!.textContent).toContain("Not ready");
    expect(table()).toBeNull();
  });
});
