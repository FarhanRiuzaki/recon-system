import { describe, expect, it } from "vitest";
import { lookupTimeoutProblem, lookupTimeoutSeconds } from "../lookups";
import { SourceSpec } from "./sources";

const C = "01a23297-994c-7098-9600-94dc500406c4";
const lookup = (o: Record<string, unknown> = {}) => ({
  name: "otorisasi", connection: C, keys: [{ as: "auth_code", from: "row.n" }], query: "SELECT k._k, t.by AS auth_by FROM :keys k JOIN t ON t.c = k.auth_code",
  columns: ["auth_by"], required: true, ...o,
});
const spec = (o: Record<string, unknown> = {}) => ({
  fields: [{ name: "d", type: "date", nullable: false, trim: true }, { name: "n", type: "string", nullable: true, trim: true }],
  mapping: { business_date: { field: "d" }, attrs: {} }, key_fields: [], mutable: false, calendar: "id-default",
  input: { kind: "db_watermark", table: "t", watermark: { column: "d", id_columns: ["n"] }, chunk: 100 }, ...o,
});
const why = (o: Record<string, unknown>) => SourceSpec.safeParse(spec(o)).error?.issues[0]?.message ?? null;

describe("a source version's lookups (spec 2026-12-01 §3)", () => {
  it("are optional: a spec without them parses without a lookups key, so it hashes as it did", () => {
    expect("lookups" in SourceSpec.parse(spec())).toBe(false);
  });
  it("feed the conditions and the mapping as lookup.<name>.<column>, only for a column the lookup brings", () => {
    expect(why({ lookups: [lookup()], keep: [{ field: "lookup.otorisasi.auth_by", op: "eq", value: "S" }], mapping: { business_date: { field: "d" }, attrs: { by: { field: "lookup.otorisasi.auth_by" } } } })).toBeNull();
    expect(why({ lookups: [lookup()], keep: [{ field: "lookup.otorisasi.nope", op: "eq", value: "S" }] })).toBe('"lookup.otorisasi.nope" is not a column or computed column');
    expect(why({ keep: [{ field: "lookup.otorisasi.auth_by", op: "eq", value: "S" }] })).toBe('"lookup.otorisasi.auth_by" is not a column or computed column');
    expect(why({ lookups: [lookup()], key_fields: ["lookup.otorisasi.auth_by"] })).toBe('"lookup.otorisasi.auth_by" is not a column or computed column');
  });
  it("refuses more than 3, a name twice, :keys missing or twice, a key brought as a column, a business date from a lookup", () => {
    expect(why({ lookups: ["a", "b", "c", "d"].map((name) => lookup({ name })) })).toMatch(/at most 3|3 items/i);
    expect(why({ lookups: [lookup(), lookup()] })).toBe('Lookup "otorisasi" is named twice');
    expect(why({ lookups: [lookup({ query: "SELECT a FROM t" })] })).toBe("The query reads the keys from :keys, such as FROM :keys k JOIN …");
    expect(why({ lookups: [lookup({ query: "SELECT k.a FROM :keys k, :keys j" })] })).toBe("Name :keys once in the query");
    expect(why({ lookups: [lookup({ query: "SELECT ':keys' FROM t" })] })).toBe("The query reads the keys from :keys, such as FROM :keys k JOIN …");
    expect(why({ lookups: [lookup({ columns: ["auth_code"] })] })).toBe('"auth_code" is a key: the answer carries it already, so bring other columns');
    expect(why({ lookups: [lookup({ keys: Array.from({ length: 6 }, (_, i) => ({ as: `k${i}`, from: "row.n" })) })] })).not.toBeNull();
    // a mutable source may have required lookups (owner, 2 Dec): a row that stops matching voids its record
    expect(why({ mutable: true, key_fields: ["n"], lookups: [lookup()] })).toBeNull();
    expect(why({ lookups: [lookup()], mapping: { business_date: { field: "lookup.otorisasi.auth_by" }, attrs: {} } })).toBe("The business date comes from the row itself, never from a lookup");
    expect(why({ lookups: [lookup()], mapping: { business_date: { cel: "lookup.otorisasi.auth_by" }, attrs: {} } })).toBe("The business date comes from the row itself, never from a lookup");
  });
  it("a form's columns must be the ones the lookup brings", () => {
    const form = { table: "dbo.t", match: ["c"], columns: ["BY"], pick: "one" };
    expect(why({ lookups: [lookup({ form, columns: ["by"] })] })).toBeNull();
    expect(why({ lookups: [lookup({ form, columns: ["auth_by"] })] })).toBe("The columns differ from the ones the form brings");
  });
  it("a query timeout is optional, 5 to 300 whole seconds; left out it is 60 and nothing is written in", () => {
    const parsed = SourceSpec.parse(spec({ lookups: [lookup()] }));
    // nothing defaulted: the parsed spec is the spec as sent, so a version saved before the setting hashes as it did
    expect("timeoutSeconds" in parsed.lookups![0]!).toBe(false);
    expect(JSON.stringify(parsed.lookups)).toBe(JSON.stringify([lookup()]));
    expect(lookupTimeoutSeconds(parsed.lookups![0]!)).toBe(60);
    for (const n of [5, 60, 120, 300]) {
      expect(why({ lookups: [lookup({ timeoutSeconds: n })] })).toBeNull();
      expect(SourceSpec.parse(spec({ lookups: [lookup({ timeoutSeconds: n })] })).lookups![0]!.timeoutSeconds).toBe(n);
    }
    for (const n of [0, 4, 301, 1000, 30.5, -5]) expect(why({ lookups: [lookup({ timeoutSeconds: n })] })).toBe("Enter 5 to 300 seconds.");
    expect(why({ lookups: [lookup({ timeoutSeconds: "60" })] })).not.toBeNull();
    expect([lookupTimeoutProblem(5), lookupTimeoutProblem(300), lookupTimeoutProblem(4), lookupTimeoutProblem(301), lookupTimeoutProblem(7.5)])
      .toEqual([null, null, "Enter 5 to 300 seconds.", "Enter 5 to 300 seconds.", "Enter 5 to 300 seconds."]);
  });
});
