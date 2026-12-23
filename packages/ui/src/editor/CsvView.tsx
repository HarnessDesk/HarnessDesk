import { Fragment, useMemo } from 'react'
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

// Prefer whole path components to arbitrary character breaks. Break opportunities
// add no characters to a selection. Bound the markup for separator-heavy input.
const valueCell = (value: string) => {
  const parts = value.length > 36 ? value.split(/(?<=[/\\])/, 65) : []
  return <span className="block w-max max-w-[clamp(36ch,62cqi,48ch)] select-text whitespace-pre-wrap [overflow-wrap:anywhere]">
    {parts.length > 1 && parts.length < 65
      ? parts.map((part, index) => <Fragment key={index}>{index > 0 && <wbr />}{part}</Fragment>)
      : value}
  </span>
}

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
    <Table variant="panel" numbered aria-label="File contents as a table">
      <TableHeader>
        <TableRow>
          <TableHead variant="panel" numeric aria-label="Row number">#</TableHead>
          {head.map((value, index) => <TableHead key={index} variant="panel">{valueCell(value)}</TableHead>)}
        </TableRow>
      </TableHeader>
      <TableBody>
        {body.map((row, at) => <TableRow key={at}>
          <TableHead scope="row" numeric>{at + 1}</TableHead>
          {row.map((value, index) => <TableCell key={index} variant="panel">{valueCell(value)}</TableCell>)}
        </TableRow>)}
      </TableBody>
    </Table>
    {table.omittedColumns > 0 && <ToolPaneMessage>{`Showing the first ${table.columns.toLocaleString()} columns. Some rows have up to ${table.omittedColumns.toLocaleString()} more in the source.`}</ToolPaneMessage>}
    {table.omitted > 0 && <ToolPaneMessage>{`Showing the first ${table.rows.length.toLocaleString()} rows. ${table.omitted.toLocaleString()} more ${table.omitted === 1 ? 'row is' : 'rows are'} in the source.`}</ToolPaneMessage>}
  </>
}
