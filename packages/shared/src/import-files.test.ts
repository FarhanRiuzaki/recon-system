import { describe, expect, it } from "vitest";
import { batchDateTerm, billerFileParts, defaultFileHistorySource, locationProblem, nameMatches, resolveLocation, rowRef, STG_FILE_TABLE_NAME } from "./import-files";

describe("a file feed's location (spec 2026-12-01 §5)", () => {
  it("date tokens take the File date (the date in the file's name, no offset), in any order of yyyy, yy, MM, dd and separators", () => {
    expect(resolveLocation("/{yyyyMMdd}/MEGA_KAI_{yyyyMMdd}.txt", "2026-11-02")).toEqual({ fileDate: "2026-11-02", folder: "/20261102", name: "MEGA_KAI_20261102.txt", path: "/20261102/MEGA_KAI_20261102.txt" });
    expect(resolveLocation("CXRM010_MD{ddMMyyyy}*.TXT", "2026-10-04")).toMatchObject({ folder: ".", name: "CXRM010_MD04102026*.TXT" });
    expect(resolveLocation("/out/H2HBM-{ddMMyy}_*.txt", "2027-01-01").name).toBe("H2HBM-010127_*.txt");
    expect(resolveLocation("/{yyyy-MM-dd}/{yyMMdd}.csv", "2026-03-01").path).toBe("/2026-03-01/260301.csv");
    expect(resolveLocation("/x.txt", "2026-11-02").folder).toBe("/");
  });

  it("a feed's batch date is a MIS date for a host feed, a File date for a file feed", () => {
    expect(batchDateTerm("db_host")).toEqual({ label: "MIS date", lower: "MIS date", plural: "MIS dates" });
    expect(batchDateTerm("file")).toEqual({ label: "File date", lower: "file date", plural: "file dates" });
    expect(batchDateTerm(undefined).label).toBe("MIS date");
  });

  it("refused: tokens that aren't date parts, a * in a folder, .. or ., a backslash or control character, an open brace, a folder path", () => {
    for (const p of ["/{yyyyMMddHH}/x", "/{date}/x", "/out*/x.txt", "/a/../x", "./x", "C:\\x", "/a\u0001/x", "/{yyyy/x", "/folder/"]) expect(locationProblem(p), p).not.toBeNull();
    for (const p of ["/{yyyyMMdd}/MEGA_KAI_{yyyyMMdd}.txt", "out/H2HBM-{ddMMyy}_*.txt", "CXRM010_MD{ddMMyyyy}*.TXT", "/a b/{yy.MM.dd}.txt"]) expect(locationProblem(p), p).toBeNull();
  });

  it("a name pattern's * stands for any run of characters, letter case ignored; other characters are literal", () => {
    expect(nameMatches("H2HBM-031126_*.txt", "H2HBM-031126_0001.TXT")).toBe(true);
    expect(nameMatches("a.txt", "abtxt")).toBe(false);
    expect(nameMatches("x(1)+.txt", "x(1)+.txt")).toBe(true);
    expect(nameMatches("*", "")).toBe(true);
  });
});

describe("names", () => {
  it("a file feed's table is any stg_<name> (the billers' too); a history source defaults to <FIRST WORD>_FILE; a column is read as row.x or row[\"x y\"]", () => {
    for (const n of ["stg_kai_biller", "stg_kai_host", "stg_bpjs"]) expect(STG_FILE_TABLE_NAME.test(n), n).toBe(true);
    for (const n of ["stg_", "kai_biller", "stg_Kai", "stg__x", `stg_${"x".repeat(60)}`]) expect(STG_FILE_TABLE_NAME.test(n), n).toBe(false);
    expect([defaultFileHistorySource("BPJS files"), defaultFileHistorySource("1x")]).toEqual(["BPJS_FILE", ""]);
    expect([rowRef("col_01"), rowRef("Ref ID")]).toEqual(["row.col_01", 'row["Ref ID"]']);
  });

  it("a biller's parts carry import-biller's history source, table and file name under the folder given", () => {
    const k = billerFileParts("kai", "/home/ftp/");
    expect([k.historySource, k.table.name, k.location.path, k.read.columns.length]).toEqual(["KAI_BILLER", "stg_kai_biller", "/home/ftp/{yyyyMMdd}/MEGA_KAI_{yyyyMMdd}.txt", 5]);
    expect(billerFileParts("garuda").read.columns.length).toBe(7);
  });
});

describe("hostile paths and patterns", () => {
  it("a token of separators only, or a dot folder made from a token, is refused; a name holds at most 4 * and 255 characters", () => {
    for (const p of ["/{..}/x.txt", "/a/{.}/x", "/{-}.txt", `/a/${"*a".repeat(5)}`, `/a/${"x".repeat(256)}`]) expect(locationProblem(p), p).not.toBeNull();
  });

  it("matching is linear: a pattern of many * against a long name that almost matches answers at once", () => {
    const start = performance.now();
    expect(nameMatches("*a*a*a*a*b", "a".repeat(20_000))).toBe(false);
    expect(nameMatches("a*".repeat(200) + "b", "a".repeat(5_000))).toBe(false);
    expect(performance.now() - start).toBeLessThan(500);
    expect(nameMatches("*_0*1.TXT", "H2HBM-031126_0001.txt")).toBe(true);
    expect(nameMatches("a*b*c", "aXbYc")).toBe(true);
    expect(nameMatches("a*b*c", "aXbY")).toBe(false);
  });
});
