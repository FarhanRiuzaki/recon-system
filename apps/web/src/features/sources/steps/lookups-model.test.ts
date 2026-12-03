import { describe, expect, it } from "vitest";
import type { SourceLookup, SourceSpec } from "@starterkit/shared/contracts/sources";
import { formStillWrites } from "@starterkit/shared/lookups";
import {
  identProblem, KEY_NO_REASON, lookupErrorLabel, lookupProblems, newLookup, normIdent, plainSql, removeLookup, renameLookup, rowOf, rowRef, sampleTestSummary, setUse, syncLookup, lookupUseOf, withForm,
  withTimeout,
} from "./lookups-model";
import { ctl, errorPlace, lookupControl, mappingProblems, previewLookupError, STEP, stepStatuses } from "./model";

const spec = (o: Partial<SourceSpec> = {}): SourceSpec => ({
  fields: [{ name: "auth_code", type: "string", nullable: true, trim: true }, { name: "amount", type: "decimal", nullable: false, trim: true }, { name: "event_time", type: "datetime", nullable: false, trim: true }],
  mapping: { business_date: { field: "event_time" }, attrs: {} }, derive: {}, key_fields: [], mutable: false, calendar: "id-default",
  input: { kind: "db_watermark", table: "t", watermark: { column: "event_time", id_columns: ["auth_code"] }, chunk: 100 }, ...o,
});

describe("a new lookup (the Lookups step, spec 2026-12-01 §6)", () => {
  it("starts in the form, keyed by the first text column, required, its connection still to save", () => {
    const l = newLookup(spec());
    expect(l).toMatchObject({ name: "lookup_1", connection: "", keys: [{ as: "auth_code", from: "row.auth_code" }], required: true, columns: [] });
    expect(formStillWrites(l)).toBe(true);
    expect(lookupProblems({ ...spec(), lookups: [l] }).map((p) => p.id)).toEqual([ctl("lookups.0.connection"), ctl("lookups.0.form.table")]);
  });

  it("the form writes the SQL: k._k, a join with each column under its lower-case name, MAX and GROUP BY k._k when several rows are taken", () => {
    const l = withForm(newLookup(spec()), { table: "dbo.auth_log", match: ["AUTH_CODE"], columns: ["AUTH_BY"], pick: "max", where: "t.status = 'A'" });
    expect(l.query).toBe("SELECT k._k, MAX(t.AUTH_BY) AS auth_by\nFROM :keys k\nJOIN dbo.auth_log t ON t.AUTH_CODE = k.auth_code\nWHERE (t.status = 'A')\nGROUP BY k._k");
    expect(l.columns).toEqual(["auth_by"]);
  });

  it("a row value as a key and back", () => {
    expect([rowRef("amount"), rowRef("a b")]).toEqual(["row.amount", 'row["a b"]']);
    expect([rowOf("row.amount"), rowOf('row["a b"]'), rowOf("trim(row.x)")]).toEqual(["amount", "a b", null]);
  });

  it("none is fine: a source without lookups has nothing to fix on the step; SQL written by hand must answer k._k", () => {
    expect(lookupProblems(spec())).toEqual([]);
    const sql = { ...newLookup(spec()), form: undefined, connection: "c", query: "SELECT t.v FROM :keys k JOIN t ON t.a = k.auth_code", columns: ["v"] };
    expect(lookupProblems({ ...spec(), lookups: [sql] }).map((p) => p.reason)).toEqual(["Answer k._k, the number of each key row, so each answer row finds its row: SELECT k._k, …."]);
  });
});

describe("renaming and removing a lookup take what reads it along", () => {
  const withOne = () => {
    const l = { ...withForm(newLookup(spec()), { table: "t2", match: ["code"], columns: ["auth_by"], pick: "one" }), name: "otorisasi", connection: "c1" };
    return setUse({ ...spec(), lookups: [l], keep: [{ field: "lookup.otorisasi.auth_by", op: "eq", value: "S" }] }, "otorisasi", "auth_by", "attr");
  };
  it("rename: the conditions and the stored values read the new name", () => {
    const s = renameLookup(withOne(), "otorisasi", "auth");
    expect(s.keep).toEqual([{ field: "lookup.auth.auth_by", op: "eq", value: "S" }]);
    expect(s.mapping.attrs).toEqual({ otorisasi_auth_by: { field: "lookup.auth.auth_by" } });
    expect(mappingProblems(s)).toEqual([]);
  });
  it("remove: no lookups key left, and nothing reading it", () => {
    const s = removeLookup(withOne(), "otorisasi");
    expect("lookups" in s).toBe(false);
    expect([s.keep, s.mapping.attrs]).toEqual([[], {}]);
  });
  it("a column fills one place: an attribute, or a core field it takes over", () => {
    let s = withOne();
    expect(lookupUseOf(s, "otorisasi", "auth_by")).toBe("attr");
    s = setUse(s, "otorisasi", "auth_by", "ext_ref");
    expect([lookupUseOf(s, "otorisasi", "auth_by"), s.mapping.ext_ref, s.mapping.attrs]).toEqual(["ext_ref", { field: "lookup.otorisasi.auth_by" }, {}]);
    s = setUse(s, "otorisasi", "auth_by", "");
    expect([lookupUseOf(s, "otorisasi", "auth_by"), s.mapping.ext_ref]).toEqual(["", undefined]);
  });
});

