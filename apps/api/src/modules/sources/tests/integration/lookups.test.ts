// Source lookups on the sources routes (spec docs/superpowers/specs/2026-12-01-source-lookups-design.md §3, §5, §6):
// POST …/lookup-connections and …/lookup-connections/test (guard, the body's 400 after it, 404, the password rule, the
// activity entry without the credential, the shared test limit), lookup_connections under row level security, a
// version's lookups checked at a save (their connection, SELECT only), a source admin's alone, the source's detail
// naming the connections, and "Test on the sample" against `<test database>_src`.
import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import type { ConnectionTestDto, LookupConnectionDto, SourceDto, SourceLookup, SourcePreviewDto, SourceSpec, SourceVersionDto } from "@starterkit/shared/contracts/sources";
import type { SpaceRole } from "@starterkit/shared/spaces";
import type { SQL } from "bun";
import { and, eq, inArray } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { asAppRole } from "../../../../../test/helpers/app-role";
import { sourceDb } from "../../../../../test/helpers/source-db";
import { db } from "../../../../kernel/db";
import { activity } from "../../../audit";
import { spaceMembers, spaces, withSpace } from "../../../spaces";
import { users } from "../../../users";
import { ingestHandlers, records, sourcePulls } from "../../../ingest";
import { QUEUES } from "../../../../kernel/jobs";
import { specHash } from "../../rules";
import { lookupConnections, sourceVersions } from "../../schema";

let src: SQL, secret: Awaited<ReturnType<typeof sourceDb>>["secret"];
let A: string, B: string;
let t: Record<"adm" | "mk" | "op" | "otherAdm", string>;

const base = (space = A) => `/v1/spaces/${space}/sources`;
const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
const errOf = async (r: Response) => ((await r.json()) as { error: { code: string; message: string } }).error;
const conn = (over: Record<string, unknown> = {}) => ({ engine: "postgres", host: secret.host, port: secret.port, database: secret.database, user: secret.user, password: secret.password, ...over });
const addConn = (id: string, body: unknown = conn(), token = t.adm) => call("POST", `${base()}/${id}/lookup-connections`, { token, body });
const testConn = (id: string, body: unknown = conn(), token = t.adm) => call("POST", `${base()}/${id}/lookup-connections/test`, { token, body });

const QUERY = "SELECT k._k, t.status AS status FROM :keys k JOIN lks_status t ON t.ref = k.ref";
const lookup = (connection: string, o: Partial<SourceLookup> = {}): SourceLookup =>
  ({ name: "status", connection, keys: [{ as: "ref", from: "row.ref" }], query: QUERY, columns: ["status"], required: true, ...o });
const dbSpec = (lookups?: SourceLookup[]): SourceSpec => ({
  fields: [{ name: "ref", type: "string", nullable: false, trim: true }, { name: "updated_at", type: "datetime", nullable: false, trim: true }],
  mapping: { business_date: { field: "updated_at" }, ext_ref: { field: "ref" }, attrs: { status: { field: "lookup.status.status" } } },
  derive: {}, key_fields: [], mutable: false, calendar: "id-default",
  ...(lookups ? { lookups } : {}),
  input: { kind: "db_watermark", table: "public.lks_txn", watermark: { column: "updated_at", id_columns: ["id"] }, chunk: 100 },
});

/** A database source of A with its connection to `<test>_src` and a draft. */
async function made(): Promise<{ s: SourceDto; v: SourceVersionDto }> {
  const s = await json<SourceDto>(call("POST", base(), { token: t.adm, body: { code: `lk-${Bun.randomUUIDv7().slice(-6)}`, name: "Lookups", kind: "db_watermark", draft: true, connection: conn() } }));
  return { s, v: s.draft! };
}
const save = (s: SourceDto, v: SourceVersionDto, spec: unknown, token = t.adm) => call("PATCH", `${base()}/${s.id}/versions/${v.id}`, { token, body: { spec } });

beforeAll(async () => {
  ({ sql: src, secret } = await sourceDb());
  await src.unsafe(`drop table if exists lks_txn, lks_status;
    create table lks_txn (id bigint primary key, updated_at timestamptz not null, ref text not null);
    insert into lks_txn values (1, '2026-11-02 01:00:00+00', 'R1'), (2, '2026-11-02 02:00:00+00', 'R2'), (3, '2026-11-02 03:00:00+00', 'R3');
    create table lks_status (ref text not null, status text);
    insert into lks_status values ('R1', 'OK'), ('R2', 'VOID')`);
});

