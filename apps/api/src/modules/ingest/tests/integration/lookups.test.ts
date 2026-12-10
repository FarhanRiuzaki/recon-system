// Source lookups through the pipeline (spec docs/superpowers/specs/2026-12-01-source-lookups-design.md §4), every
// handler as the app role (appRoleDb), the lookup asking a second table of `<test database>_src` over its own lookup
// connection: required and optional lookups, conditions and the mapping reading lookup values, the counters, the values
// kept with the raw row, a failure (several rows for one key, a SQL error, a missing column) failing the pull with the
// cursor where it was and nothing of the page stored, read-only execution, batches of 500, a file with lookups, and a
// source without lookups as it was.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import type { SourceLookup, SourceSpec } from "@starterkit/shared/contracts/sources";
import type { SQL } from "bun";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, isNull } from "drizzle-orm";
import { appRoleDb } from "../../../../../test/helpers/app-role";
import { truncateAll } from "../../../../../test/helpers/db";
import { sourceDb } from "../../../../../test/helpers/source-db";
import { encryptSecret } from "../../../../kernel/crypto";
import { db } from "../../../../kernel/db";
import { calendars, lookupConnections, sourceConnections, sources, sourceVersions } from "../../../sources";
import { spaces } from "../../../spaces";
import type { Connector, Secret } from "../../connectors";
import { rawRows, records, sourceCursors, sourceFiles, sourcePulls } from "../../schema";
import { ingestFile, ingestHooks, pullSource, scanSource } from "../../service";
import { todayIn } from "../../rules";
import { lookupWaitingText } from "@starterkit/shared/lookups";
import { shiftDate } from "@starterkit/ui/lib/format";

type Probe = Awaited<ReturnType<typeof appRoleDb>>;
type Src = { spaceId: string; sourceId: string };

let probe: Probe, src: SQL, secret: Secret;
const A = Bun.randomUUIDv7();
const CONN = Bun.randomUUIDv7();
const ROOT = process.env.INBOX_ROOTS!.split(",")[0]!;
const DIR = path.join(ROOT, `lookups-${Bun.randomUUIDv7()}`);
const defaultHooks = { ...ingestHooks };

const QUERY = `SELECT k._k, MAX(t.auth_by) AS auth_by, MAX(t.branch) AS branch
FROM :keys k JOIN lk_auth t ON t.auth_code = k.auth_code AND t.card_number = k.card_number AND t.amount = k.amount
GROUP BY k._k`;
const otorisasi = (o: Partial<SourceLookup> = {}): SourceLookup => ({
  name: "otorisasi", connection: CONN,
  keys: [{ as: "auth_code", from: "row.auth_code" }, { as: "card_number", from: "row.card_number" }, { as: "amount", from: "row.amount", type: "decimal" }],
  query: QUERY, columns: ["auth_by", "branch"], required: true, ...o,
});
const fields: SourceSpec["fields"] = [
  { name: "ref", type: "string", nullable: false, trim: true },
  { name: "auth_code", type: "string", nullable: true, trim: true },
  { name: "card_number", type: "string", nullable: true, trim: true },
  { name: "amount", type: "decimal", nullable: false, trim: true, format: { scale: 2 } },
  { name: "event_time", type: "datetime", nullable: false, trim: true },
];
const spec = (o: Partial<SourceSpec> = {}, l: SourceLookup[] | null = [otorisasi()]): SourceSpec => ({
  fields,
  mapping: {
    business_date: { field: "event_time" }, ext_ref: { field: "ref" }, amount_minor: { field: "amount" },
    attrs: { authorised_by: { field: "lookup.otorisasi.auth_by" }, branch: { cel: "lookup.otorisasi.branch" } },
  },
  derive: {}, key_fields: [], mutable: false, calendar: "id-default",
  keep: [{ field: "lookup.otorisasi.auth_by", op: "eq", value: "S" }],
  ...(l ? { lookups: l } : {}),
  input: { kind: "db_watermark", table: "public.lk_txn", watermark: { column: "updated_at", id_columns: ["id"] }, lookback_seconds: 0, chunk: 100 },
  ...o,
});

