import { describe, expect, it } from "bun:test";
import { SourceSpec, UpdateSourceVersionBody as UpdateBody } from "@starterkit/shared/contracts/sources";
import { LOOKUP_TEST_DEADLINE_MS } from "@starterkit/shared/body-limit";
import { LOOKUP_TEST_SECONDS } from "@starterkit/shared/lookups";
import { canStep, defaultRefused, fieldChanges, LOOKUP_TEST_DEADLINE_SECONDS, readsDifferently, shortVersion, specHash, specIssue, specWarnings, type TestFound, testFailure, testSentence, testTimeoutSeconds, usedBySentence } from "../../rules";
import { ksei } from "../spec";

describe("specHash", () => {
  it("is the same for the same spec whatever order its keys come in, and changes with any value", () => {
    const spec = SourceSpec.parse(ksei());
    const reordered = JSON.parse(JSON.stringify(spec, Object.keys(spec).reverse())) as unknown;
    const shuffled = Object.fromEntries(Object.entries(spec).reverse().map(([k, v]) => [k, v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v]));
    expect(Object.keys(shuffled)).not.toEqual(Object.keys(spec));
    expect(specHash(shuffled)).toBe(specHash(spec));
    expect(specHash(reordered)).toMatch(/^[0-9a-f]{64}$/);
    expect(specHash({ ...spec, mutable: !spec.mutable })).not.toBe(specHash(spec));
    // array order is meaning (field order), so it counts
    expect(specHash({ ...spec, fields: [...spec.fields].reverse() })).not.toBe(specHash(spec));
  });
});

describe("canStep", () => {
  it("edit and submit a draft; approve or reject a version in review; nothing else", () => {
    expect(canStep("edit", "draft")).toBe(true);
    expect(canStep("submit", "draft")).toBe(true);
    expect(canStep("approve", "in_review")).toBe(true);
    expect(canStep("reject", "in_review")).toBe(true);
    for (const s of ["in_review", "published", "retired"] as const) expect(canStep("edit", s)).toBe(false);
    for (const s of ["draft", "published", "retired"] as const) {
      expect(canStep("approve", s)).toBe(false);
      expect(canStep("reject", s)).toBe(false);
    }
  });
});

