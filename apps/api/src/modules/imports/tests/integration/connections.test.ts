// /v1/imports/connections*: the host connection (guard, the password kept encrypted and never answered nor logged,
// activity with changed fields only) and its tests (fixed sentence, one log line, 20 a minute per user).
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { ImportConnectionDto, ImportConnectionTestDto, ImportFeedDto } from "@starterkit/shared/contracts/imports";
import { asc, eq } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { decryptSecret } from "../../../../kernel/crypto";
import { db } from "../../../../kernel/db";
import { log } from "../../../../kernel/log";
import { MASK } from "@starterkit/shared/audit";
import { activity } from "../../../audit";
import { importConnections, importFeeds } from "../../schema";

const PASSWORD = "dwh-secret-Pa55";
// nothing listens on port 1 of the test container: a connect is refused at once
const body = (more: object = {}) => ({ engine: "mssql", host: "127.0.0.1", port: 1, database: "stg_host", user: "itec_rpt", tls: false, connectTimeoutSeconds: 2, statementTimeoutSeconds: 300, ...more });
const code = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;
const acts = () => db.select({ action: activity.action, before: activity.before, after: activity.after }).from(activity).orderBy(asc(activity.at), asc(activity.id));

let sa: string;
beforeEach(async () => {
  await resetData();
  await db.delete(activity);
  await db.delete(importConnections);
  sa = await signIn("superadmin");
});
afterEach(() => { (log.info as unknown as { mockRestore?: () => void }).mockRestore?.(); });

const put = (b: object, token = sa) => call("PUT", "/v1/imports/connections/host", { token, body: b });

describe("the host connection", () => {
  it("guard: import.view reads, import.manage saves and tests; 404 before one is saved", async () => {
    expect((await call("GET", "/v1/imports/connections/host")).status).toBe(401);
    const viewer = await signIn("viewer");
    expect((await call("GET", "/v1/imports/connections/host", { token: viewer })).status).toBe(403);
    expect((await put(body({ password: PASSWORD }), viewer)).status).toBe(403);
    expect((await call("POST", "/v1/imports/connections/host/test", { token: viewer })).status).toBe(403);
    expect((await call("GET", "/v1/imports/connections/host", { token: await signIn("admin") })).status).toBe(404);
    expect((await put({ ...body(), engine: "postgres", password: PASSWORD })).status).toBe(400);
  });

  it("the first save needs a password; it is stored encrypted, never answered, never in the activity log", async () => {
    const none = await put(body());
    expect([none.status, await code(none)]).toEqual([400, "bad_request"]);
    const r = await put(body({ password: PASSWORD }));
    expect(r.status).toBe(200);
    const c = (await r.json()) as ImportConnectionDto;
    expect(c).toMatchObject({ scope: "host", engine: "mssql", host: "127.0.0.1", port: 1, database: "stg_host", user: "itec_rpt", tls: false, usedBy: 2 }); // the two demo host feeds
    expect(JSON.stringify(c)).not.toContain(PASSWORD);
    const [row] = await db.select().from(importConnections);
    expect(row!.secretEnc).not.toContain(PASSWORD);
    expect(decryptSecret(row!.secretEnc)).toBe(PASSWORD);
    expect(await (await call("GET", "/v1/imports/connections/host", { token: sa })).json()).toEqual(c);
    const [a] = await acts();
    expect(a).toMatchObject({ action: "import.connection_save", before: null });
    expect(JSON.stringify(a)).not.toContain(PASSWORD);
    expect((a!.after as Record<string, unknown>).password).toBe(MASK); // a credential-named field is masked even as `true`
  });

  it("a later save without a password keeps it; only the changed fields are logged; nothing changed logs nothing", async () => {
    await put(body({ password: PASSWORD }));
    await db.delete(activity);
    expect((await put(body())).status).toBe(200);
    expect(await acts()).toEqual([]);
    await put(body({ host: "10.15.42.17", port: 1433 }));
    expect(await acts()).toEqual([{ action: "import.connection_save", before: { host: "127.0.0.1", port: 1 }, after: { host: "10.15.42.17", port: 1433 } }]);
    const [row] = await db.select().from(importConnections);
    expect(decryptSecret(row!.secretEnc)).toBe(PASSWORD);
    expect(await db.$count(importConnections)).toBe(1);
  });

  it("a host feed no longer lacks the connection once it is saved", async () => {
    const [f] = await db.select({ id: importFeeds.id }).from(importFeeds).where(eq(importFeeds.name, "Demo KAI host"));
    const missing = async () => ((await (await call("GET", `/v1/imports/feeds/${f!.id}`, { token: sa })).json()) as ImportFeedDto).missing;
    expect(await missing()).toContain("Save the host connection (Feeds, Host connection).");
    await put(body({ password: PASSWORD }));
    expect(await missing()).not.toContain("Save the host connection (Feeds, Host connection).");
  });
});

describe("connection tests", () => {
  it("a refused connect answers ok false with the connector's sentence and code, one log line without the login or password", async () => {
    await put(body({ password: PASSWORD }));
    const info = spyOn(log, "info");
    const r = await call("POST", "/v1/imports/connections/host/test", { token: sa });
    expect(r.status).toBe(200);
    const t = (await r.json()) as ImportConnectionTestDto;
    expect(t.ok).toBe(false);
    expect(t.version).toBeNull();
    expect(t.message).not.toContain(PASSWORD);
    const line = info.mock.calls.find((c) => c[1] === "import connection test");
    expect(line?.[0]).toMatchObject({ engine: "mssql", host: "127.0.0.1", port: 1 });
    expect(JSON.stringify(info.mock.calls)).not.toContain(PASSWORD);
    expect(JSON.stringify(info.mock.calls)).not.toContain("itec_rpt");
    expect(await acts()).toEqual([{ action: "import.connection_save", before: null, after: expect.anything() }]); // a test writes no entry
  });

  it("the stored password goes only to the database and login it was saved for: a typed test with another host, port, database or login needs it typed (400)", async () => {
    expect((await put(body({ password: PASSWORD }))).status).toBe(200);
    const same = await call("POST", "/v1/imports/connections/test", { token: sa, body: body() });
    expect(same.status).toBe(200); // the saved settings: the stored password is used
    for (const other of [{ host: "evil.example" }, { port: 2 }, { database: "other" }, { user: "someone" }]) {
      const r = await call("POST", "/v1/imports/connections/test", { token: sa, body: body(other) });
      expect([r.status, await code(r)], JSON.stringify(other)).toEqual([400, "bad_request"]);
    }
  });

  it("a typed test without a password needs a stored one (409); the 21st test in a minute is 429", async () => {
    const r = await call("POST", "/v1/imports/connections/test", { token: sa, body: body() });
    expect([r.status, await code(r)]).toEqual([409, "invalid_state"]);
    for (let i = 0; i < 19; i++) expect((await call("POST", "/v1/imports/connections/test", { token: sa, body: body({ password: "x" }) })).status).toBe(200);
    const over = await call("POST", "/v1/imports/connections/test", { token: sa, body: body({ password: "x" }) });
    expect([over.status, await code(over)]).toEqual([429, "rate_limited"]);
    expect(over.headers.get("retry-after")).not.toBeNull();
  });
});