beforeEach(async () => {
  await resetData();
  await db.delete(spaces);
  A = Bun.randomUUIDv7(); B = Bun.randomUUIDv7();
  await db.insert(spaces).values([{ id: A, code: "treasury", name: "TREASURY" }, { id: B, code: "cards", name: "CARDS" }]);
  const grant = async (space: string, username: string, role: SpaceRole) => {
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.username, username));
    await db.insert(spaceMembers).values({ spaceId: space, userId: u!.id, role });
  };
  await grant(A, "admin", "source_admin");
  await grant(A, "viewer", "config_maker");
  await grant(A, "apple", "operator");
  await grant(B, "google", "source_admin");
  await grant(A, "google", "config_checker");
  t = { adm: await signIn("admin"), mk: await signIn("viewer"), op: await signIn("apple"), otherAdm: await signIn("google") };
  await db.delete(activity);
});

describe("POST …/lookup-connections", () => {
  it("stores a connection encrypted and answers its server, never the password; the entry carries the engine and options only", async () => {
    const { s } = await made();
    const r = await addConn(s.id);
    const c = await json<LookupConnectionDto>(r);
    expect(r.status).toBe(201);
    expect(c).toEqual({ id: expect.any(String), engine: "postgres", options: { tls: false, connectTimeoutSeconds: 15 }, server: { host: secret.host, port: secret.port, database: secret.database, user: secret.user }, createdAt: expect.any(String) });
    expect(JSON.stringify(c)).not.toContain(`"password"`);
    const [row] = await db.select().from(lookupConnections).where(eq(lookupConnections.id, c.id));
    expect(row!.secretEnc.startsWith("v1:")).toBe(true);
    expect(row!.secretEnc).not.toContain(secret.user);
    const entries = await db.select().from(activity).where(eq(activity.action, "source.lookup_connection_create"));
    expect(entries.map((e) => e.after)).toEqual([{ id: c.id, engine: "postgres", options: { tls: false, connectTimeoutSeconds: 15 }, from: null, tlsOff: { host: secret.host } }]);
    expect(JSON.stringify(entries)).not.toContain(`"${secret.password}"`); // quoted: the test password is a word of the host name
    expect(JSON.stringify(entries)).not.toContain(`"password"`);
  });

  it("reuses a stored password only for the same engine, host, port, database and user (REC-F2a)", async () => {
    const { s } = await made();
    const first = await json<LookupConnectionDto>(addConn(s.id));
    const same = await addConn(s.id, conn({ password: undefined, from: first.id, options: { tls: false, connectTimeoutSeconds: 20 } }));
    expect(same.status).toBe(201);
    expect((await db.select().from(activity).where(eq(activity.action, "source.lookup_connection_create"))).map((e) => (e.after as { from: string | null }).from)).toContain(first.id);
    const other = await addConn(s.id, conn({ password: undefined, from: first.id, port: secret.port + 1 }));
    expect([other.status, (await errOf(other)).message]).toEqual([400, "Type the password again to connect with the changed settings."]);
    const none = await addConn(s.id, conn({ password: undefined }));
    expect([none.status, (await errOf(none)).message]).toEqual([400, "Enter the password."]);
    const foreign = await addConn(s.id, conn({ password: undefined, from: Bun.randomUUIDv7() }));
    expect(foreign.status).toBe(404);
  });

  it("guards: a config maker or operator is 403 before the body is read, a bad body after; another space's source and a non-UUID id are 404", async () => {
    const { s } = await made();
    expect((await addConn(s.id, { nonsense: true }, t.mk)).status).toBe(403); // the guard first, the body's 400 after it
    expect((await addConn(s.id, conn(), t.op)).status).toBe(403);
    expect((await testConn(s.id, conn(), t.mk)).status).toBe(403);
    expect((await call("POST", `${base()}/${s.id}/lookup-connections`, { body: conn() })).status).toBe(401);
    const bad = await addConn(s.id, conn({ engine: "oracle" }));
    expect([bad.status, (await errOf(bad)).code]).toEqual([400, "bad_request"]);
    expect((await addConn("not-a-uuid")).status).toBe(404);
    // a source admin of space B can't reach A's source through B, nor A's route at all
    expect((await call("POST", `${base(B)}/${s.id}/lookup-connections`, { token: t.otherAdm, body: conn() })).status).toBe(404);
    expect((await call("POST", `${base()}/${s.id}/lookup-connections`, { token: t.otherAdm, body: conn() })).status).toBe(403);
    expect(await db.select().from(lookupConnections)).toEqual([]);
  });
});

