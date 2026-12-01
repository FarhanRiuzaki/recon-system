// The target table in the staging database: the DDL, Create, Adopt (against import-host's own stg_kai_host DDL),
// add a column, and a changed definition that must be adopted again.
import { beforeEach, describe, expect, it } from "bun:test";
import type { ImportAdoptDto, ImportDbFeedSpec, ImportFeedDto, ImportFeedSpec, ImportTableDdlDto } from "@starterkit/shared/contracts/imports";
import { HOST_BILLER_COLUMNS, HOST_BILLER_DEDUPE } from "@starterkit/shared/imports";
import { asc } from "drizzle-orm";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { resetStaging, STAGING_SCHEMA, stagingSql } from "../../../../../test/helpers/staging";
import { db } from "../../../../kernel/db";
import { activity } from "../../../audit";
import { importFeeds } from "../../schema";

const S = STAGING_SCHEMA;
const spec = (name = "stg_kai_host", more: Partial<ImportDbFeedSpec> = {}): ImportFeedSpec => ({
  kind: "db_host", historySource: "KAI_TLHIST", batchPrefix: "HISTORY_TLHIST", startDate: "2026-10-31", due: { time: "06:30", graceMinutes: 30 },
  table: { name, columns: HOST_BILLER_COLUMNS.map((c) => ({ ...c })), dedupe: HOST_BILLER_DEDUPE.map((d) => ({ ...d })) }, ...more,
});

/** import-host's sql/create_stg_kai_host.sql + sql/create_unique_index.sql, in the test schema. */
const IMPORT_HOST_DDL = [
  `CREATE TABLE ${S}.stg_kai_host (
    transaction_code varchar NOT NULL, "date" date NOT NULL, card_number varchar NOT NULL, amount numeric(18,2) NOT NULL,
    sender_account_number varchar NOT NULL, ref_id varchar NOT NULL, branch varchar NOT NULL, ref_number varchar NOT NULL,
    terminal_id varchar NOT NULL, "time" time NOT NULL, remark varchar, channel_id varchar NOT NULL, status varchar NOT NULL,
    transaction_type varchar NOT NULL, rc varchar NOT NULL, drcr char(1) NOT NULL CHECK (drcr IN ('D', 'C')), jurnal_seq varchar NOT NULL,
    business_date date NOT NULL, fee numeric(18,2), merchant_id varchar, source_type varchar NOT NULL CHECK (source_type IN ('HOST', 'DWH')),
    file_history_id uuid REFERENCES ${S}.import_file_history (id), uuid uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX ix_stg_kai_host_file_history_id ON ${S}.stg_kai_host (file_history_id)`,
  `CREATE UNIQUE INDEX ux_stg_kai_host_dedupe ON ${S}.stg_kai_host ("date", upper(btrim(ref_id)), amount, ref_number)`,
];

let sa: string;
beforeEach(async () => {
  await resetData();
  await resetStaging();
  await db.delete(importFeeds);
  await db.delete(activity);
  sa = await signIn("superadmin");
});
const make = async (s = spec(), name = "KAI host") => (await (await call("POST", "/v1/imports/feeds", { token: sa, body: { name, spec: s } })).json()) as ImportFeedDto;
const post = (path: string, body?: unknown, token = sa) => call("POST", path, { token, body });
const columns = async (t: string) => (await stagingSql()`select column_name as c, is_nullable as n from information_schema.columns where table_schema = ${S} and table_name = ${t} order by ordinal_position`).map((r: { c: string; n: string }) => `${r.c}${r.n === "NO" ? "!" : ""}`);

