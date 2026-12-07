// POST …/sources/:sourceId/duplicate (owner, 7 Dec: a source like another, only its query or lookups edited): the
// guard and its order, a copy of the connection and of the lookup connections the spec names (their passwords kept,
// never answered), draft 1 holding the published spec (else the draft's) on those copies, the activity entries, a taken
// code, and the copy previewing with its lookups against `<test database>_src`.
import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import type { LookupConnectionDto, SourceDto, SourceLookup, SourcePreviewDto, SourceSpec, SourceVersionDto } from "@starterkit/shared/contracts/sources";
import type { SpaceRole } from "@starterkit/shared/spaces";
import type { SQL } from "bun";
import { and, eq } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { sourceDb } from "../../../../../test/helpers/source-db";
import { db } from "../../../../kernel/db";
import { activity } from "../../../audit";
import { spaceMembers, spaces } from "../../../spaces";
import { users } from "../../../users";
import { specHash } from "../../rules";
import { lookupConnections, sourceConnections, sources, sourceVersions } from "../../schema";

let src: SQL, secret: Awaited<ReturnType<typeof sourceDb>>["secret"];
let A: string, B: string;
let t: Record<"adm" | "mk" | "op" | "chk" | "otherAdm", string>;

const base = (space = A) => `/v1/spaces/${space}/sources`;
const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
const errOf = async (r: Response) => ((await r.json()) as { error: { code: string; message: string } }).error;
const conn = (over: Record<string, unknown> = {}) => ({ engine: "postgres", host: secret.host, port: secret.port, database: secret.database, user: secret.user, password: secret.password, ...over });
const dup = (id: string, body: unknown = { code: "npg-copy", name: "NPG copy" }, token = t.adm, space = A) => call("POST", `${base(space)}/${id}/duplicate`, { token, body });

const QUERY = "SELECT k._k, t.status AS status FROM :keys k JOIN dup_status t ON t.ref = k.ref";
const lookup = (connection: string): SourceLookup => ({ name: "status", connection, keys: [{ as: "ref", from: "row.ref" }], query: QUERY, columns: ["status"], required: true });
const dbSpec = (lookups: SourceLookup[], chunk = 100): SourceSpec => ({
  fields: [{ name: "ref", type: "string", nullable: false, trim: true }, { name: "updated_at", type: "datetime", nullable: false, trim: true }],
  mapping: { business_date: { field: "updated_at" }, ext_ref: { field: "ref" }, attrs: { status: { field: "lookup.status.status" } } },
  derive: {}, key_fields: [], mutable: false, calendar: "id-default", lookups,
  input: { kind: "db_watermark", table: "public.dup_txn", watermark: { column: "updated_at", id_columns: ["id"] }, chunk },
});

/** A database source of A with its connection, one lookup connection and a draft holding `dbSpec` over it. */
async function made(): Promise<{ s: SourceDto; v: SourceVersionDto; lc: LookupConnectionDto }> {
  const s = await json<SourceDto>(call("POST", base(), { token: t.adm, body: { code: "npg", name: "STG MERCHTXNR NPG", kind: "db_watermark", draft: true, connection: conn() } }));
  const lc = await json<LookupConnectionDto>(call("POST", `${base()}/${s.id}/lookup-connections`, { token: t.adm, body: conn() }));
  const v = s.draft!;
  expect((await call("PATCH", `${base()}/${s.id}/versions/${v.id}`, { token: t.adm, body: { spec: dbSpec([lookup(lc.id)]) } })).status).toBe(200);
  return { s, v, lc };
}

beforeAll(async () => {
  ({ sql: src, secret } = await sourceDb());
  await src.unsafe(`drop table if exists dup_txn, dup_status;
    create table dup_txn (id bigint primary key, updated_at timestamptz not null, ref text not null);
    insert into dup_txn values (1, '2026-11-02 01:00:00+00', 'R1'), (2, '2026-11-02 02:00:00+00', 'R2');
    create table dup_status (ref text not null, status text);
    insert into dup_status values ('R1', 'OK'), ('R2', 'VOID')`);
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
  await grant(A, "google", "config_checker");
  await grant(B, "google", "source_admin");
  t = { adm: await signIn("admin"), mk: await signIn("viewer"), op: await signIn("apple"), chk: await signIn("google"), otherAdm: await signIn("google") };
  await db.delete(activity);
});

