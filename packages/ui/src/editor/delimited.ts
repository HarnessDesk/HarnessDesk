/** A delimited file read into rows. Every cell is plain text and is only ever drawn as text. */
export interface ParsedTable {
  readonly rows: readonly (readonly string[])[]
  /** Rows beyond `maxRows` that were read but not kept. */
  readonly omitted: number
  /** The widest kept row (at most `maxColumns`), so ragged rows can be padded to one grid. */
  readonly columns: number
  /** Cells beyond `maxColumns` in the kept rows, counted but not kept. */
  readonly omittedColumns: number
}

/**
 * RFC 4180 reading: quoted fields may hold the delimiter, quotes ("" is one)
 * and line breaks; CRLF, LF and CR all end a record. A BOM is dropped and a
 * final line break does not add an empty record. An unterminated quote keeps
 * the rest of the text as one cell rather than failing.
 */
export const parseDelimited = (text: string, delimiter: ',' | '\t' = ',', maxRows = 1000, maxColumns = 200, maxCells = 50_000): ParsedTable => {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const rows: string[][] = []
  let total = 0, hidden = 0
  let row: string[] = [], cell = '', quoted = false, started = false
  const endCell = () => { row.push(cell); cell = ''; started = false }
  const endRow = () => {
    endCell()
    total++
    if (rows.length < maxRows) {
      if (row.length > maxColumns) { hidden = Math.max(hidden, row.length - maxColumns); row.length = maxColumns }
      rows.push(row)
    }
    row = []
  }
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') { cell += '"'; i++ } else quoted = false
      } else cell += ch
    } else if (ch === '"' && cell === '') { quoted = true; started = true }
    else if (ch === delimiter) endCell()
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && source[i + 1] === '\n') i++
      endRow()
    } else { cell += ch; started = true }
  }
  if (started || cell !== '' || row.length > 0 || quoted) endRow()
  let columns = rows.reduce((widest, one) => Math.max(widest, one.length), 0)
  // A grid is bounded in cells as well as in rows and columns.
  const room = Math.max(1, Math.floor(maxCells / Math.max(1, columns)))
  if (rows.length > room) rows.length = room
  columns = rows.reduce((widest, one) => Math.max(widest, one.length), 0)
  return { rows, omitted: total - rows.length, columns, omittedColumns: hidden }
}
