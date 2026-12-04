import { describe, expect, it } from "vitest";
import { keepDraft, loadDraft } from "./wizard-draft";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, x: string) => void m.set(k, x), removeItem: (k: string) => void m.delete(k), m };
};

describe("a new feed's kept draft", () => {
  it("is kept with its time and read back in the same version", () => {
    const s = memory();
    keepDraft(s, "k", 1, { step: 2, name: "D4 NPG" }, 1000);
    expect(loadDraft(s, "k", 1)).toEqual({ v: 1, at: 1000, data: { step: 2, name: "D4 NPG" } });
  });

  it("null removes it; another version, a broken value or nothing reads as none", () => {
    const s = memory();
    keepDraft(s, "k", 1, { step: 1 }, 1);
    expect(loadDraft(s, "k", 2)).toBeNull();
    keepDraft(s, "k", 1, null, 2);
    expect(s.m.has("k")).toBe(false);
    s.setItem("k", "{not json");
    expect(loadDraft(s, "k", 1)).toBeNull();
    s.setItem("k", JSON.stringify({ v: 1, at: 1, data: null }));
    expect(loadDraft(s, "k", 1)).toBeNull();
  });

  it("a store that refuses (full, private mode) keeps nothing and throws nothing", () => {
    const s = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("full"); }, removeItem: () => { throw new Error("x"); } };
    expect(() => keepDraft(s, "k", 1, { a: 1 }, 1)).not.toThrow();
    expect(loadDraft(s, "k", 1)).toBeNull();
  });
});