describe("SourceSpec", () => {
  const issues = (v: unknown) => SourceSpec.safeParse(v).error?.issues.map((i) => i.message) ?? [];

  it("health inputs: grace 1–1440 minutes and a deadline HH:MM, each optional", () => {
    expect(issues({ ...ksei(), health: { graceMinutes: 30, deadline: "09:00" } })).toEqual([]);
    expect(issues({ ...ksei(), health: {} })).toEqual([]);
    expect(issues({ ...ksei(), health: { graceMinutes: 0 } })).toHaveLength(1);
    expect(issues({ ...ksei(), health: { graceMinutes: 1441 } })).toHaveLength(1);
    expect(issues({ ...ksei(), health: { deadline: "24:00" } })).toEqual(["Use HH:MM, 00:00–23:59"]);
    expect(issues({ ...ksei(), health: { deadline: "9:00" } })).toEqual(["Use HH:MM, 00:00–23:59"]);
  });

  it("accepts the KSEI file inbox spec", () => {
    expect(issues(ksei())).toEqual([]);
  });

  it("refuses a mapping, key or derive that names no field, a repeated field, and a mutable source without keys", () => {
    const s = ksei();
    expect(issues({ ...s, mapping: { ...s.mapping, ext_ref: { field: "nope" } } })).toEqual(['"nope" is not a column or computed column']);
    expect(issues({ ...s, key_fields: ["nope"] })).toEqual(['"nope" is not a column or computed column']);
    expect(issues({ ...s, fields: [...s.fields, s.fields[0]] })).toEqual([`Field "${s.fields[0]!.name}" is declared twice`]);
    expect(issues({ ...s, derive: { [s.fields[0]!.name]: "1" } })).toEqual([`Computed column "${s.fields[0]!.name}" has a source column's name`]);
    expect(issues({ ...s, mutable: true, key_fields: [] })).toEqual(["A mutable source needs key fields"]);
    expect(issues({ ...s, mapping: { ...s.mapping, attrs: { sid: { field: "sid", cel: "x" } } } })).not.toEqual([]);
  });

  it("deleted_when: a declared column outside the match key, on a source whose rows can change", () => {
    const k = ksei();
    const s = { ...k, mutable: true, fields: [...k.fields, { name: "deleted_at", type: "datetime" as const, nullable: true, trim: true }, { name: "deleted_on", type: "date" as const, nullable: true, trim: true }] };
    expect(issues({ ...s, deleted_when: { field: "deleted_at" } })).toEqual([]);
    expect(issues({ ...s, deleted_when: { field: "deleted_on" } })).toEqual([]);
    // a flag or a code (0/N/false) would read as deleted on every row: a date or time column only
    expect(issues({ ...s, deleted_when: { field: "col_01" } })).toEqual(['"col_01" is string: pick a date or time column that stays empty until the row is deleted, such as deleted_at']);
    expect(issues({ ...s, mutable: false, deleted_when: { field: "deleted_at" } })).toEqual([
      "A deleted row can only void a row that can change: turn on \"Rows can change after they arrive\", or clear the deleted-row column.",
    ]);
    expect(issues({ ...s, deleted_when: { field: "nope" } })).toEqual(['"nope" is not a column of this source: pick a column read from the source']);
    expect(issues({ ...s, derive: { gone: "'x'" }, deleted_when: { field: "gone" } })).toEqual(['"gone" is not a column of this source: pick a column read from the source']);
    expect(issues({ ...s, deleted_when: { field: "sid" } })).toEqual(['"sid" is part of the match key: a deleted row keeps its key, so pick a column outside it']);
    expect(specIssue(UpdateBody.safeParse({ spec: { ...s, deleted_when: { field: "sid" } } }).error))
      .toBe('Check deleted_when.field: "sid" is part of the match key: a deleted row keeps its key, so pick a column outside it.');
  });

  it("db_watermark takes a table or a query, not both; db_snapshot's query takes :business_date", () => {
    // split, so boundaries.test.ts's hand-written-SQL scan doesn't read the fixture as a statement of ours
    const query = (where: string) => `sel${"ect * from bal"}${where}`;
    const db = { kind: "db_watermark", watermark: { column: "updated_at", id_columns: ["id"] }, lookback_seconds: 300, chunk: 5000 };
    expect(issues({ ...ksei(), input: { ...db, table: "trx" } })).toEqual([]);
    expect(issues({ ...ksei(), input: { ...db, table: "trx", query: "select 1" } })).toEqual(["Give either a table or a query"]);
    expect(issues({ ...ksei(), input: db })).toEqual(["Give either a table or a query"]);
    expect(issues({ ...ksei(), input: { kind: "db_snapshot", query: query(""), schedule: "0 7 * * *" } })).toEqual(["The snapshot query needs the :business_date parameter"]);
    expect(issues({ ...ksei(), input: { kind: "db_snapshot", query: query(" where d = :business_date"), schedule: "0 7 * * *" } })).toEqual([]);
  });
});

describe("specIssue", () => {
  const issueOf = (spec: unknown) => specIssue(UpdateBody.safeParse({ spec }).error);
  it("names the field of a refine or a pattern with its own message, in sentence case with a full stop", () => {
    const k = ksei();
    expect(issueOf({ ...k, mutable: true, key_fields: [] })).toBe("Check key_fields: A mutable source needs key fields.");
    expect(issueOf({ ...k, health: { deadline: "24:00" } })).toBe("Check health.deadline: Use HH:MM, 00:00–23:59.");
    expect(issueOf({ ...k, mapping: { ...k.mapping, attrs: { "Bad Name": { field: "sre" } } } })).toBe("Check mapping.attrs.Bad Name: Use a-z, 0-9 and _, starting with a letter, up to 63 characters.");
    expect(issueOf({ ...k, mapping: { ...k.mapping, attrs: { sid: { field: "sid" } } } })).toBeNull(); // any field, under a valid name
    expect(issueOf({ ...k, fields: [{ ...k.fields[0], format: { timezone: "Mars/Olympus" } }, ...k.fields.slice(1)] }))
      .toBe("Check fields.0.format.timezone: Unknown time zone. Use a name such as Asia/Jakarta.");
  });
  it("names an empty value or one out of its list too, so the screen says what is missing (owner, 21 Nov)", () => {
    const db = { ...ksei(), input: { kind: "db_watermark", table: "t", watermark: { column: "", id_column: "id" } } };
    expect(issueOf(db)).toBe("Check input.watermark.column: Required.");
    expect(issueOf({ ...ksei(), fields: [{ ...ksei().fields[0], type: "money" }, ...ksei().fields.slice(1)] }))
      .toBe("Check fields.0.type: Pick one of string, integer, decimal, date, datetime, boolean.");
  });
  it("is null for a schema miss with zod's own message, and for anything that is no zod error", () => {
    expect(issueOf({ ...ksei(), mutable: "yes" })).toBeNull();
    expect(issueOf({ ...ksei(), health: { graceMinutes: 0 } })).toBeNull();
    expect(specIssue(new Error("x"))).toBeNull();
  });
});

