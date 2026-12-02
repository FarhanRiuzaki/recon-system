import { describe, expect, it } from "vitest";
import type { ImportFileFeedSpec } from "@starterkit/shared/contracts/imports";
import { SETTINGS_SCHEMA, settingsOf, withSettings } from "./feed-settings";

describe("a file feed's due day (owner, 2 Dec: 0 = the same day as its File date)", () => {
  const rule = SETTINGS_SCHEMA.dueDays![0]!;
  it("takes whole days 0 to 7; anything else says the range", () => {
    for (const ok of ["0", "1", "7"]) expect(rule(ok, {} as never)).toBeNull();
    for (const bad of ["8", "-1", "1.5", "", "x"]) expect(rule(bad, {} as never)).toBe("Use whole days, 0 to 7.");
  });
  it("0 is kept as 0 in the spec and read back; the billers' 1 unchanged", () => {
    const base: ImportFileFeedSpec = { kind: "file", historySource: "MERCHTXNR", startDate: "2026-12-01", due: { time: "09:00", graceMinutes: 30, days: 1 } };
    const values = { ...settingsOf(), historySource: "MERCHTXNR", startDate: "2026-12-01", dueTime: "09:00", graceMinutes: "30" };
    expect(withSettings(base, { ...values, dueDays: "0" }).due).toEqual({ time: "09:00", graceMinutes: 30, days: 0 });
    expect(withSettings(base, { ...values, dueDays: "1" }).due.days).toBe(1);
    const feed = { name: "MERCHTXNR", spec: { ...base, due: { ...base.due, days: 0 } } } as Parameters<typeof settingsOf>[0];
    expect(settingsOf(feed).dueDays).toBe("0");
  });
});
