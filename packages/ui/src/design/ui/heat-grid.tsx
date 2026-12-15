import { Fragment, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'

import { cn } from '@/lib/utils'
import { ChartHint, ChartTip, ChartTipRow, ChartTitle } from './chart'
import type { Tint } from './tone'
import { NativeSelect } from './native-select'
import { Text } from '../patterns/Settings'
import styles from './heat-grid.module.css'

/**
 * A calendar heatmap: rows and columns of level-0..4 cells, one tab stop,
 * arrow keys walking a cursor over the two axes.
 *
 * Generic on purpose. "When it ran" draws three shapes with it — a year as
 * 53 weeks (columns) of 7 weekdays (rows), 13 weeks of one row per agent,
 * and local hours as 24 columns over 7 weekdays — and their axes mean
 * different things. The primitive does not need to know: `ArrowRight`/
 * `ArrowLeft` always move a column, `ArrowUp`/`ArrowDown` always move a row,
 * and the caller decides what a row and a column mean by how it lays the
 * cells out.
 *
 * Colour is a level, not a value — the caller has already reduced whatever
 * it is measuring (tokens, cost) to `0..4` via `lib/heat.ts`'s quartile
 * breakpoints, the same split `DayColumns` keeps between arithmetic and
 * drawing.
 *
 * The tooltip is data in, not markup in — a cell hands over a title, rows and
 * a footer rather than pre-rendered `ChartTipRow`s, the same shape
 * `DayColumns` takes for its own tip. A screen composing `ChartTipRow`
 * directly is a screen drawing appearance the system already owns; keeping
 * the composition in here is what keeps that count at zero.
 *
 * One CSS grid, not a nested pair — a row's header and its cells have to
 * share a row height, and that height comes from the cells' own
 * `aspect-ratio` once the grid is fluid. Two independent grids agree on
 * nothing once the column width changes; explicit `grid-column` /
 * `grid-row` placement on one grid keeps a row's header level with its day.
 */

export interface HeatGridTooltipRow {
  readonly key: string
  readonly label: string
  readonly value: string
  readonly tint?: Tint
}

export interface HeatGridTooltip {
  readonly title: string
  /** A single explanatory line — "not scanned" — in place of a breakdown. */
  readonly note?: string
  readonly rows?: readonly HeatGridTooltipRow[]
  readonly more?: number
  readonly footer?: { readonly label: string; readonly value: string }
}

export interface HeatGridCell {
  readonly key: string
  readonly level: 0 | 1 | 2 | 3 | 4
  readonly state: 'empty' | 'filled' | 'not-scanned' | 'unpriced'
  readonly reading?: { readonly label: string; readonly value: string; readonly order: number }
  readonly today?: boolean
  readonly ariaLabel: string
  readonly tooltip?: HeatGridTooltip
}

export interface HeatGridRow {
  readonly key: string
  /** Drawn to the row's left — a weekday name, or an agent's mark and total. */
  readonly header?: ReactNode
  readonly cells: readonly (HeatGridCell | null)[]
}

export interface HeatGridColumnLabel {
  readonly index: number
  readonly label: string
}

interface Cursor {
  readonly row: number
  readonly col: number
}

const cellAt = (rows: readonly HeatGridRow[], at: Cursor | null): HeatGridCell | null => {
  if (!at) return null
  return rows[at.row]?.cells[at.col] ?? null
}

export const HeatGrid = ({
  className,
  label,
  rows,
  columns,
  columnLabels,
  minCellPx = 9,
  inspectLabel,
  calendar,
}: {
  className?: string
  /** The grid's own accessible name — what it is a calendar of. */
  label: string
  rows: readonly HeatGridRow[]
  columns: number
  /** Month names, or nothing when the caller has no header row to draw. */
  columnLabels?: readonly HeatGridColumnLabel[]
  /** The narrowest a cell is allowed to get before the row scrolls. */
  minCellPx?: number
  /** Enable a persistent exact reading and native picker below the grid. */
  inspectLabel?: string
  /** A quarter uses fixed squares; a year fits the available card width. */
  calendar?: 'recent' | 'year'
}) => {
  const [active, setActive] = useState<Cursor | null>(null)
  const [selection, setSelection] = useState<string | null>(null)
  const readings = useMemo(() => inspectLabel ? rows.flatMap(row => row.cells
    .filter((cell): cell is HeatGridCell & { reading: NonNullable<HeatGridCell['reading']> } => !!cell?.reading))
    .sort((a, b) => a.reading.order - b.reading.order) : [], [rows, inspectLabel])
  const shown = cellAt(rows, active)
  const selected = readings.find(cell => cell.key === selection) ?? readings.find(cell => cell.state !== 'not-scanned') ?? readings[0]
  const inspected = shown?.reading ? shown : selected
  const track = calendar === 'recent' ? 'var(--hd-space-4)' : `minmax(${minCellPx}px, 1fr)`
  const hasHeaders = rows.some((row) => row.header !== undefined)
  const headerCol = hasHeaders ? 1 : 0
  const labelRow = columnLabels ? 1 : 0

  // The last non-null cell in a row, so the cursor cannot land on a future
  // slot after today — the year grid pads its last week out to a full
  // rectangle with `null`s for days that have not happened yet, and arrow
  // keys used to walk straight onto them, emptying the live region (review
  // #990, item 14).
  const lastRealCol = (row: HeatGridRow | undefined): number => {
    if (!row) return 0
    for (let index = row.cells.length - 1; index >= 0; index -= 1) if (row.cells[index]) return index
    return 0
  }

  const clamp = (at: Cursor): Cursor => {
    const row = Math.min(rows.length - 1, Math.max(0, at.row))
    const maxCol = Math.min(columns - 1, lastRealCol(rows[row]))
    const minCol = Math.max(0, rows[row]?.cells.findIndex(Boolean) ?? 0)
    return { row, col: Math.min(maxCol, Math.max(minCol, at.col)) }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (rows.length === 0 || columns === 0) return
    const move = (step: (from: Cursor | null) => Cursor): void => {
      event.preventDefault()
      // Read out of the setter, not the render's closure: held arrow keys
      // outpace React's renders, and a stale closure turns "walk the grid"
      // into "jump back to the first cell, over and over" — the same bug
      // `DayColumns` guards against.
      setActive(from => {
        if (from || !selected) return clamp(step(from))
        const row = rows.findIndex(row => row.cells.includes(selected))
        return clamp(step({ row, col: rows[row]!.cells.indexOf(selected) }))
      })
    }
    if (event.key === 'ArrowRight') move((from) => (from === null ? { row: 0, col: 0 } : { row: from.row, col: from.col + 1 }))
    else if (event.key === 'ArrowLeft') move((from) => (from === null ? { row: 0, col: 0 } : { row: from.row, col: from.col - 1 }))
    else if (event.key === 'ArrowDown') move((from) => (from === null ? { row: 0, col: 0 } : { row: from.row + 1, col: from.col }))
    else if (event.key === 'ArrowUp') move((from) => (from === null ? { row: 0, col: 0 } : { row: from.row - 1, col: from.col }))
    else if (event.key === 'Escape' && active !== null) {
      // Only when a cursor is active: a chart's Escape once closed the whole
      // window because it swallowed the key even with nothing to put away.
      event.preventDefault()
      event.stopPropagation()
      setActive(null)
    }
  }

  const at = columns > 1 && active !== null ? (active.col + 0.5) / columns : 0.5

  return (
    <div className={cn('relative', className)}>
      {shown?.tooltip && (
        // `ChartTip` anchors to the bottom of its own relative box by default
        // — right for a single plot, where the tip sits above the columns.
        // A calendar has many rows, so the tip is pinned to the top of the
        // whole grid instead and only its *horizontal* placement follows the
        // cursor; `at` still owns that half through the tip's own inline
        // `translate`, which is why only `top`/`bottom` are overridden here.
        <ChartTip at={at} className="bottom-auto top-0">
          <ChartTitle>{shown.tooltip.title}</ChartTitle>
          {shown.tooltip.note ? (
            <ChartHint>{shown.tooltip.note}</ChartHint>
          ) : (
            <>
              {shown.tooltip.rows?.map((row) => (
                <ChartTipRow key={row.key} tint={row.tint} label={row.label} value={row.value} />
              ))}
              {!!shown.tooltip.more && <ChartHint>{`+${shown.tooltip.more} more`}</ChartHint>}
              {shown.tooltip.footer && (
                <ChartTipRow divider label={shown.tooltip.footer.label} value={shown.tooltip.footer.value} />
              )}
            </>
          )}
        </ChartTip>
      )}

      <div className={styles.scroller}>
        <div
          role="group"
          aria-label={label}
          tabIndex={0}
          onKeyDown={onKeyDown}
          onBlur={() => {
            if (inspectLabel && shown) setSelection(shown.key)
            setActive(null)
          }}
          onPointerLeave={() => setActive(null)}
          data-calendar={calendar}
          {...(hasHeaders && rows.some((row) => row.header === undefined) ? { 'data-sparse-headers': '' } : {})}
          className={styles.grid}
          style={{
            gridTemplateColumns: `${hasHeaders ? 'auto ' : ''}repeat(${columns}, ${track})`,
            gridTemplateRows: `${columnLabels ? 'auto ' : ''}repeat(${rows.length}, 1fr)`,
          }}
        >
          {rows.map((row, rowIndex) => (
            <Fragment key={row.key}>
              {row.header !== undefined && (
                <div
                  key={`${row.key}:header`}
                  className={styles.header}
                  style={{ gridColumn: 1, gridRow: rowIndex + 1 + labelRow }}
                >
                  {row.header}
                </div>
              )}
              {Array.from({ length: columns }, (_, colIndex) => {
                const cell = row.cells[colIndex]
                const isActive = active?.row === rowIndex && active.col === colIndex
                const place = { gridColumn: colIndex + 1 + headerCol, gridRow: rowIndex + 1 + labelRow }
                if (!cell) return <div key={`${row.key}:${colIndex}`} aria-hidden style={place} />
                return (
                  <div
                    key={`${row.key}:${colIndex}`}
                    aria-hidden
                    data-level={cell.state === 'filled' || cell.state === 'empty' ? cell.level : undefined}
                    data-state={cell.state === 'not-scanned' || cell.state === 'unpriced' ? cell.state : undefined}
                    {...(cell.today ? { 'data-today': '' } : {})}
                    {...(isActive || (inspectLabel && inspected?.key === cell.key) ? { 'data-active': '' } : {})}
                    onClick={inspectLabel ? () => setSelection(cell.key) : undefined}
                    onPointerEnter={() => setActive({ row: rowIndex, col: colIndex })}
                    className={styles.cell}
                    style={place}
                  />
                )
              })}
            </Fragment>
          ))}

          {columnLabels && (
            <>
              {columnLabels.map((entry) => (
                <span
                  key={entry.index}
                  aria-hidden
                  className={styles.monthLabel}
                  style={{ gridColumn: `${entry.index + 1 + headerCol} / -1`, gridRow: 1, justifySelf: columns - entry.index < 3 ? 'end' : 'start' }}
                >
                  <Text role="meta">{entry.label}</Text>
                </span>
              ))}
            </>
          )}
        </div>
      </div>

      {inspectLabel && inspected?.reading && (
        <div className={styles.reading}>
          <NativeSelect aria-label={inspectLabel} value={inspected.key} onChange={event => {
            setActive(null)
            setSelection(event.target.value)
          }}>
            {readings.map(cell => <option key={cell.key} value={cell.key}>{cell.reading.label}</option>)}
          </NativeSelect>
          <Text role="row"><output aria-live="off">{inspected.reading.value}</output></Text>
        </div>
      )}

      {rows.length > 0 && (
        <>
          <span aria-live="polite" className="sr-only">
            {(inspectLabel ? inspected : shown)?.ariaLabel ?? ''}
          </span>
          <ul className="sr-only">
            {rows.flatMap((row) =>
              row.cells
                .filter((cell): cell is HeatGridCell => cell !== null)
                .map((cell) => <li key={cell.key}>{cell.ariaLabel}</li>),
            )}
          </ul>
        </>
      )}
    </div>
  )
}

/**
 * "Less ▢▢▢▢▢ More" under a `HeatGrid` — the ramp's own five steps plus an
 * optional outlined missing-day swatch, so a screen using the grid never has to draw a
 * coloured swatch (background, a border-radius) of its own to explain one.
 */
export const HeatLegend = ({
  className,
  levelTitle,
  showNotScanned = true,
  showUnpriced = false,
  notScannedLabel = 'No record yet',
  leastLabel = 'Less',
  mostLabel = 'More',
}: {
  className?: string
  /** What a level's swatch means, for its `title` — "Level 2 of 4". */
  levelTitle: (level: 0 | 1 | 2 | 3 | 4) => string
  /** Hide the hatch when every slot is a real zero or a real value. */
  showNotScanned?: boolean
  showUnpriced?: boolean
  notScannedLabel?: string
  leastLabel?: string
  mostLabel?: string
}) => (
  <Text role="meta" as="span" className={cn(styles.legend, className)}>
    {leastLabel}
    {([0, 1, 2, 3, 4] as const).map((level) => (
      <span key={level} data-level={level} title={levelTitle(level)} className={styles.swatch} />
    ))}
    {mostLabel}
    {showUnpriced && (
      <>
        <span data-state="unpriced" title="Price unavailable" className={cn(styles.swatch, styles.legendGap)} />
        Price unavailable
      </>
    )}
    {showNotScanned && (
      <>
        <span data-state="not-scanned" title={notScannedLabel} className={cn(styles.swatch, styles.legendGap)} />
        {notScannedLabel}
      </>
    )}
  </Text>
)