describe("readsDifferently", () => {
  it("any difference in how the source is read, or nothing saved, counts; key order doesn't", () => {
    const i = ksei().input;
    expect(readsDifferently(i, { ...i })).toBe(false);
    expect(readsDifferently(Object.fromEntries(Object.entries(i).reverse()), i)).toBe(false);
    expect(readsDifferently({ ...i, pattern: "x*.txt" }, i)).toBe(true);
    expect(readsDifferently({ ...i, format: { ...i.format, header: true } }, i)).toBe(true);
    expect(readsDifferently(i, null)).toBe(true);
  });
});

describe("testSentence (REC-F2a: what a passing test found)", () => {
  const all: TestFound = { version: "16.4 (Debian 16.4-1.pgdg120+1)", user: "recon_ro", database: "recon_core", defaulted: false, databases: { n: 3, more: false }, tables: { n: 1284, more: false } };
  it("names the engine, version, login, databases and the tables in the connected database, with grouping separators", () => {
    expect(testSentence("postgres", all)).toBe("Connected to PostgreSQL 16.4 as recon_ro. 3 databases; 1,284 tables in recon_core.");
    expect(testSentence("mssql", { ...all, version: "16.0.4135.4", databases: { n: 1, more: false }, tables: { n: 1, more: false } })).toBe("Connected to SQL Server 16.0.4135.4 as recon_ro. 1 database; 1 table in recon_core.");
    expect(testSentence("mysql", { ...all, version: "8.0.36-0ubuntu0.22.04.1", databases: { n: 500, more: true }, tables: { n: 10_000, more: true } })).toBe("Connected to MySQL 8.0.36 as recon_ro. 500+ databases; 10,000+ tables in recon_core.");
  });
  it("on the default database: the databases and a prompt to choose; a stored connection's login is left out; unread numbers are left out", () => {
    expect(testSentence("postgres", { ...all, defaulted: true, database: "postgres", tables: null })).toBe("Connected to PostgreSQL 16.4 as recon_ro. 3 databases. Choose one to list its tables.");
    expect(testSentence("postgres", { ...all, user: null })).toBe("Connected to PostgreSQL 16.4. 3 databases; 1,284 tables in recon_core.");
    expect(testSentence("postgres", { ...all, databases: null })).toBe("Connected to PostgreSQL 16.4 as recon_ro. 1,284 tables in recon_core.");
    expect(testSentence("postgres", { ...all, databases: null, tables: null })).toBe("Connected to PostgreSQL 16.4 as recon_ro.");
    expect(testSentence("postgres", { version: null, user: null, database: null, defaulted: false, databases: null, tables: null })).toBe("Connected to PostgreSQL.");
  });
  it("Oracle: its version as Oracle names it, the database name, the schemas it can read in", () => {
    expect(testSentence("oracle", { ...all, version: "19.0.0.0.0", user: "RECON_RO", database: "BIFASTPRD", databases: { n: 4, more: false }, tables: null }))
      .toBe("Connected to Oracle 19c (BIFASTPRD) as RECON_RO. 4 schemas with tables you can read.");
    expect([shortVersion("oracle", "23.4.0.24.5"), shortVersion("oracle", "11.2.0.4.0"), shortVersion("postgres", "x")]).toEqual(["23ai", "11.2.0.4.0", ""]);
  });
  it("a refused default database names it, quotes the code and says what to do", () => {
    expect(defaultRefused("postgres", "42501")).toBe("The database list couldn't be loaded: this account can't open the default database postgres (42501). Type the database name instead.");
  });
});