async function source(s: SourceSpec): Promise<Src> {
  const sourceId = Bun.randomUUIDv7();
  await db.insert(sources).values({ id: sourceId, spaceId: A, code: `s-${sourceId.slice(-12)}`, name: "S", kind: s.input.kind });
  await db.insert(sourceVersions).values({ id: Bun.randomUUIDv7(), spaceId: A, sourceId, version: 1, status: "published", spec: s, specHash: "h", makerId: A, publishedAt: new Date() });
  if (s.input.kind !== "file_inbox") {
    await db.insert(sourceConnections).values({ spaceId: A, sourceId, engine: "postgres", secretEnc: encryptSecret(JSON.stringify(secret)), options: { tls: false, connectTimeoutSeconds: 5 } });
  }
  if (s.lookups?.length) {
    await db.insert(lookupConnections).values({ id: CONN, spaceId: A, sourceId, engine: "postgres", secretEnc: encryptSecret(JSON.stringify(secret)), options: { tls: false, connectTimeoutSeconds: 5 } });
  }
  return { spaceId: A, sourceId };
}
const txn = (rows: [ref: string, auth: string | null, card: string | null, amount: string][], from = 0) =>
  src.unsafe(`insert into lk_txn (updated_at, ref, auth_code, card_number, amount, event_time) values ${rows.map((_, i) => `($${i * 5 + 1}::timestamptz, $${i * 5 + 2}, $${i * 5 + 3}, $${i * 5 + 4}, $${i * 5 + 5}::numeric, '2026-11-02T03:00:00Z')`).join(", ")}`,
    rows.flatMap((r, i) => [`2026-11-02T01:00:${String(from + i).padStart(2, "0")}Z`, ...r]));
const pulls = (s: Src) => db.select().from(sourcePulls).where(eq(sourcePulls.sourceId, s.sourceId)).orderBy(asc(sourcePulls.startedAt));
const recs = (s: Src) => db.select({ ref: records.extRef, attrs: records.attrs }).from(records).where(eq(records.sourceId, s.sourceId)).orderBy(asc(records.extRef));
const raws = (s: Src) => db.select({ payload: rawRows.payload, lookups: rawRows.lookups }).from(rawRows).where(eq(rawRows.sourceId, s.sourceId));
const cursor = async (s: Src) => (await db.select().from(sourceCursors).where(eq(sourceCursors.sourceId, s.sourceId)))[0];

beforeAll(async () => {
  probe = await appRoleDb();
  ({ sql: src, secret } = await sourceDb());
  await src.unsafe(`
    drop table if exists lk_txn, lk_auth, lk_log, lk_day;
    create table lk_day (d date not null);
    create table lk_txn (id bigint generated always as identity primary key, updated_at timestamptz not null, ref text not null, auth_code text, card_number text, amount numeric(18,2) not null, event_time timestamptz not null, status text not null default 'OK');
    create table lk_auth (auth_code varchar(10) not null, card_number varchar(19) not null, amount numeric(15,2) not null, auth_by char(1), branch text);
    create table lk_log (n int);
    create or replace function lk_write() returns int language sql as $$ insert into lk_log values (1) returning 1 $$;
  `);
});
afterAll(async () => {
  await probe.$client.close();
  await src.close();
  await rm(DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  Object.assign(ingestHooks, defaultHooks);
  await truncateAll();
  await db.insert(spaces).values({ id: A, code: "a", name: "A" });
  await db.insert(calendars).values({ id: Bun.randomUUIDv7(), code: "id-default", name: "Default", weekend: [6, 7], holidays: [] });
  await src.unsafe("truncate lk_txn restart identity; truncate lk_auth, lk_log, lk_day");
  await src.unsafe(`insert into lk_auth values ('A1', '4111', 100.50, 'S', 'JKT'), ('A2', '4222', 7, 'X', 'BDG'), ('A3', '4333', 12, 'S', null)`);
});

describe("a required lookup with a condition on its value (spec §3's example)", () => {
  it("keeps the confirmed rows with their lookup values, leaves out the rest and counts each apart; the values stay with the raw row", async () => {
    await txn([["R1", "A1", "4111", "100.5"], ["R2", "A2", "4222", "7.00"], ["R3", "A9", "4999", "1"], ["R4", null, "4111", "100.50"], ["R5", "A3", "4333", "12"]]);
    const s = await source(spec());
    expect(await pullSource(s, probe)).toBe("pulled");
    // R1: 100.5 sent as the decimal 100.5 finds 100.50; R2 is X (left out by the condition); R3 has no row; R4 has no key
    expect(await recs(s)).toEqual([
      { ref: "R1", attrs: { authorised_by: "S", branch: "JKT" } },
      { ref: "R5", attrs: { authorised_by: "S", branch: null } },
    ]);
    const [p] = await pulls(s);
    expect(p).toMatchObject({ status: "new", rows: 5, added: 2, leftOut: 1, lookupSkipped: 2, quarantined: 0, error: null });
    const r1 = (await raws(s)).find((r) => (r.payload as { ref: string }).ref === "R1");
    expect(r1?.lookups).toEqual({ otorisasi: { auth_by: "S", branch: "JKT" } });
  });

  it("an optional lookup keeps a row without a match, its lookup values empty", async () => {
    await txn([["R1", "A1", "4111", "100.50"], ["R3", "A9", "4999", "1"]]);
    const s = await source(spec({ keep: undefined }, [otorisasi({ required: false })]));
    expect(await pullSource(s, probe)).toBe("pulled");
    expect(await recs(s)).toEqual([{ ref: "R1", attrs: { authorised_by: "S", branch: "JKT" } }, { ref: "R3", attrs: { authorised_by: null, branch: null } }]);
    expect((await raws(s)).map((r) => r.lookups).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))))
      .toEqual([{ otorisasi: { auth_by: "S", branch: "JKT" } }, { otorisasi: null }]);
    expect((await pulls(s))[0]).toMatchObject({ added: 2, lookupSkipped: 0, leftOut: 0 });
  });

  it("a key value that isn't of its type quarantines the row instead of sending it", async () => {
    await src.unsafe(`insert into lk_txn (updated_at, ref, auth_code, card_number, amount, event_time) values ('2026-11-02T01:00:00Z', 'R1', 'A1', '4111', 100.50, '2026-11-02T03:00:00Z')`);
    const s = await source(spec({}, [otorisasi({ keys: [{ as: "auth_code", from: "row.auth_code", type: "integer" }, { as: "card_number", from: "row.card_number" }, { as: "amount", from: "row.amount", type: "decimal" }] })]));
    expect(await pullSource(s, probe)).toBe("pulled");
    expect((await pulls(s))[0]).toMatchObject({ added: 0, quarantined: 1, lookupSkipped: 0 });
  });
});

