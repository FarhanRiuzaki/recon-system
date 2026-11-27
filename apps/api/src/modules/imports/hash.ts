// The content hash of one fetched batch (import_file_history.file_hash), as import-host's extractor.content_hash: one
// line per row, the trimmed values (NULL = "") joined by "|" in the query's column order, lines sorted, joined by "\n",
// sha256 hex. Order-independent, so the same DWH content gives the same hash whichever engine read it.
import { createHash } from "node:crypto";

export function contentHash(columns: readonly string[], rows: readonly Record<string, string | null>[]): string {
  const lines = rows.map((r) => columns.map((c) => (r[c] ?? "").trim()).join("|")).sort();
  return createHash("sha256").update(lines.join("\n"), "utf8").digest("hex");
}
