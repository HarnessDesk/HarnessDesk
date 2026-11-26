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
  const table = useMemo(() => parseDelimited(text, delimiter, maxRows), [text, delimiter, maxRows])
  if (table.rows.length === 0) return <ToolPaneMessage>This file is empty.</ToolPaneMessage>
  const [head = [], ...body] = table.rows
  const columns = Array.from({ length: table.columns }, (_, index) => index)
  const cell = (row: readonly string[], index: number) => sanitizeText(row[index] ?? '')
  return <>
    <Table variant="panel" aria-label="File contents as a table">
      <TableHeader>
        <TableRow>{columns.map(index => <TableHead key={index} variant="panel">{cell(head, index)}</TableHead>)}</TableRow>
      </TableHeader>
      <TableBody>
        {body.map((row, at) => <TableRow key={at}>{columns.map(index =>
          <TableCell key={index} variant="panel">{cell(row, index)}</TableCell>)}</TableRow>)}
      </TableBody>
    </Table>
    {table.omittedColumns > 0 && <ToolPaneMessage>{`Showing the first ${table.columns.toLocaleString()} columns. Some rows have up to ${table.omittedColumns.toLocaleString()} more in the source.`}</ToolPaneMessage>}
    {table.omitted > 0 && <ToolPaneMessage>{`Showing the first ${table.rows.length.toLocaleString()} rows. ${table.omitted.toLocaleString()} more ${table.omitted === 1 ? 'row is' : 'rows are'} in the source.`}</ToolPaneMessage>}
  </>
}
