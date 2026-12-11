import { describe, expect, it } from "vitest";
import type { ReportLookup } from "@starterkit/shared/contracts/reports";
import { ReportSpec } from "@starterkit/shared/contracts/reports";
import { columnFor, emptySpec } from "@starterkit/shared/report-spec";
import { columnsOf, keyNameOf, lookupDraftOf, lookupGroups, lookupOf, lookupProblems, lookupUses, putLookup, removeLookup, starterQuery } from "./lookup-model";

const DB = "018f3c2a-0000-7000-8000-000000000001";
const core: ReportLookup = { name: "core", database: DB, keys: [{ as: "ref", ref: "a:ext_ref" }], query: "SELECT k._k, t.branch AS branch, t.holder AS holder FROM :keys k JOIN accounts t ON t.ref = k.ref", columns: ["branch", "holder"], customer: ["holder"] };

describe("a lookup as a form", () => {
  it("names a key after its field and reads the columns as typed", () => {
    expect([keyNameOf("a:ext_ref"), keyNameOf("b:attrs.Member-No"), keyNameOf("recon:businessDate")]).toEqual(["ext_ref", "member_no", "businessdate"]);
    expect(columnsOf(" Branch, holder  branch\n")).toEqual(["branch", "holder"]);
  });
  it("an empty one says what is missing; a full one passes and round-trips", () => {
    expect(lookupProblems(lookupDraftOf(), [])).toEqual({ name: "Name the lookup.", database: "Pick the database it reads.", keys: "Pick the field each key reads.", columns: "Name the columns it brings.", query: "Write the query." });
    const d = lookupDraftOf(core);
    expect(lookupProblems(d, [])).toEqual({});
    expect(lookupOf(d)).toEqual(core);
    expect(lookupProblems(d, ["core"]).name).toBe("Another lookup of this design has that name.");
  });
  it("the query reads :keys once and answers _k; keys and columns are plain names; the timeout is 5 to 300 s", () => {
    const d = lookupDraftOf(core);
    expect(lookupProblems({ ...d, query: "SELECT 1" }, []).query).toBe("The query reads the keys from :keys, such as FROM :keys k JOIN ….");
    expect(lookupProblems({ ...d, query: "SELECT t.branch FROM :keys k JOIN t ON 1 = 1" }, []).query).toBe("The query must answer k._k, the number of each key row: SELECT k._k, ….");
    expect(lookupProblems({ ...d, columns: "branch, _k" }, []).columns).toContain("not _k");
    expect(lookupProblems({ ...d, keys: [{ ...d.keys[0]!, as: "Ref" }] }, []).keys).toContain("Name each key");
    expect(lookupProblems({ ...d, timeoutSeconds: "2" }, []).timeoutSeconds).toBe("Enter 5 to 300 seconds.");
    expect(lookupOf({ ...d, timeoutSeconds: "120" }).timeoutSeconds).toBe(120);
    expect(starterQuery(d)).toBe("SELECT k._k, t.branch AS branch, t.holder AS holder\nFROM :keys k\nJOIN <table> t ON t.ref = k.ref");
  });
});

describe("the design with its lookups", () => {
  const base = () => ({ ...emptySpec(), columns: [columnFor("c1", "a:ext_ref", "Reference")] });
  it("a lookup's columns are fields of the Data pane, customer data when marked", () => {
    expect(lookupGroups(putLookup(base(), core))).toEqual([{ label: "Lookup · core", fields: [
      { ref: "lookup:core.branch", label: "Branch", type: "text", customer: false }, { ref: "lookup:core.holder", label: "Holder", type: "text", customer: true }] }]);
  });
  it("dropping a column or the lookup takes what read it along, so the contract still accepts the design", () => {
    let s = putLookup(base(), core);
    s = { ...s, columns: [...s.columns, columnFor("c2", "lookup:core.branch", "Branch"), columnFor("c3", "lookup:core.holder", "Holder")], totals: { ...s.totals, columns: { c3: "count" } },
      groups: ["lookup:core.branch"], rows: { filters: [{ ref: "lookup:core.holder", op: "not_empty", value: [] }] } };
    expect(ReportSpec.safeParse(s).success).toBe(true);
    expect(lookupUses(s, "core")).toBe(4);
    const less = putLookup(s, { ...core, columns: ["branch"], customer: [] }, "core");
    expect([less.columns.map((c) => c.id), less.totals.columns, less.groups, less.rows.filters]).toEqual([["c1", "c2"], {}, ["lookup:core.branch"], []]);
    expect(ReportSpec.safeParse(less).success).toBe(true);
    const none = removeLookup(s, "core");
    expect([none.columns.map((c) => c.id), none.groups, "lookups" in none]).toEqual([["c1"], [], false]);
    expect(ReportSpec.safeParse(none).success).toBe(true);
  });
});
