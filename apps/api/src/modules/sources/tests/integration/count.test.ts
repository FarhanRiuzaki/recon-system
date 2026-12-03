// Count all rows (owner, 3 Dec 2026, sources/count.ts) against `<test database>_src`: the routes (guard, the body's 400
// after it, 404, the rules of a preview, one count running per version, the per-user limit), the worker's count (the
// table's rows, the query's, every row through two lookups and the mapping, one business date, the 200,000-row cap, a
// lookup that fails in the database's own words), source_counts under row level security, and the janitor's purge.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import type { LookupConnectionDto, SourceCountDto, SourceCountStateDto, SourceDto, SourceLookup, SourceSpec, SourceVersionDto } from "@starterkit/shared/contracts/sources";
import { COUNT_ROWS_MAX, COUNT_STARTS_PER_HOUR } from "@starterkit/shared/lookups";
import type { SpaceRole } from "@starterkit/shared/spaces";
import type { SQL } from "bun";
import { eq, sql } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { asAppRole } from "../../../../../test/helpers/app-role";
import { sourceDb } from "../../../../../test/helpers/source-db";
import { db } from "../../../../kernel/db";
import { boss, QUEUES } from "../../../../kernel/jobs";
import { activity } from "../../../audit";
import { spaceMembers, spaces, withSpace } from "../../../spaces";
import { users } from "../../../users";
import { purgeCounts, runCount, sourcesHandlers } from "../../count";
import { sourceCounts } from "../../schema";

let src: SQL, secret: Awaited<ReturnType<typeof sourceDb>>["secret"];
let A: string, B: string;
let t: Record<"adm" | "mk" | "chk" | "op" | "otherAdm", string>;

const base = (space = A) => `/v1/spaces/${space}/sources`;
const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
const errOf = async (r: Response) => ((await r.json()) as { error: { code: string; message: string } }).error;
const conn = () => ({ engine: "postgres", host: secret.host, port: secret.port, database: secret.database, user: secret.user, password: secret.password });

// two lookups: auth (R1–R4 and R6 found) and branch (R1, R2 and R6 found; R2's is X, which Rows to load leaves out)
const AUTH = "SELECT k._k, t.ok AS ok FROM :keys k JOIN cnt_auth t ON t.ref = k.ref";
const BRANCH = "SELECT k._k, t.branch AS branch FROM :keys k JOIN cnt_branch t ON t.ref = k.ref";
const lookup = (name: string, connection: string, query: string, column: string): SourceLookup =>
  ({ name, connection, keys: [{ as: "ref", from: "row.ref" }], query, columns: [column], required: true });
const spec = (connection: string, over: Partial<SourceSpec> = {}): SourceSpec => ({
  fields: [{ name: "ref", type: "string", nullable: false, trim: true }, { name: "amount", type: "decimal", nullable: true, trim: true }, { name: "updated_at", type: "datetime", nullable: false, trim: true }],
  mapping: { business_date: { field: "updated_at" }, ext_ref: { field: "ref" }, attrs: { branch: { field: "lookup.branch.branch" } } },
  derive: {}, key_fields: [], mutable: false, calendar: "id-default",
  keep: [{ field: "amount", op: "gt", value: "0" }, { field: "lookup.branch.branch", op: "ne", value: "X" }],
  lookups: [lookup("auth", connection, AUTH, "ok"), lookup("branch", connection, BRANCH, "branch")],
  input: { kind: "db_watermark", table: "public.cnt_txn", watermark: { column: "updated_at", id_columns: ["id"] }, chunk: 100 },
  ...over,
}) as SourceSpec;

/** A database source of A with its connection, a lookup connection and a draft holding `make(connection)`. */
async function made(make: (c: string) => SourceSpec = (c) => spec(c)): Promise<{ s: SourceDto; v: SourceVersionDto; c: string }> {
  const s = await json<SourceDto>(call("POST", base(), { token: t.adm, body: { code: `cn-${Bun.randomUUIDv7().slice(-6)}`, name: "Counted", kind: "db_watermark", draft: true, connection: conn() } }));
  const c = await json<LookupConnectionDto>(call("POST", `${base()}/${s.id}/lookup-connections`, { token: t.adm, body: conn() }));
  const saved = await call("PATCH", `${base()}/${s.id}/versions/${s.draft!.id}`, { token: t.adm, body: { spec: make(c.id) } });
  expect(saved.status).toBe(200);
  return { s, v: s.draft!, c: c.id };
}
const start = (s: SourceDto, v: SourceVersionDto, body: unknown = {}, token = t.adm) => call("POST", `${base()}/${s.id}/versions/${v.id}/count`, { token, body });
const state = (s: SourceDto, v: SourceVersionDto, token = t.adm) => json<SourceCountStateDto>(call("GET", `${base()}/${s.id}/versions/${v.id}/count`, { token }));
/** Runs the count the worker would, as its handler does. */
const work = (id: string) => sourcesHandlers(db)[QUEUES.sourcesCount]!({ id, data: { spaceId: A, countId: id } });