describe("POST …/lookup-connections/test", () => {
  it("connects with the typed values and stores nothing; an unreachable host points at the host field", async () => {
    const { s } = await made();
    const ok = await json<ConnectionTestDto>(testConn(s.id));
    expect(ok).toMatchObject({ ok: true, message: expect.stringMatching(/^Connected to PostgreSQL /), code: null });
    const down = await json<ConnectionTestDto>(testConn(s.id, conn({ host: "127.0.0.1", port: 1 })));
    expect(down).toMatchObject({ ok: false, field: "host" });
    expect(await db.select().from(lookupConnections)).toEqual([]);
    expect(await db.select().from(activity).where(eq(activity.action, "source.lookup_connection_create"))).toEqual([]);
  });

  it("counts against the 20 connection tests a minute of the user", async () => {
    const { s } = await made();
    for (let i = 0; i < 20; i++) await call("POST", `${base()}/${s.id}/connection/test`, { token: t.adm, body: { connection: conn({ host: "127.0.0.1", port: 1 }) } });
    const r = await testConn(s.id);
    expect([r.status, (await errOf(r)).code]).toEqual([429, "rate_limited"]);
    // Test on the sample asks the other database too: the same limit
    const v = s.draft!;
    const p = await call("POST", `${base()}/${s.id}/versions/${v.id}/preview`, { token: t.adm, body: { spec: { ...dbSpec(), mapping: { business_date: { field: "updated_at" }, attrs: {} } }, lookups: true } });
    expect([p.status, (await errOf(p)).message]).toEqual([429, expect.any(String)]);
  });
});

describe("lookup_connections under row level security", () => {
  it("the owner space reads its lookup connections; another space reads none", async () => {
    const { s } = await made();
    await addConn(s.id);
    const seen = (space: string) => withSpace({ spaceIds: [space], userId: null }, async (tx) => {
      await asAppRole(tx);
      return (await tx.select({ id: lookupConnections.id }).from(lookupConnections)).length;
    });
    expect([await seen(A), await seen(B)]).toEqual([1, 0]);
    // and it can't write one into another space's source
    const err = await withSpace({ spaceIds: [B], userId: null }, async (tx) => {
      await asAppRole(tx);
      await tx.insert(lookupConnections).values({ id: Bun.randomUUIDv7(), spaceId: A, sourceId: s.id, engine: "postgres", secretEnc: "v1:x", options: {} });
    }).then(() => null, (e: unknown) => e);
    expect(err).not.toBeNull();
    expect(await seen(A)).toBe(1);
  });
});