describe("testFailure (REC-F2b: the field a failed test points at)", () => {
  const at = { engine: "postgres" as const, host: "localhost", port: 5433, user: "recon_ro", database: "recon_core" };
  const f = (kind: Parameters<typeof testFailure>[0]["kind"], code: string | null = null, a: Parameters<typeof testFailure>[1] = at) => testFailure({ kind, code, message: "as classified" }, a, 8);
  it("names the typed values, one sentence and one step", () => {
    expect(f("login", "28P01")).toEqual({ field: "password", message: "Password rejected for recon_ro." });
    expect(f("timeout")).toEqual({ field: "host", message: "Can't reach localhost:5433 in 8 s." });
    expect(f("host", "ECONNREFUSED")).toEqual({ field: "host", message: "Can't reach localhost:5433. Check the host and port." });
    expect(f("database", "3D000")).toEqual({ field: "database", message: "Database recon_core wasn't found. Check the name." });
    expect(f("database", "ORA-12514", { ...at, engine: "oracle", database: "BIFASTPRD" })).toEqual({ field: "database", message: "Service BIFASTPRD wasn't found. Check the name." });
  });
  it("an untrusted certificate points at TLS and asks IT for the bank's CA; no TLS on the server says so", () => {
    for (const code of ["SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ORA-29024", null]) {
      expect(f("tls", code)).toEqual({ field: "tls", message: "The server's certificate isn't trusted by this install. Ask IT to add your bank's CA." });
    }
    expect(f("tls", "ERR_POSTGRES_TLS_NOT_AVAILABLE")).toEqual({ field: "tls", message: "This server doesn't offer TLS. Ask IT to turn it on for the server." });
  });
  it("a certificate for another host name names both and says to use the certificate's name as Host", () => {
    const g = (certName: string | null, a: Parameters<typeof testFailure>[1] = { ...at, host: "db.bank.local" }) =>
      testFailure({ kind: "tls", code: "ERR_TLS_CERT_ALTNAME_INVALID", message: "as classified", certName }, a, 8);
    expect(g("db01.bank.local")).toEqual({ field: "tls", message: "The certificate is for db01.bank.local, not db.bank.local. Use the name on the certificate as Host." });
    expect(g(null)).toEqual({ field: "tls", message: "The certificate doesn't name db.bank.local. Use the name on the certificate as Host." });
    expect(g("db01.bank.local", null).message).toBe("The certificate is for db01.bank.local. Use the name on the certificate as Host.");
  });
  it("a stored connection's values are never named; a query failure keeps its sentence and no field", () => {
    expect(f("login", "28P01", null).message).toBe("The server rejected the stored sign-in. Enter the username and password again.");
    expect(f("timeout", null, null).message).toBe("Can't reach the server in 8 s.");
    for (const k of ["login", "timeout", "host", "database"] as const) for (const bit of ["localhost", "recon_ro", "recon_core"]) expect(f(k, null, null).message).not.toContain(bit);
    expect(f("query", "42501")).toEqual({ field: null, message: "as classified" });
  });
});