describe("POST …/sources/:sourceId/duplicate", () => {
  it("a source admin's alone, its body checked after the guard; an unknown, non-UUID or other space's source is 404", async () => {
    const { s } = await made();
    for (const token of [t.mk, t.op]) {
      const r = await dup(s.id, { code: "" }, token);
      expect([r.status, (await errOf(r)).code]).toEqual([403, "forbidden"]);
    }
    const bad = await dup(s.id, { code: "x", name: "" });
    expect([bad.status, (await errOf(bad)).code]).toEqual([400, "bad_request"]);
    for (const id of [Bun.randomUUIDv7(), "nope"]) expect((await dup(id)).status).toBe(404);
    // B's source admin asks for A's source under B: not B's
    expect((await dup(s.id, undefined, t.otherAdm, B)).status).toBe(404);
    expect(await db.select({ id: sources.id }).from(sources)).toHaveLength(1);
  });

  it("makes a source of the same kind with copies of its connection and lookup connection and draft 1 on them; the original is untouched", async () => {
    const { s, lc } = await made();
    await db.delete(activity);
    const r = await dup(s.id, { code: " NPG-Copy ", name: " NPG copy " });
    expect(r.status).toBe(201);
    const text = await r.text();
    expect(text).not.toMatch(/"password"|secretEnc/);
    const c = JSON.parse(text) as SourceDto;
    expect([c.code, c.name, c.kind, c.publishedVersion, c.draft?.version, c.draft?.status]).toEqual(["npg-copy", "NPG copy", "db_watermark", null, 1, "draft"]);
    expect(c.connection?.engine).toBe("postgres");

    const [copyConn] = await db.select().from(sourceConnections).where(eq(sourceConnections.sourceId, c.id));
    expect(copyConn!.options).toEqual((await db.select().from(sourceConnections).where(eq(sourceConnections.sourceId, s.id)))[0]!.options);
    const copies = await db.select().from(lookupConnections).where(eq(lookupConnections.sourceId, c.id));
    expect(copies).toHaveLength(1);
    expect(copies[0]!.id).not.toBe(lc.id);
    const [v] = await db.select().from(sourceVersions).where(eq(sourceVersions.sourceId, c.id));
    const want = dbSpec([lookup(copies[0]!.id)]);
    expect([v!.version, v!.spec, v!.specHash]).toEqual([1, want, specHash(want)]);
    // the original keeps its own lookup connection, spec and single version
    const [orig] = await db.select().from(sourceVersions).where(eq(sourceVersions.sourceId, s.id));
    expect((orig!.spec as SourceSpec).lookups![0]!.connection).toBe(lc.id);
    expect(await db.select({ id: lookupConnections.id }).from(lookupConnections).where(eq(lookupConnections.sourceId, s.id))).toEqual([{ id: lc.id }]);

    const entries = await db.select({ action: activity.action, after: activity.after }).from(activity).orderBy(activity.id);
    expect(entries.map((e) => e.action)).toEqual(["source.create", "source.connection_set", "source.lookup_connection_create", "source.version_create"]);
    expect(entries[0]!.after).toEqual({ code: "npg-copy", name: "NPG copy", kind: "db_watermark", copiedFrom: { id: s.id, code: "npg", version: 1 } });
    expect(entries[2]!.after).toMatchObject({ id: copies[0]!.id, engine: "postgres", from: lc.id });
    expect(JSON.stringify(entries)).not.toMatch(/"password"|secretEnc/);

    // the copy reads through its copied connection and lookup connection: Test on the sample works as on the original
    const p = await json<SourcePreviewDto>(call("POST", `${base()}/${c.id}/versions/${c.draft!.id}/preview`, { token: t.adm, body: { spec: want, lookups: true } }));
    expect([p.lines, p.ok, p.records.map((x) => x.attrs)]).toEqual([2, 2, [{ status: "OK" }, { status: "VOID" }]]);
  });

  it("copies the published version's spec, not the open draft's", async () => {
    const { s, v, lc } = await made();
    expect((await call("POST", `${base()}/${s.id}/versions/${v.id}/submit`, { token: t.adm })).status).toBe(200);
    expect((await call("POST", `${base()}/${s.id}/versions/${v.id}/approve`, { token: t.chk })).status).toBe(200);
    const d = await json<SourceVersionDto>(call("POST", `${base()}/${s.id}/versions`, { token: t.adm }));
    expect((await call("PATCH", `${base()}/${s.id}/versions/${d.id}`, { token: t.adm, body: { spec: dbSpec([lookup(lc.id)], 50) } })).status).toBe(200);
    const c = await json<SourceDto>(dup(s.id));
    const [cv] = await db.select().from(sourceVersions).where(eq(sourceVersions.sourceId, c.id));
    expect((cv!.spec as SourceSpec).input).toMatchObject({ chunk: 100 });
    const [e] = await db.select({ after: activity.after }).from(activity).where(and(eq(activity.action, "source.create"), eq(activity.targetId, c.id)));
    expect(e!.after).toMatchObject({ copiedFrom: { version: 1 } });
  });

  it("a code the space already has is 409 duplicate and nothing is made", async () => {
    const { s } = await made();
    const r = await dup(s.id, { code: "npg", name: "Again" });
    expect([r.status, (await errOf(r)).code]).toEqual([409, "duplicate"]);
    expect(await db.select({ id: sources.id }).from(sources)).toHaveLength(1);
    expect(await db.select({ id: lookupConnections.id }).from(lookupConnections)).toHaveLength(1);
  });
});