describe("a version's lookups", () => {
  it("are checked at a save: their connection must be this source's, and the query one plain SELECT reading :keys", async () => {
    const { s, v } = await made();
    const c = await json<LookupConnectionDto>(addConn(s.id));
    const gone = await save(s, v, dbSpec([lookup(Bun.randomUUIDv7())]));
    expect([gone.status, (await errOf(gone)).message]).toEqual([400, "Check lookups.0.connection: Set the lookup's connection: this source has no such lookup connection."]);
    const write = await save(s, v, dbSpec([lookup(c.id, { query: "SELECT k.ref, t.status FROM :keys k JOIN lks_status t ON t.ref = k.ref WHERE EXISTS (DELETE FROM lks_status RETURNING 1)" })]));
    expect([write.status, (await errOf(write)).message]).toEqual([400, "Check lookups.0.query: The query must be a plain SELECT: DELETE isn't allowed."]);
    const noKeys = await save(s, v, dbSpec([lookup(c.id, { query: "SELECT ref, status FROM lks_status" })]));
    expect([noKeys.status, (await errOf(noKeys)).message]).toEqual([400, "Check lookups.0.query: The query reads the keys from :keys, such as FROM :keys k JOIN …."]);
    const unknownField = await save(s, v, { ...dbSpec([lookup(c.id)]), keep: [{ field: "lookup.status.nope", op: "eq", value: "OK" }] });
    expect(unknownField.status).toBe(400);
    expect((await save(s, v, { ...dbSpec([lookup(c.id)]), keep: [{ field: "lookup.status.status", op: "eq", value: "OK" }] })).status).toBe(200);
    const four = await save(s, v, dbSpec(["a", "b", "c", "d"].map((n) => lookup(c.id, { name: n }))));
    expect(four.status).toBe(400);
    // owner, 9 Dec: its Ready when is one plain SELECT
    const readyWrite = await save(s, v, dbSpec([lookup(c.id, { ready: "SELECT 1 FROM lks_status WHERE :business_date IS NOT NULL AND EXISTS (DELETE FROM lks_status RETURNING 1)" })]));
    expect([readyWrite.status, (await errOf(readyWrite)).message]).toEqual([400, "Check lookups.0.ready: The query must be a plain SELECT: DELETE isn't allowed."]);
    // owner, 10 Dec: the check is written in full with its own dates; :business_date is no longer asked for
    expect((await save(s, v, dbSpec([lookup(c.id, { ready: "SELECT 1 FROM lks_status" })]))).status).toBe(200);
    expect((await save(s, v, dbSpec([lookup(c.id, { ready: "SELECT 1 FROM lks_status WHERE ref = ':business_date'" })]))).status).toBe(200);
    expect((await save(s, v, dbSpec([lookup(c.id, { ready: "SELECT 1 FROM lks_status WHERE :business_date IS NOT NULL" })]))).status).toBe(200);
  });

  it("are a source admin's: a config maker saves them as they are, and changing them is refused", async () => {
    const { s, v } = await made();
    const c = await json<LookupConnectionDto>(addConn(s.id));
    expect((await save(s, v, dbSpec([lookup(c.id)]))).status).toBe(200);
    // the maker changes the mapping only: fine; the lookups too: refused
    const ok = await save(s, v, { ...dbSpec([lookup(c.id)]), mapping: { ...dbSpec().mapping, account_ref: { field: "ref" } } }, t.mk);
    expect(ok.status).toBe(200);
    const no = await save(s, v, dbSpec([lookup(c.id, { required: false })]), t.mk);
    expect([no.status, (await errOf(no)).message]).toEqual([400, "Only a source admin changes the lookups."]);
  });

  it("a mutable source may have required lookups (owner, 2 Dec); the business date never comes from a lookup", async () => {
    const { s, v } = await made();
    const c = await json<LookupConnectionDto>(addConn(s.id));
    expect((await save(s, v, { ...dbSpec([lookup(c.id)]), mutable: true, key_fields: ["ref"] })).status).toBe(200);
    const bd = await save(s, v, { ...dbSpec([lookup(c.id)]), mapping: { business_date: { field: "lookup.status.status" }, attrs: {} } });
    expect([bd.status, (await errOf(bd)).message]).toEqual([400, "Check mapping.business_date: The business date comes from the row itself, never from a lookup."]);
  });

  it("the source's detail names the connections its draft uses: their servers to a source admin or config checker, the engine to others, never a password", async () => {
    const { s, v } = await made();
    const c = await json<LookupConnectionDto>(addConn(s.id));
    await addConn(s.id); // one no version names: not listed
    await save(s, v, dbSpec([lookup(c.id)]));
    for (const token of [t.adm, t.otherAdm]) { // a source admin; a config checker of the space (google)
      const d = await json<SourceDto>(call("GET", `${base()}/${s.id}`, { token }));
      expect(d.lookupConnections).toEqual([c]);
    }
    const { server: _server, ...noServer } = c;
    for (const token of [t.op, t.mk]) expect((await json<SourceDto>(call("GET", `${base()}/${s.id}`, { token }))).lookupConnections).toEqual([noServer]);
  });

  it("connections no version names any more go when a version is approved; those a version names stay", async () => {
    const { s, v } = await made();
    const used = await json<LookupConnectionDto>(addConn(s.id));
    const unused = await json<LookupConnectionDto>(addConn(s.id));
    const fresh = await json<LookupConnectionDto>(addConn(s.id));
    await db.update(lookupConnections).set({ createdAt: new Date(Date.now() - 2 * 3600_000) }).where(inArray(lookupConnections.id, [used.id, unused.id]));
    await save(s, v, { ...dbSpec([lookup(used.id)]), mapping: { business_date: { field: "updated_at" }, ext_ref: { field: "ref" }, attrs: {} } });
    expect((await call("POST", `${base()}/${s.id}/versions/${v.id}/submit`, { token: t.mk })).status).toBe(200);
    expect((await call("POST", `${base()}/${s.id}/versions/${v.id}/approve`, { token: t.otherAdm })).status).toBe(200);
    const left = (await db.select({ id: lookupConnections.id }).from(lookupConnections).where(eq(lookupConnections.sourceId, s.id))).map((x) => x.id).sort();
    expect(left).toEqual([used.id, fresh.id].sort()); // the one made a moment ago stays (it may be about to be used)
  });

  it("Test on the sample: the preview runs the lookups on the pulled rows, shows each row's values and what became of it", async () => {
    const { s, v } = await made();
    const c = await json<LookupConnectionDto>(addConn(s.id));
    const spec = { ...dbSpec([lookup(c.id)]), keep: [{ field: "lookup.status.status", op: "eq", value: "OK" }] };
    // the live preview asks nothing of the other database: the lookup's column reads empty, the condition leaves every row out
    const live = await json<SourcePreviewDto>(call("POST", `${base()}/${s.id}/versions/${v.id}/preview`, { token: t.adm, body: { spec } }));
    expect([live.lines, live.ok, live.skipped, live.lookups]).toEqual([3, 0, 3, undefined]);
    const p = await json<SourcePreviewDto>(call("POST", `${base()}/${s.id}/versions/${v.id}/preview`, { token: t.adm, body: { spec, lookups: true } }));
    expect([p.lines, p.ok, p.skipped, p.records.map((r) => r.attrs)]).toEqual([3, 1, 1, [{ status: "OK" }]]);
    expect(p.lookups).toEqual({
      skipped: 1,
      each: [{ name: "status", sent: 3, matched: 2 }],
      rows: [
        { line: 1, outcome: "kept", by: null, values: { status: { status: "OK" } } },
        { line: 2, outcome: "left_out", by: null, values: { status: { status: "VOID" } } },
        { line: 3, outcome: "skipped", by: "status", values: { status: null } },
      ],
    });
    // a lookup that fails stops the preview with its sentence and the database's own words (sanitised), its position in
    // the lookup's own query (not in the SQL sent, the query wrapped and :keys bound)
    const bad = { ...spec, lookups: [lookup(c.id, { query: QUERY.replace("t.status", "t.nope") })] };
    const r = await call("POST", `${base()}/${s.id}/versions/${v.id}/preview`, { token: t.adm, body: { spec: bad, lookups: true } });
    expect([r.status, (await errOf(r)).message]).toEqual([400, "Lookup status: The database refused the query (42703): column t.nope does not exist, at character 14."]);
    // a value the database quotes is masked; a name it quotes stays
    const value = { ...spec, lookups: [lookup(c.id, { query: "SELECT k._k, t.status AS status FROM :keys k JOIN lks_status t ON t.ref = k.ref AND t.status = CAST('4111111111111111' AS int)" })] };
    const v2 = await call("POST", `${base()}/${s.id}/versions/${v.id}/preview`, { token: t.adm, body: { spec: value, lookups: true } });
    expect([v2.status, (await errOf(v2)).message]).toEqual([400, expect.stringMatching(/^Lookup status: The database refused the query \(22003\): value "\*\*\*" is out of range for type integer/)]);
    // a spec without lookups previews as it did: no lookups part
    const plain = await json<SourcePreviewDto>(call("POST", `${base()}/${s.id}/versions/${v.id}/preview`, { token: t.adm, body: { spec: { ...dbSpec(), mapping: { business_date: { field: "updated_at" }, attrs: {} } } } }));
    expect(plain.lookups).toBeUndefined();
    expect(await db.select().from(lookupConnections).where(and(eq(lookupConnections.sourceId, s.id)))).toHaveLength(1);
  });
});

