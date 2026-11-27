import { describe, expect, it } from "vitest";
import { describeCron, describeCrons, lastRun, nextRuns, parseCron, runsBetween, type Cron } from "./cron";

const at = (iso: string) => Date.parse(iso);
const cron = (t: string) => parseCron(t) as Cron;
const iso = (ms: number[]) => ms.map((m) => new Date(m).toISOString());

describe("describeCron", () => {
  it("puts the schedules a feed uses into words", () => {
    expect(describeCron("30 6,8 * * *").text).toBe("Every day, at 06:30 and 08:30");
    expect(describeCron("30 6 * * *").text).toBe("Every day, at 06:30");
    expect(describeCron("*/15 6-10 * * *").text).toBe("Every day, every 15 minutes from 06:00 to 10:45");
    expect(describeCron("0 */2 * * *").text).toBe("Every day, every 2 hours from 00:00 to 22:00");
    expect(describeCron("0 7 * * 1-5").text).toBe("Monday to Friday, at 07:00");
    expect(describeCron("0 7 * * 6,0").text).toBe("Sunday and Saturday, at 07:00");
    expect(describeCron("0 7 1,15 * *").text).toBe("On day 1 and 15 of the month, at 07:00");
    expect(describeCron("0 7 * 1-3 *").text).toBe("Every day, in January to March, at 07:00");
  });

  it("says what is wrong", () => {
    expect(describeCron("30 6").ok).toBe(false);
    expect(describeCron("61 6 * * *").text).toMatch(/minute "61" is outside 0–59/);
    expect(describeCron("x 6 * * *").text).toMatch(/isn't a number/);
    expect(describeCron("* * * * *").text).toMatch(/at least 5 minutes apart/);
    expect(describeCron("*/2 * * * *").ok).toBe(false);
    expect(describeCron("0 0 31 2 *").text).toMatch(/never runs/);
    expect(describeCron("*/5 * * * *").ok).toBe(true);
  });
});

describe("occurrences, in the app time zone (UTC+7)", () => {
  it("next runs and the runs between two moments", () => {
    // 27 Nov 07:00 WIB = 00:00 UTC
    expect(iso(nextRuns(cron("30 6,8 * * *"), at("2026-11-27T00:00:00Z"), 3))).toEqual(["2026-11-27T01:30:00.000Z", "2026-11-27T23:30:00.000Z", "2026-11-28T01:30:00.000Z"]);
    expect(iso(runsBetween(cron("*/15 6-7 * * *"), at("2026-11-26T23:20:00Z"), at("2026-11-27T00:00:00Z")))).toEqual(["2026-11-26T23:30:00.000Z", "2026-11-26T23:45:00.000Z", "2026-11-27T00:00:00.000Z"]);
    // Friday 27 Nov 2026 → the next weekday run is Monday 30 Nov
    expect(iso(nextRuns(cron("0 7 * * 1-5"), at("2026-11-27T01:00:00Z"), 1))).toEqual(["2026-11-30T00:00:00.000Z"]);
  });

  it("the last run at or before a moment", () => {
    expect(new Date(lastRun(cron("30 6,8 * * *"), at("2026-11-27T01:40:00Z"))!).toISOString()).toBe("2026-11-27T01:30:00.000Z");
    expect(new Date(lastRun(cron("30 6,8 * * *"), at("2026-11-26T23:00:00Z"))!).toISOString()).toBe("2026-11-26T01:30:00.000Z");
    expect(lastRun(cron("0 7 1 * *"), at("2026-11-27T00:00:00Z"))).toBeNull();
  });
});

describe("describeCrons", () => {
  it("merges crons of the same days into one sentence", () => {
    expect(describeCrons(["*/30 6-8 * * *", "0 9 * * *"]).text).toBe("Every day, every 30 minutes from 06:00 to 09:00");
    expect(describeCrons(["30 6 * * *", "15 8 * * *"]).text).toBe("Every day, at 06:30 and 08:15");
    expect(describeCrons(["30 6,8 * * *"]).text).toBe(describeCron("30 6,8 * * *").text);
  });
  it("keeps other days apart, and says what is wrong", () => {
    expect(describeCrons(["0 7 * * 1-5", "0 9 * * 6,0"]).text).toBe("Monday to Friday, at 07:00; Sunday and Saturday, at 09:00");
    expect(describeCrons(["0 7 * * *", "61 6 * * *"]).ok).toBe(false);
  });
});
