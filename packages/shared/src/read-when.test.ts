import { describe, expect, it } from "vitest";
import { betweenOfHours, nextReadAt, readSlotAt, readWhenText } from "./sources";

// WIB is UTC+7: 04:00 WIB on 10 Dec is 21:00 UTC on 9 Dec
const wib = (d: string, hhmm: string) => Date.parse(`${d}T${hhmm}:00+07:00`);
const at = (ms: number | null) => (ms === null ? null : new Date(ms + 7 * 3_600_000).toISOString().slice(0, 16).replace("T", " "));

describe("When to read (readSlotAt, nextReadAt, readWhenText; owner 9 Dec: typed as a recon's schedule)", () => {
  it("every N minutes all day, from 00:00", () => {
    expect(at(readSlotAt(undefined, wib("2026-12-10", "10:17") + 20_000))).toBe("2026-12-10 10:17");
    expect(at(readSlotAt({ every_minutes: 90 }, wib("2026-12-10", "10:17")))).toBe("2026-12-10 09:00");
    expect(at(nextReadAt({ every_minutes: 90 }, wib("2026-12-10", "10:17")))).toBe("2026-12-10 10:30");
    // 90 minutes: the last read of the day is 22:30, the next 00:00
    expect(at(nextReadAt({ every_minutes: 90 }, wib("2026-12-10", "23:00")))).toBe("2026-12-11 00:00");
    expect(readWhenText(undefined)).toBe("every minute");
    expect(readWhenText({ every_minutes: 90 })).toBe("every 90 minutes");
    expect(readWhenText({ every_minutes: 120 })).toBe("every 2 hours");
  });
  it("between two typed times, both ends included, as a recon's run window", () => {
    const w = { every_minutes: 45, between: { from: "04:15", to: "09:45" } };
    expect(readSlotAt(w, wib("2026-12-10", "04:14"))).toBeNull();
    expect(at(readSlotAt(w, wib("2026-12-10", "04:15")))).toBe("2026-12-10 04:15");
    expect(at(readSlotAt(w, wib("2026-12-10", "05:59")))).toBe("2026-12-10 05:45");
    // 04:15 + 7 × 45 = 09:30; 09:45 itself is in the window but no slot, so 09:30 is still the one due
    expect(at(readSlotAt(w, wib("2026-12-10", "09:45")))).toBe("2026-12-10 09:30");
    expect(readSlotAt(w, wib("2026-12-10", "09:46"))).toBeNull();
    expect(at(nextReadAt(w, wib("2026-12-10", "09:31")))).toBe("2026-12-11 04:15");
    expect(at(nextReadAt(w, wib("2026-12-10", "01:00")))).toBe("2026-12-10 04:15");
    expect(at(nextReadAt({ every_minutes: 30, between: { from: "04:00", to: "09:00" } }, wib("2026-12-10", "08:31")))).toBe("2026-12-10 09:00");
    expect(readWhenText(w)).toBe("every 45 minutes, 04:15–09:45");
  });
  it("a window past midnight wraps; the same time twice reads once a day", () => {
    const w = { every_minutes: 60, between: { from: "22:00", to: "05:00" } };
    expect(at(readSlotAt(w, wib("2026-12-10", "02:30")))).toBe("2026-12-10 02:00");
    expect(at(readSlotAt(w, wib("2026-12-10", "23:10")))).toBe("2026-12-10 23:00");
    expect(readSlotAt(w, wib("2026-12-10", "05:01"))).toBeNull();
    expect(at(nextReadAt(w, wib("2026-12-10", "05:00")))).toBe("2026-12-10 22:00");
    const once = { between: { from: "05:00", to: "05:00" } };
    expect(at(readSlotAt(once, wib("2026-12-10", "05:00")))).toBe("2026-12-10 05:00");
    expect(readSlotAt(once, wib("2026-12-10", "05:01"))).toBeNull();
    expect(at(nextReadAt(once, wib("2026-12-10", "05:00")))).toBe("2026-12-11 05:00");
    expect(readWhenText(once)).toBe("once a day at 05:00");
  });
  it("a spec of whole hours (before 9 Dec) keeps its reads: through its last slot before the end hour", () => {
    expect(betweenOfHours({ from: 4, to: 9 }, 30)).toEqual({ from: "04:00", to: "08:30" });
    expect(betweenOfHours({ from: 4, to: 9 }, 1)).toEqual({ from: "04:00", to: "08:59" });
    expect(betweenOfHours({ from: 2, to: 10 }, 60)).toEqual({ from: "02:00", to: "09:00" });
    expect(betweenOfHours({ from: 22, to: 6 }, 15)).toEqual({ from: "22:00", to: "05:45" });
    expect(betweenOfHours({ from: 9, to: 10 }, 60)).toEqual({ from: "09:00", to: "09:00" });
  });
});

describe("the spec takes When to read on a pulled or folder source", () => {
  it("1 to 1440 minutes, times as HH:MM", async () => {
    const { SourceSpec } = await import("./contracts/sources");
    const spec = (when: unknown) => ({
      fields: [{ name: "d", type: "date", nullable: false, trim: true }], mapping: { business_date: { field: "d" }, attrs: {} }, key_fields: [], mutable: false, calendar: "id-default",
      input: { kind: "db_watermark", table: "t", watermark: { column: "u", id_columns: ["id"] }, lookback_seconds: 0, chunk: 100, when },
    });
    expect(SourceSpec.safeParse(spec({ every_minutes: 45, between: { from: "04:15", to: "09:45" } })).success).toBe(true);
    expect(SourceSpec.safeParse(spec({ every_minutes: 7, between: { from: "22:00", to: "06:00" } })).success).toBe(true);
    expect(SourceSpec.safeParse(spec({ every_minutes: 0 })).success).toBe(false);
    expect(SourceSpec.safeParse(spec({ every_minutes: 1441 })).success).toBe(false);
    expect(SourceSpec.safeParse(spec({ between: { from: "24:00", to: "06:00" } })).success).toBe(false);
    expect(SourceSpec.safeParse(spec({ between: { from: "4:00", to: "06:00" } })).success).toBe(false);
    // a copy stored with whole hours reads as the same slots
    const old = SourceSpec.parse(spec({ every_minutes: 30, hours: { from: 4, to: 9 } }));
    expect(old.input.kind === "db_watermark" && old.input.when).toEqual({ every_minutes: 30, between: { from: "04:00", to: "08:30" } });
  });
});
