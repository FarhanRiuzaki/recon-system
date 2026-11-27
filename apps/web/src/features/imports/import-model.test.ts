import { describe, expect, it } from "vitest";
import { CHECK_RESULTS, DATE_STATES, HISTORY_STATUSES, RUN_STATUSES, SCHEDULER_STATES } from "@starterkit/shared/imports";
import {
  checkChip, DATE_LEGEND, dateChip, historyChip, historyRowsText, rowsText, runChip, SCHEDULER_LEGEND, SCHEDULER_SWITCH_LEGEND, schedulerChip,
  schedulerSwitch, schedulerSwitchChip, triggerLabel,
} from "./import-model";

describe("import status words", () => {
  it("every date and scheduler state has a chip and a legend line, in the states' order", () => {
    expect(DATE_LEGEND.map((l) => l.label)).toEqual(DATE_STATES.map((s) => dateChip(s).label));
    expect(SCHEDULER_LEGEND.map((l) => l.label)).toEqual(SCHEDULER_STATES.map((s) => schedulerChip(s).label));
    expect(SCHEDULER_SWITCH_LEGEND.map((l) => l.label)).toEqual(["On", "Off"]);
    for (const l of [...DATE_LEGEND, ...SCHEDULER_LEGEND, ...SCHEDULER_SWITCH_LEGEND]) expect(l.description.endsWith(".")).toBe(true);
  });

  it("missing and failed dates and broken schedulers are red; late amber; off grey; imported green", () => {
    expect([dateChip("missing").health, dateChip("failed").health, dateChip("late").health, dateChip("imported").health]).toEqual(["down", "down", "degraded", "healthy"]);
    expect([schedulerChip("stuck").health, schedulerChip("missed").health, schedulerChip("off").health, schedulerChip("ok").health]).toEqual(["down", "down", "stopped", "healthy"]);
  });

  it("one word per state: a scheduler that is on time never reads as a run that is running, and Off is the same chip everywhere", () => {
    expect(schedulerChip("ok").label).not.toBe(runChip("running").label);
    expect(schedulerSwitchChip(schedulerSwitch(false))).toEqual(schedulerChip("off"));
    expect(schedulerSwitch(true)).toBe("on");
  });

  it("every run status, check result and history status has a chip, and the same outcome has the same word", () => {
    for (const s of RUN_STATUSES) expect(runChip(s).label).toMatch(/^[A-Z][a-z ]+$/);
    for (const s of CHECK_RESULTS) expect(checkChip(s).label).toMatch(/^[A-Z][a-z ]+$/);
    for (const s of HISTORY_STATUSES) expect(historyChip(s).label).toMatch(/^[A-Z][a-z ]+$/);
    expect([checkChip("imported").label, historyChip("IMPORTED").label, dateChip("imported").label]).toEqual(["Imported", "Imported", "Imported"]);
    expect(checkChip("not_ready").label).toBe(dateChip("not_ready").label);
    expect([checkChip("failed").label, historyChip("FAILED").label, runChip("failed").label, dateChip("failed").label]).toEqual(["Failed", "Failed", "Failed", "Failed"]);
  });

  it("who started a run: scheduled, the person, or by hand when the person is gone", () => {
    expect(triggerLabel({ trigger: "schedule", by: null })).toBe("Scheduled");
    expect(triggerLabel({ trigger: "manual", by: { id: "u1", name: "Rina Wulandari" } })).toBe("Started by Rina Wulandari");
    expect(triggerLabel({ trigger: "manual", by: null })).toBe("Started by hand");
  });

  it("rows read, inserted and replaced; nothing replaced is left out; a batch still loading has only its rows read", () => {
    expect(rowsText(1200, 1180, 20)).toBe("1,200 read, 1,180 inserted, 20 replaced");
    expect(rowsText(5, 5, 0)).toBe("5 read, 5 inserted");
    expect(rowsText(null, null, null)).toBe("–");
    expect(historyRowsText({ totalRows: null, insertedRows: null, replacedRows: null, fileSize: 42 })).toBe("42 read");
  });
});
