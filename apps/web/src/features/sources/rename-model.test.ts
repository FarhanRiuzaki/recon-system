import { describe, expect, it } from "vitest";
import { codeLocked, renameBody, renameInitial } from "./rename-model";

const share = { spaceId: "s", code: "ctop", name: "CTOP" };
const use = { id: "r", spaceId: "s", name: "SCM vs core", fields: ["amt"] };
const s = { code: "stg-scm01", name: "STG SCM01" };

describe("Rename source (owner, 8 Dec)", () => {
  it("starts from the source's own code and name", () => {
    expect(renameInitial(s)).toEqual(s);
  });
  it("the code is locked while the source is shared or a published recon reads it; free otherwise (the API checks drafts)", () => {
    expect(codeLocked({ shares: [share], usedBy: [use] })).toBe("Shared with 1 space, so the code stays. Remove its shares first.");
    expect(codeLocked({ shares: [], usedBy: [use, { ...use, id: "r2" }] })).toBe("2 published recons read it, so the code stays.");
    expect(codeLocked({ shares: [], usedBy: [] })).toBeNull();
  });
  it("sends only what changed, trimmed, the code in lower case; a locked code is never sent; nothing changed is null", () => {
    expect(renameBody(s, { code: " SCM01 ", name: " SCM5420H 01 " }, false)).toEqual({ code: "scm01", name: "SCM5420H 01" });
    expect(renameBody(s, { code: "stg-scm01", name: "SCM01" }, false)).toEqual({ name: "SCM01" });
    expect(renameBody(s, { code: "scm01", name: "STG SCM01" }, true)).toBeNull();
    expect(renameBody(s, { code: "STG-SCM01", name: "STG SCM01 " }, false)).toBeNull();
  });
});
