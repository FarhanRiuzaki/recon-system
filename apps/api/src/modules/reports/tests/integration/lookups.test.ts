// Lookups of a report design (DEC-072 stage 4): the space's report databases (who registers them, the password never
// answered nor logged, the stored one only for the same server), a design's lookups (who may write one, SELECT only,
// a database of the space), and the rows: a match fills the lookup's fields, no match keeps the row with them empty,
// the first of several answer rows is used and said, a customer column is masked, a failing lookup fails the file
// (final for a refused query, thrown for the queue to try again when the database doesn't answer).
// The other database is the tests' `<test>_src` PostgreSQL, read through the real connector.
import type { SQL } from "bun";
import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@starterkit/shared/contracts/common";
import type { ReportDatabaseDto, ReportDto, ReportFileDto, ReportLookup, ReportSpec, ReportTemplateDto, ReportVersionDto } from "@starterkit/shared/contracts/reports";
import { columnFor } from "@starterkit/shared/report-spec";
import type { SpaceRole } from "@starterkit/shared/spaces";
import { eq } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { sourceDb } from "../../../../../test/helpers/source-db";
import { db } from "../../../../kernel/db";
import { boss } from "../../../../kernel/jobs";
import { ensureMonthPartitions } from "../../../../kernel/partitions";
import { activity } from "../../../audit";
import { reconItems } from "../../../engine";
import { records } from "../../../ingest";
import { spaceMembers, spaces, withSpace } from "../../../spaces";
import { users } from "../../../users";
import { reportDatabases, reportFiles } from "../../index";
import { makeFile } from "../../make";
import { breakDetail } from "../designs";
import { D, makeSource, plainSource, put, recon, spec as reconSpec } from "../fixtures";

const ROOT = process.env.INBOX_ROOTS!.split(",")[0]!;
let src: SQL, secret: Awaited<ReturnType<typeof sourceDb>>["secret"];
let A: string, B: string, CFG: string, CODE: string, ad: string, mk: string, vw: string, T: ReportTemplateDto, V: ReportVersionDto;
const base = (s = A) => `/v1/spaces/${s}/reports`;
const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;
const status = async (r: Promise<Response>) => (await r).status;
const errorOf = async (r: Promise<Response>) => ((await (await r).json()) as { error: { message: string } }).error.message;
const scope = () => ({ spaceIds: [A], userId: null });
const conn = (more: object = {}) => ({ name: "Core banking", engine: "postgres", host: secret.host, port: secret.port, database: secret.database, user: secret.user, password: secret.password, ...more });
const addDb = (b: object = conn()) => json<ReportDatabaseDto>(call("POST", `${base()}/databases`, { token: ad, body: b }));
const QUERY = "SELECT k._k, t.branch AS branch, t.holder AS holder FROM :keys k JOIN rl_ref t ON t.ref = k.ref";
const lookup = (database: string, o: Partial<ReportLookup> = {}): ReportLookup =>
  ({ name: "core", database, keys: [{ as: "ref", ref: "a:ext_ref" }], query: QUERY, columns: ["branch", "holder"], customer: ["holder"], ...o });
/** Reference, branch and holder of every unmatch result. */
const design = (lookups: ReportLookup[], more: Partial<ReportSpec> = {}): ReportSpec => {
  const e = breakDetail();
  return { ...e, columns: [columnFor("c1", "a:ext_ref", "Reference"), columnFor("c2", "lookup:core.branch", "Branch"), columnFor("c3", "lookup:core.holder", "Holder")], output: { ...e.output, format: "csv", fileName: "lk_{date}" }, lookups, ...more };
};
const save = (spec: unknown, token = ad) => call("PATCH", `${base()}/templates/${T.id}/versions/${V.id}`, { token, body: { spec } });
type Preview = { lines: { kind: string; cells: string[] }[]; problems: { columnId: string; message: string }[]; notes: string[] };
const preview = (spec: ReportSpec, token = ad) => call("POST", `${base()}/templates/${T.id}/versions/${V.id}/preview-draft`, { token, body: { date: D, spec } });

beforeAll(async () => {
  ({ sql: src, secret } = await sourceDb());
  await src.unsafe(`drop table if exists rl_ref;
    create table rl_ref (ref text not null, branch text, holder text);
    insert into rl_ref values ('R1', 'JKT', 'Budi Santoso'), ('R2', 'BDG', 'Siti Aminah'), ('R2', 'SBY', 'Siti Aminah')`);
});

