// Mapped values as the staging table stores and compares them (spec 2026-11-30 §8: a date read again is compared on the
// dedupe key, so the engine's own key and row image must agree with PostgreSQL's).
import { describe, expect, it } from "bun:test";
import type { ImportTable } from "@starterkit/shared/contracts/imports";
import { canonicalNumber, canonicalOf, imageOf, keyOf } from "../../staging/load";

const t: ImportTable = {
  name: "stg_x_host",
  columns: [
    { name: "ref_id", type: "varchar", required: true }, { name: "amount", type: "numeric", precision: 18, scale: 2, required: true },
    { name: "rate", type: "numeric", required: false }, { name: "drcr", type: "char", length: 3, required: true }, { name: "n", type: "integer", required: false },
  ],
  dedupe: [{ column: "ref_id", normalize: true }, { column: "amount", normalize: false }],
};

describe("canonical values", () => {
  it("numbers: rounded half away from zero to the column's scale, then without trailing zeros (numeric equality)", () => {
    expect(["50000.005", "9.995", "-1.005", "050.10", "-0.001", "1.004"].map((v) => canonicalNumber(v, 2))).toEqual(["50000.01", "10", "-1.01", "50.1", "0", "1"]);
    expect(["050.10", "-0.00", "7"].map((v) => canonicalNumber(v))).toEqual(["50.1", "0", "7"]);
  });
  it("a char without its trailing spaces; an integer as a whole number; text as it is", () => {
    expect([canonicalOf(t.columns[3]!, "D  "), canonicalOf(t.columns[4]!, "007"), canonicalOf(t.columns[0]!, " a "), canonicalOf(t.columns[0]!, null)]).toEqual(["D", "7", " a ", null]);
  });
  it("a normalised key part is btrim'd (spaces only, as PostgreSQL) and upper-cased; the row image reads 50000 and 50000.00 as one", () => {
    expect(keyOf(t, { ref_id: " abc ", amount: "50000.00" })).toEqual(["ABC", "50000"]);
    expect(keyOf(t, { ref_id: "abc\t", amount: "50000" })).toEqual(["ABC\t", "50000"]);
    expect(imageOf(t, { ref_id: "A", amount: "50000", drcr: "D" })).toBe(imageOf(t, { ref_id: "A", amount: "50000.00", drcr: "D  " }));
    expect(imageOf(t, { ref_id: "A", amount: "50000" })).not.toBe(imageOf(t, { ref_id: "A", amount: "50000.01" }));
  });
});
