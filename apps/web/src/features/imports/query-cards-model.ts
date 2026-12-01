// A feed's query cards as edited (owner 27 Nov: one card per group of transaction codes that read alike, each with its
// own SELECT and its own mapping into the feed's one table): the draft, its edits, the codes each card reads, the
// codes two cards both read (a save is refused: their rows would load twice), the checks, and the cards as the spec
// saves them. Pure: no React.
import type { ImportDbFeedSpec, ImportMapping, ImportQueryCard } from "@starterkit/shared/contracts/imports";
import { codeRulesFromQueries, codeRulesFromQuery, nextQueryCardId, QUERY_CARD_NAME_MAX, QUERY_CARDS_MAX } from "@starterkit/shared/imports";
import { cardLabel, namesText } from "./table-model";

/** One card as edited: its stable id (q1, q2 …), its name and its SELECT. Its mapping is the table draft's. */
export type CardDraft = { id: string; name: string; query: string };

/** The cards of a spec to edit; one empty "Query 1" when it has none yet. */
export function cardsOf(spec: Pick<ImportDbFeedSpec, "queries">): CardDraft[] {
  return spec.queries?.length ? spec.queries.map((q) => ({ id: q.id, name: q.name, query: q.query })) : [{ id: "q1", name: "Query 1", query: "" }];
}

/** "Query N" for the next card: N its place in the list, or the next number no card is named after. */
export function nextCardName(cards: readonly Pick<CardDraft, "name">[]): string {
  const names = new Set(cards.map((c) => c.name.trim()));
  let n = cards.length + 1;
  while (names.has(`Query ${n}`)) n += 1;
  return `Query ${n}`;
}

/** The cards with a new empty one at the end (its id the next free one). Null at QUERY_CARDS_MAX. */
export function addCard(cards: readonly CardDraft[]): CardDraft[] | null {
  if (cards.length >= QUERY_CARDS_MAX) return null;
  return [...cards, { id: nextQueryCardId(cards.map((c) => c.id)), name: nextCardName(cards), query: "" }];
}

/** The cards without `id`; the last card stays (a feed reads at least one). */
export const removeCard = (cards: readonly CardDraft[], id: string): CardDraft[] => (cards.length > 1 ? cards.filter((c) => c.id !== id) : [...cards]);

export const editCard = (cards: readonly CardDraft[], id: string, patch: Partial<Omit<CardDraft, "id">>): CardDraft[] =>
  cards.map((c) => (c.id === id ? { ...c, ...patch } : c));

/** The transaction codes a card's query lists (TLBTCD IN (…)), in its order; empty = it lists none. */
export const codesOf = (query: string): string[] => codeRulesFromQuery(query, "")?.rules.map((r) => r.code) ?? [];

/** Each code more than one card reads, with the cards that read it (by name), in the cards' order. */
export function overlaps(cards: readonly CardDraft[]): { code: string; cards: string[] }[] {
  const { overlap } = codeRulesFromQueries(cards, "");
  return overlap.map((code) => ({ code, cards: cards.flatMap((c, i) => (codesOf(c.query).includes(code) ? [cardLabel(c, i)] : [])) }));
}

/** Why the cards can't be saved as they are because of codes read twice, in words; null when each code is in one card. */
export function overlapProblem(cards: readonly CardDraft[]): string | null {
  const o = overlaps(cards);
  if (!o.length) return null;
  if (o.length === 1) return `Code ${o[0]!.code} is read by ${namesText(o[0]!.cards)}, so its rows would load twice. Keep each code in one query card.`;
  return `Codes ${namesText(o.map((x) => x.code))} are each read by more than one query card, so their rows would load twice: `
    + `${o.map((x) => `${x.code} by ${namesText(x.cards)}`).join("; ")}. Keep each code in one query card.`;
}
/** The short reason on a blocked Save or Next while codes are read twice (the full one is said above it). */
export const OVERLAP_REASON = "Keep each transaction code in one query card first.";

/** Problems by field key: `<cardId>-name`, `<cardId>-query`. One card with no query yet is no problem when `optional`. */
export function validateCards(cards: readonly CardDraft[], { optional = false } = {}): Record<string, string> {
  const e: Record<string, string> = {};
  if (optional && cards.length === 1 && !cards[0]!.query.trim()) return e;
  cards.forEach((c, i) => {
    const name = c.name.trim();
    if (!name) e[`${c.id}-name`] = "Name the query card, such as Query 1.";
    else if (name.length > QUERY_CARD_NAME_MAX) e[`${c.id}-name`] = `Use at most ${QUERY_CARD_NAME_MAX} characters.`;
    else if (cards.slice(0, i).some((x) => x.name.trim() === name)) e[`${c.id}-name`] = "Another query card has this name.";
    if (!c.query.trim()) e[`${c.id}-query`] = "Write the query: one SELECT for one MIS date.";
  });
  return e;
}

/** What each card problem's key names in an ErrorSummary: "Query 2, name". */
export function cardLabels(cards: readonly CardDraft[]): Record<string, string> {
  return Object.fromEntries(cards.flatMap((c, i) => [[`${c.id}-name`, `${cardLabel(c, i)}, name`], [`${c.id}-query`, `${cardLabel(c, i)}, query`]]));
}

/**
 * The cards as the spec saves them (name and query trimmed), each with its mapping: the saved one of the same id, or,
 * for a card added, the first saved card's (owner 27 Nov: a new card's table and mapping follow on their own; only what
 * reads differently needs editing). Undefined for one card with no query yet: the feed has no query.
 */
export function queriesOf(cards: readonly CardDraft[], saved: readonly ImportQueryCard[] = []): ImportQueryCard[] | undefined {
  if (cards.length === 1 && !cards[0]!.query.trim()) return undefined;
  const first = saved.find((q) => q.mapping)?.mapping;
  return cards.map((c) => {
    const mapping: ImportMapping | undefined = saved.find((q) => q.id === c.id)?.mapping ?? first;
    return { id: c.id, name: c.name.trim(), query: c.query.trim(), ...(mapping ? { mapping: mapping.map((m) => ({ ...m })) } : {}) };
  });
}

/** The cards that `queriesOf` gave a mapping copied from another card (they had none saved). */
export function copiedCards(cards: readonly CardDraft[], saved: readonly ImportQueryCard[] = []): CardDraft[] {
  const first = saved.find((q) => q.mapping);
  return first ? cards.filter((c) => !saved.find((q) => q.id === c.id)?.mapping) : [];
}

/** One card alone in a spec, for its own test: the other cards may be half written, or read a code it reads too. */
export function withOneCard(spec: ImportDbFeedSpec, card: CardDraft, index: number): ImportDbFeedSpec {
  return { ...spec, queries: [{ id: card.id, name: cardLabel(card, index), query: card.query }] };
}
