import { describe, expect, it } from "vitest";
import { fitCell, fitHeader, fitWidth, formatCell } from "./report-format";

const num = (o: Partial<{ decimals: number; thousands: "." | "," | "none"; negative: "minus" | "paren" | "trailing"; prefix: string; suffix: string }> = {}) =>
  ({ kind: "number" as const, decimals: 2, thousands: "." as const, negative: "minus" as const, prefix: "", suffix: "", ...o });

describe("formatCell", () => {
  it("numbers: decimals, thousands, negative style, prefix and suffix", () => {
    expect(formatCell(-1234567.891, num({ negative: "paren", prefix: "Rp " }))).toBe("(Rp 1.234.567,89)");
    expect(formatCell(-1234567.891, num({ thousands: "," }))).toBe("-1,234,567.89");
    expect(formatCell(1234567.891, num({ thousands: "none" }))).toBe("1234567.89");
    expect(formatCell(-1500, num({ decimals: 0, negative: "trailing" }))).toBe("1.500-");
    expect(formatCell(98000000, num({ decimals: 0, suffix: " IDR" }))).toBe("98.000.000 IDR");
    expect(formatCell("12.5", num({ decimals: 1 }))).toBe("12,5");
    expect(formatCell("abc", num())).toBe("abc");
  });
  it("dates by each pattern", () => {
    const d = (pattern: string) => formatCell("2026-11-05", { kind: "date", pattern: pattern as never });
    expect(["dd/MM/yyyy", "yyyy-MM-dd", "yyyyMMdd", "ddMMyyyy", "dd MMM yyyy", "dd-MM-yyyy", "MM/dd/yyyy"].map(d))
      .toEqual(["05/11/2026", "2026-11-05", "20261105", "05112026", "05 Nov 2026", "05-11-2026", "11/05/2026"]);
    expect(formatCell("2026-11-05T08:30:00.000Z", { kind: "date", pattern: "yyyyMMdd" })).toBe("20261105");
  });
  it("text case, auto, and empty", () => {
    expect(formatCell("Amount differs", { kind: "text", case: "upper" })).toBe("AMOUNT DIFFERS");
    expect(formatCell("ABC", { kind: "text", case: "lower" })).toBe("abc");
    expect(formatCell(12, { kind: "auto" })).toBe("12");
    expect(formatCell(null, num())).toBe("");
  });
});

describe("fitWidth", () => {
  it("cuts to the width and pads by the alignment; zero padding keeps the sign first", () => {
    expect(fitWidth("-1500", { align: "r", width: 8, pad: "0" }, true)).toBe("-0001500");
    expect(fitWidth("1500", { align: "r", width: 8, pad: "0" }, true)).toBe("00001500");
    expect(fitWidth("ABCDEFGHIJ", { align: "l", width: 4, pad: " " }, false)).toBe("ABCD");
    expect(fitWidth("AB", { align: "c", width: 6, pad: " " }, false)).toBe("  AB  ");
    expect(fitWidth("AB", { align: "r", width: 4, pad: "0" }, false)).toBe("  AB");
  });
});

describe("fitWidth edge cases", () => {
  it("zero padding only for a plain number; other negatives and prefixes pad with spaces; width 1 cuts", () => {
    expect(fitWidth("(1.500)", { align: "r", width: 9, pad: "0" }, true)).toBe("  (1.500)");
    expect(fitWidth("1500-", { align: "r", width: 8, pad: "0" }, true)).toBe("   1500-");
    expect(fitWidth("Rp 1.500", { align: "r", width: 10, pad: "0" }, true)).toBe("  Rp 1.500");
    expect(fitWidth("-1500", { align: "r", width: 1, pad: "0" }, true)).toBe("-");
    expect(fitWidth("1500.25", { align: "r", width: 9, pad: "0" }, true)).toBe("001500.25");
  });
});

describe("fitCell and fitHeader", () => {
  const l = { align: "l" as const, width: 6, pad: " " as const };
  it("a cell keeps the column's width, or is the value as long as it is when the width follows the value", () => {
    expect(fitCell("ABCDEFGHIJ", l, false)).toBe("ABCDEF");
    expect(fitCell("ABCDEFGHIJ", { ...l, fit: true }, false)).toBe("ABCDEFGHIJ");
    expect(fitCell("99", { ...l, fit: true }, false)).toBe("99");
    expect(fitCell("1500", { align: "r", width: 8, pad: "0", fit: true }, true)).toBe("1500");
    expect(fitCell("", { ...l, fit: true }, false)).toBe("");
  });
  it("a header takes its own width, else its data's: the width, or as long as it is", () => {
    expect(fitHeader("Status", { ...l, width: 2 })).toBe("St");
    expect(fitHeader("Status", { ...l, width: 2, headerWidth: 10 })).toBe("Status    ");
    expect(fitHeader("Status", { ...l, fit: true })).toBe("Status");
    expect(fitHeader("Status", { ...l, fit: true, headerWidth: 3 })).toBe("Sta");
    expect(fitHeader("No", { align: "r", width: 4, pad: "0", headerWidth: 6 })).toBe("    No");
  });
});
