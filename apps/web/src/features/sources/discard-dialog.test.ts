import { describe, expect, it } from "vitest";
import { deleteBlocked, deleteConfirm } from "./discard-dialog";

const share = { spaceId: "s", code: "ctop", name: "CTOP" };
const use = { id: "r", spaceId: "s", name: "KSEI vs core", fields: ["sre"] };

describe("Delete source (owner, 7 Dec)", () => {
  it("is blocked with its reason while the source is shared or a published recon reads it; free otherwise (the API checks the rest)", () => {
    expect(deleteBlocked({ shares: [share], usedBy: [use] })).toBe("Shared with 1 space. Remove its shares first.");
    expect(deleteBlocked({ shares: [], usedBy: [use, { ...use, id: "r2" }] })).toBe("2 published recons read it. A source a recon reads stays.");
    expect(deleteBlocked({ shares: [], usedBy: [] })).toBeNull();
  });

  it("asks with its impact: what goes, what stays, and that it can't be undone", () => {
    const c = deleteConfirm("STG SCM5420H_01", async () => {});
    expect([c.title, c.actionLabel]).toEqual(["Delete STG SCM5420H_01", "Delete source"]);
    expect(c.impact).toEqual([
      "Its versions, connection, records, quarantined lines and pull and file history are removed.",
      "Its staging table, inbox files and activity log entries stay as they are.",
      "This can't be undone.",
    ]);
  });
});
