import { describe, expect, it } from "bun:test";
import type { ImportCodeRules } from "@starterkit/shared/contracts/imports";
import { HOST_BILLER_MAPPING } from "@starterkit/shared/imports";
import { BILLER_FILE_PRESETS, type BillerKey, FILE_MAPPING_VALUES } from "@starterkit/shared/import-files";
import { addDays, compileAll, compileMapping, digitsAmount, fileValues, mapRow, parseDate, parseTime, type Raw, scale, stripPrefix } from "../../mapping";
import { compileDerive } from "../../../ingest";

describe("the helpers (total: bad input gives \"\")", () => {
  it("parse_date: ddMMyy (20yy), ddMMyyyy, yyyyMMdd, yyyy-MM-dd; not a real date is \"\"", () => {
    expect([parseDate("031126", "ddMMyy"), parseDate("03112026", "ddMMyyyy"), parseDate("20261103", "yyyyMMdd"), parseDate("2026-11-03", "yyyy-MM-dd")]).toEqual(Array(4).fill("2026-11-03"));
    expect([parseDate("290224", "ddMMyy"), parseDate("290226", "ddMMyy"), parseDate("310226", "ddMMyy"), parseDate("31126", "ddMMyy"), parseDate("x", "ddMMyy"), parseDate("031126", "MMddyy")])
      .toEqual(["2024-02-29", "", "", "", "", ""]);
  });
  it("add_days across a month and a year end; scale exactly like Python's Decimal(int).scaleb", () => {
    expect([addDays("2026-11-30", 1), addDays("2026-12-31", 1), addDays("2026-03-01", -1), addDays("nope", 1)]).toEqual(["2026-12-01", "2027-01-01", "2026-02-28", ""]);
    expect([scale("5000000", -2), scale("0", -2), scale("5", -2), scale("-1250", -2), scale("-0", -2), scale("12.5", -2), scale("12", 2), scale("007", -1), scale("x", -2), scale("", -2)])
      .toEqual(["50000.00", "0.00", "0.05", "-12.50", "0.00", "0.125", "1200", "0.7", "", ""]);
  });
  it("parse_time HHmmss; strip_prefix any case", () => {
    expect([parseTime("104655", "HHmmss"), parseTime("240000", "HHmmss"), parseTime("1046", "HHmmss"), parseTime("104655", "HH:mm")]).toEqual(["10:46:55", "", "", ""]);
    expect([stripPrefix("CHANNEL ID 6017", "CHANNEL ID"), stripPrefix("channel id 6017", "CHANNEL ID"), stripPrefix("MOBILE", "CHANNEL ID")]).toEqual([" 6017", " 6017", "MOBILE"]);
  });
  it("the helpers exist for the import compiler only", () => {
    expect("error" in compileMapping('scale(row.A, -2)', "db_host")).toBe(false);
    expect(compileDerive('scale(row.A, -2)')).toEqual({ error: "The function scale() is not allowed" });
    expect(compileMapping('exec(row.A)', "db_host")).toMatchObject({ error: expect.stringContaining("exec") });
  });
});

// import-host's host-biller rows (feeds/host_biller.py, CLAUDE.md mapping table): numeric DWH values as digits
const KAI: ImportCodeRules = { column: "TLBTCD", rules: [
  { code: "4624", sourceType: "HOST", transactionType: "KAI", verified: true },
  { code: "4625", sourceType: "HOST", transactionType: "KAI", verified: false },
  { code: "4785", sourceType: "DWH", transactionType: "", verified: true },
] };
const row = (more: Partial<Raw> = {}): Raw => ({
  JULIAN_MIS_DATE: "2026307", MIS_DATE: "3112026 ", TLBTCD: "4624", TLBTDT: "31126", TLBJSN: "123", TLBID: "77", TLSVBR: "5",
  TLBF01: "1234567890", TLBF04: "5000000", TLBF15: "6011000011112222", TLBF16: "98765", TLBTPN: " KAI PAY 104655 X ", TLBDS1: " ABC123 ",
  TLBDS2: "CHANNEL ID 6017", TERR01: "0", TLTXOK: "Y", TLBDEL: " ", TLBCOR: " ", TLBDC1: "D", RMAPID: "PAY TICKET KAI", ...more,
});
const compiled = compileAll(HOST_BILLER_MAPPING, "db_host");
const map = (r: Raw) => { if ("error" in compiled) throw new Error(compiled.error); return mapRow(r, KAI, compiled); };