// the owner's lookup (3 Dec): find auth_system by auth code, card number and transaction date
const OWNER_SQL = `SELECT k._k, MAX(t.auth_system) AS auth_system
FROM :keys k
JOIN dbo.auth_log t ON t.auth_code = k.auth_code AND t.card_no = k.card_number
WHERE t.tran_date = k.tran_date
GROUP BY k._k`;
const owner = (o: Partial<SourceSpec> = {}): SourceSpec => spec({
  fields: [
    { name: "auth_code", type: "string", nullable: true, trim: true }, { name: "card_number", type: "string", nullable: true, trim: true },
    { name: "tran_date", type: "date", nullable: false, trim: true }, { name: "amount", type: "decimal", nullable: false, trim: true },
  ],
  mapping: { business_date: { field: "tran_date" }, attrs: {} }, ...o,
});
const sqlLookup = (query: string, keys: SourceLookup["keys"] = [{ as: "auth_code", from: "row.auth_code" }], columns: string[] = []): SourceLookup =>
  ({ name: "otorisasi", connection: "00000000-0000-4000-8000-000000000001", keys, query, columns, required: true });

describe("errors point to their field (owner, 3 Dec: the preview showed a lookup's error on the wrong step, without its field)", () => {
  it("a contract path under lookups[i] maps to its control on the Lookups step", () => {
    expect([
      lookupControl("lookups.0.keys.1.as"), lookupControl("lookups.0.keys.2.from"), lookupControl("lookups.0.keys.1"), lookupControl("lookups.1.columns.0"),
      lookupControl("lookups.0.name"), lookupControl("lookups.0.query"), lookupControl("lookups.0.connection"), lookupControl("lookups.0"), lookupControl("lookups.0.form.match"),
      lookupControl("lookups"), lookupControl("mapping.ext_ref"),
    ]).toEqual([
      ctl("lookups.0.keys.1.as"), ctl("lookups.0.keys.2.from"), ctl("lookups.0.keys.1.as"), ctl("lookups.1.columns"),
      ctl("lookups.0.name"), ctl("lookups.0.query"), ctl("lookups.0.connection"), ctl("lookups.0.name"), ctl("lookups.0.form.match.0"),
      "src-lookups", null,
    ]);
  });

  it("a lookup's error opens the Lookups step from Fields and mapping and from Review: it never blocks reaching its step", () => {
    const none = () => null;
    expect(errorPlace("lookups.0.columns.0", STEP.fields, none)).toEqual({ step: STEP.lookups, id: ctl("lookups.0.columns") });
    expect(errorPlace("lookups.0.keys.1.as", STEP.review, none)).toEqual({ step: STEP.lookups, id: ctl("lookups.0.keys.1.as") });
    // any other error stays on the step on screen, at its control or beside the buttons
    expect(errorPlace("mapping.ext_ref", STEP.fields, (p) => ctl(p))).toEqual({ step: STEP.fields, id: ctl("mapping.ext_ref") });
    expect(errorPlace("keep.0", STEP.lookups, none)).toEqual({ step: STEP.lookups, id: null });
  });

  it("the step list marks the Lookups step as needing attention while it holds an error", () => {
    expect(stepStatuses(4, STEP.fields, true, [STEP.lookups])).toEqual(["done", "current", "error", "todo"]);
    expect(stepStatuses(4, STEP.lookups, true, [STEP.lookups])).toEqual(["done", "done", "current", "todo"]);
  });

  it("the Fields and mapping preview names the lookup in one line and links to it, never the generic message", () => {
    const s = owner({ lookups: [sqlLookup(OWNER_SQL)] });
    const e = previewLookupError("lookups.0.columns.0", s)!;
    expect(e).toEqual({ error: "The preview can't use lookup otorisasi until its error is fixed.", lookup: { id: ctl("lookups.0.columns"), name: "otorisasi" } });
    expect(e.error).not.toMatch(/The preview stopped|Use a-z/);
    expect(previewLookupError("mapping.ext_ref", s)).toBeNull();
  });

  it("the error summary names the lookup and the part", () => {
    const s = owner({ lookups: [sqlLookup(OWNER_SQL)] });
    expect([lookupErrorLabel(s, ctl("lookups.0.keys.1.as")), lookupErrorLabel(s, ctl("lookups.0.columns")), lookupErrorLabel(s, ctl("lookups.0.keys.0.from"))])
      .toEqual(["Lookup otorisasi, key 2 (as)", "Lookup otorisasi, columns", "Lookup otorisasi, key 1 (row value)"]);
  });
});

