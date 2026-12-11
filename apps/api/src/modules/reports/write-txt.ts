// A report as Text fixed-width (spec 2026-11-26): every line is the columns side by side at their widths (cut, padded
// by alignment, numbers zero-padded when asked with the sign first; a column whose width follows the value writes it
// as long as it is, and a column header may have its own width). The header block's lines are a header record
// (the label in the first column's width, then the value), the footer's text the trailer record. A design may put a
// separator between the columns (`output.txt.separator`); a value is not quoted, so a separator inside one stays as it is.
import { fitCell, fitHeader, fitWidth } from "@starterkit/shared/report-format";
import { type Line, type Sheet, shown, toAscii } from "./lines";
import { fileSink, type Written } from "./write-csv";

// ASCII per cell before fitting, so a dropped character never shortens a column
const asc = (s: string, sheet: Sheet) => (sheet.ascii ? toAscii(s) : s);
const lineOf = (l: Line, sheet: Sheet) => l.cells.map((c, i) => fitCell(asc(c, sheet), sheet.layouts[i]!, sheet.numeric[i]! && !l.text[i])).join(sheet.txtSeparator);
// the header record's label keeps the first column's width, also when that column's cells follow their values
const label = (sheet: Sheet) => ({ align: "l" as const, width: sheet.layouts[0]?.width ?? 10, pad: " " as const });
const headLines = (sheet: Sheet) => [
  ...(sheet.header ?? []).map((h) => fitWidth(asc(h.label, sheet), label(sheet), false) + sheet.txtSeparator + asc(h.value, sheet)),
  ...(sheet.columnHeaders ? [sheet.headers.map((h, i) => fitHeader(asc(h, sheet), sheet.layouts[i]!)).join(sheet.txtSeparator)] : []),
];

/** The file's lines (without line ends): what the preview's Text view shows. */
export function txtLines(lines: Line[], sheet: Sheet): string[] {
  const out = [...headLines(sheet), ...lines.filter((l) => shown(l, sheet, true)).map((l) => lineOf(l, sheet)), ...(sheet.footer?.text ? [sheet.footer.text] : [])];
  return sheet.ascii ? out.map(toAscii) : out;
}

export async function writeTxt(pages: AsyncIterable<Line[]>, sheet: Sheet, out: string): Promise<Written> {
  const sink = fileSink(out);
  const put = (s: string) => sink.put((sheet.ascii ? toAscii(s) : s) + sheet.eol);
  for (const h of headLines(sheet)) put(h);
  let rows = 0;
  for await (const page of pages) {
    for (const l of page) {
      if (!shown(l, sheet, true)) continue;
      put(lineOf(l, sheet));
      if (l.kind === "row") rows++;
    }
    await sink.flush();
  }
  if (sheet.footer?.text) put(sheet.footer.text);
  return { rows, ...(await sink.end()) };
}