describe("the host-biller mapping (import-host's map_row) in CEL", () => {
  it("compiles, every column", () => {
    expect("error" in compiled).toBe(false);
  });

  it("a Success row: every column as import-host writes it", () => {
    expect(map(row())).toEqual({ values: {
      transaction_code: "4624", date: "2026-11-03", card_number: "6011000011112222", amount: "50000.00", sender_account_number: "000001234567890",
      ref_id: "ABC123", branch: "5", ref_number: "000000098765", terminal_id: "77", time: "10:46:55", remark: "KAI PAY 104655 X", channel_id: "6017",
      status: "Success", transaction_type: "KAI", rc: "0", drcr: "D", jurnal_seq: "031100123", business_date: "2026-11-04",
      fee: null, merchant_id: null, source_type: "HOST",
    } });
  });

  it("status: Failed when TLTXOK isn't Y or TERR01 isn't 0; Reversal for both rows of a pair (TLBDEL M)", () => {
    const status = (r: Raw) => (map(r) as { values: Record<string, string | null> }).values.status;
    expect([status(row({ TLTXOK: "N" })), status(row({ TERR01: "14" })), status(row({ TLBDEL: "M" })), status(row({ TLBDEL: "M", TLBCOR: "Y" })), status(row({ TERR01: null }))])
      .toEqual(["Failed", "Failed", "Reversal", "Reversal", "Success"]);
  });

  it("a DWH code takes RMAPID as its transaction type; the date crosses a month end into business_date", () => {
    expect(map(row({ TLBTCD: "4785" }))).toMatchObject({ values: { transaction_type: "PAY TICKET KAI", source_type: "DWH" } });
    expect(map(row({ TLBTDT: "301126" }))).toMatchObject({ values: { date: "2026-11-30", business_date: "2026-12-01", jurnal_seq: "301100123" } });
  });

  it("a time that isn't token 3 of TLBTPN is NULL; a missing TLBF16 leaves ref_number NULL (required: the row fails validation)", () => {
    expect(map(row({ TLBTPN: "KAI PAY" }))).toMatchObject({ values: { time: null } });
    expect(map(row({ TLBF16: null }))).toMatchObject({ values: { ref_number: null } });
  });

  it("the code gate: no rule, or not verified, can't be loaded", () => {
    expect(map(row({ TLBTCD: "4733" }))).toEqual({ unmapped: "TLBTCD 4733 has no rule" });
    expect(map(row({ TLBTCD: "4625" }))).toEqual({ unmapped: "TLBTCD 4625 is not verified yet: check the mapping on these rows, then mark it verified" });
  });

  it("without code rules every row maps; a runtime failure names its column", () => {
    const c = compileAll([{ column: "n", expr: "string(int(row.A) + 1)" }], "db_host");
    if ("error" in c) throw new Error(c.error);
    expect(mapRow({ A: "41" }, null, c)).toEqual({ values: { n: "42" } });
    expect(mapRow({ A: "x" }, null, c)).toMatchObject({ error: expect.stringMatching(/^n: /) });
    expect(compileAll([{ column: "n", expr: "row.A +" }], "db_host")).toMatchObject({ column: "n", error: expect.stringContaining("parse") });
  });
});

