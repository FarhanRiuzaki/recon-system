"use client";

import { Fragment, type ReactNode, useEffect, useReducer, useRef, useState } from "react";
import { BlockedButton, Field } from "@starterkit/ui/ds";
import { cn } from "@starterkit/ui/lib/cn";
import { Button } from "@starterkit/ui/ui/button";
import { Icon } from "@starterkit/ui/ui/icon";
import { AddIcon, FailedIcon, RemoveIcon } from "@starterkit/ui/ui/icons";
import { Input } from "@starterkit/ui/ui/input";
import { QUERY_CARD_NAME_MAX, QUERY_CARDS_MAX } from "@starterkit/shared/imports";
import { LazyConfirmActionDialog } from "@/components/lazy-confirm";
import { addCard, type CardDraft, codesOf, editCard, overlapProblem, overlaps, removeCard } from "./query-cards-model";
import { QueryField, QueryText } from "./query-field";
import { cardLabel } from "./table-model";

/** Who else reads each code read twice: code → the other cards' names. */
function othersOf(cards: readonly CardDraft[]): Map<string, string[]> {
  return new Map(overlaps(cards).map((o) => [o.code, o.cards]));
}

/**
 * The transaction codes a card reads, from its TLBTCD lists: "Codes 4624, 4625"; a code another card reads too is
 * in the error colour with the other card named (never colour alone).
 */
export function CodesLine({ query, label, twice }: { query: string; label: string; twice?: ReadonlyMap<string, string[]> }) {
  const codes = codesOf(query);
  if (!query.trim()) return <p className="text-body-sm text-fg-3">Its codes show here once the query lists them, such as TLBTCD IN (4624, 4625).</p>;
  if (!codes.length) return <p className="text-body-sm text-fg-2">No transaction code list: reads every code its WHERE allows.</p>;
  return (
    <p className="text-body-sm text-fg-2">
      {codes.length === 1 ? "Code " : "Codes "}
      {codes.map((c, i) => {
        const others = twice?.get(c)?.filter((n) => n !== label) ?? [];
        return (
          <Fragment key={c}>
            {i > 0 && ", "}
            {others.length ? (
              <span className="text-down-ink"><Icon icon={FailedIcon} className="mr-0.5 inline size-3.5 align-[-2px]" /><span className="font-mono text-mono">{c}</span> (also in {others.join(", ")})</span>
            ) : <span className="font-mono text-mono text-fg">{c}</span>}
          </Fragment>
        );
      })}
    </p>
  );
}

export type QueryCardsProps = {
  cards: readonly CardDraft[];
  onChange: (cards: CardDraft[]) => void;
  /** Prefix of every control id: `<idPrefix>-<cardId>-name|query`, the overlap `<idPrefix>-queries` (ErrorSummary links). */
  idPrefix: string;
  /** Problems to show (`validateCards`), once a save was tried. */
  errors?: Partial<Record<string, string>>;
  /** The card's own Test query, under its query. */
  test: (card: CardDraft, index: number) => ReactNode;
  /** The card has sources in the table and mapping: removing it asks first. */
  hasMapping?: (id: string) => boolean;
  /** A card was added (its id) after `from`, the first card: the caller copies the first card's sources to it. */
  onAdded?: (id: string, from: string) => void;
  /** A card was removed: the caller drops its sources. */
  onRemoved?: (id: string) => void;
  /** What keeps a removal from being final, in the confirm: "save the queries", "create the feed". */
  until: string;
  /** Read back as text: no controls (a viewer without import.manage). */
  readOnly?: boolean;
  /** "tray": the cards sit on a Panel's tray (a resting shadow); "card": inside a card's body (no shadow). */
  surface?: "tray" | "card";
  /** The cards' heading level: under a Panel (h2) h3, under a FormSection (h3) h4. */
  headingLevel?: 3 | 4;
};

/**
 * A feed's query cards (owner 27 Nov): one framed card each, numbered in their order, with its name, its SELECT, the
 * codes it reads and its own Test query; Add query card at the end (at most QUERY_CARDS_MAX), remove on a card while
 * there are two or more (asked first when the card has sources in the table and mapping). A code two cards read is
 * said under the cards as it is typed, naming the cards, and on each card beside the code. Focus follows: an added
 * card's name, the card now in a removed one's place, the remove button when a removal is kept.
 */
