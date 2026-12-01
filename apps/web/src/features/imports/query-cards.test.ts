// @vitest-environment happy-dom
import { act, createElement as h, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImportDbFeedSpec, ImportQueryCard } from "@starterkit/shared/contracts/imports";
import { QUERY_CARDS_MAX } from "@starterkit/shared/imports";
import { TooltipProvider } from "@starterkit/ui/ui/tooltip";
import {
  addCard, type CardDraft, cardLabels, cardsOf, codesOf, copiedCards, nextCardName, overlapProblem, overlaps, queriesOf, removeCard, validateCards, withOneCard,
} from "./query-cards-model";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// the SQL editor and the confirm dialog load on demand: plain stand-ins keep the test on the cards themselves
vi.mock("./query-field", () => ({
  QueryField: ({ id, value, onChange, error }: { id: string; value: string; onChange: (v: string) => void; error?: string }) =>
    h("div", null, h("textarea", { id, value, "aria-invalid": error ? true : undefined, onChange: (e: { target: { value: string } }) => onChange(e.target.value) }), error ? h("p", null, error) : null),
  QueryText: ({ value }: { value: string }) => h("pre", null, value),
}));
vi.mock("@/components/lazy-confirm", () => ({
  LazyConfirmActionDialog: ({ title, onConfirm }: { title: string; onConfirm: () => Promise<void> }) =>
    h("div", { "data-testid": "confirm" }, title, h("button", { type: "button", onClick: () => void onConfirm() }, "Remove card")),
}));
const { QueryCards } = await import("./query-cards");

const HOST = "SELECT * FROM t WHERE TLBTCD IN (4624, 4625)";
const DWH = "SELECT * FROM t WHERE TLBTCD IN (4785, 4788) AND RMAPID = 'X'";
const card = (id: string, name: string, query: string): CardDraft => ({ id, name, query });

