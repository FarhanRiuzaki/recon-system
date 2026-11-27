import { describe, expect, it } from "bun:test";
import { contentHash } from "../../hash";

describe("contentHash (import-host's extractor.content_hash)", () => {
  it("equals the hex import-host's Python computes for the same rows (trimmed, NULL as \"\", lines sorted)", () => {
    // python3: sha256("\n".join(sorted("|".join(clean(r.get(c)) for c in cols) for r in rows)))
    expect(contentHash(["A", "B"], [{ A: "1", B: " x " }, { A: null, B: "y" }, { A: "0", B: "z" }])).toBe("d0536ea781670374aaf19c0913e55b00185c0ca2ec2af4e850dc3c9c4042c2e0");
    // an empty day: the hash of nothing, as in import-host's log (hash=e3b0c44298fc…)
    expect(contentHash(["A"], [])).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
  it("is order-independent and follows the column order", () => {
    const a = [{ A: "1", B: "2" }, { A: "3", B: "4" }];
    expect(contentHash(["A", "B"], a)).toBe(contentHash(["A", "B"], [...a].reverse()));
    expect(contentHash(["A", "B"], a)).not.toBe(contentHash(["B", "A"], a));
  });
});