beforeEach(async () => {
  await resetData();
  await (await boss()).deleteAllJobs();
  await db.delete(spaces);
  A = Bun.randomUUIDv7(); B = Bun.randomUUIDv7(); CODE = `l${A.slice(-10)}`;
  await db.insert(spaces).values([{ id: A, code: CODE, name: "Treasury" }, { id: B, code: `m${B.slice(-10)}`, name: "Ops" }]);
  const grant = async (u: string, role: SpaceRole) => { const [x] = await db.select({ id: users.id }).from(users).where(eq(users.username, u)); await db.insert(spaceMembers).values({ spaceId: A, userId: x!.id, role }); };
  // admin: registers databases (source_admin) and designs; google: designs only; apple: reads
  await grant("admin", "space_admin"); await grant("admin", "config_maker"); await grant("admin", "source_admin"); await grant("google", "config_maker"); await grant("apple", "viewer");
  [ad, mk, vw] = [await signIn("admin"), await signIn("google"), await signIn("apple")];
  await db.transaction(async (tx) => { await ensureMonthPartitions(tx, records, new Date(`${D}T00:00:00Z`), 1); await ensureMonthPartitions(tx, reconItems, new Date(`${D}T00:00:00Z`), 1); });
  const [sa, sb] = [await makeSource(A, plainSource()), await makeSource(A, plainSource())];
  CFG = (await recon(A, reconSpec(sa.sourceId, sb.sourceId, []))).configId;
  const recs = await put(sa, [{ ref: "R1", amount: 100n, date: D }, { ref: "R2", amount: 5n, date: D }, { ref: "R3", amount: 7n, date: D }]);
  await db.insert(reconItems).values(recs.map((recordId) => ({ id: Bun.randomUUIDv7(), spaceId: A, configId: CFG, recordId, side: "a", status: "break", businessDate: D })));
  T = await json<ReportTemplateDto>(call("POST", `${base()}/templates`, { token: ad, body: { configId: CFG, name: "External" } }));
  V = (await json<{ items: ReportVersionDto[] }>(call("GET", `${base()}/templates/${T.id}/versions`, { token: ad }))).items[0]!;
  await db.delete(activity);
});

describe("report databases", () => {
  it("who may connect the space to a database registers them; the password is needed, never answered nor logged; a designer sees the name only", async () => {
    expect(await status(call("POST", `${base()}/databases`, { token: mk, body: conn() }))).toBe(403);
    expect(await status(call("POST", `${base()}/databases/test`, { token: mk, body: conn() }))).toBe(403);
    const { password: _, ...bare } = conn();
    expect(await errorOf(call("POST", `${base()}/databases`, { token: ad, body: bare }))).toBe("Enter the password.");
    expect(await status(call("POST", `${base()}/databases`, { token: ad, body: conn({ engine: "oracle" }) }))).toBe(400);
    const made = await call("POST", `${base()}/databases`, { token: ad, body: conn() });
    expect(made.status).toBe(201);
    const d = (await made.json()) as ReportDatabaseDto;
    expect(d).toMatchObject({ name: "Core banking", engine: "postgres", server: { host: secret.host, database: secret.database, user: secret.user }, designs: 0 });
    expect(JSON.stringify(d)).not.toContain("password");
    const [stored] = await withSpace(scope(), (tx) => tx.select().from(reportDatabases));
    expect(stored!.secretEnc.startsWith("v1:")).toBe(true);
    const [entry] = await db.select({ after: activity.after }).from(activity).where(eq(activity.action, "report.database.create"));
    expect(entry!.after).toMatchObject({ name: "Core banking", host: secret.host, tlsOff: true });
    expect(JSON.stringify(entry!.after)).not.toContain("password");
    expect(await status(call("POST", `${base()}/databases`, { token: ad, body: conn() }))).toBe(409);
    // a designer picks by name and never sees the server; a viewer lists too (the design's page names it)
    const seen = (await json<Page<ReportDatabaseDto>>(call("GET", `${base()}/databases`, { token: mk }))).items;
    expect(seen.map((x) => [x.name, x.server])).toEqual([["Core banking", undefined]]);
    expect(await status(call("GET", `${base()}/databases`, { token: vw }))).toBe(200);
    expect(await status(call("GET", `${base()}/databases`, {}))).toBe(401);
    expect(await status(call("PATCH", `${base(B)}/databases/${d.id}`, { token: ad, body: conn() }))).toBe(403);
    expect(await status(call("DELETE", `${base()}/databases/not-a-uuid`, { token: ad }))).toBe(404);
  });

  it("a change keeps the stored password for the same server only; Test connection runs SELECT 1 and stores nothing", async () => {
    const d = await addDb();
    const { password: _, ...bare } = conn();
    expect((await json<ReportDatabaseDto>(call("PATCH", `${base()}/databases/${d.id}`, { token: ad, body: { ...bare, name: "Core" } }))).name).toBe("Core");
    expect(await errorOf(call("PATCH", `${base()}/databases/${d.id}`, { token: ad, body: { ...bare, name: "Core", host: "other.example" } }))).toBe("Type the password again: the saved one goes only to the server, database and user it was saved for.");
    const [entry] = await db.select().from(activity).where(eq(activity.action, "report.database.update"));
    expect([entry!.before, entry!.after]).toEqual([{ name: "Core banking" }, { name: "Core" }]);
    const { name: __, ...typed } = conn();
    expect(await json(call("POST", `${base()}/databases/test`, { token: ad, body: typed }))).toMatchObject({ ok: true });
    const { password: ___, ...saved } = typed;
    expect(await json(call("POST", `${base()}/databases/test`, { token: ad, body: { ...saved, id: d.id } }))).toMatchObject({ ok: true });
    expect(await errorOf(call("POST", `${base()}/databases/test`, { token: ad, body: saved }))).toBe("Enter the password.");
    expect(await json(call("POST", `${base()}/databases/test`, { token: ad, body: { ...typed, database: "no_such_db_here" } }))).toMatchObject({ ok: false });
    // a test stores nothing and writes no entry: the one database is the one added
    expect((await withSpace(scope(), (tx) => tx.select().from(reportDatabases))).length).toBe(1);
    expect((await db.select().from(activity).where(eq(activity.action, "report.database.create"))).length).toBe(1);
  });
});

