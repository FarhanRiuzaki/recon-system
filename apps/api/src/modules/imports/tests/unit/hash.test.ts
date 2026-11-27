import { describe, expect, it } from "bun:test";
import { batchHash, contentHash } from "../../hash";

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

describe("batchHash (query cards, owner 27 Nov)", () => {
  const rows = [{ A: "1", B: " x " }, { A: null, B: "y" }, { A: "0", B: "z" }];

  it("a feed of one card hashes exactly as import-host does: the golden value above, whatever the card's id", () => {
    expect(batchHash([{ id: "q1", columns: ["A", "B"], rows }])).toBe("d0536ea781670374aaf19c0913e55b00185c0ca2ec2af4e850dc3c9c4042c2e0");
    expect(batchHash([{ id: "q7", columns: ["A", "B"], rows }])).toBe("d0536ea781670374aaf19c0913e55b00185c0ca2ec2af4e850dc3c9c4042c2e0");
  });

  it("several cards: every card's lines under its id and a TAB, sorted together, as Python computes it", () => {
    // python3: sha256("\n".join(sorted(f"{card}\t{line}" for card, line in lines)))
    const two = [{ id: "q1", columns: ["A", "B"], rows: rows.slice(0, 2) }, { id: "q2", columns: ["A", "B"], rows: rows.slice(2) }];
    expect(batchHash(two)).toBe("dd07cf6e203b90da5099458f2a316f18e063b71983bea653acbf4b9bffbaea26");
    expect(batchHash([...two].reverse())).toBe(batchHash(two));
    // a row that moved to another card is new content
    const moved = [{ id: "q1", columns: ["A", "B"], rows: rows.slice(0, 1) }, { id: "q2", columns: ["A", "B"], rows: rows.slice(1) }];
    expect(batchHash(moved)).toBe("43df93ddd2376243ae7d77d31936fdc6e0caa24a99485241e935bc0e989577bb");
    expect(batchHash(two)).not.toBe(contentHash(["A", "B"], rows));
  });
});
