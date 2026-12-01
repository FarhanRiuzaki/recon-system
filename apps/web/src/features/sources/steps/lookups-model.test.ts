import { describe, expect, it } from "vitest";
import type { SourceSpec } from "@starterkit/shared/contracts/sources";
import { formStillWrites } from "@starterkit/shared/lookups";
import { lookupProblems, newLookup, removeLookup, renameLookup, rowOf, rowRef, setUse, lookupUseOf, withForm } from "./lookups-model";
import { ctl, mappingProblems } from "./model";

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