// import-biller's converters (billers/*/biller.py, src/parser.py) as a file feed's mapping (spec 2026-12-01 §9).
describe("the billers' converters", () => {
  it("digits_amount: digits only with implied decimals; \"\" stays NULL; anything else answered as it is, so the numeric check fails the row", () => {
    expect([digitsAmount("500000", 0), digitsAmount("100000000", 2), digitsAmount("0", 0), digitsAmount("", 0)]).toEqual(["500000", "1000000.00", "0", ""]);
    expect([digitsAmount("1,000", 0), digitsAmount("-5", 0), digitsAmount("5.0", 0), digitsAmount(" 5", 0)]).toEqual(["1,000", "-5", "5.0", " 5"]);
  });

  it("parse_time and parse_date try formats separated by | in order (time_value(\"%H:%M:%S\", \"%H%M%S\"))", () => {
    expect([parseTime("13:30:10", "HH:mm:ss|HHmmss"), parseTime("235959", "HH:mm:ss|HHmmss"), parseTime("24:00:00", "HH:mm:ss|HHmmss"), parseTime("1330", "HH:mm:ss|HHmmss")])
      .toEqual(["13:30:10", "23:59:59", "", ""]);
    expect([parseDate("20261102", "ddMMyyyy|yyyyMMdd"), parseDate("02112026", "yyyyMMdd|ddMMyyyy")]).toEqual(["2026-11-02", "2026-11-02"]);
  });

  it("every biller's mapping compiles and reads its own example line as import-biller does", () => {
    for (const key of Object.keys(BILLER_FILE_PRESETS) as BillerKey[]) {
      const p = BILLER_FILE_PRESETS[key];
      const c = compileAll(p.mapping, "file");
      if ("error" in c) throw new Error(`${key}: ${c.column}: ${c.error}`);
      const cells = p.example.split(";");
      const raw = Object.fromEntries(p.columns.map((col, i) => [col, cells[i] ?? ""]));
      expect(mapRow(raw, null, c), key).toEqual({ values: key === "garuda"
        ? { date: "2026-11-23", time: "19:28:56", ref_id: "1266058143528", channel_id: "6017", amount: "50000", approval_code: "611056" }
        : { date: "2026-08-10", time: "13:30:10", remark: key === "kai" ? "KAI RTS 4.0" : "MNCVISION", issuer: "MEGA", ref_id: "1213675062778", amount: "500000" } });
    }
    // upper_text: trimmed and upper case; an empty field is NULL
    const kai = compileAll(BILLER_FILE_PRESETS.kai.mapping, "file") as Exclude<ReturnType<typeof compileAll>, { error: string }>;
    expect(mapRow({ col_01: "20260810 133010", col_02: " ", col_03: "MEGA", col_04: " abc12 ", col_05: "7" }, null, kai)).toEqual({
      values: { date: "2026-08-10", time: "13:30:10", remark: null, issuer: "MEGA", ref_id: "ABC12", amount: "7" },
    });
  });
});

// a file feed's mapping reads its file's values besides the row (owner, 2 Dec)
describe("file values (file.*)", () => {
  const mapping = [
    { column: "file_date", expr: "file.date" }, { column: "file_name", expr: "file.name" }, { column: "member", expr: "file.member" },
    { column: "report_date", expr: "file.reportDate" }, { column: "ref", expr: 'file.name + ":" + row.A' },
  ];
  const c = compileAll(mapping, "file");
  if ("error" in c) throw new Error(`${c.column}: ${c.error}`);

  it("each value as a run gives it: a plain file without a report date (member and report date NULL)", () => {
    expect(mapRow({ A: "1" }, null, c, fileValues({ date: "2026-12-01", name: "MEGA_KAI_20261201.txt" }))).toEqual({ values: {
      file_date: "2026-12-01", file_name: "MEGA_KAI_20261201.txt", member: null, report_date: null, ref: "MEGA_KAI_20261201.txt:1",
    } });
  });

  it("a zip's member and a report's date", () => {
    expect(mapRow({ A: "2" }, null, c, fileValues({ date: "2026-12-02", name: "ALL_02122026.zip", member: "MERCHTXNR_02122026.txt", reportDate: "2026-12-01" }))).toEqual({ values: {
      file_date: "2026-12-02", file_name: "ALL_02122026.zip", member: "MERCHTXNR_02122026.txt", report_date: "2026-12-01", ref: "ALL_02122026.zip:2",
    } });
  });

  it("every listed value compiles; a value that doesn't exist is refused when compiled, naming the ones that do", () => {
    for (const v of FILE_MAPPING_VALUES) expect("error" in compileMapping(`file.${v.key}`, "file"), v.key).toBe(false);
    for (const expr of ["file.dat", 'file["dat"]', "upper(file.Name)"]) {
      expect(compileMapping(expr, "file"), expr).toEqual({ error: expect.stringMatching(/^file has no value (dat|Name): a file feed's mapping reads file\.date, file\.name, file\.member and file\.reportDate$/) });
    }
    expect(compileAll([{ column: "d", expr: "file.dat" }], "file")).toMatchObject({ column: "d", error: expect.stringContaining("file has no value dat") });
  });

  it("a host feed's mapping refuses file: its rows come from the DWH", () => {
    for (const expr of ["file.date", 'row.A + file.name']) {
      expect(compileMapping(expr, "db_host"), expr).toEqual({ error: expect.stringContaining("are read only in a file feed's mapping") });
    }
    expect("error" in compileMapping("row.A", "db_host")).toBe(false);
  });
});