export function QueryCards({ cards, onChange, idPrefix, errors = {}, test, hasMapping, onAdded, onRemoved, until, readOnly = false, surface = "tray", headingLevel = 3 }: QueryCardsProps) {
  const listRef = useRef<HTMLOListElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  // the card being asked about, as it was when asked (the dialog outlives the card when it is removed)
  const [removing, setRemoving] = useState<{ id: string; at: number; label: string; codes: string[] } | null>(null);
  const removedAt = useRef<number | null>(null);
  const [added, setAdded] = useState<string | null>(null); // the card just added enters; the others don't replay it
  // where focus goes once the change is on screen: card index + selector (a new object each time, so the same target again counts)
  const [want, focus] = useReducer((_: { i: number; on: string } | null, next: { i: number; on: string }) => next, null);
  useEffect(() => {
    if (!want) return;
    const id = setTimeout(() => {
      const items = listRef.current?.children;
      const item = items?.[want.i] ?? items?.[want.i - 1];
      (item?.querySelector<HTMLElement>(want.on) ?? addRef.current)?.focus();
    }, 0); // a task later: a closing dialog puts focus back on its trigger first
    return () => clearTimeout(id);
  }, [want]);

  const twice = othersOf(cards);
  const overlap = overlapProblem(cards);
  const Heading = headingLevel === 4 ? "h4" : "h3";
  const full = cards.length >= QUERY_CARDS_MAX;

  const add = () => {
    const next = addCard(cards);
    if (!next) return;
    const card = next.at(-1)!;
    onChange(next);
    onAdded?.(card.id, cards[0]!.id);
    setAdded(card.id);
    focus({ i: cards.length, on: '[data-focus="name"]' });
  };
  const remove = (id: string) => {
    const at = cards.findIndex((c) => c.id === id);
    onChange(removeCard(cards, id));
    onRemoved?.(id);
    focus({ i: at, on: '[data-focus="name"]' });
  };
  const ask = (c: CardDraft, at: number) =>
    (hasMapping?.(c.id) ? setRemoving({ id: c.id, at, label: cardLabel(c, at), codes: codesOf(c.query) }) : remove(c.id));

  return (
    <div className="grid gap-list">
      <ol ref={listRef} aria-label="Query cards" className="grid gap-list">
        {cards.map((c, i) => {
          const label = cardLabel(c, i);
          const id = `${idPrefix}-${c.id}`;
          return (
            <li key={c.id} data-card={c.id} className={cn("grid min-w-0 rounded-lg border border-line bg-card", surface === "tray" && "shadow-xs", c.id === added && "animate-enter")}>
              <div className="flex min-h-12 items-center gap-3 py-2 pr-2 pl-4">
                <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-primary-soft text-label tabular text-primary">{i + 1}</span>
                <Heading className="min-w-0 flex-1 truncate text-body font-medium text-fg" title={label}>{label}</Heading>
                {!readOnly && cards.length > 1 && (
                  <Button type="button" size="icon" variant="remove" aria-label={`Remove ${label}`} data-focus="remove" onClick={() => ask(c, i)}><Icon icon={RemoveIcon} /></Button>
                )}
              </div>
              <div className="grid min-w-0 gap-4 border-t border-line p-4">
                {readOnly ? <>
                  <CodesLine query={c.query} label={label} />
                  <QueryText label={`${label}, query`} value={c.query} />
                </> : <>
                  <Field id={`${id}-name`} label="Name" required error={errors[`${c.id}-name`]} note="Names the card in Table and mapping, such as Host codes.">
                    <Input id={`${id}-name`} data-focus="name" value={c.name} maxLength={QUERY_CARD_NAME_MAX} autoComplete="off" className="md:max-w-80"
                      onChange={(e) => onChange(editCard(cards, c.id, { name: e.target.value }))} />
                  </Field>
                  <div className="grid gap-2">
                    <QueryField id={`${id}-query`} label="Query" required value={c.query} error={errors[`${c.id}-query`]}
                      onChange={(query) => onChange(editCard(cards, c.id, { query }))} />
                    <CodesLine query={c.query} label={label} twice={twice} />
                  </div>
                </>}
                {test(c, i)}
              </div>
            </li>
          );
        })}
      </ol>

      {/* said as it is typed, before any save: a code two cards read would load its rows twice */}
      <div aria-live="polite">
        {overlap && !readOnly && (
          <p id={`${idPrefix}-queries`} tabIndex={-1} className="flex items-start gap-2 rounded-md bg-down-soft px-3 py-2.5 text-body-sm text-down-ink outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-primary">
            <Icon icon={FailedIcon} className="mt-px size-4 shrink-0" />{overlap}
          </p>
        )}
      </div>

      {!readOnly && (
        <div className="grid justify-items-start gap-1">
          <BlockedButton ref={addRef} type="button" variant="create" reason={full ? `A feed reads at most ${QUERY_CARDS_MAX} query cards.` : null} onClick={add}>
            <Icon icon={AddIcon} />Add query card
          </BlockedButton>
          <span className="text-caption text-fg-3">For a group of transaction codes whose fields read differently. It starts with the first card&apos;s sources in Table and mapping.</span>
        </div>
      )}

      {removing && (
        <LazyConfirmActionDialog open onOpenChange={(o) => { if (!o) setRemoving(null); }} auditFields={false} reasons={[]} destructive
          title={`Remove ${removing.label}`}
          description={`The card, its query and its sources in Table and mapping go from this feed once you ${until}. The cards after it move up.`}
          impact={[
            removing.codes.length ? `${removing.codes.length === 1 ? "Its code" : "Its codes"} ${removing.codes.join(", ")} ${removing.codes.length === 1 ? "is" : "are"} no longer read, unless another card lists ${removing.codes.length === 1 ? "it" : "them"}.` : "The rows it reads are no longer loaded.",
            "The table and the other cards' sources stay as they are.",
          ]}
          actionLabel="Remove card"
          onCloseAutoFocus={(e) => {
            // removed: the card now in its place (or the one before); kept: its remove button
            e.preventDefault();
            const at = removedAt.current;
            removedAt.current = null;
            focus(at === null ? { i: removing.at, on: '[data-focus="remove"]' } : { i: at, on: '[data-focus="name"]' });
          }}
          onConfirm={async () => { removedAt.current = removing.at; remove(removing.id); }} />
      )}
    </div>
  );
}