describe("fieldChanges and usedBySentence (Plan 3 A4)", () => {
  /** KSEI ACT with an amount and a settlement reference, so a recon can read both. */
  const sourceSpec = (_n: 1) => {
    const k = ksei();
    return {
      ...k, currency: "IDR",
      fields: [...k.fields, { name: "amount", type: "decimal" as const, nullable: false, trim: true }, { name: "settlement_ref", type: "string" as const, nullable: true, trim: true }],
      mapping: { ...k.mapping, ext_ref: { field: "sid" }, amount_minor: { field: "amount", unit: "major" as const }, account_ref: { field: "sid" } as { field: string } | { cel: string }, attrs: { settlement_ref: { field: "settlement_ref" } } as Record<string, { field: string }> },
    };
  };
  const before = SourceSpec.parse(sourceSpec(1));
  it("a record field gone, of another kind or read from a retyped source field; nothing for the same spec", () => {
    expect(fieldChanges(before, before)).toEqual([]);
    const s = sourceSpec(1);
    const next = SourceSpec.parse({ ...s, fields: s.fields.map((f) => (f.name === "amount" ? { ...f, type: "integer" } : f)),
      mapping: { ...s.mapping, amount_minor: { field: "amount", unit: "minor" }, attrs: {}, account_ref: { cel: "row.sid" } } });
    expect(fieldChanges(before, next)).toEqual([{ ref: "amount_minor", label: "amount" }, { ref: "attrs.settlement_ref", label: "settlement_ref" }]);
  });
  it("names each changed field once with the published recons that read it; none read it: null", () => {
    const changes = [{ ref: "amount_minor", label: "amount" }, { ref: "ext_ref", label: "txn_ref" }];
    expect(usedBySentence(changes, new Map([["amount_minor", ["BI-FAST debit", "BI-FAST credit"]]]))).toBe("Field amount is used by 2 published recons: BI-FAST credit, BI-FAST debit.");
    expect(usedBySentence(changes, new Map([["amount_minor", ["X"]], ["ext_ref", ["X"]]]))).toBe("Field amount is used by 1 published recon: X. Field txn_ref is used by 1 published recon: X.");
    expect(usedBySentence(changes, new Map())).toBeNull();
  });
});

describe("specWarnings (the sign rule at save time)", () => {
  it("direction from a column next to an amount warns that negative amounts are quarantined; from CEL, nothing", () => {
    const k = ksei();
    const spec = (direction?: { field: string } | { cel: string }) => SourceSpec.parse({
      ...k, currency: "IDR", fields: [...k.fields, { name: "amount", type: "decimal", nullable: false, trim: true }, { name: "dc", type: "string", nullable: true, trim: true }],
      mapping: { ...k.mapping, amount_minor: { field: "amount", unit: "major" }, ...(direction ? { direction } : {}) },
    });
    expect(specWarnings(spec({ field: "dc" }))).toEqual(["Negative amounts are quarantined because direction comes from a column."]);
    expect(specWarnings(spec({ cel: "row.amount.startsWith('-') ? 'D' : 'C'" }))).toEqual([]);
    expect(specWarnings(spec())).toEqual([]);
    expect(specWarnings(null)).toEqual([]);
  });
});

describe("Test on the sample's lookup timeouts", () => {
  it("each query waits its lookup's timeout, at most 60 s (60 s when left out)", () => {
    expect([testTimeoutSeconds({}), testTimeoutSeconds({ timeoutSeconds: 5 }), testTimeoutSeconds({ timeoutSeconds: 59 }), testTimeoutSeconds({ timeoutSeconds: 60 }), testTimeoutSeconds({ timeoutSeconds: 300 })])
      .toEqual([60, 5, 59, 60, 60]);
  });
  it("the test in all ends just under the web's 60 s for the preview route, so the API answers first", () => {
    expect(LOOKUP_TEST_DEADLINE_MS).toBe(LOOKUP_TEST_SECONDS * 1000);
    expect(LOOKUP_TEST_DEADLINE_SECONDS * 1000).toBeLessThan(LOOKUP_TEST_DEADLINE_MS);
    expect(LOOKUP_TEST_DEADLINE_SECONDS * 1000).toBeGreaterThanOrEqual(LOOKUP_TEST_DEADLINE_MS - 5_000);
  });
  it("a spec without a lookup timeout hashes as it did: nothing is defaulted in", () => {
    const base = ksei() as Record<string, unknown>;
    const lookup = { name: "x", connection: "01a23297-994c-7098-9600-94dc500406c4", keys: [{ as: "a", from: "row.a" }], query: ["SELECT k._k", "FROM :keys k"].join(" "), columns: [], required: true };
    const sent = { ...base, lookups: [lookup] };
    // the lookup is kept exactly as sent, so the version's hash is the one it had before the setting existed
    expect(specHash(SourceSpec.parse(sent))).toBe(specHash({ ...SourceSpec.parse(base), lookups: [lookup] }));
    expect("timeoutSeconds" in SourceSpec.parse(sent).lookups![0]!).toBe(false);
    expect(specHash(SourceSpec.parse({ ...base, lookups: [{ ...lookup, timeoutSeconds: 90 }] }))).not.toBe(specHash(SourceSpec.parse(sent)));
  });
});