describe("names as typed: trimmed, lower case, _k refused, the contract's rule", () => {
  it("drops every hidden character a paste brings (spaces of any kind, line breaks, zero-width ones) and lower-cases", () => {
    expect([normIdent(" Auth_System "), normIdent("CARD_NUMBER\t"), normIdent("tran_date\u00a0"), normIdent("\ufeffauth\u200b_code\r\n"), normIdent("a\u2060b\u202f")])
      .toEqual(["auth_system", "card_number", "tran_date", "auth_code", "ab"]);
  });
  it("a hidden character still in a stored name is named where it is", () => {
    expect(identProblem("auth_code\u200b")).toBe('"auth_code⎵" has a hidden character at the end. Type the name again: use a-z, 0-9 and _ in lower case, starting with a letter.');
    expect(identProblem("card\u00a0number")).toBe('"card⎵number" has a hidden character after "card". Type the name again: use a-z, 0-9 and _ in lower case, starting with a letter.');
    // the owner's report: a stored key whose as looks right ends the summary line on that key row
    const l = sqlLookup(OWNER_SQL, [{ as: "auth_code", from: "row.auth_code" }, { as: "card_number\u200b", from: "row.card_number" }]);
    const s = owner({ lookups: [{ ...l, name: "lookup_1", form: { table: "dbo.auth_log", match: ["auth_code", "card_number"], columns: [], pick: "one" } }] });
    const p = lookupProblems(s).find((x) => x.id === ctl("lookups.0.keys.1.as"))!;
    expect(`${lookupErrorLabel(s, p.id)}: ${p.reason}`).toBe('Lookup lookup_1, key 2 (as): "card_number⎵" has a hidden character at the end. Type the name again: use a-z, 0-9 and _ in lower case, starting with a letter.');
  });
  it("a query pasted with no-break or zero-width characters is made plain, its keys read clean", () => {
    expect(plainSql("SELECT\u00a0k._k FROM :keys k WHERE t.a = k.auth_code\u200b")).toBe("SELECT k._k FROM :keys k WHERE t.a = k.auth_code");
    const s = syncLookup(owner({ lookups: [sqlLookup("SELECT k._k FROM :keys k JOIN t ON t.a = k.auth_code\u200b AND t.b = k.card_number\u00a0")] }), 0);
    expect([s.lookups![0]!.query, s.lookups![0]!.keys.map((k) => k.as)]).toEqual(["SELECT k._k FROM :keys k JOIN t ON t.a = k.auth_code AND t.b = k.card_number ", ["auth_code", "card_number"]]);
  });
  it("_k is refused with its own reason; another bad name with the contract's", () => {
    expect(identProblem("_k")).toBe(KEY_NO_REASON);
    expect(KEY_NO_REASON).toBe("_k is added by the app; leave it out.");
    expect([identProblem("auth system"), identProblem("Auth"), identProblem("auth_system")])
      .toEqual(['"auth⎵system" has a space after "auth". Type the name again: use a-z, 0-9 and _ in lower case, starting with a letter.', "Use a-z, 0-9 and _ in lower case, starting with a letter.", null]);
  });
  it("Next refuses what the save would, at the field: _k or a key among the columns, a bad key name, a name typed but not valid yet", () => {
    const l = { ...sqlLookup(OWNER_SQL, [{ as: "auth_code", from: "row.auth_code" }, { as: "roauth code", from: "" }], ["_k", "auth_code", "auth_system"]) };
    const p = lookupProblems(owner({ lookups: [l] }), { otorisasi: "Otorisasi 1" });
    expect(p).toEqual([
      { id: ctl("lookups.0.name"), reason: "Use a-z, 0-9 and _ in lower case, starting with a letter, up to 32 characters." },
      { id: ctl("lookups.0.keys.1.as"), reason: '"roauth⎵code" has a space after "roauth". Type the name again: use a-z, 0-9 and _ in lower case, starting with a letter.' },
      { id: ctl("lookups.0.keys.1.from"), reason: "Choose the row value to send." },
      { id: ctl("lookups.0.columns"), reason: KEY_NO_REASON },
    ]);
    // the next problem of the same field shows once the first is fixed
    expect(lookupProblems(owner({ lookups: [{ ...l, columns: ["auth_code"] }] })).find((x) => x.id === ctl("lookups.0.columns"))?.reason)
      .toBe("auth_code is a key: the answer carries it already, so bring other columns.");
  });
});