beforeAll(async () => {
  ({ sql: src, secret } = await sourceDb());
  await src.unsafe(`drop table if exists cnt_txn, cnt_auth, cnt_branch, cnt_big;
    create table cnt_txn (id bigint primary key, updated_at timestamptz not null, ref text, amount numeric);
    insert into cnt_txn values
      (1, '2026-11-02 01:00:00+00', 'R1', 10), (2, '2026-11-02 01:00:00+00', 'R2', 20), (3, '2026-11-02 01:00:00+00', 'R3', 30),
      (4, '2026-11-02 01:00:00+00', 'R4', 40), (5, '2026-11-02 01:00:00+00', 'R5', 50), (8, '2026-11-02 01:00:00+00', null, 5),
      (6, '2026-11-03 01:00:00+00', 'R6', 60), (7, '2026-11-03 01:00:00+00', 'R7', 0);
    create table cnt_auth (ref text, ok text);
    insert into cnt_auth values ('R1', 'Y'), ('R2', 'Y'), ('R3', 'Y'), ('R4', 'Y'), ('R6', 'Y');
    create table cnt_branch (ref text, branch text);
    insert into cnt_branch values ('R1', 'JKT'), ('R2', 'X'), ('R6', 'BDG');
    create table cnt_big as select g as id, now() as updated_at, 'B' || g as ref, 1 as amount from generate_series(1, ${COUNT_ROWS_MAX + 1}) g`);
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
  await grant(A, "google", "config_checker");
  await grant(A, "apple", "operator");
  await grant(B, "google", "source_admin");
  t = { adm: await signIn("admin"), mk: await signIn("viewer"), chk: await signIn("google"), op: await signIn("apple"), otherAdm: await signIn("google") };
  await db.delete(activity);
});

afterEach(async () => {
  // the jobs the starts queued: no worker runs them here
  await (await boss()).deleteAllJobs(QUEUES.sourcesCount).catch(() => {});
});

