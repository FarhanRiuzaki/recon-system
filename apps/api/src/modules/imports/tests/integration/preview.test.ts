// Feed config checks on save, and Preview over a HISTORY_TLHIST stand-in (test/helpers/dwh.ts): NOT READY, a real day,
// the hash, the mapped rows with their problems, the code gate, the 50-row cut.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import type { ImportFeedDto, ImportDbFeedSpec, ImportFeedSpec, ImportPreviewDto, ImportQueryCard } from "@starterkit/shared/contracts/imports";
import { HOST_BILLER_COLUMNS, HOST_BILLER_DEDUPE, HOST_BILLER_MAPPING } from "@starterkit/shared/imports";
import { call, resetData, signIn } from "../../../../../test/helpers/app";
import { fakeDwh, KAI_QUERY, kaiRow, READY_QUERY, TLHIST_COLUMNS } from "../../../../../test/helpers/dwh";
import { db } from "../../../../kernel/db";
import { contentHash } from "../../hash";
import { importConnections, importFeeds } from "../../schema";

const D = "2026-11-03";
const J = 2026307;
const spec = (more: Partial<ImportDbFeedSpec> = {}): ImportFeedSpec => ({
  kind: "db_host", historySource: "KAI_TLHIST", batchPrefix: "HISTORY_TLHIST", startDate: "2026-10-31", due: { time: "06:30", graceMinutes: 30 },
  queries: [{ id: "q1", name: "Query 1", query: KAI_QUERY, mapping: HOST_BILLER_MAPPING.map((m) => ({ ...m })) }], readinessQuery: READY_QUERY,
  table: { name: "stg_kai_host", columns: HOST_BILLER_COLUMNS.map((c) => ({ ...c })), dedupe: HOST_BILLER_DEDUPE.map((d) => ({ ...d })) },
  codeRules: { column: "TLBTCD", rules: [
    { code: "4624", sourceType: "HOST", transactionType: "KAI", verified: true },
    { code: "4625", sourceType: "HOST", transactionType: "KAI", verified: false },
  ] },
  schedule: { crons: ["30 6,8 * * *"], maxMinutes: 30 },
  ...more,
});

let dwh: Awaited<ReturnType<typeof fakeDwh>>;
beforeAll(async () => { dwh = await fakeDwh(); });
afterAll(() => dwh.restore());

let sa: string;
beforeEach(async () => {
  await resetData();
  await db.delete(importFeeds);
  await db.delete(importConnections);
  dwh = await fakeDwh();
  sa = await signIn("superadmin");
  await call("PUT", "/v1/imports/connections/host", { token: sa, body: { engine: "mssql", host: "dwh", port: 1433, database: "stg_host", user: "u", tls: false, connectTimeoutSeconds: 5, statementTimeoutSeconds: 60, password: "p" } });
});

/** The spec's one card with `more`. */
const card = (more: Partial<ImportQueryCard> = {}): ImportFeedSpec => spec({ queries: [{ ...(spec() as ImportDbFeedSpec).queries![0]!, ...more }] });

const create = (s: object, name = "KAI host") => call("POST", "/v1/imports/feeds", { token: sa, body: { name, spec: s } });
const message = async (r: Response) => ((await r.json()) as { error: { message: string } }).error.message;
const preview = async (s: ImportFeedSpec, date = D) => {
  const r = await call("POST", "/v1/imports/feeds/preview", { token: sa, body: { date, spec: s } });
  expect(r.status).toBe(200);
  return (await r.json()) as ImportPreviewDto;
};

