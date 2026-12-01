import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { SQL } from "bun";
import { copyFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImportFeedSpec } from "@starterkit/shared/contracts/imports";
import { billerFileParts } from "@starterkit/shared/import-files";
import { migrate } from "../../src/db/migrate";

const url = process.env.DATABASE_URL!;
/** Every migration file, in the order the runner applies them (file name order). */
const FILES = (await readdir(join(import.meta.dir, "../../drizzle"))).filter((f) => f.endsWith(".sql")).sort();
const admin = new SQL(url, { max: 1 });
let schema: string;
let db: SQL;

// Each test migrates a fresh schema (first on the search path) of the test database; `public` stays for pg_trgm.
beforeEach(async () => {
  schema = `mig_${Bun.randomUUIDv7().replaceAll("-", "")}`;
  await admin.unsafe(`create schema ${schema}`);
  db = new SQL(url, { max: 4, connection: { search_path: `${schema}, public` } });
});
afterEach(async () => {
  await db.close();
  await admin.unsafe(`drop schema ${schema} cascade`);
});

describe("migrate", () => {
  it("applies every file once, in order; a second run applies nothing", async () => {
    expect(FILES.slice(0, 2)).toEqual(["0000_init.sql", "0001_custom.sql"]);
    expect(await migrate(db)).toEqual(FILES);
    expect(await migrate(db)).toEqual([]);
    const [row] = await db`select count(*)::int as n from information_schema.tables where table_schema = ${schema} and table_name = 'users'`;
    expect(row.n).toBe(1);
    await db`insert into activity (id, actor_name, action, target_type, target_id, target_label) values (${Bun.randomUUIDv7()}, 'a', 'x', 't', '1', 'l')`;
    // A Bun SQL query under expect().rejects never settles (Bun 1.4.3), so catch it.
    const err = await db`update activity set action = 'y'`.catch((e: Error) => e);
    expect(String(err)).toContain("audit rows are append-only");
  });

  it("no migration names the public schema (each one runs in the schema first on the search_path)", async () => {
    const dir = join(import.meta.dir, "../../drizzle");
    const named = [];
    for (const f of (await readdir(dir)).filter((x) => x.endsWith(".sql"))) if ((await Bun.file(join(dir, f)).text()).includes('"public".')) named.push(f);
    expect(named).toEqual([]);
  });

  it("0066 rewrites a stored watermark id_column to id_columns, leaves the rest of the spec and new specs alone", async () => {
    const dir = await mkdtemp(join(tmpdir(), "migrations-"));
    try {
      const src = join(import.meta.dir, "../../drizzle");
      for (const f of FILES.filter((x) => x < "0066")) await copyFile(join(src, f), join(dir, f));
      await migrate(db, dir);
      const [space, source] = [Bun.randomUUIDv7(), Bun.randomUUIDv7()];
      await db`insert into spaces (id, code, name) values (${space}, 'mig', 'Mig')`;
      await db`insert into sources (id, space_id, code, name, kind) values (${source}, ${space}, 'mig', 'Mig', 'db_watermark')`;
      const input = { kind: "db_watermark", table: "t", watermark: { column: "u", id_column: "id" }, lookback_seconds: 60, chunk: 10 };
      const fresh = { ...input, watermark: { column: "u", id_columns: ["a", "b"] } };
      const [old, now, none] = [Bun.randomUUIDv7(), Bun.randomUUIDv7(), Bun.randomUUIDv7()];
      await db`insert into source_versions (id, space_id, source_id, version, status, spec, spec_hash) values
        (${old}, ${space}, ${source}, 1, 'published', ${{ calendar: "id-default", input }}, 'h1'),
        (${now}, ${space}, ${source}, 2, 'draft', ${{ calendar: "id-default", input: fresh }}, 'h2'),
        (${none}, ${space}, ${source}, 3, 'retired', ${null}, null)`;
      await copyFile(join(src, FILES.find((x) => x.startsWith("0066"))!), join(dir, FILES.find((x) => x.startsWith("0066"))!));
      expect(await migrate(db, dir)).toEqual([FILES.find((x) => x.startsWith("0066"))!]);
      const got = Object.fromEntries((await db`select id, spec, spec_hash from source_versions`).map((r: { id: string; spec: unknown; spec_hash: string }) => [r.id, r]));
      expect(got[old].spec).toEqual({ calendar: "id-default", input: { ...input, watermark: { column: "u", id_columns: ["id"] } } });
      expect(got[old].spec_hash).toBe("h1");
      expect(got[now].spec).toEqual({ calendar: "id-default", input: fresh });
      expect(got[none].spec).toBeNull();
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("0084 turns a feed's query and mapping into its first query card, and leaves a spec without a query without cards", async () => {
    const dir = await mkdtemp(join(tmpdir(), "migrations-"));
    try {
      const src = join(import.meta.dir, "../../drizzle");
      const file = FILES.find((x) => x.startsWith("0084"))!;
      for (const f of FILES.filter((x) => x < "0084")) await copyFile(join(src, f), join(dir, f));
      await migrate(db, dir);
      const base = { kind: "db_host", batchPrefix: "HISTORY_TLHIST", startDate: "2026-10-31", due: { time: "06:30", graceMinutes: 30 } };
      const mapping = [{ column: "ref_id", expr: "row.TLBDS1" }];
      const specs = {
        full: { ...base, historySource: "KAI_TLHIST", query: "SELECT 1 WHERE x = :julian_mis_date", readinessQuery: "SELECT 1", mapping, codeRules: null },
        queryOnly: { ...base, historySource: "GARUDA_TLHIST", query: "SELECT 2 WHERE x = :mis_date" },
        mappingOnly: { ...base, historySource: "INDO_TLHIST", mapping },
        watch: { ...base, historySource: "WATCH_TLHIST" },
      };
      const ids = Object.fromEntries(Object.keys(specs).map((k) => [k, Bun.randomUUIDv7()]));
      for (const [k, spec] of Object.entries(specs)) await db`insert into import_feeds (id, name, spec) values (${ids[k]}, ${k}, ${spec})`;
      await copyFile(join(src, file), join(dir, file));
      expect(await migrate(db, dir)).toEqual([file]);
      const got = Object.fromEntries((await db`select name, spec from import_feeds`).map((r: { name: string; spec: unknown }) => [r.name, r.spec]));
      expect(got.full).toEqual({ ...base, historySource: "KAI_TLHIST", readinessQuery: "SELECT 1", codeRules: null, queries: [{ id: "q1", name: "Query 1", query: "SELECT 1 WHERE x = :julian_mis_date", mapping }] });
      expect(got.queryOnly).toEqual({ ...base, historySource: "GARUDA_TLHIST", queries: [{ id: "q1", name: "Query 1", query: "SELECT 2 WHERE x = :mis_date" }] });
      expect(got.mappingOnly).toEqual({ ...base, historySource: "INDO_TLHIST" });
      expect(got.watch).toEqual(specs.watch);
      // what it wrote is a spec the contract accepts
      for (const s of Object.values(got)) expect(ImportFeedSpec.safeParse(s).success).toBe(true);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("0099 keys a file feed by its File date: the location's offset removed, due a day after (days 1) unless set; host feeds untouched", async () => {
    const dir = await mkdtemp(join(tmpdir(), "migrations-"));
    try {
      const src = join(import.meta.dir, "../../drizzle");
      const file = FILES.find((x) => x.startsWith("0099"))!;
      for (const f of FILES.filter((x) => x < "0099")) await copyFile(join(src, f), join(dir, f));
      await migrate(db, dir);
      const biller = billerFileParts("kai", "/home/biller");
      // a biller's spec as stage 1 stored it: offsetDays 0, no due days
      const stored = { kind: "file", ...biller, due: { time: "15:00", graceMinutes: 60 }, location: { path: biller.location.path, offsetDays: 0, readySeconds: 60 } };
      const bare = { kind: "file", historySource: "BARE_FILE", startDate: "2026-11-01", due: { time: "09:00", graceMinutes: 0, days: 2 } };
      const host = { kind: "db_host", historySource: "KAI_TLHIST", batchPrefix: "HISTORY_TLHIST", startDate: "2026-10-31", due: { time: "06:30", graceMinutes: 30 } };
      for (const [name, kind, spec] of [["kai", "file", stored], ["bare", "file", bare], ["host", "db_host", host]] as const) {
        await db`insert into import_feeds (id, name, kind, spec) values (${Bun.randomUUIDv7()}, ${name}, ${kind}, ${spec})`;
      }
      expect(ImportFeedSpec.safeParse(stored).success).toBe(false);
      await copyFile(join(src, file), join(dir, file));
      expect(await migrate(db, dir)).toEqual([file]);
      const got = Object.fromEntries((await db`select name, spec from import_feeds`).map((r: { name: string; spec: unknown }) => [r.name, r.spec]));
      expect(got.kai).toEqual({ kind: "file", ...biller });
      expect(got.kai.due).toEqual({ time: "15:00", graceMinutes: 60, days: 1 });
      expect(got.bare).toEqual(bare);
      expect(got.host).toEqual(host);
      for (const s of Object.values(got)) expect(ImportFeedSpec.safeParse(s).success).toBe(true);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("0099 refuses a file feed whose offset isn't 0, naming it, and changes nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "migrations-"));
    try {
      const src = join(import.meta.dir, "../../drizzle");
      const file = FILES.find((x) => x.startsWith("0099"))!;
      for (const f of FILES.filter((x) => x < "0099")) await copyFile(join(src, f), join(dir, f));
      await migrate(db, dir);
      const biller = billerFileParts("kai", "/home/biller");
      const shifted = { kind: "file", ...biller, due: { time: "15:00", graceMinutes: 60 }, location: { path: "/out/CXRM010_MD{ddMMyyyy}*.TXT", offsetDays: 1, readySeconds: 60 } };
      await db`insert into import_feeds (id, name, kind, spec) values (${Bun.randomUUIDv7()}, ${"CXRM outgoing"}, ${"file"}, ${shifted})`;
      await copyFile(join(src, file), join(dir, file));
      const e = await migrate(db, dir).catch((x: unknown) => x);
      expect(String((e as Error).message)).toContain("CXRM outgoing (1 days)");
      const [row] = await db`select spec from import_feeds`;
      expect(row.spec).toEqual(shifted);
      expect((await db`select 1 from information_schema.columns where table_schema = ${schema} and table_name = 'import_checks' and column_name = 'report_date'`).length).toBe(0);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("a changed applied file throws", async () => {
    const dir = await mkdtemp(join(tmpdir(), "migrations-"));
    try {
      await writeFile(join(dir, "0001_a.sql"), "create table a (x int);");
      expect(await migrate(db, dir)).toEqual(["0001_a.sql"]);
      await writeFile(join(dir, "0001_a.sql"), "create table a (x bigint);");
      await writeFile(join(dir, "0002_b.sql"), "create table b (x int);");
      await expect(migrate(db, dir)).rejects.toThrow("migration 0001_a.sql changed after it was applied");
      const [row] = await db`select count(*)::int as n from information_schema.tables where table_schema = ${schema} and table_name = 'b'`;
      expect(row.n).toBe(0);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("a failing file rolls back and stays pending", async () => {
    const dir = await mkdtemp(join(tmpdir(), "migrations-"));
    try {
      await writeFile(join(dir, "0001_a.sql"), "create table a (x int); select nope_not_a_function();");
      await expect(migrate(db, dir)).rejects.toThrow();
      const [row] = await db`select count(*)::int as n from information_schema.tables where table_schema = ${schema} and table_name = 'a'`;
      expect(row.n).toBe(0);
      await writeFile(join(dir, "0001_a.sql"), "create table a (x int);");
      expect(await migrate(db, dir)).toEqual(["0001_a.sql"]);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("the CLI needs only a database URL, not the app secrets", async () => {
    const dir = await mkdtemp(join(tmpdir(), "no-env-")); // a cwd without .env, so Bun loads nothing
    try {
      const p = Bun.spawn(["bun", join(import.meta.dir, "../../src/db/migrate.ts")], {
        cwd: dir, env: { PATH: process.env.PATH, DATABASE_URL: url, LOG_LEVEL: "silent" }, stderr: "pipe",
      });
      expect(await p.exited).toBe(0);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("two concurrent migrate() calls apply each file once", async () => {
    const other = new SQL(url, { max: 2, connection: { search_path: `${schema}, public` } });
    try {
      const [a, b] = await Promise.all([migrate(db), migrate(other)]);
      expect([...a, ...b]).toEqual(FILES);
      const rows = await db`select name from schema_migrations`;
      expect(rows.map((r: { name: string }) => r.name).sort()).toEqual(FILES);
    } finally {
      await other.close();
    }
  });
});