describe("POST …/versions/:versionId/count, then the worker's count", () => {
  it("counts the table, then every row through both lookups in order and the mapping: each row once, nothing written but the count", async () => {
    const { s, v } = await made();
    await db.delete(activity);
    const r = await start(s, v);
    expect(r.status).toBe(201);
    const queued = await json<SourceCountDto>(r);
    expect(queued).toMatchObject({ status: "queued", businessDate: null, rowsDone: 0, rowsTotal: null, funnel: null, error: null, startedBy: expect.any(String) });
    expect((await state(s, v)).latest).toMatchObject({ id: queued.id, status: "queued" });
    await work(queued.id);
    const { latest, previous } = await state(s, v);
    expect(previous).toBeNull();
    expect(latest).toMatchObject({ status: "done", rowsDone: 8, rowsTotal: 8, error: null, finishedAt: expect.any(String) });
    // R7 left out by amount > 0 before the lookups; R5 skipped by auth; R3, R4 by branch; R2 left out by branch X; R8 quarantined (no ref); R1, R6 kept
    expect(latest!.funnel).toEqual({
      table: { name: "public.cnt_txn", rows: 8 }, tableNote: null, query: null, dated: null, deleted: 0, leftBefore: 1,
      lookups: [{ name: "auth", skipped: 1 }, { name: "branch", skipped: 2 }], leftAfter: 1, quarantined: 1, kept: 2,
    });
    // a count is no change of the space: no entry; the source database was only read
    expect(await db.select().from(activity)).toEqual([]);
    expect(await src.unsafe("select count(*)::int as n from cnt_txn")).toEqual([{ n: 8 }]);
  });

  it("in query mode: the one table its FROM names, then the query's own rows (its WHERE); a join says why the table is left out", async () => {
    const query = (q: string): SourceSpec["input"] => ({ kind: "db_watermark", query: q, watermark: { column: "updated_at", id_columns: ["id"] }, chunk: 100 });
    const { s, v, c } = await made((x) => spec(x, { input: query("SELECT id, updated_at, ref, amount FROM cnt_txn WHERE id <> 5") }));
    await work((await json<SourceCountDto>(start(s, v))).id);
    expect((await state(s, v)).latest!.funnel).toMatchObject({ table: { name: "cnt_txn", rows: 8 }, tableNote: null, query: 7, lookups: [{ name: "auth", skipped: 0 }, { name: "branch", skipped: 2 }], kept: 2 });
    const joined = spec(c, { input: query("SELECT x.id, x.updated_at, x.ref, x.amount FROM cnt_txn x JOIN cnt_auth a ON a.ref = x.ref") });
    await work((await json<SourceCountDto>(start(s, v, { spec: joined }))).id);
    expect((await state(s, v)).latest!.funnel).toMatchObject({
      table: null, tableNote: "The query joins more than one table, so the table it reads can't be told.", query: 5, lookups: [{ name: "auth", skipped: 0 }, { name: "branch", skipped: 2 }], kept: 2,
    });
  });

  it("counts one business date when asked: the mapping's date, before any lookup", async () => {
    const { s, v } = await made();
    const c = await json<SourceCountDto>(start(s, v, { businessDate: "2026-11-02" }));
    expect(c.businessDate).toBe("2026-11-02");
    await work(c.id);
    expect((await state(s, v)).latest!.funnel).toEqual({
      table: { name: "public.cnt_txn", rows: 8 }, tableNote: null, query: null, dated: { date: "2026-11-02", rows: 6 }, deleted: 0, leftBefore: 0,
      lookups: [{ name: "auth", skipped: 1 }, { name: "branch", skipped: 2 }], leftAfter: 1, quarantined: 1, kept: 1,
    });
  });

  it("refuses a query past 200,000 rows before reading any", async () => {
    const { s, v } = await made((c) => spec(c, { keep: [], lookups: [], mapping: { business_date: { field: "updated_at" }, ext_ref: { field: "ref" }, attrs: {} },
      input: { kind: "db_watermark", table: "public.cnt_big", watermark: { column: "updated_at", id_columns: ["id"] }, chunk: 100 } }));
    const c = await json<SourceCountDto>(start(s, v));
    await work(c.id);
    const { latest } = await state(s, v);
    expect(latest).toMatchObject({ status: "failed", rowsDone: 0, funnel: null, error: "The table gives 200,001 rows; a count reads 200,000 at most. Narrow the source's query with a WHERE, or count a snapshot source's single date." });
  });

  it("a lookup that fails stops the count in the database's own words, kept for the version", async () => {
    const { s, v, c } = await made();
    const bad = spec(c, { lookups: [lookup("auth", c, AUTH.replace("t.ok", "t.nope"), "ok"), lookup("branch", c, BRANCH, "branch")] });
    // a draft saved as it is: the count takes the unsaved spec, checked as a save
    const r = await json<SourceCountDto>(start(s, v, { spec: bad }));
    await work(r.id);
    expect((await state(s, v)).latest).toMatchObject({ status: "failed", funnel: null, error: "Lookup auth: The database refused the query (42703): column t.nope does not exist, at character 14." });
  });

  it("one count at a time per version: a second start is 409 while the first may run; a count whose job is gone ends as stopped", async () => {
    const { s, v } = await made();
    const first = await json<SourceCountDto>(start(s, v));
    const again = await start(s, v);
    expect([again.status, (await errOf(again)).code]).toEqual([409, "invalid_state"]);
    // the worker died: its job is gone
    await (await boss()).deleteJob(QUEUES.sourcesCount, first.id);
    expect((await state(s, v)).latest).toMatchObject({ id: first.id, status: "failed", error: "The count stopped before it finished: the worker that ran it stopped. Count again." });
    const second = await json<SourceCountDto>(start(s, v));
    expect(second.status).toBe("queued");
    const [old] = await db.select().from(sourceCounts).where(eq(sourceCounts.id, first.id));
    expect(old).toMatchObject({ status: "failed" });
    // the stopped one, the new one done, the stopped one not done: previous is the last done while latest isn't
    await work(second.id);
    const third = await json<SourceCountDto>(start(s, v));
    expect(await state(s, v)).toMatchObject({ latest: { id: third.id, status: "queued" }, previous: { id: second.id, status: "done" } });
    // the worker sees a count twice (a duplicate delivery): the second does nothing
    await work(second.id);
    expect((await state(s, v)).previous).toMatchObject({ id: second.id, status: "done" });
  });

  it(`at most ${COUNT_STARTS_PER_HOUR} starts an hour per user, 429 with Retry-After past them`, async () => {
    const { s, v } = await made();
    for (let i = 0; i < COUNT_STARTS_PER_HOUR; i++) expect([201, 409]).toContain((await start(s, v)).status);
    const r = await start(s, v);
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    // another user has their own
    expect((await start(s, v, {}, t.mk)).status).toBe(409);
  });
});