describe("a design's lookups", () => {
  it("writing one takes the permission to see lookup servers on top of report.edit; the rest of the design stays a designer's", async () => {
    const d = await addDb();
    const refused = await save(design([lookup(d.id)]), mk);
    expect([refused.status, await errorOf(Promise.resolve(save(design([lookup(d.id)]), mk)))]).toEqual([403, "A lookup reads another database: only who may see a lookup's server changes a design's lookups. The rest of the design is yours to change."]);
    expect((await save(design([lookup(d.id)]))).status).toBe(200);
    // the designer renames a column of the design that holds the lookup; changing the lookup's query is refused
    const renamed = design([lookup(d.id)]);
    renamed.columns[1]!.header = "Office";
    expect((await save(renamed, mk)).status).toBe(200);
    expect((await save(design([lookup(d.id, { query: `${QUERY} WHERE t.branch <> 'X'` })]), mk)).status).toBe(403);
    expect((await json<Page<ReportDatabaseDto>>(call("GET", `${base()}/databases`, { token: ad }))).items[0]!.designs).toBe(1);
    expect(await errorOf(call("DELETE", `${base()}/databases/${d.id}`, { token: ad }))).toBe("The report design “External” looks values up in this database. Remove the lookup from it first.");
    expect((await save(design([]), ad)).status).toBe(400); // its columns still read the lookup
    expect((await save({ ...breakDetail() }, ad)).status).toBe(200);
    expect(await json(call("DELETE", `${base()}/databases/${d.id}`, { token: ad }))).toEqual({ ok: true });
  });

  it("SELECT only, on a database of the space; no lookup on the daily recap; a field of a lookup that is gone is refused", async () => {
    const d = await addDb();
    expect(await errorOf(save(design([lookup(Bun.randomUUIDv7())])))).toBe("Check lookups.0.database: Pick the lookup's database: this space has no such report database.");
    for (const query of ["UPDATE rl_ref SET branch = 'x' WHERE ref IN (SELECT ref FROM :keys k)", "SELECT k._k FROM :keys k; DROP TABLE rl_ref", "SELECT 1 AS _k", "SELECT k._k, t.branch INTO x FROM :keys k JOIN rl_ref t ON t.ref = k.ref"]) {
      const r = await save(design([lookup(d.id, { query })]));
      expect([query, r.status, (await errorOf(Promise.resolve(r))).startsWith("Check lookups.0.query: ")]).toEqual([query, 400, true]);
    }
    expect((await save(design([lookup(d.id)], { dataset: "recap" }))).status).toBe(400);
    expect((await save(design([lookup(d.id, { customer: ["nope"] })]))).status).toBe(400);
    expect((await save(design([lookup(d.id, { keys: [{ as: "ref", ref: "lookup:core.branch" }] })]))).status).toBe(400);
    expect((await save(design([lookup(d.id, { columns: ["branch"], customer: [] })]))).status).toBe(400); // c3 reads holder
    expect((await src`select count(*)::int as n from rl_ref`)[0].n).toBe(3);
  });
});

