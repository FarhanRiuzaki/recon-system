// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImportConnectionDto } from "@starterkit/shared/contracts/imports";
import { validateAll } from "@starterkit/ui/lib/validate";
import { TooltipProvider } from "@starterkit/ui/ui/tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const calls: { url: string; method?: string; body?: string }[] = [];
let testAnswer = { ok: true, message: "Connected and ran SELECT 1.", code: null as string | null, version: "16.0" as string | null };
vi.mock("@/lib/client/api", () => ({
  api: async (url: string, init?: { method?: string; body?: string }) => {
    calls.push({ url, method: init?.method, body: init?.body });
    if (url.endsWith("/test")) return testAnswer;
    return {};
  },
  errorText: (e: unknown) => String(e),
}));
vi.mock("@starterkit/ui/ui/toast", () => ({ toast: Object.assign(() => {}, { error: () => {} }) }));
vi.mock("@/components/lazy-confirm", () => ({
  LazyConfirmActionDialog: ({ title, onConfirm }: { title: string; onConfirm: () => Promise<void> }) =>
    h("div", { "data-testid": "confirm" }, title, h("button", { type: "button", onClick: () => void onConfirm() }, "Turn off TLS")),
}));
const { HostConnectionDialog, hostBody, hostSchema, hostValuesOf } = await import("./host-connection-dialog");

const STORED: ImportConnectionDto = {
  id: "c1", scope: "host", engine: "mssql", host: "dwh.bank.local", port: 1433, database: "DWH", user: "recon_ro", tls: true,
  connectTimeoutSeconds: 30, statementTimeoutSeconds: 300, usedBy: 2, updatedAt: "2026-11-27T00:00:00Z",
};

describe("host connection values", () => {
  it("a new connection starts with TLS on, SQL Server's port and the API's timeouts", () => {
    expect(hostValuesOf(null)).toMatchObject({ tls: true, port: 1433, connectTimeoutSeconds: 30, statementTimeoutSeconds: 300, password: "" });
    expect(hostValuesOf({ ...STORED, tls: false }).tls).toBe(false);
  });

  it("checks what the contract checks; a stored connection keeps its password when none is typed", () => {
    const empty = validateAll({ ...hostValuesOf(null), port: "", connectTimeoutSeconds: 0, statementTimeoutSeconds: 4000 }, hostSchema(false));
    expect(empty).toEqual({
      host: "Enter the host.", port: "Enter a port from 1 to 65535.", database: "Enter the database.", user: "Enter the username.", password: "Enter the password.",
      connectTimeoutSeconds: "Enter 1 to 120 seconds.", statementTimeoutSeconds: "Enter 1 to 3600 seconds.",
    });
    expect(validateAll(hostValuesOf(STORED), hostSchema(true))).toEqual({});
  });

  it("sends the password only when one is typed", () => {
    expect(hostBody(hostValuesOf(STORED))).not.toHaveProperty("password");
    expect(hostBody({ ...hostValuesOf(STORED), password: "s3cret", host: " dwh2 " })).toMatchObject({ password: "s3cret", host: "dwh2", engine: "mssql" });
  });
});

let root: Root | null = null;
async function mount(connection: ImportConnectionDto | null) {
  document.body.innerHTML = `<div id="root"></div>`;
  root = createRoot(document.getElementById("root")!);
  const qc = new QueryClient();
  await act(async () => root!.render(h(QueryClientProvider, { client: qc }, h(TooltipProvider, null, h(HostConnectionDialog, { connection, onClose: () => {} })))));
}
const settle = () => act(() => new Promise((r) => setTimeout(r, 10)));
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!;
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
async function type(id: string, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(id), value);
    input(id).dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => { calls.length = 0; testAnswer = { ok: true, message: "Connected and ran SELECT 1.", code: null, version: "16.0" }; });
afterEach(async () => { await act(async () => root?.unmount()); root = null; });

describe("HostConnectionDialog", () => {
  it("Save is never disabled for invalid input: it shows what to fix and sends nothing", async () => {
    await mount(null);
    const save = button("Save connection");
    expect(save.disabled).toBe(false);
    await act(async () => save.click());
    await settle();
    expect(document.body.textContent).toContain("There is a problem");
    expect(document.body.textContent).toContain("Enter the host.");
    expect(calls).toEqual([]);
  });

  it("labels and notes follow the copy guide", async () => {
    await mount(STORED);
    expect(document.body.textContent).toContain("Use a read-only account.");
    expect(document.body.textContent).toContain("Stored. Enter a new value to replace it.");
    expect(document.querySelector('label[for="hc-user"]')!.textContent).toContain("Username");
  });

  it("TLS starts on and follows the host until set; off for another host asks first", async () => {
    await mount(null);
    const tls = () => input("hc-tls");
    expect(tls().checked).toBe(true);
    await type("hc-host", "localhost");
    expect(tls().checked).toBe(false);
    await type("hc-host", "dwh.bank.local");
    expect(tls().checked).toBe(true);
    await act(async () => tls().click());
    expect(document.querySelector('[data-testid="confirm"]')!.textContent).toContain("Turn off TLS for dwh.bank.local?");
    expect(tls().checked).toBe(true);
    await act(async () => button("Turn off TLS").click());
    expect(tls().checked).toBe(false);
  });

  it("an unchanged stored connection says why Save is blocked", async () => {
    await mount(STORED);
    expect(button("Save connection").getAttribute("aria-disabled")).toBe("true");
    await type("hc-database", "DWH2");
    expect(button("Save connection").getAttribute("aria-disabled")).toBeNull();
  });

  it("a passing test shows a healthy line while the values are the ones tested", async () => {
    await mount(STORED);
    await act(async () => button("Test connection").click());
    await settle();
    expect(calls.at(-1)).toMatchObject({ url: "/api/imports/connections/test", method: "POST" });
    const status = document.querySelector('[role="status"]')!;
    expect(status.textContent).toContain("Connected and ran SELECT 1. SQL Server 16.0.");
    await type("hc-database", "OTHER");
    expect(status.textContent).toBe("");
  });

  it("a failed test is an alert with the driver's code", async () => {
    testAnswer = { ok: false, message: "Password rejected for recon_ro.", code: "ELOGIN", version: null };
    await mount(STORED);
    await act(async () => button("Test connection").click());
    await settle();
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("Password rejected for recon_ro. (ELOGIN)");
  });
});