describe("the count routes' guards and rules", () => {
  it("the preview's roles; a config checker counts the version as saved only; 404 for another's or an unknown id; 400 after the guard", async () => {
    const { s, v, c } = await made();
    expect((await start(s, v, {}, t.op)).status).toBe(403);
    expect((await call("GET", `${base()}/${s.id}/versions/${v.id}/count`, { token: t.op })).status).toBe(403);
    expect((await call("GET", `${base()}/${s.id}/versions/${v.id}/count`)).status).toBe(401);
    expect((await start(s, v, { spec: spec(c) }, t.chk)).status).toBe(403);
    expect((await start(s, v, {}, t.chk)).status).toBe(201);
    // the body's 400 comes after the guard
    expect((await start(s, v, { businessDate: "2026-02-30" }, t.op)).status).toBe(403);
    expect((await start(s, v, { businessDate: "2026-02-30" })).status).toBe(400);
    expect((await start(s, v, { what: 1 })).status).toBe(400);
    expect((await call("POST", `${base()}/${s.id}/versions/not-a-uuid/count`, { token: t.adm, body: {} })).status).toBe(404);
    expect((await call("POST", `${base()}/${s.id}/versions/${Bun.randomUUIDv7()}/count`, { token: t.adm, body: {} })).status).toBe(404);
    expect((await call("GET", `${base(B)}/${s.id}/versions/${v.id}/count`, { token: t.otherAdm })).status).toBe(404);
    // a config maker may count unsaved edits, but not change the lookups (a source admin's)
    const r = await start(s, v, { spec: spec(c, { lookups: [lookup("auth", c, `${AUTH} AND t.ok = 'Y'`, "ok"), lookup("branch", c, BRANCH, "branch")] }) }, t.mk);
    expect([r.status, (await errOf(r)).message]).toEqual([400, "Only a source admin changes the lookups."]);
  });

  it("a file source has nothing to count; a version without a spec says to save one", async () => {
    const f = await json<SourceDto>(call("POST", base(), { token: t.adm, body: { code: "fl", name: "File", kind: "file_inbox", draft: true } }));
    const r = await start(f, f.draft!);
    expect([r.status, (await errOf(r)).message]).toEqual([400, "This version has no fields and mapping yet. Save them, then count."]);
  });
});

describe("source_counts", () => {
  it("is visible in its own space only (forced row level security)", async () => {
    const { s, v } = await made();
    await start(s, v);
    const seen = (space: string) => withSpace({ spaceIds: [space], userId: null }, async (tx) => {
      await asAppRole(tx);
      return (await tx.select({ id: sourceCounts.id }).from(sourceCounts)).length;
    });
    expect([await seen(A), await seen(B)]).toEqual([1, 0]);
  });

  it("the janitor purges counts started more than 24 hours ago, in every space", async () => {
    const { s, v } = await made();
    const old = await json<SourceCountDto>(start(s, v));
    await work(old.id);
    await db.update(sourceCounts).set({ createdAt: sql`now() - interval '25 hours'` }).where(eq(sourceCounts.id, old.id));
    const fresh = await json<SourceCountDto>(start(s, v));
    expect(await purgeCounts(db)).toEqual({ source_counts: 1 });
    expect((await db.select({ id: sourceCounts.id }).from(sourceCounts)).map((x) => x.id)).toEqual([fresh.id]);
    expect(await purgeCounts(db)).toEqual({ source_counts: 0 });
  });

  it("runCount leaves a count that isn't queued as it is", async () => {
    expect(await runCount(db, A, Bun.randomUUIDv7())).toBeUndefined();
  });
});