describe("the card model", () => {
  it("a spec's cards, or one empty Query 1", () => {
    expect(cardsOf({})).toEqual([{ id: "q1", name: "Query 1", query: "" }]);
    expect(cardsOf({ queries: [{ id: "q2", name: "A", query: "SELECT 1", mapping: [] }] })).toEqual([{ id: "q2", name: "A", query: "SELECT 1" }]);
  });

  it("adds a card with the next id and a free Query N name; never past the limit; the last card stays", () => {
    const one = [card("q1", "Query 1", HOST)];
    expect(addCard(one)!.at(-1)).toEqual({ id: "q2", name: "Query 2", query: "" });
    expect(nextCardName([card("q1", "Query 2", "")])).toBe("Query 3");
    const two = addCard(one)!;
    expect(addCard(removeCard(two, "q2"))!.at(-1)!.id).toBe("q2");
    expect(addCard(removeCard(addCard(two)!, "q2"))!.at(-1)!.id).toBe("q4");
    expect(removeCard(one, "q1")).toEqual(one);
    const full = Array.from({ length: QUERY_CARDS_MAX }, (_, i) => card(`q${i + 1}`, `Query ${i + 1}`, ""));
    expect(addCard(full)).toBeNull();
  });

  it("the codes a card reads; a code two cards read is an overlap naming both cards", () => {
    expect(codesOf(HOST)).toEqual(["4624", "4625"]);
    expect(codesOf("SELECT 1")).toEqual([]);
    const cards = [card("q1", "Host codes", HOST), card("q2", "Late codes", "SELECT * FROM t WHERE TLBTCD IN (4625, 4700)")];
    expect(overlaps(cards)).toEqual([{ code: "4625", cards: ["Host codes", "Late codes"] }]);
    expect(overlapProblem(cards)).toBe("Code 4625 is read by Host codes and Late codes, so its rows would load twice. Keep each code in one query card.");
    expect(overlapProblem([card("q1", "A", HOST), card("q2", "B", DWH)])).toBeNull();
    const many = overlapProblem([card("q1", "A", HOST), card("q2", "B", HOST)]);
    expect(many).toMatch(/^Codes 4624 and 4625 are each read by more than one query card.*4624 by A and B; 4625 by A and B\./);
  });

  it("checks each card's name and query; one empty card is fine where a feed may have no query yet", () => {
    const e = validateCards([card("q1", "", HOST), card("q2", "Query 2", ""), card("q3", "Query 2", DWH)]);
    expect(e).toEqual({
      "q1-name": "Name the query card, such as Query 1.",
      "q2-query": "Write the query: one SELECT for one MIS date.",
      "q3-name": "Another query card has this name.",
    });
    expect(validateCards([card("q1", "Query 1", "")], { optional: true })).toEqual({});
    expect(validateCards([card("q1", "Query 1", "")])).toHaveProperty("q1-query");
    expect(cardLabels([card("q1", "", "")])).toEqual({ "q1-name": "Query 1, name", "q1-query": "Query 1, query" });
  });

  it("saves each card with its own mapping; a card added takes the first saved card's", () => {
    const saved: ImportQueryCard[] = [{ id: "q1", name: "Host codes", query: HOST, mapping: [{ column: "a", expr: "row.A" }] }];
    const cards = [card("q1", " Host codes ", ` ${HOST} `), card("q2", "DWH codes", DWH)];
    const out = queriesOf(cards, saved)!;
    expect(out).toEqual([
      { id: "q1", name: "Host codes", query: HOST, mapping: [{ column: "a", expr: "row.A" }] },
      { id: "q2", name: "DWH codes", query: DWH, mapping: [{ column: "a", expr: "row.A" }] },
    ]);
    expect(out[1]!.mapping).not.toBe(saved[0]!.mapping);
    expect(copiedCards(cards, saved).map((c) => c.id)).toEqual(["q2"]);
    expect(copiedCards(cards, [])).toEqual([]);
    expect(queriesOf([card("q1", "Query 1", " ")], saved)).toBeUndefined();
    expect(queriesOf([card("q1", "Query 1", HOST)])).toEqual([{ id: "q1", name: "Query 1", query: HOST }]);
  });

  it("a card's own test sends it alone, named even while its name is empty", () => {
    const spec = { kind: "db_host", queries: [{ id: "q1", name: "A", query: HOST }] } as unknown as ImportDbFeedSpec;
    expect(withOneCard(spec, card("q2", "", DWH), 1).queries).toEqual([{ id: "q2", name: "Query 2", query: DWH }]);
  });
});

let root: Root | null = null;
const seen: { cards: CardDraft[]; added: string[]; removed: string[] } = { cards: [], added: [], removed: [] };
const record = {
  change: (c: CardDraft[]) => { seen.cards = c; },
  added: (id: string) => { seen.added.push(id); },
  removed: (id: string) => { seen.removed.push(id); },
};
const tick = () => new Promise((r) => setTimeout(r, 5));
function Harness({ start, mapped = [], readOnly }: { start: CardDraft[]; mapped?: string[]; readOnly?: boolean }) {
  const [cards, setCards] = useState(start);
  return h(TooltipProvider, null, h(QueryCards, {
    cards, onChange: (c: CardDraft[]) => { record.change(c); setCards(c); }, idPrefix: "qc", until: "save the queries", readOnly,
    test: (c: CardDraft) => h("span", { "data-test": c.id }), hasMapping: (id: string) => mapped.includes(id),
    onAdded: record.added, onRemoved: record.removed,
  }));
}
async function render(p: Parameters<typeof Harness>[0]) {
  seen.cards = p.start; seen.added = []; seen.removed = [];
  const el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  await act(async () => root!.render(h(Harness, p)));
  return el;
}
const click = async (e: Element | null | undefined) => { await act(async () => { (e as HTMLElement).click(); await tick(); }); await act(tick); };
const button = (el: Element, name: RegExp) => [...el.querySelectorAll("button")].find((b) => name.test(b.textContent ?? "") || name.test(b.getAttribute("aria-label") ?? ""));

afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

describe("QueryCards", () => {
  it("one card: no remove; each card shows the codes it reads and its own test", async () => {
    const el = await render({ start: [card("q1", "Query 1", HOST)] });
    expect(button(el, /^Remove/)).toBeUndefined();
    expect(el.textContent).toContain("Codes 4624, 4625");
    expect(el.querySelector('[data-test="q1"]')).not.toBeNull();
  });

  it("a card without a code list says it reads every code its WHERE allows", async () => {
    const el = await render({ start: [card("q1", "Query 1", "SELECT * FROM t")] });
    expect(el.textContent).toContain("No transaction code list: reads every code its WHERE allows.");
  });

  it("Add query card adds the next card, tells the caller (to copy the first card's sources) and focuses its name", async () => {
    const el = await render({ start: [card("q1", "Query 1", HOST)] });
    await click(button(el, /^Add query card$/));
    expect(seen.cards.map((c) => [c.id, c.name])).toEqual([["q1", "Query 1"], ["q2", "Query 2"]]);
    expect(seen.added).toEqual(["q2"]);
    expect(document.activeElement?.id).toBe("qc-q2-name");
  });

  it("a code two cards read is said as it is typed, naming the code and the cards, and on the card beside the code", async () => {
    const el = await render({ start: [card("q1", "Host codes", HOST), card("q2", "Late codes", "SELECT * FROM t WHERE TLBTCD IN (4625)")] });
    expect(el.querySelector("#qc-queries")!.textContent).toContain("Code 4625 is read by Host codes and Late codes");
    expect(el.textContent).toContain("4625 (also in Late codes)");
    expect(el.textContent).toContain("4625 (also in Host codes)");
  });

  it("removing a card without sources is immediate and focus moves to the card now in its place", async () => {
    const el = await render({ start: [card("q1", "A", HOST), card("q2", "B", DWH), card("q3", "C", "")] });
    await click(button(el, /^Remove B$/));
    expect(seen.cards.map((c) => c.id)).toEqual(["q1", "q3"]);
    expect(seen.removed).toEqual(["q2"]);
    expect(document.activeElement?.id).toBe("qc-q3-name");
  });

  it("removing a card with sources asks first", async () => {
    const el = await render({ start: [card("q1", "A", HOST), card("q2", "B", DWH)], mapped: ["q2"] });
    await click(button(el, /^Remove B$/));
    expect(seen.cards).toHaveLength(2);
    expect(el.querySelector('[data-testid="confirm"]')!.textContent).toContain("Remove B");
    await click(el.querySelector('[data-testid="confirm"] button'));
    expect(seen.cards.map((c) => c.id)).toEqual(["q1"]);
  });

  it("the add button is blocked at the limit, with its reason", async () => {
    const full = Array.from({ length: QUERY_CARDS_MAX }, (_, i) => card(`q${i + 1}`, `Query ${i + 1}`, ""));
    const el = await render({ start: full });
    expect(button(el, /^Add query card$/)!.getAttribute("aria-disabled")).toBe("true");
    expect(el.textContent).toContain(`A feed reads at most ${QUERY_CARDS_MAX} query cards.`);
  });

  it("a reader sees each card as text", async () => {
    const el = await render({ start: [card("q1", "Host codes", HOST), card("q2", "DWH codes", DWH)], readOnly: true });
    expect(el.querySelectorAll("input, textarea")).toHaveLength(0);
    expect(button(el, /^Remove|^Add query card/)).toBeUndefined();
    expect([...el.querySelectorAll("h3")].map((x) => x.textContent)).toEqual(["Host codes", "DWH codes"]);
    expect(el.textContent).toContain("Codes 4785, 4788");
  });
});