describe("a feed's spec is checked on save", () => {
  it("a complete host-biller spec saves, and lacks only its table", async () => {
    const r = await create(spec());
    expect(r.status).toBe(201);
    expect(((await r.json()) as ImportFeedDto).missing).toEqual(["Create or adopt the target table."]);
  });

  it.each([
    [card({ query: "select * into x from t where d = :julian_mis_date" }), "Query: The query must be a plain SELECT: INTO isn't allowed."],
    [card({ query: 'SELECT "TLBTCD" FROM "HISTORY_TLHIST"' }), "Query: filter on one MIS date with :julian_mis_date (or :mis_date)."],
    [spec({ readinessQuery: "select 1; select 2" }), "Readiness query: The query must be one SELECT, without ';'."],
    [card({ mapping: [...HOST_BILLER_MAPPING, { column: "nope", expr: "row.A" }] }), "Mapping: nope isn't a column of the table."],
    [card({ mapping: HOST_BILLER_MAPPING.filter((m) => m.column !== "ref_id") }), "Mapping: ref_id is required, so it needs an expression."],
    [card({ mapping: HOST_BILLER_MAPPING.map((m) => (m.column === "rc" ? { column: "rc", expr: "exec(row.A)" } : m)) }), "Mapping: rc: The function exec() is not allowed."],
    // a host feed's rows come from the DWH: no file values (owner, 2 Dec)
    [card({ mapping: HOST_BILLER_MAPPING.map((m) => (m.column === "rc" ? { column: "rc", expr: "file.date" } : m)) }),
      "Mapping: rc: file.date, file.name, file.member and file.reportDate are read only in a file feed's mapping: a host feed's rows come from the DWH, not a file."],
    [spec({ codeRules: { column: "TLBXX", rules: [] } }), "Code rules: the query doesn't select TLBXX."],
    [spec({ schedule: { crons: ["30 6 * * *", "30 6 * * *"], maxMinutes: 30 } }), "Schedule: a cron is listed twice."],
  ] as [ImportFeedSpec, string][])("refuses %#", async (s, why) => {
    const r = await create(s);
    expect([r.status, await message(r)]).toEqual([400, why]);
  });

  it("the table: no system column, no column twice, the dedupe key's columns exist, a char has a length", async () => {
    const t = spec().table!;
    for (const [table, why] of [
      [{ ...t, columns: [...t.columns, { name: "uuid", type: "varchar", required: false }] }, "Table: uuid is added to every table on its own; leave it out."],
      [{ ...t, columns: [...t.columns, { name: "rc", type: "varchar", required: false }] }, "Table: the column rc is listed twice."],
      [{ ...t, dedupe: [{ column: "nope", normalize: false }] }, "Table: the dedupe key's column nope isn't a column of the table."],
      [{ ...t, columns: t.columns.map((c) => (c.name === "drcr" ? { ...c, length: undefined } : c)) }, "Table: drcr is char: give its length."],
    ] as const) {
      const r = await create(spec({ table: table as ImportFeedSpec["table"] }));
      expect([r.status, await message(r)]).toEqual([400, why]);
    }
  });
});