describe("the target table", () => {
  it("the DDL: the columns with their types and checks, the system columns, the file history index, the dedupe unique index", async () => {
    const f = await make();
    const { sql } = (await (await call("GET", `/v1/imports/feeds/${f.id}/table/ddl`, { token: sa })).json()) as ImportTableDdlDto;
    expect(sql).toContain(`CREATE TABLE "${S}"."stg_kai_host" (`);
    expect(sql).toContain(`"amount" numeric(18,2) NOT NULL`);
    expect(sql).toContain(`"drcr" char(1) NOT NULL CHECK ("drcr" IN ('D', 'C'))`);
    expect(sql).toContain(`"file_history_id" uuid REFERENCES "${S}"."import_file_history" ("id")`);
    expect(sql).toContain(`CREATE UNIQUE INDEX "ux_stg_kai_host_dedupe" ON "${S}"."stg_kai_host" ("date", upper(btrim("ref_id")), "amount", "ref_number");`);
    expect(sql).not.toContain("GRANT"); // STAGING_READONLY_ROLE is unset in the tests
  });

  it("Create makes the table, marks the feed created, logs the DDL; a second Create is refused", async () => {
    const f = await make();
    const r = await post(`/v1/imports/feeds/${f.id}/table`);
    expect(r.status).toBe(201);
    expect(((await r.json()) as ImportFeedDto).tableState).toBe("created");
    expect(await columns("stg_kai_host")).toEqual([...HOST_BILLER_COLUMNS.map((c) => `${c.name}${c.required ? "!" : ""}`), "file_history_id", "uuid!", "created_at!", "updated_at!", "deleted_at"]);
    const a = (await db.select({ action: activity.action, after: activity.after }).from(activity).orderBy(asc(activity.at), asc(activity.id))).at(-1);
    expect([a!.action, (a!.after as { table: string }).table]).toEqual(["import.table_create", "stg_kai_host"]);
    const again = await post(`/v1/imports/feeds/${f.id}/table`);
    expect(again.status).toBe(409);
    // what it made, Adopt accepts
    expect(((await (await post(`/v1/imports/feeds/${f.id}/table/adopt`)).json()) as ImportAdoptDto).matches).toBe(true);
  });

  it("Adopt accepts import-host's own stg_kai_host as it is, with no DDL", async () => {
    for (const s of IMPORT_HOST_DDL) await stagingSql().unsafe(s);
    const f = await make();
    const r = (await (await post(`/v1/imports/feeds/${f.id}/table/adopt`)).json()) as ImportAdoptDto;
    expect([r.matches, r.differences, r.feed.tableState]).toEqual([true, [], "adopted"]);
    expect((await db.select({ action: activity.action }).from(activity)).map((x) => x.action)).toEqual(["import.feed_create", "import.table_adopt"]);
  });

  it("Adopt lists how a table differs and changes nothing", async () => {
    for (const s of IMPORT_HOST_DDL) await stagingSql().unsafe(s);
    await stagingSql().unsafe(`ALTER TABLE ${S}.stg_kai_host ALTER COLUMN amount TYPE numeric(20,4), ADD COLUMN extra int`);
    await stagingSql().unsafe(`DROP INDEX ${S}.ux_stg_kai_host_dedupe`);
    const f = await make(spec("stg_kai_host", { table: { ...spec().table!, columns: spec().table!.columns.map((c) => (c.name === "remark" ? { ...c, required: true } : c)) } }));
    const r = (await (await post(`/v1/imports/feeds/${f.id}/table/adopt`)).json()) as ImportAdoptDto;
    expect(r.matches).toBe(false);
    expect(r.differences).toEqual([
      "amount is numeric(20,4) in the table, numeric(18,2) in the feed.",
      "remark is nullable in the table, required in the feed.",
      "The table has a column extra the feed doesn't define.",
      "The table has no unique index on the dedupe key (date, upper(btrim(ref_id)), amount, ref_number).",
    ]);
    expect(r.feed.tableState).toBe("missing");
    const missing = (await (await post(`/v1/imports/feeds/${(await make(spec("stg_none_host", { historySource: "NONE_TLHIST" }), "None host")).id}/table/adopt`)).json()) as ImportAdoptDto;
    expect(missing.differences).toEqual(["The table stg_none_host doesn't exist in the staging database."]);
  });

  it("a column added later is nullable, goes to the table and the feed; a changed definition must be adopted again", async () => {
    const f = await make(spec("stg_garuda_host", { historySource: "GARUDA_TLHIST" }));
    expect((await post(`/v1/imports/feeds/${f.id}/table/columns`, { column: { name: "tlbf05", type: "numeric", required: false } })).status).toBe(409); // not created yet
    await post(`/v1/imports/feeds/${f.id}/table`);
    expect((await post(`/v1/imports/feeds/${f.id}/table/columns`, { column: { name: "tlbf05", type: "numeric", required: true } })).status).toBe(400);
    expect((await post(`/v1/imports/feeds/${f.id}/table/columns`, { column: { name: "rc", type: "varchar", required: false } })).status).toBe(409);
    const r = await post(`/v1/imports/feeds/${f.id}/table/columns`, { column: { name: "tlbf05", type: "numeric", required: false } });
    const after = (await r.json()) as ImportFeedDto;
    expect([r.status, after.tableState, after.spec.table!.columns.at(-1)!.name]).toEqual([200, "created", "tlbf05"]);
    expect((await columns("stg_garuda_host")).at(-1)).toBe("tlbf05");
    // the same definition sent again with its keys in another order (the screen's order, not jsonb's) is no change:
    // the table stays created and no activity entry is written
    const reorder = (v: unknown): unknown => (Array.isArray(v) ? v.map(reorder) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reorder(x)])) : v);
    const logged = (await db.select({ action: activity.action }).from(activity)).length;
    const same = await call("PATCH", `/v1/imports/feeds/${f.id}`, { token: sa, body: { spec: reorder(after.spec) } });
    expect([same.status, ((await same.json()) as ImportFeedDto).tableState]).toEqual([200, "created"]);
    expect((await db.select({ action: activity.action }).from(activity)).length).toBe(logged);
    // editing the definition by hand sends the feed back to missing until it is adopted again
    const edited = await call("PATCH", `/v1/imports/feeds/${f.id}`, { token: sa, body: { spec: { ...after.spec, table: { ...after.spec.table!, dedupe: [{ column: "ref_id", normalize: true }] } } } });
    expect(((await edited.json()) as ImportFeedDto).tableState).toBe("missing");
  });

  it("guard: import.view reads the DDL, import.manage changes the table", async () => {
    const f = await make();
    const viewer = await signIn("viewer");
    expect((await call("GET", `/v1/imports/feeds/${f.id}/table/ddl`, { token: viewer })).status).toBe(403);
    expect((await post(`/v1/imports/feeds/${f.id}/table`, undefined, await signIn("admin"))).status).toBe(201);
    expect((await post(`/v1/imports/feeds/${Bun.randomUUIDv7()}/table/adopt`)).status).toBe(404);
  });
});
