/** A delimited file read into rows. Every cell is plain text and is only ever drawn as text. */
export interface ParsedTable {
  readonly rows: readonly (readonly string[])[]
  /** Rows beyond `maxRows` that were read but not kept. */
  readonly omitted: number
  /** The widest row, so ragged rows can be padded to one grid. */
  readonly columns: number
}

/**
 * RFC 4180 reading: quoted fields may hold the delimiter, quotes ("" is one)
 * and line breaks; CRLF, LF and CR all end a record. A BOM is dropped and a
 * final line break does not add an empty record. An unterminated quote keeps
 * the rest of the text as one cell rather than failing.
 */
export const parseDelimited = (text: string, delimiter: ',' | '\t' = ',', maxRows = 1000): ParsedTable => {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const rows: string[][] = []
  let total = 0, columns = 0
  let row: string[] = [], cell = '', quoted = false, started = false
  const endCell = () => { row.push(cell); cell = ''; started = false }
  const endRow = () => {
    endCell()
    total++
    columns = Math.max(columns, row.length)
    if (rows.length < maxRows) rows.push(row)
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
  return { rows, omitted: total - rows.length, columns }
}