describe("preview", () => {
  it("an edited host spec whose mapping reads file is refused (400), as on save: no file in a host feed", async () => {
    const r = await call("POST", "/v1/imports/feeds/preview", { token: sa, body: { date: D, spec: card({ mapping: HOST_BILLER_MAPPING.map((m) => (m.column === "rc" ? { column: "rc", expr: "file.name" } : m)) }) } });
    expect([r.status, await message(r)]).toEqual([400, expect.stringContaining("are read only in a file feed's mapping")]);
  });

  it("a date the DWH hasn't loaded is not ready, and nothing else is read", async () => {
    expect(await preview(spec())).toEqual({ ready: false, columns: [], rows: [], total: 0, capped: false, hash: null, mapped: [], unmapped: [] });
  });

  it("a loaded day with no row of the feed is ready with 0 rows (a real empty day)", async () => {
    await dwh.insert([kaiRow(J, { TLBTCD: 4733 })]); // another feed's code: the DWH is loaded, KAI has nothing
    const p = await preview(spec());
    expect([p.ready, p.total, p.columns]).toEqual([true, 0, [...TLHIST_COLUMNS]]);
    expect(p.hash).toBe(contentHash([...TLHIST_COLUMNS], []));
  });

  it("the day's rows as text, the hash over all of them, mapped rows as import-host writes them, the code gate grouped", async () => {
    await dwh.insert([kaiRow(J), kaiRow(J, { TLBTCD: 4625, TLBF16: 1 }), kaiRow(J, { TLBTCD: 4625, TLBF16: 2 }), kaiRow(J + 1), kaiRow(J, { TLBDC1: "X", TLBF16: 3 })]);
    const p = await preview(spec());
    expect([p.ready, p.total, p.capped]).toEqual([true, 4, false]);
    // no ORDER BY in the query: rows come in the source's order
    expect(p.rows.find((r) => r.TLBTCD === "4624" && r.TLBDC1 === "D")).toMatchObject({ JULIAN_MIS_DATE: "2026307", TLBF04: "5000000", TLBF15: "6011000011112222", MIS_DATE: "3112026" }); // PostgreSQL drops char padding in ::text; the hash trims either way
    expect(p.hash).toBe(contentHash(p.columns, p.rows));
    const good = p.mapped.find((m) => m.values?.drcr === "D")!;
    expect(good.errors).toEqual([]);
    expect(good.values).toMatchObject({ date: "2026-11-03", amount: "50000.00", ref_number: "000000098765", time: "10:46:55", channel_id: "6017", business_date: "2026-11-04", status: "Success" });
    expect(p.mapped.find((m) => m.values?.drcr === "X")!.errors).toEqual(['drcr must be D or C, got "X"']);
    expect(p.unmapped).toEqual([{ reason: "TLBTCD 4625 is not verified yet: check the mapping on these rows, then mark it verified", rows: 2 }]);
    // the saved feed previews the same
    const f = (await (await create(spec())).json()) as ImportFeedDto;
    const saved = (await (await call("POST", `/v1/imports/feeds/${f.id}/preview`, { token: sa, body: { date: D } })).json()) as ImportPreviewDto;
    expect(saved.hash).toBe(p.hash);
  });

  it("shows 50 rows of a bigger day but counts and hashes them all", async () => {
    await dwh.insert(Array.from({ length: 60 }, (_, i) => kaiRow(J, { TLBF16: i + 1 })));
    const p = await preview(spec());
    expect([p.total, p.rows.length, p.mapped.length]).toEqual([60, 50, 50]);
  });

  it("needs the queries and a saved host connection; a viewer may not", async () => {
    const r = await call("POST", "/v1/imports/feeds/preview", { token: sa, body: { date: D, spec: spec({ queries: undefined }) } });
    expect([r.status, await message(r)]).toEqual([400, "Write the query and the readiness query to preview a date."]);
    await db.delete(importConnections);
    expect((await call("POST", "/v1/imports/feeds/preview", { token: sa, body: { date: D, spec: spec() } })).status).toBe(409);
    expect((await call("POST", "/v1/imports/feeds/preview", { token: await signIn("viewer"), body: { date: D, spec: spec() } })).status).toBe(403);
    expect((await call("POST", "/v1/imports/feeds/preview", { token: sa, body: { date: "2026-02-30", spec: spec() } })).status).toBe(400);
  });
});

