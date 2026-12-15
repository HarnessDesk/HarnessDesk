/**
 * A rendered table as tab-separated values: one row per line, the header row
 * first, each cell's text trimmed. A tab or a line break inside a cell would
 * split it in a sheet, so each becomes one space. A merged cell is one cell;
 * nothing is repeated to fill the grid. Links and inline code reduce to their
 * text because only text content is read.
 */
export const tableToTsv = (table: HTMLTableElement): string =>
  [...table.rows]
    .map((row) =>
      [...row.cells]
        .map((cell) => (cell.textContent ?? '').replace(/[\t\r\n]+/g, ' ').trim())
        .join('\t'),
    )
    .join('\n')