describe("keys and columns read from the SQL (SQL mode)", () => {
  it("the owner's query: three keys from ON and WHERE, each from the field of its name with its type; auth_system its column", () => {
    const s = syncLookup(owner({ lookups: [sqlLookup(OWNER_SQL, [{ as: "roauth_code", from: "row.auth_code" }])] }), 0);
    expect(s.lookups![0]!.keys).toEqual([
      { as: "auth_code", from: "row.auth_code" }, { as: "card_number", from: "row.card_number" }, { as: "tran_date", from: "row.tran_date", type: "date" },
    ]);
    expect(s.lookups![0]!.columns).toEqual(["auth_system"]);
    expect(lookupProblems(s)).toEqual([]);
  });

  it("a k.x no field is named after is a key without a row value, flagged to choose; a decimal field sends a decimal", () => {
    const s = syncLookup(owner({ lookups: [sqlLookup("SELECT k._k, t.v AS v FROM :keys k JOIN t ON t.ref = k.ref_no AND t.amt = k.amount")] }), 0);
    expect(s.lookups![0]!.keys).toEqual([{ as: "ref_no", from: "" }, { as: "amount", from: "row.amount", type: "decimal" }]);
    expect(lookupProblems(s).filter((p) => p.id.includes("keys"))).toEqual([{ id: ctl("lookups.0.keys.0.from"), reason: "Choose the row value to send." }]);
  });

  it("keeps the user's row value and type of a key still read; a key the query stops reading goes; a column that went loses its use", () => {
    const keys = [{ as: "auth_code", from: "trim(row.auth_code)", type: "text" as const }, { as: "card_number", from: "row.card_number" }];
    let s = setUse(owner({ lookups: [sqlLookup(OWNER_SQL, keys, ["auth_system", "branch"])] }), "otorisasi", "branch", "attr");
    s = syncLookup({ ...s, lookups: [{ ...s.lookups![0]!, query: "SELECT k._k, t.auth_system FROM :keys k JOIN t ON t.a = k.auth_code" }] }, 0);
    expect(s.lookups![0]!.keys).toEqual([{ as: "auth_code", from: "trim(row.auth_code)", type: "text" }]);
    expect([s.lookups![0]!.columns, s.mapping.attrs]).toEqual([["auth_system"], {}]);
  });

  it("an item without a name keeps the columns typed beside it; a query naming no key yet keeps the keys; the form is left alone", () => {
    const s = syncLookup(owner({ lookups: [sqlLookup("SELECT k._k, t.* FROM :keys k JOIN t ON t.a = k.auth_code", undefined, ["typed_col"])] }), 0);
    expect(s.lookups![0]!.columns).toEqual(["typed_col"]);
    const early = owner({ lookups: [sqlLookup("SELECT ", [{ as: "auth_code", from: "row.auth_code" }])] });
    expect(syncLookup(early, 0).lookups![0]!.keys).toEqual([{ as: "auth_code", from: "row.auth_code" }]);
    const form = owner({ lookups: [{ ...newLookup(owner()), query: "SELECT k._k FROM :keys k WHERE k.other = 1" }] });
    expect(syncLookup(form, 0)).toBe(form);
  });

  it("nothing to change answers the same spec (no edit, no save)", () => {
    const s = syncLookup(owner({ lookups: [sqlLookup(OWNER_SQL)] }), 0);
    expect(syncLookup(s, 0)).toBe(s);
  });
});

