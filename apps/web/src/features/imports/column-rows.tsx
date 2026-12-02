"use client";

// One row per column, every setting inline, as the Sources wizard lists a source's columns (features/sources/steps/
// fields.tsx, "Columns"): from 1280 px a table whose header names each setting with an ⓘ saying what it is, the
// column's name sticking to the left while the table scrolls sideways inside its card; below 1280 each column is a card
// whose settings wrap under its name, each with its own label (one DOM, switched in CSS). Nothing opens or closes: a
// setting that doesn't apply to the column is a dash on the table and left out of the card. Used by Read the file's
// Columns card and by Table and mapping.
import { type ComponentProps, useLayoutEffect, useRef } from "react";
import { InfoTip } from "@starterkit/ui/ds";
import { TableHead, TableHeader, TableRow } from "@starterkit/ui/ui/table";
import { Textarea } from "@starterkit/ui/ui/textarea";

/** A setting's header and what it means (one or two plain sentences, behind its ⓘ). An empty header is the actions'. */
export type RowHead = readonly [head: string, help: string, className?: string];

/** The table as cards below 1280 px (a cell's height stays its content's), as Sources' Columns. */
export const ROW_CARDS = "max-xl:block max-xl:[&_tbody]:block max-xl:[&_tr]:grid max-xl:[&_tr]:grid-cols-2 max-xl:[&_tr]:gap-x-3 max-xl:[&_tr]:gap-y-3 max-xl:[&_tr]:border-b max-xl:[&_tr]:border-line max-xl:[&_tr]:px-4 max-xl:[&_tr]:py-3 max-xl:[&_td]:block max-xl:[&_td]:h-auto max-xl:[&_td]:border-0 max-xl:[&_td]:p-0 max-xl:[&_td]:whitespace-normal";
/** The cells sit at the top of a row: a long name wraps the row taller and the controls stay on its first line. */
export const ROW_TOP = "xl:[&_td]:align-top xl:[&_td]:py-2";

/** The name's column sticks to the left while the table scrolls sideways (1280 px and up), as Sources' and DataTable's. */
const STICK_ON = "xl:group-data-[scrolls=true]/scroll:sticky xl:group-data-[scrolls=true]/scroll:left-0 xl:group-data-[scrolls=true]/scroll:border-r xl:group-data-[scrolls=true]/scroll:border-r-line";
export const STICK_HEAD = `${STICK_ON} xl:group-data-[scrolls=true]/scroll:z-20 bg-tray`;
export const STICK_CELL = `${STICK_ON} xl:group-data-[scrolls=true]/scroll:z-1 xl:group-data-[scrolls=true]/scroll:bg-card xl:group-data-[scrolls=true]/scroll:group-hover/row:bg-tray`;

/** The header row (hidden below 1280 px, where each card's cell carries its own label: `Cap`). */
export function RowHeads({ heads }: { heads: readonly RowHead[] }) {
  return (
    <TableHeader className="max-xl:hidden">
      <TableRow>
        {heads.map(([head, help, className], k) => (
          <TableHead key={head || k} className={`${k === 0 ? STICK_HEAD : ""} ${className ?? ""}`}>
            {head ? <>{head}{help && <InfoTip label={head}>{help}</InfoTip>}</> : <span className="sr-only">{help}</span>}
          </TableHead>
        ))}
      </TableRow>
    </TableHeader>
  );
}

/** A cell's label, on the card only (the header row names the cells from 1280 px), with the header's ⓘ. */
export function Cap({ heads, children, inline }: { heads: readonly RowHead[]; children: string; inline?: boolean }) {
  const help = heads.find(([h]) => h === children)?.[1];
  return (
    <span className={inline ? "inline-flex items-center gap-0.5 font-sans text-caption text-fg-3 xl:hidden" : "mb-1 flex items-center gap-0.5 font-sans text-caption text-fg-3 xl:hidden"}>
      <span aria-hidden="true">{children}</span>{help && <InfoTip label={children}>{help}</InfoTip>}
    </span>
  );
}

/** Whether the browser sizes a field to its content in CSS (`field-sizing: content`); else NameField measures itself. */
const sizesItself = () => typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content");

/**
 * A column's name, typed in place and never cut: one line while it fits, wrapped onto more (taller, never wider) when
 * it doesn't. A name is one line, so Enter types nothing (and doesn't submit the wizard's step) and a pasted line
 * break goes.
 */
export function NameField({ onValue, className, ...props }: Omit<ComponentProps<"textarea">, "onChange" | "rows" | "value"> & { value: string; onValue: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || sizesItself()) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [props.value]);
  return (
    <Textarea ref={ref} rows={1} autoComplete="off" spellCheck={false} autoCapitalize="none" {...props}
      onChange={(e) => onValue(e.target.value.replace(/[\r\n]+/g, ""))}
      onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); props.onKeyDown?.(e); }}
      className={`min-h-8 resize-none py-1 font-mono text-mono break-all field-sizing-content ${className ?? ""}`} />
  );
}
