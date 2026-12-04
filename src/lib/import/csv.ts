import Papa from "papaparse";

/**
 * The one CSV reader every import shares, in the browser preview and on the
 * server alike: Papa Parse (ADR 20261102-papaparse-csv-reader) reads quoted
 * fields, embedded commas, doubled quotes and quoted line breaks. What stays
 * here, outside the library: the BOM, line endings, and the trailing empty row.
 * The callers keep the byte, row, column and cell bounds, blank-row filtering
 * and the formula unguard ({@link unguardFormula}).
 *
 * Malformed quoting is read leniently and never refused, so the preview shows
 * what will be imported: an unclosed quote takes the rest of the file into
 * one cell; text after a closing quote keeps that quote and reads on to the
 * next quote that does close a cell; a quote that does not open a cell is a
 * literal character.
 *
 * `delimiter` is a comma for every file import; a list pasted from a
 * spreadsheet arrives tab-separated (`src/features/bookings/paste-list/read.ts` picks it).
 */
export function parseCsv(text: string, delimiter: "," | "\t" | ";" = ","): string[][] {
  // Strip a UTF-8 BOM so the first header does not carry an invisible prefix.
  const unmarked = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  // One line ending for the whole file: Papa reads only one, and a file saved
  // twice by different tools mixes CRLF, LF and old-Mac CR. Quoted line breaks
  // become LF too.
  const input = unmarked.replace(/\r\n?/g, "\n");
  const { data } = Papa.parse<string[]>(input, {
    delimiter,
    newline: "\n",
    quoteChar: '"',
    escapeChar: '"',
    header: false,
    dynamicTyping: false,
    skipEmptyLines: false,
  });
  // A file that ends on a line break has no row after it.
  const last = data.at(-1);
  if (last && last.length === 1 && last[0] === "") data.pop();
  return data;
}

/**
 * The most cells any row of a parsed file holds, for the column bound: every
 * row, not only the header, since a body row of a million commas is as wide.
 */
export function widestRow(grid: readonly (readonly string[])[]): number {
  let widest = 0;
  for (const row of grid) if (row.length > widest) widest = row.length;
  return widest;
}