describe("query cards (owner 27 Nov)", () => {
  const cols = TLHIST_COLUMNS.map((c) => `"${c}"`).join(", ");
  const where = (codes: string) => `FROM "HISTORY_TLHIST" WHERE "JULIAN_MIS_DATE" = :julian_mis_date AND "TLBTCD" IN (${codes})`;
  const mapping = HOST_BILLER_MAPPING.map((m) => ({ ...m }));
  const payments: ImportQueryCard = { id: "q1", name: "Payments", query: `SELECT ${cols} ${where("4624")}`, mapping };
  const fees: ImportQueryCard = {
    id: "q2", name: "Fees", query: `SELECT ${cols}, 'fee' AS "KIND" ${where("4625")}`,
    mapping: mapping.map((m) => (m.column === "remark" ? { column: "remark", expr: 'row.KIND + " " + trimmed(row.TLBTPN)' } : m)),
  };
  const codeRules = { column: "TLBTCD", rules: ["4624", "4625"].map((code) => ({ code, sourceType: "HOST", transactionType: "KAI", verified: true })) };
  const two = (b: Partial<ImportQueryCard> = {}) => spec({ queries: [payments, { ...fees, ...b }], codeRules });

  it("two cards save; each is checked as the one query was, named by its card", async () => {
    expect((await create(two())).status).toBe(201);
    for (const [s, why] of [
      [two({ name: " payments " }), "Queries: two queries are named payments. Give each its own name."],
      [two({ id: "q1" }), "Queries: two queries have the id q1."],
      [two({ query: "SELECT 1" }), "Fees: filter on one MIS date with :julian_mis_date (or :mis_date)."],
      [two({ mapping: [...fees.mapping!, { column: "nope", expr: "row.A" }] }), "Mapping of Fees: nope isn't a column of the table."],
      [two({ mapping: fees.mapping!.filter((m) => m.column !== "ref_id") }), "Mapping of Fees: ref_id is required, so it needs an expression."],
      [two({ query: 'SELECT "TLBF16" FROM "HISTORY_TLHIST" WHERE "JULIAN_MIS_DATE" = :julian_mis_date' }), "Code rules: Fees doesn't select TLBTCD."],
      [two({ query: `SELECT ${cols} ${where("4624, 4625")}` }), "Queries: a code is read by more than one query, so its rows would load twice: TLBTCD 4624 (Payments, Fees). Keep each code in one query."],
      [spec({ queries: [payments, { ...fees, query: `SELECT ${cols} ${where("4624, 4625")}` }, { ...fees, id: "q3", name: "More", query: `SELECT ${cols} ${where("4625")}` }] }),
        "Queries: codes are read by more than one query, so their rows would load twice: TLBTCD 4624 (Payments, Fees); TLBTCD 4625 (Fees, More). Keep each code in one query."],
    ] as [ImportFeedSpec, string][]) {
      const r = await create(s);
      expect([r.status, await message(r)]).toEqual([400, why]);
    }
  });

  it("a card without a mapping keeps the scheduler off", async () => {
    const f = (await (await create(two({ mapping: undefined }))).json()) as ImportFeedDto;
    expect(f.missing).toEqual(["Create or adopt the target table.", "Map the table's columns."]);
  });

  it("preview reads the card asked for (the first one by default), mapped through its own mapping", async () => {
    await dwh.insert([kaiRow(J), kaiRow(J, { TLBTCD: 4625, TLBF16: 3 })]);
    const first = await preview(two());
    expect([first.total, first.columns]).toEqual([1, [...TLHIST_COLUMNS]]);
    expect(first.mapped[0]!.values).toMatchObject({ transaction_code: "4624", remark: "KAI PAY 104655 X" });
    const r = await call("POST", "/v1/imports/feeds/preview", { token: sa, body: { date: D, spec: two(), queryId: "q2" } });
    const second = (await r.json()) as ImportPreviewDto;
    expect([second.total, second.columns.at(-1)]).toEqual([1, "KIND"]);
    expect(second.mapped[0]!.values).toMatchObject({ transaction_code: "4625", remark: "fee KAI PAY 104655 X" });
    expect([second.mapped[0]!.errors, second.unmapped]).toEqual([[], []]);
    // the card's own hash: the batch's when the feed has one card
    expect(second.hash).toBe(contentHash(second.columns, second.rows));
    // the saved feed: the same, by queryId; an unknown card is a 400
    const f = (await (await create(two())).json()) as ImportFeedDto;
    const saved = (await (await call("POST", `/v1/imports/feeds/${f.id}/preview`, { token: sa, body: { date: D, queryId: "q2" } })).json()) as ImportPreviewDto;
    expect(saved.hash).toBe(second.hash);
    const unknown = await call("POST", `/v1/imports/feeds/${f.id}/preview`, { token: sa, body: { date: D, queryId: "q9" } });
    expect([unknown.status, await message(unknown)]).toEqual([400, "The feed has no query q9. Save the query first, or preview another one."]);
    expect((await call("POST", `/v1/imports/feeds/${f.id}/preview`, { token: sa, body: { date: D, queryId: "x1" } })).status).toBe(400);
  });
});