describe("a source without lookups (owner, 1 Dec: most sources have none)", () => {
  it("is drafted, approved and pulled exactly as before: no lookups key stored, its hash as before, nothing counted or kept for lookups", async () => {
    const { s, v } = await made();
    const spec = { ...dbSpec(), mapping: { business_date: { field: "updated_at" }, ext_ref: { field: "ref" }, attrs: {} } };
    const saved = await json<SourceVersionDto>(save(s, v, spec));
    expect(saved.spec && "lookups" in saved.spec).toBe(false);
    const [row] = await db.select().from(sourceVersions).where(eq(sourceVersions.id, v.id));
    expect(Object.keys(row!.spec as object)).not.toContain("lookups");
    expect(row!.specHash).toBe(specHash(row!.spec));
    expect((await call("POST", `${base()}/${s.id}/versions/${v.id}/submit`, { token: t.mk })).status).toBe(200);
    expect((await call("POST", `${base()}/${s.id}/versions/${v.id}/approve`, { token: t.otherAdm })).status).toBe(200);
    await ingestHandlers(db)[QUEUES.ingestPull]!({ data: { spaceId: A, sourceId: s.id } } as never);
    const [p] = await db.select().from(sourcePulls).where(eq(sourcePulls.sourceId, s.id));
    expect(p).toMatchObject({ status: "new", rows: 3, added: 3, leftOut: 0, quarantined: 0, lookupSkipped: 0, error: null });
    expect(await db.select({ id: records.id }).from(records).where(eq(records.sourceId, s.id))).toHaveLength(3);
    expect((await json<SourceDto>(call("GET", `${base()}/${s.id}`, { token: t.adm }))).lookupConnections).toEqual([]);
  });
});
