import { describe, expect, it } from "vitest";
import { batchDateTerm } from "@starterkit/shared/import-files";
import { ATTENTION_KINDS, CHECK_RESULTS, DATE_STATES, HISTORY_STATUSES, RUN_STATUSES, SCHEDULER_STATES } from "@starterkit/shared/imports";
import {
  STRIP_TICK, ATTENTION_LEGEND, ATTENTION_SINCE, attentionChip, CONNECTION_LEGEND, connectionChip, connectionHealth, CONNECTIONS_FLOOR, CONNECTIONS_NOTE, refusedText,
  checkChip, DATE_LEGEND, dateChip, datesReadText, historyChip, historyRowsText, rowsText, runChip, SCHEDULER_LEGEND, SCHEDULER_SWITCH_LEGEND, schedulerChip,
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

describe("monitoring words (DEC-067)", () => {
  it("each date state has a strip tick of its own: no two share a height and a fill", () => {
    const shapes = DATE_STATES.map((s) => `${STRIP_TICK[s].height}/${STRIP_TICK[s].fill}`);
    expect(new Set(shapes).size).toBe(DATE_STATES.length);
    // the pairs that share a colour differ by shape too
    expect(STRIP_TICK.missing).not.toEqual(STRIP_TICK.failed);
    expect(STRIP_TICK.not_ready).not.toEqual(STRIP_TICK.rerun);
  });
  it("every attention kind has a chip, a legend line and a since word, in the list's order", () => {
    expect(ATTENTION_LEGEND.map((l) => l.label)).toEqual(ATTENTION_KINDS.map((k) => attentionChip(k).label));
    for (const l of [...ATTENTION_LEGEND, ...CONNECTION_LEGEND]) expect(l.description.endsWith(".")).toBe(true);
    expect(Object.keys(ATTENTION_SINCE)).toEqual([...ATTENTION_KINDS]);
  });
  it("a database's connections: often beats some refused, which beats none; no attempt in a week is unknown", () => {
    const c = (often: boolean, refused: number, attempts: number) => connectionHealth({ often, day: { refused }, week: { attempts } });
    expect([c(true, 9, 99), c(false, 1, 99), c(false, 0, 99), c(false, 0, 0)]).toEqual(["often", "some", "none", "idle"]);
    expect([connectionChip("often").health, connectionChip("some").health, connectionChip("none").health, connectionChip("idle").health]).toEqual(["down", "degraded", "healthy", "unknown"]);
  });
  it("refused attempts in a run's log: after a connection that went on, or the bare count; none = nothing", () => {
    expect(refusedText({ staging: 2, dwh: 0 }, true)).toBe("Connected after 2 refused attempts at the staging database.");
    expect(refusedText({ staging: 1, dwh: 3 }, true)).toBe("Connected after 1 refused attempt at the staging database and 3 refused attempts at the DWH.");
    expect(refusedText({ staging: 0, dwh: 2 }, false)).toBe("2 refused attempts at the DWH.");
    expect(refusedText({ staging: 0, dwh: 0 }, true)).toBeNull();
  });
  it("visible copy names no internal table or database", () => {
    const words = [...ATTENTION_LEGEND, ...CONNECTION_LEGEND].map((l) => l.description).join(" ") + CONNECTIONS_NOTE + CONNECTIONS_FLOOR;
    expect(words).not.toMatch(/stg|recon_engine_import|import_file_history|e\.g\./);
  });
});

describe("the dates a check's rows held (owner, 2 Dec: information only)", () => {
  const file = batchDateTerm("file");
  it("one date column: its day or range beside the File date; several: each named; none: nothing to say", () => {
    expect(datesReadText("2026-12-02", [{ column: "trx_date", from: "2026-12-01", to: "2026-12-01" }], file)).toBe("File date 2 Dec · transactions 1 Dec");
    expect(datesReadText("2026-12-02", [{ column: "trx_date", from: "2026-11-30", to: "2026-12-01" }], file)).toBe("File date 2 Dec · transactions 30 Nov – 1 Dec");
    expect(datesReadText("2026-12-02", [{ column: "trx_date", from: "2026-12-01", to: "2026-12-01" }, { column: "settled", from: "2026-12-02", to: "2026-12-02" }], file))
      .toBe("File date 2 Dec · trx_date 1 Dec, settled 2 Dec");
    expect(datesReadText("2026-12-01", [{ column: "date", from: "2026-12-01", to: "2026-12-01" }], batchDateTerm("db_host"))).toBe("MIS date 1 Dec · transactions 1 Dec");
    expect([datesReadText("2026-12-02", null, file), datesReadText("2026-12-02", [], file)]).toEqual([null, null]);
  });
});
