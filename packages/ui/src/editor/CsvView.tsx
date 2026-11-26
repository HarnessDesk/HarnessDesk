import { useMemo } from 'react'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, ToolPaneMessage } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { parseDelimited } from './delimited'

export interface CsvViewProps {
  readonly text: string
  readonly delimiter?: ',' | '\t'
  /** Rows drawn, header included; the rest are counted, not rendered. */
  readonly maxRows?: number
}

export const CSV_PREVIEW_ROWS = 1000

/** A delimited file as a table. The first record is the header; cells are text, never markup. */
export const CsvView = ({ text, delimiter = ',', maxRows = CSV_PREVIEW_ROWS }: CsvViewProps) => {
  // Parse and sanitize once per file, not on every render: sanitizing parses markup, so per-cell work in render stalls a wide table.
  const { table, cells } = useMemo(() => {
    const table = parseDelimited(text, delimiter, maxRows)
    const cells = table.rows.map(row => Array.from({ length: table.columns }, (_, index) => sanitizeText(row[index] ?? '')))
    return { table, cells }
  }, [text, delimiter, maxRows])
  if (table.rows.length === 0) return <ToolPaneMessage>This file is empty.</ToolPaneMessage>
  const [head = [], ...body] = cells
  return <>
    <Table variant="panel" aria-label="File contents as a table">
      <TableHeader>
        <TableRow>{head.map((value, index) => <TableHead key={index} variant="panel">{value}</TableHead>)}</TableRow>
      </TableHeader>
      <TableBody>
        {body.map((row, at) => <TableRow key={at}>{row.map((value, index) =>
          <TableCell key={index} variant="panel">{value}</TableCell>)}</TableRow>)}
      </TableBody>
    </Table>
    {table.omittedColumns > 0 && <ToolPaneMessage>{`Showing the first ${table.columns.toLocaleString()} columns. Some rows have up to ${table.omittedColumns.toLocaleString()} more in the source.`}</ToolPaneMessage>}
    {table.omitted > 0 && <ToolPaneMessage>{`Showing the first ${table.rows.length.toLocaleString()} rows. ${table.omitted.toLocaleString()} more ${table.omitted === 1 ? 'row is' : 'rows are'} in the source.`}</ToolPaneMessage>}
  </>
}
