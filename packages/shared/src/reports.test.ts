import { describe, expect, it } from "vitest";
import { fileNameOf, folderProblem, PDF_ROWS_MAX, remotePathOf, REPORT_RANGE_MAX_DAYS, XLSX_ROWS_MAX } from "./reports";
import { builtInCan, mayDo, type SpaceRole } from "./spaces";

const t = { recon: "KSEI vs Core", template: "Daily recap", from: "2026-11-01", to: "2026-11-24" };

describe("report limits and file names", () => {
  it("are the spec's", () => { expect([REPORT_RANGE_MAX_DAYS, PDF_ROWS_MAX, XLSX_ROWS_MAX]).toEqual([92, 5000, 1048576]); });
  it("fill the tokens and keep the name safe", () => {
    expect(fileNameOf("{recon}_{from}_{to}", t)).toBe("KSEI-vs-Core_2026-11-01_2026-11-24");
    expect(fileNameOf("{template}_{date}", { ...t, to: t.from })).toBe("Daily-recap_2026-11-01");
    expect(fileNameOf("{x}/../{recon}", t)).toBe("x-..-KSEI-vs-Core");
  });
  it("a date token takes a format; without one it stays yyyy-MM-dd", () => {
    const one = { ...t, from: "2026-11-17", to: "2026-11-17" };
    expect(fileNameOf("BALdetail_MEGA3_{date:yyyyMMdd}", one)).toBe("BALdetail_MEGA3_20261117");
    expect(fileNameOf("{date:ddMMyyyy}_{date}", one)).toBe("17112026_2026-11-17");
    expect(fileNameOf("{date:dd-MMM-yyyy}", one)).toBe("17-Nov-2026");
    expect(fileNameOf("R_{date:yyyyMMdd}", t)).toBe("R_20261101_20261124");
    expect(fileNameOf("{from:yyyyMM}-{to:dd}", t)).toBe("202611-24");
    expect(fileNameOf("{recon:yyyy}_{date:dd/MM/yyyy}", one)).toBe("KSEI-vs-Core_17-11-2026");
  });
});

describe("report permissions", () => {
  it("as seeded, full customer data is for a space admin, a reviewer and a config checker", () => {
    expect(["space_admin", "reviewer", "config_checker", "operator", "config_maker", "viewer"].map((r) => mayDo(builtInCan(r as SpaceRole), "downloadFullReports"))).toEqual([true, true, true, false, false, false]);
    expect(mayDo(builtInCan("viewer"), "viewReports")).toBe(true);
    expect(mayDo(builtInCan("operator"), "editReports")).toBe(false);
  });
});

describe("a report's folder on the server", () => {
  it("empty is the home folder; a path of plain names passes, with or without a leading slash", () => {
    for (const ok of ["", "/", "out", "/out/reports", "out/reports/"]) expect(folderProblem(ok)).toBeNull();
  });
  it("no way up, no empty name, no backslash or control character, 255 characters at most", () => {
    for (const bad of ["..", "out/../etc", "out//x", "./out", "out\\x", "out\nx"]) expect(folderProblem(bad)).not.toBeNull();
    expect(folderProblem("a".repeat(256))).toBe("A folder is at most 255 characters.");
  });
  it("the path a file goes to", () => {
    expect([remotePathOf("", "a.csv"), remotePathOf("out/", "a.csv"), remotePathOf("/out", "a.csv"), remotePathOf("/", "a.csv")]).toEqual(["a.csv", "out/a.csv", "/out/a.csv", "/a.csv"]);
  });
});