describe("a lookup that fails fails the pull (spec §4 step 6)", () => {
  const failsWith = async (s: Src, message: string | RegExp) => {
    expect(await pullSource(s, probe)).toBe("failed");
    const [p] = await pulls(s);
    expect(p?.status).toBe("failed");
    expect(p?.error).toMatch(message);
    expect((await cursor(s))?.lastError).toMatch(message);
    expect((await db.select({ status: sources.status }).from(sources).where(eq(sources.id, s.sourceId)))[0]!.status).toBe("active"); // failed, never paused
  };

  it("several rows for one key: nothing of the page stored, the cursor where it was, and the next pull tries again", async () => {
    await src.unsafe(`insert into lk_auth values ('A1', '4111', 100.50, 'S', 'SBY')`);
    await txn([["R1", "A1", "4111", "100.50"], ["R5", "A3", "4333", "12"]]);
    const plain = "SELECT k._k, t.auth_by, t.branch FROM :keys k JOIN lk_auth t ON t.auth_code = k.auth_code AND t.card_number = k.card_number AND t.amount = k.amount";
    const s = await source(spec({}, [otorisasi({ query: plain })]));
    await failsWith(s, /^Lookup otorisasi: more than one row answers one key \(auth_code, card_number, amount\)/);
    expect([(await recs(s)).length, (await raws(s)).length, (await cursor(s))?.watermark ?? null]).toEqual([0, 0, null]);
    await src.unsafe(`delete from lk_auth where branch = 'SBY'`);
    expect(await pullSource(s, probe)).toBe("pulled");
    expect((await recs(s)).map((r) => r.ref)).toEqual(["R1", "R5"]);
  });

  it("a failure on a later page leaves the pages before it stored and the cursor after them", async () => {
    await src.unsafe(`insert into lk_auth values ('A3', '4333', 12, 'S', 'DUP')`);
    await txn([["R1", "A1", "4111", "100.50"], ["R2", "A2", "4222", "7"], ["R5", "A3", "4333", "12"]]);
    const plain = "SELECT k._k, t.auth_by, t.branch FROM :keys k JOIN lk_auth t ON t.auth_code = k.auth_code AND t.card_number = k.card_number AND t.amount = k.amount";
    const s = await source(spec({ input: { kind: "db_watermark", table: "public.lk_txn", watermark: { column: "updated_at", id_columns: ["id"] }, lookback_seconds: 0, chunk: 2 } }, [otorisasi({ query: plain })]));
    await failsWith(s, /more than one row answers one key/);
    expect((await recs(s)).map((r) => r.ref)).toEqual(["R1"]);
    expect((await cursor(s))?.watermark).toBe("2026-11-02T01:00:01.000000Z");
  });

  it("a SQL error, a missing column and a key not sent fail it, never read as no match", async () => {
    await txn([["R1", "A1", "4111", "100.50"]]);
    const s = await source(spec({}, [otorisasi({ query: QUERY.replace("MAX(t.branch)", "MAX(t.no_such)") })]));
    await failsWith(s, /^Lookup otorisasi: The database refused the query \(42703\)\.$/);
    await truncateAll();
    await db.insert(spaces).values({ id: A, code: "a", name: "A" });
    await db.insert(calendars).values({ id: Bun.randomUUIDv7(), code: "id-default", name: "Default", weekend: [6, 7], holidays: [] });
    const t = await source(spec({}, [otorisasi({ query: QUERY.replace(", MAX(t.branch) AS branch", "") })]));
    await failsWith(t, "Lookup otorisasi: the answer has no column branch. The query must answer each column the lookup brings.");
    await truncateAll();
    await db.insert(spaces).values({ id: A, code: "a", name: "A" });
    await db.insert(calendars).values({ id: Bun.randomUUIDv7(), code: "id-default", name: "Default", weekend: [6, 7], holidays: [] });
    const u = await source(spec({}, [otorisasi({ query: QUERY.replace("SELECT k._k,", "SELECT k._k + 100 AS _k,") })]));
    await failsWith(u, /^Lookup otorisasi: the answer has a row whose _k wasn't sent\./);
    expect(await recs(u)).toEqual([]);
  });

  it("runs read-only: a function that writes is refused by the database, and nothing is written there", async () => {
    await txn([["R1", "A1", "4111", "100.50"]]);
    const q = "SELECT k._k, lk_write()::text AS auth_by, 'x' AS branch FROM :keys k";
    const s = await source(spec({}, [otorisasi({ query: q })]));
    await failsWith(s, /^Lookup otorisasi: The database refused the query \(25006\)\.$/); // read-only transaction
    expect(await src.unsafe("select count(*)::int as n from lk_log")).toEqual([{ n: 0 }]);
  });
});

describe("a required lookup that matches nothing (its table empty or reloading)", () => {
  it("fails the pull when none of 20 or more keys of a batch is found: nothing stored, the cursor where it was", async () => {
    await src.unsafe(`insert into lk_txn (updated_at, ref, auth_code, card_number, amount, event_time)
      select '2026-11-02T01:00:00Z'::timestamptz + make_interval(secs => g), 'R' || g, 'Z' || g, '4111', 1, '2026-11-02T03:00:00Z' from generate_series(0, 24) g`);
    const s = await source(spec());
    expect(await pullSource(s, probe)).toBe("failed");
    expect((await pulls(s))[0]?.error).toBe("Lookup otorisasi matched none of the 25 rows sent: its table may be empty or reloading. Nothing was stored; the next pull tries again.");
    expect([(await recs(s)).length, (await cursor(s))?.watermark ?? null]).toEqual([0, null]);
  });
});

describe("a lookup's Ready when (owner, 9 Dec: don't pull before the lookup's data is there)", () => {
  const READY = "SELECT 1 FROM lk_day WHERE d = :business_date";
  it("no row for yesterday: the pull waits, reads nothing, keeps the cursor and no error; once there, it reads", async () => {
    await txn([["R1", "A1", "4111", "100.50"], ["R3", "A3", "4333", "12"]]);
    const s = await source(spec({}, [otorisasi({ ready: READY })]));
    const yesterday = shiftDate(todayIn(new Date()), -1);
    await src.unsafe("insert into lk_day values ($1::date)", [shiftDate(yesterday, -1)]); // the day before is no use
    expect(await pullSource(s, probe)).toBe("waiting");
    const [p] = await pulls(s);
    expect([p!.status, p!.error, p!.rows]).toEqual(["waiting", lookupWaitingText("otorisasi", yesterday), 0]);
    expect([(await recs(s)).length, (await cursor(s))?.watermark ?? null, (await cursor(s))?.lastError ?? null]).toEqual([0, null, null]);
    await src.unsafe("insert into lk_day values ($1::date)", [yesterday]);
    expect(await pullSource(s, probe)).toBe("pulled");
    expect((await recs(s)).map((r) => r.ref)).toEqual(["R1", "R3"]);
    expect((await pulls(s)).map((x) => x.status)).toEqual(["waiting", "new"]);
  });
  it("a check written in full, without :business_date (owner, 10 Dec): no row waits and names no date; a row lets the pull read", async () => {
    await txn([["R1", "A1", "4111", "100.50"]]);
    const s = await source(spec({}, [otorisasi({ ready: "SELECT 1 FROM lk_day WHERE d = current_date - 1" })]));
    expect(await pullSource(s, probe)).toBe("waiting");
    const [p] = await pulls(s);
    expect([p!.status, p!.error, p!.rows]).toEqual(["waiting", lookupWaitingText("otorisasi"), 0]);
    expect(p!.error).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    await src.unsafe("insert into lk_day values (current_date - 1)");
    expect(await pullSource(s, probe)).toBe("pulled");
    expect((await recs(s)).map((r) => r.ref)).toEqual(["R1"]);
  });
  it("stg first (owner, 9 Dec): a run with no row past the cursor reads nothing and asks no lookup, Ready when included; a new row is read", async () => {
    await txn([["R1", "A1", "4111", "100.50"], ["R3", "A3", "4333", "12"]]);
    const yesterday = shiftDate(todayIn(new Date()), -1);
    await src.unsafe("insert into lk_day values ($1::date)", [yesterday]);
    let asked = 0;
    ingestHooks.lookupConnect = (c, ms) => {
      const x: Connector = defaultHooks.lookupConnect(c, ms);
      return { ...x, count: (f) => { asked++; return x.count(f); }, lookupRows: (q, k, r, cols) => { asked++; return x.lookupRows(q, k, r, cols); } };
    };
    // a look back of 5 minutes: every row of the load is in it, so each run read them all and asked the lookup again
    const base = spec({}, [otorisasi({ ready: READY })]);
    const s = await source({ ...base, input: { ...base.input, lookback_seconds: 300 } as SourceSpec["input"] });
    expect(await pullSource(s, probe)).toBe("pulled");
    expect((await recs(s)).map((r) => r.ref)).toEqual(["R1", "R3"]);
    const at = (await cursor(s))!.watermark;
    asked = 0;
    await src.unsafe("truncate lk_day"); // Ready when would hold the pull now: stg is asked first
    expect(await pullSource(s, probe)).toBe("pulled");
    expect([asked, (await pulls(s)).at(-1)!.status, (await pulls(s)).at(-1)!.rows, (await cursor(s))!.watermark]).toEqual([0, "nothing_new", 0, at]);
    // the feed adds a row: past the cursor, so Ready when is asked (and holds it), then the pull reads with its look back
    await txn([["R4", "A1", "4111", "100.50"]], 10);
    expect(await pullSource(s, probe)).toBe("waiting");
    await src.unsafe("insert into lk_day values ($1::date)", [yesterday]);
    expect(await pullSource(s, probe)).toBe("pulled");
    expect((await recs(s)).map((r) => r.ref)).toEqual(["R1", "R3", "R4"]);
    expect((await pulls(s)).map((x) => [x.status, x.rows, x.added])).toEqual([["new", 2, 2], ["nothing_new", 0, 0], ["waiting", 0, 0], ["new", 3, 1]]);
  });
  it("a check that isn't a plain SELECT fails the pull before running; nothing is written there", async () => {
    await txn([["R1", "A1", "4111", "100.50"]]);
    const s = await source(spec({}, [otorisasi({ ready: "SELECT lk_write() WHERE :business_date IS NOT NULL" })]));
    expect(await pullSource(s, probe)).toBe("failed");
    expect((await pulls(s))[0]?.error).toStartWith("Lookup otorisasi:");
    expect([(await recs(s)).length, await src.unsafe("select count(*)::int n from lk_log")]).toEqual([0, [{ n: 0 }]]);
  });
});

describe("batches", () => {
  it("asks 500 distinct keys a query at most, one query per batch, and sends each key once", async () => {
    await src.unsafe(`insert into lk_txn (updated_at, ref, auth_code, card_number, amount, event_time)
      select '2026-11-02T01:00:00Z'::timestamptz + make_interval(secs => g), 'R' || g, 'A' || (g % 600), '4111', 1, '2026-11-02T03:00:00Z' from generate_series(0, 1099) g`);
    let queries = 0, keys = 0;
    ingestHooks.lookupConnect = (c, ms) => {
      const x: Connector = defaultHooks.lookupConnect(c, ms);
      return { ...x, lookupRows: (q, k, r, cols) => { queries++; keys += r.length; return x.lookupRows(q, k, r, cols); } };
    };
    const s = await source(spec({ keep: undefined, input: { kind: "db_watermark", table: "public.lk_txn", watermark: { column: "updated_at", id_columns: ["id"] }, lookback_seconds: 0, chunk: 2000 } }, [otorisasi({ required: false })]));
    expect(await pullSource(s, probe)).toBe("pulled");
    expect([queries, keys]).toEqual([2, 600]); // 600 distinct keys of 1,100 rows: 500 + 100
    expect((await pulls(s))[0]).toMatchObject({ rows: 1100, added: 1100 });
  });
});

describe("the lookup's query timeout (timeoutSeconds)", () => {
  const slow = (ms: number, timeouts: number[] = []) => {
    ingestHooks.lookupConnect = (c, statementMs) => {
      timeouts.push(statementMs);
      const x: Connector = defaultHooks.lookupConnect(c, statementMs);
      return { ...x, lookupRows: async (q, k, r, cols) => { await Bun.sleep(ms); return x.lookupRows(q, k, r, cols); } };
    };
    return timeouts;
  };
  const rows = () => txn([["R1", "A1", "4111", "100.5"], ["R5", "A3", "4333", "12"]]);

  it("bounds each query by the lookup's own timeout, 60 s when left out; the connector's statement timeout sits 2 s past it", async () => {
    await rows();
    const seen = slow(0);
    expect(await pullSource(await source(spec()), probe)).toBe("pulled");
    await truncateAll();
    await db.insert(spaces).values({ id: A, code: "a", name: "A" });
    await db.insert(calendars).values({ id: Bun.randomUUIDv7(), code: "id-default", name: "Default", weekend: [6, 7], holidays: [] });
    expect(await pullSource(await source(spec({}, [otorisasi({ timeoutSeconds: 240 })])), probe)).toBe("pulled");
    expect(seen).toEqual([62_000, 242_000]);
  });

  it("a query just under it is waited for", async () => {
    await rows();
    slow(4_500);
    const s = await source(spec({}, [otorisasi({ timeoutSeconds: 5 })]));
    expect(await pullSource(s, probe)).toBe("pulled");
    expect((await recs(s)).map((r) => r.ref)).toEqual(["R1", "R5"]);
  }, 20_000);

  it("a query just over it fails the pull with how to raise it: nothing stored, the cursor where it was", async () => {
    await rows();
    slow(5_600);
    const s = await source(spec({}, [otorisasi({ timeoutSeconds: 5 })]));
    expect(await pullSource(s, probe)).toBe("failed");
    expect((await pulls(s))[0]?.error).toBe("Lookup otorisasi: The lookup didn't answer within 5 s. Raise its timeout under Lookups, or make the query faster (index the columns it matches on).");
    expect([(await recs(s)).length, (await cursor(s))?.watermark ?? null]).toEqual([0, null]);
  }, 20_000);
});

describe("a file with lookups", () => {
  const fileSpec = (l = [otorisasi()]): SourceSpec => spec({
    fields: [...fields.slice(0, 4), { name: "event_time", type: "datetime", nullable: false, trim: true }],
    input: { kind: "file_inbox", path: DIR, pattern: "*.txt", completion: { kind: "stable_seconds", seconds: 60 }, format: { kind: "delimited", delimiter: "|", quote: "\"", header: false, encoding: "utf-8" } },
  }, l);
  const put = async (name: string, lines: string[]) => {
    await rm(DIR, { recursive: true, force: true });
    await mkdir(DIR, { recursive: true });
    await writeFile(path.join(DIR, name), `${lines.join("\n")}\n`);
  };
  const deliver = async (s: Src) => {
    const out: string[] = [];
    for (const f of await scanSource(s, probe, Date.now() + 61_000)) out.push(await ingestFile(s, f, probe));
    return out;
  };

  it("counts the rows a required lookup skipped on the file", async () => {
    await put("t20261102.txt", ["R1|A1|4111|100.50|2026-11-02T03:00:00Z", "R3|A9|4999|1|2026-11-02T03:00:00Z"]);
    const s = await source(fileSpec());
    expect(await deliver(s)).toEqual(["ingested"]);
    const [f] = await db.select().from(sourceFiles).where(eq(sourceFiles.sourceId, s.sourceId));
    expect(f).toMatchObject({ rowsTotal: 2, rowsOk: 1, rowsNew: 1, lookupSkipped: 1 });
  });

  it("a lookup that fails writes nothing of the file; the try is recorded and the file read again after 15 minutes, then hourly", async () => {
    await put("t20261102.txt", ["R1|A1|4111|100.50|2026-11-02T03:00:00Z"]);
    const s = await source(fileSpec([otorisasi({ query: QUERY.replace("MAX(t.branch)", "MAX(t.no_such)") })]));
    const before = Date.now();
    expect(await deliver(s)).toEqual(["failed"]);
    const tried = async () => (await db.select().from(sourceFiles).where(eq(sourceFiles.sourceId, s.sourceId)));
    const [f1] = await tried();
    expect(f1).toMatchObject({ status: "failed", attempts: 1, reason: "Lookup otorisasi: The database refused the query (42703). Read again in 15 minutes.", rowsTotal: 0 });
    expect(f1!.retryAt!.getTime() - before).toBeGreaterThanOrEqual(15 * 60_000 - 1000);
    expect((await cursor(s))?.lastError).toBe("t20261102.txt: Lookup otorisasi: The database refused the query (42703).");
    expect(await recs(s)).toEqual([]);
    expect(await scanSource(s, probe, Date.now() + 61_000)).toEqual([]); // not before its retry
    await db.update(sourceFiles).set({ retryAt: new Date(Date.now() - 1000) }).where(eq(sourceFiles.sourceId, s.sourceId));
    expect(await deliver(s)).toEqual(["failed"]);
    const [f2] = await tried();
    expect(f2).toMatchObject({ status: "failed", attempts: 2, reason: "Lookup otorisasi: The database refused the query (42703). Read again in an hour." });
    // the lookup fixed (a new version would do it; here its table gets the column), the due retry ingests the file
    await db.update(sourceFiles).set({ retryAt: new Date(Date.now() - 1000) }).where(eq(sourceFiles.sourceId, s.sourceId));
    await src.unsafe("alter table lk_auth add column no_such text");
    try {
      expect(await deliver(s)).toEqual(["ingested"]);
    } finally {
      await src.unsafe("alter table lk_auth drop column no_such");
    }
    expect((await tried()).map((f) => [f.status, f.rowsNew])).toEqual([["ingested", 1]]);
  });
});

describe("rows that can change (owner, 2 Dec): a row read again that no longer passes voids its record", () => {
  const mutable = (o: Partial<SourceSpec> = {}, l: SourceLookup[] | null = [otorisasi()]) => spec({
    mutable: true, key_fields: ["ref"], fields: [...fields, { name: "status", type: "string", nullable: false, trim: true }], ...o,
  }, l);
  const current = (s: Src) => db.select({ ref: records.extRef, attrs: records.attrs }).from(records).where(and(eq(records.sourceId, s.sourceId), isNull(records.supersededBy)));
  /** Row R1 read again: its updated_at moved on (the pull reads it after its watermark), `set` changed with it. */
  let tick = 10;
  const touch = (set = "") => src.unsafe(`update lk_txn set updated_at = '2026-11-02T01:00:00Z'::timestamptz + make_interval(secs => ${tick++})${set ? `, ${set}` : ""} where ref = 'R1'`);
  const lastPull = async (s: Src) => (await pulls(s)).at(-1)!;

  it("a required lookup: no longer S voids the record (left out), gone from the other table voids it too (no match), back to S counts again", async () => {
    await txn([["R1", "A1", "4111", "100.50"]]);
    const s = await source(mutable());
    expect(await pullSource(s, probe)).toBe("pulled");
    expect(await current(s)).toEqual([{ ref: "R1", attrs: { authorised_by: "S", branch: "JKT" } }]);
    // S → X: the condition on the lookup's value fails; the record is voided by a tombstone that says why
    await src.unsafe("update lk_auth set auth_by = 'X' where auth_code = 'A1'");
    await touch();
    expect(await pullSource(s, probe)).toBe("pulled");
    expect(await current(s)).toEqual([]);
    expect(await lastPull(s)).toMatchObject({ rows: 1, added: 0, deleted: 1, leftOut: 0, lookupSkipped: 0 });
    const [old] = await db.select({ by: records.supersededBy }).from(records).where(eq(records.sourceId, s.sourceId));
    const [tomb] = await db.select({ why: rawRows.voidReason }).from(rawRows).where(eq(rawRows.id, old!.by!));
    expect(tomb).toEqual({ why: "conditions" });
    // X → S: it counts again, as a new version (the record the engine reads is new)
    await src.unsafe("update lk_auth set auth_by = 'S' where auth_code = 'A1'");
    await touch();
    expect(await pullSource(s, probe)).toBe("pulled");
    expect(await current(s)).toEqual([{ ref: "R1", attrs: { authorised_by: "S", branch: "JKT" } }]);
    expect(await lastPull(s)).toMatchObject({ added: 1, deleted: 0 });
    // its row gone from the other table: no match, the record voided again (counted voided, not skipped)
    await src.unsafe("delete from lk_auth where auth_code = 'A1'");
    await touch();
    expect(await pullSource(s, probe)).toBe("pulled");
    expect(await current(s)).toEqual([]);
    expect(await lastPull(s)).toMatchObject({ deleted: 1, lookupSkipped: 0 });
  });

  it("a condition on a column behaves the same: no longer met voids the record, met again counts again; a key never stored is only skipped", async () => {
    await txn([["R1", "A1", "4111", "100.50"]]);
    const s = await source(mutable({ keep: [{ field: "status", op: "eq", value: "OK" }], mapping: { business_date: { field: "event_time" }, ext_ref: { field: "ref" }, attrs: {} } }, null));
    expect(await pullSource(s, probe)).toBe("pulled");
    await touch("status = 'VOID'");
    expect(await pullSource(s, probe)).toBe("pulled");
    expect(await current(s)).toEqual([]);
    expect(await lastPull(s)).toMatchObject({ deleted: 1, leftOut: 0 });
    await touch("status = 'OK'");
    expect(await pullSource(s, probe)).toBe("pulled");
    expect((await current(s)).map((r) => r.ref)).toEqual(["R1"]);
    // a row whose key never had a record and doesn't pass: left out, as before
    await src.unsafe(`insert into lk_txn (updated_at, ref, auth_code, card_number, amount, event_time, status) values ('2026-11-02T02:00:00Z', 'R9', 'A1', '4111', 1, '2026-11-02T03:00:00Z', 'VOID')`);
    expect(await pullSource(s, probe)).toBe("pulled");
    expect(await lastPull(s)).toMatchObject({ rows: 1, added: 0, deleted: 0, leftOut: 1 });
  });

  it("on a signed-off date the row that would void is quarantined as final; nothing changes", async () => {
    await txn([["R1", "A1", "4111", "100.50"]]);
    const s = await source(mutable());
    expect(await pullSource(s, probe)).toBe("pulled");
    ingestHooks.closedDays = async () => new Set(["2026-11-02"]);
    await src.unsafe("update lk_auth set auth_by = 'X' where auth_code = 'A1'");
    await touch();
    expect(await pullSource(s, probe)).toBe("pulled");
    expect((await current(s)).map((r) => r.ref)).toEqual(["R1"]);
    expect(await lastPull(s)).toMatchObject({ deleted: 0, quarantined: 1 });
  });

  it("a source whose rows never change keeps its record; a mutable one without conditions or lookups replaces as before", async () => {
    await txn([["R1", "A1", "4111", "100.50"]]);
    const fixed = await source(spec());
    expect(await pullSource(fixed, probe)).toBe("pulled");
    await src.unsafe("update lk_auth set auth_by = 'X' where auth_code = 'A1'");
    await touch();
    expect(await pullSource(fixed, probe)).toBe("pulled");
    expect((await current(fixed)).map((r) => r.ref)).toEqual(["R1"]);
    expect(await lastPull(fixed)).toMatchObject({ deleted: 0, leftOut: 1 });
    const plain = await source(mutable({ mapping: { business_date: { field: "event_time" }, ext_ref: { field: "ref" }, attrs: { status: { field: "status" } } } }, null));
    expect(await pullSource(plain, probe)).toBe("pulled");
    await touch("status = 'VOID'");
    expect(await pullSource(plain, probe)).toBe("pulled");
    expect(await current(plain)).toEqual([{ ref: "R1", attrs: { status: "VOID" } }]);
    expect(await lastPull(plain)).toMatchObject({ added: 1, deleted: 0 });
  });
});

describe("a source without lookups", () => {
  it("pulls as before: no lookup values on its raw rows, nothing counted as skipped by a lookup", async () => {
    await txn([["R1", "A1", "4111", "100.50"], ["R3", "A9", "4999", "1"]]);
    let asked = 0;
    ingestHooks.lookupConnect = (c, ms) => { asked++; return defaultHooks.lookupConnect(c, ms); };
    const s = await source({ ...spec({ keep: undefined }, null), mapping: { business_date: { field: "event_time" }, ext_ref: { field: "ref" }, amount_minor: { field: "amount" }, attrs: {} } });
    expect(await pullSource(s, probe)).toBe("pulled");
    expect((await recs(s)).length).toBe(2);
    expect((await raws(s)).map((r) => r.lookups)).toEqual([null, null]);
    expect((await pulls(s))[0]).toMatchObject({ added: 2, leftOut: 0, lookupSkipped: 0 });
    expect(asked).toBe(0);
  });
});
