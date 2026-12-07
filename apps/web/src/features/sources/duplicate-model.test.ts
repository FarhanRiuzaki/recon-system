import { describe, expect, it } from "vitest";
import { validateAll } from "@starterkit/ui/lib/validate";
import { copiedText, DUPLICATE_SCHEMA, duplicateBody, duplicateInitial } from "./duplicate-model";

describe("Duplicate source", () => {
  it("proposes the source's code and name with -copy and (copy), cut to fit", () => {
    expect(duplicateInitial({ code: "stg-merchtxnr-npg", name: "STG MERCHTXNR NPG" })).toEqual({ code: "stg-merchtxnr-npg-copy", name: "STG MERCHTXNR NPG (copy)" });
    const long = duplicateInitial({ code: "a".repeat(64), name: "N".repeat(100) });
    expect([long.code.length, long.code.endsWith("-copy"), long.name.length, long.name.endsWith(" (copy)")]).toEqual([64, true, 100, true]);
    expect(validateAll(long, DUPLICATE_SCHEMA)).toEqual({});
  });

  it("checks the code and name as a new source's; sends them trimmed, the code in lower case", () => {
    expect(validateAll({ code: "", name: "" }, DUPLICATE_SCHEMA)).toEqual({ code: "Enter a code for the source.", name: "Enter a name for the source." });
    expect(validateAll({ code: "-x", name: "A" }, DUPLICATE_SCHEMA).code).toMatch(/^Use 2 to 64/);
    expect(validateAll({ code: " NPG-2 ", name: "A" }, DUPLICATE_SCHEMA)).toEqual({});
    expect(duplicateBody({ code: " NPG-2 ", name: " NPG two " })).toEqual({ code: "npg-2", name: "NPG two" });
  });

  it("says which settings the copy starts from", () => {
    expect(copiedText({ publishedVersion: 7, draft: { version: 8 } })).toBe("the settings of version 7, the approved one");
    expect(copiedText({ publishedVersion: null, draft: { version: 1 } })).toBe("the settings of draft version 1");
    expect(copiedText({ publishedVersion: null, draft: null })).toBe("no settings yet");
  });
});