describe("rows with their lookup", () => {
  it("a match fills the fields, no match keeps the row with them empty, the first of several answers is used and said; a customer column is masked; a filter reads a lookup column", async () => {
    const d = await addDb();
    const p = await json<Preview>(preview(design([lookup(d.id, { query: `${QUERY} ORDER BY t.branch` })])));
    expect(p.lines.map((l) => l.cells)).toEqual([["R1", "JKT", "········toso"], ["R2", "BDG", "·······inah"], ["R3", "", ""]]);
    expect(p.problems).toEqual([]); // a note tells, it never blocks Activate
    expect(p.notes).toEqual(["Lookup core: 1 key has more than one answer row; the first is used. Answer one row per key (MAX(…) with GROUP BY k._k) to choose which."]);
    const only = await json<Preview>(preview(design([lookup(d.id, { query: `${QUERY} ORDER BY t.branch` })], { rows: { filters: [{ ref: "lookup:core.branch", op: "is", value: ["JKT"] }] } })));
    expect(only.lines.map((l) => l.cells[0])).toEqual(["R1"]);
    const none = await json<Preview>(preview(design([lookup(d.id, { query: `${QUERY} WHERE t.branch = 'NONE'` })])));
    expect(none.lines.map((l) => l.cells[1])).toEqual(["", "", ""]);
    expect(none.notes).toEqual(["Lookup core matched none of the 3 keys of these rows: its columns are empty."]);
    // a formula reads a lookup column
    const f = design([lookup(d.id, { query: `${QUERY} ORDER BY t.branch` })]);
    f.columns[1] = { ...f.columns[1]!, content: { kind: "formula", cel: 'lookup.core.branch + "-" + a.ext_ref' } };
    expect((await json<Preview>(preview(f))).lines.map((l) => l.cells[1])).toEqual(["JKT-R1", "BDG-R2", "-R3"]);
    // a query the database refuses: 400 with the lookup's name; nothing was written there
    const bad = await preview(design([lookup(d.id, { query: "SELECT k._k, t.branch AS branch, t.holder AS holder FROM :keys k JOIN rl_missing t ON t.ref = k.ref" })]));
    expect([bad.status, (await errorOf(Promise.resolve(bad))).startsWith("Lookup core: ")]).toEqual([400, true]);
    expect((await src`select count(*)::int as n from rl_ref`)[0].n).toBe(3);
  });

  it("the file holds the lookup's columns; a refused query fails the file for good, a database that doesn't answer is left to the queue's next try", async () => {
    const d = await addDb();
    expect((await save(design([lookup(d.id, { query: `${QUERY} ORDER BY t.branch` })]))).status).toBe(200);
    expect(await status(call("POST", `${base()}/templates/${T.id}/versions/${V.id}/submit`, { token: ad }))).toBe(200);
    const R = await json<ReportDto>(call("POST", `${base()}/items`, { token: ad, body: { templateId: T.id, name: "To the regulator" } }));
    const ask = () => json<ReportFileDto>(call("POST", `${base()}/files`, { token: ad, body: { reportId: R.id, from: D, to: D } }));
    const rowOf = async (id: string) => (await withSpace(scope(), (tx) => tx.select().from(reportFiles).where(eq(reportFiles.id, id))))[0]!;
    const f = await ask();
    await makeFile(db, A, f.id);
    expect(await rowOf(f.id)).toMatchObject({ status: "ready", rows: 3 });
    const text = readFileSync(path.join(ROOT, CODE, ".reports", `${f.id}.csv`), "utf8");
    expect(text).toContain("R1,JKT,········toso");
    expect(text).toContain("R3,,");
    // the table is gone: the database refuses the query, the file fails with the lookup named, no retry
    await src.unsafe("alter table rl_ref rename to rl_ref_away");
    try {
      const g = await ask();
      expect(await makeFile(db, A, g.id).catch((e) => e)).toBeUndefined();
      const failed = await rowOf(g.id);
      expect([failed.status, failed.error?.startsWith("Lookup core: ")]).toEqual(["failed", true]);
    } finally {
      await src.unsafe("alter table rl_ref_away rename to rl_ref");
    }
    // the server doesn't answer: thrown, so the queue tries again; the file says which lookup meanwhile
    await call("PATCH", `${base()}/databases/${d.id}`, { token: ad, body: conn({ host: "127.0.0.1", port: 9, options: { tls: false, connectTimeoutSeconds: 1 } }) });
    const h = await ask();
    expect((await makeFile(db, A, h.id).catch((e) => e)) instanceof Error).toBe(true);
    const down = await rowOf(h.id);
    expect([down.status, down.error?.startsWith("Lookup core: ")]).toEqual(["failed", true]);
  });
});
