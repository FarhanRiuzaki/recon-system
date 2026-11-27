// The content hash of one fetched batch (import_file_history.file_hash), as import-host's extractor.content_hash: one
// line per row, the trimmed values (NULL = "") joined by "|" in the query's column order, lines sorted, joined by "\n",
// sha256 hex. Order-independent, so the same DWH content gives the same hash whichever engine read it.
//
// A feed of several query cards (owner 27 Nov) loads them as one batch, so its hash covers every card: each card's lines
// as above, each prefixed by the card's id and a TAB (`q2\t<line>`), all of them sorted together, joined by "\n", sha256
// hex. The prefix keeps a row that moved from one card to another a change of content. A feed of one card hashes exactly
// as import-host does (no prefix), so its history stays comparable with import-host's.
import { createHash } from "node:crypto";

type Rows = readonly Record<string, string | null>[];

const linesOf = (columns: readonly string[], rows: Rows): string[] => rows.map((r) => columns.map((c) => (r[c] ?? "").trim()).join("|"));
const sha256 = (lines: string[]): string => createHash("sha256").update(lines.sort().join("\n"), "utf8").digest("hex");

/** One query's rows (import-host's content_hash). */
export function contentHash(columns: readonly string[], rows: Rows): string {
  return sha256(linesOf(columns, rows));
}

/** A batch read by one or more query cards: `contentHash` of the card when there is one, else every card's lines prefixed by its id. */
export function batchHash(cards: readonly { id: string; columns: readonly string[]; rows: Rows }[]): string {
  if (cards.length === 1) return contentHash(cards[0]!.columns, cards[0]!.rows);
  return sha256(cards.flatMap((c) => linesOf(c.columns, c.rows).map((l) => `${c.id}\t${l}`)));
}