describe("a lookup's query timeout (owner, 3 Dec)", () => {
  const base = (): SourceLookup => ({ ...newLookup(spec()), connection: "c1", form: undefined, query: "SELECT k._k FROM :keys k JOIN t ON t.a = k.auth_code", columns: [] });
  it("as typed: whole seconds kept, the default (60) or an empty field left out of the spec, so it hashes as before", () => {
    expect(withTimeout(base(), "120").timeoutSeconds).toBe(120);
    expect("timeoutSeconds" in withTimeout({ ...base(), timeoutSeconds: 120 }, "60")).toBe(false);
    expect("timeoutSeconds" in withTimeout({ ...base(), timeoutSeconds: 120 }, "")).toBe(false);
    expect(withTimeout(base(), "3").timeoutSeconds).toBe(3); // kept as typed: Next says why at the field
  });
  it("out of 5–300 stops Next at the field, named in the error summary; the API's error lands there too", () => {
    const at = ctl("lookups.0.timeoutSeconds");
    for (const n of [4, 301, 0]) expect(lookupProblems({ ...spec(), lookups: [{ ...base(), timeoutSeconds: n }] })).toEqual([{ id: at, reason: "Enter 5 to 300 seconds." }]);
    for (const n of [5, 60, 300]) expect(lookupProblems({ ...spec(), lookups: [{ ...base(), timeoutSeconds: n }] })).toEqual([]);
    expect(lookupProblems({ ...spec(), lookups: [base()] })).toEqual([]);
    expect(lookupErrorLabel({ lookups: [base()] }, at)).toBe("Lookup lookup_1, query timeout");
    expect(lookupControl("lookups.0.timeoutSeconds")).toBe(at);
    expect(errorPlace("lookups.0.timeoutSeconds", STEP.fields, () => null)).toEqual({ step: STEP.lookups, id: at });
  });
});

describe("Test on the sample's summary (owner, 3 Dec: how many rows passed)", () => {
  type Result = Parameters<typeof sampleTestSummary>[1];
  const result = (o: Record<string, unknown> = {}, lk: Record<string, unknown> = {}): Result => ({
    lines: 200, ok: 66, skipped: 0, quarantined: 33, deleted: 0, columns: [], records: [],
    quarantine: Array.from({ length: 33 }, (_, i) => ({ line: i + 1, cells: [], reasons: (i < 30 ? { disc_amount: "more than 2 decimal places" } : { _row: "The row has 3 columns; 4 were expected" }) as Record<string, string> })),
    ...o,
    lookups: { skipped: 101, each: [{ name: "lookup_1", sent: 180, matched: 79 }], rows: [{ line: 1, outcome: "kept" as const, by: null, values: {} }, { line: 2, outcome: "skipped" as const, by: "lookup_1", values: { lookup_1: null } }], ...lk },
  }) as Result;
  const one = { lookups: [{ ...newLookup(spec()), required: true }] };
  it("one sentence with every outcome: kept, skipped by its lookup (no match), quarantined; the reasons grouped with counts", () => {
    const s = sampleTestSummary(one, result());
    expect(s.sentence).toBe("200 sample rows: 66 kept, 101 skipped by lookup_1 (no match), 33 quarantined");
    expect(s.skippedBy).toEqual([{ name: "lookup_1", count: 101 }]);
    expect(s.reasons).toEqual([{ reason: "disc_amount: more than 2 decimal places", count: 30 }, { reason: "The row has 3 columns; 4 were expected", count: 3 }]);
    expect(s.reasonsPartial).toBe(false);
    expect(s.counts).toEqual({ kept: 1, skipped: 1, left_out: 0, quarantined: 0 });
  });
  it("rows left out by the conditions and deleted ones are said too; nothing skipped says none", () => {
    const s = sampleTestSummary(one, result({ ok: 150, skipped: 10, quarantined: 0, deleted: 40, quarantine: [] }, { skipped: 0, rows: [] }));
    expect(s.sentence).toBe("200 sample rows: 150 kept, 10 left out by the conditions, 40 deleted at the source");
    expect([s.skippedBy, s.reasons]).toEqual([[], []]);
  });
  it("with two required lookups the skipped rows are named by lookup only when every one is listed, else by a lookup", () => {
    const two = { lookups: [{ ...newLookup(spec()), name: "a", required: true }, { ...newLookup(spec()), name: "b", required: true }] };
    const listed = [{ line: 1, outcome: "skipped" as const, by: "a", values: {} }, { line: 2, outcome: "skipped" as const, by: "b", values: {} }, { line: 3, outcome: "skipped" as const, by: "a", values: {} }];
    expect(sampleTestSummary(two, result({}, { skipped: 3, rows: listed })).skippedBy).toEqual([{ name: "a", count: 2 }, { name: "b", count: 1 }]);
    expect(sampleTestSummary(two, result({}, { skipped: 150, rows: listed })).sentence).toContain("150 skipped by a lookup (no match)");
  });
  it("reasons counted over the quarantined rows listed say so when more were quarantined", () => {
    expect(sampleTestSummary(one, result({ quarantined: 250 })).reasonsPartial).toBe(true);
  });
});
