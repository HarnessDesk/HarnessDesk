import { useId, useLayoutEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'

import { FLOW_DRAWING_EDGE, FLOW_STACK_INSET, FLOW_STACK_RISE, flowDrawing, flowWordSize, type FlowDrawnEdge } from '../../lib/flow-drawing'
import type { FlowPoint } from '../../lib/flow-layout'
import type { FlowModel } from '../../lib/flow-model'
import { FlowBaton } from '../ui/flow-step'
import styles from './FlowDrawing.module.css'

/** The corner a line turns with, or less where a run is too short for it. */
const CORNER = 8

const pathOf = (points: readonly FlowPoint[]): string => points.map((point, index) => {
  const before = points[index - 1], after = points[index + 1]
  if (!before) return `M${point.x} ${point.y}`
  if (!after) return `L${point.x} ${point.y}`
  const toward = (end: FlowPoint): string => {
    const length = Math.abs(end.x - point.x) + Math.abs(end.y - point.y), turn = Math.min(CORNER, length / 2)
    return `${point.x + Math.sign(end.x - point.x) * turn} ${point.y + Math.sign(end.y - point.y) * turn}`
  }
  return `L${toward(before)}Q${point.x} ${point.y} ${toward(after)}`
}).join('')

/** The arrow's head at the end of a line, along its last run. */
const headOf = (points: readonly FlowPoint[]): string => {
  const end = points.at(-1)!, from = points.at(-2) ?? end
  const dx = Math.sign(end.x - from.x), dy = Math.sign(end.y - from.y)
  const wing = (side: 1 | -1): string => `${end.x - dx * 5 - dy * 4 * side} ${end.y - dy * 5 - dx * 4 * side}`
  return `M${wing(1)}L${end.x} ${end.y}L${wing(-1)}`
}

/** The whole sheet but for one word, so the light that runs along a line goes behind what the line says. */
const around = (width: number, height: number, word: FlowDrawnEdge['word']): string | undefined =>
  word ? `path(evenodd, "M-20 -20H${width + 20}V${height + 20}H-20ZM${word.x - word.w / 2} ${word.y - word.h / 2}h${word.w}v${word.h}h${-word.w}Z")` : undefined

/** The pane's width before the first paint, and again whenever it changes. A pane with no width yet, or a hidden one, keeps the last it had. */
const usePaneWidth = (): readonly [(box: HTMLDivElement | null) => void, number | null] => {
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    if (!box) return
    const read = (next: number): void => setWidth(last => (next > 0 ? Math.floor(next) : last ?? Infinity))
    read(box.getBoundingClientRect().width)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => {
      const entry = entries.find(one => one.target === box)
      if (entry) read(entry.contentRect.width)
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [box])
  return [setBox, width]
}

export interface FlowDrawingLine {
  /** In a Run: whether this line was taken, and how often a loop went round. */
  readonly state?: 'travelled' | 'future'
  readonly count?: number
  /** Only the outcomes that took a line two rules share. */
  readonly word?: string
  readonly current?: boolean
  readonly selected?: boolean
  readonly label: string
}

/** A Flow at reading size: DOM cards over one drawing of lines, folded to the width it has. It never scales, pans or scrolls the page. */
export const FlowDrawing = ({ model, label, node, line, onSelectLine, inert = false, tabStops = true }: {
  readonly model: FlowModel
  readonly label: string
  readonly node: (id: string) => ReactNode
  readonly line: (edge: FlowDrawnEdge) => FlowDrawingLine
  readonly onSelectLine?: (edge: FlowDrawnEdge) => void
  readonly inert?: boolean
  readonly tabStops?: boolean
}) => {
  const [ref, width] = usePaneWidth()
  const cut = useId()
  const drawing = useMemo(() => (width === null ? null : flowDrawing(model, width)), [model, width])
  const lines = drawing?.edges.map(edge => {
    const run = line(edge), text = `${run.word || edge.word?.text || ''}${run.count && run.count > 1 && edge.kind === 'loop' ? ` ×${run.count}` : ''}`
    // The room is the longest the word can grow to; the line opens only for what it says now.
    const said = edge.word && { ...edge.word, text, w: Math.min(edge.word.w, flowWordSize(text).w) }
    return { edge, path: pathOf(edge.points), ...run, said }
  }) ?? []
  const baton = lines.find(one => one.current)
  const press = (event: KeyboardEvent, edge: FlowDrawnEdge): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    onSelectLine?.(edge)
  }
  return <div ref={ref} data-slot="flow-drawing" role="group" aria-label={label} data-wide={(drawing && width !== null && drawing.width > width) || undefined} inert={inert || undefined} className={styles.drawing}>
    {drawing && <div className={styles.sheet} style={{ width: drawing.width, height: drawing.height }}>
      <svg className={styles.lines} width={drawing.width} height={drawing.height} aria-hidden={onSelectLine ? undefined : true}>
        {/* Every line stops short of a word, so words need no plate and stand on any ground. */}
        <mask id={cut} maskUnits="userSpaceOnUse" x="0" y="0" width={drawing.width} height={drawing.height + FLOW_DRAWING_EDGE}>
          <rect width={drawing.width} height={drawing.height + FLOW_DRAWING_EDGE} fill="white" />
          {lines.map(({ edge, said }) => said && <rect key={edge.id} x={said.x - said.w / 2} y={said.y - said.h / 2} width={said.w} height={said.h} fill="black" />)}
        </mask>
        <g mask={`url(#${cut})`}>
          {lines.map(({ edge, path, state, current, selected }) => <g key={edge.id} data-flow-line={edge.id} data-kind={edge.kind} data-state={state}
            data-current={current || undefined} data-selected={selected || undefined} className={styles.line}>
            <path d={path} />
            <path d={headOf(edge.points)} data-head="" />
          </g>)}
        </g>
        {onSelectLine && lines.map(({ edge, path, label, selected }) => <path key={edge.id} d={path} data-flow-edge-id={edge.id} className={styles.press}
          role="button" aria-label={label} aria-pressed={selected ?? false} tabIndex={tabStops ? 0 : -1} onClick={() => onSelectLine(edge)} onKeyDown={event => press(event, edge)} />)}
      </svg>
      {baton && <div className={styles.lines} style={{ clipPath: around(drawing.width, drawing.height, baton.said) }}><FlowBaton path={baton.path} /></div>}
      {drawing.nodes.map(({ id, box, fan }) => <div key={id} data-flow-node={id} className={styles.node} style={{ left: box.x, top: box.y, width: box.w, height: box.h }}>
        {/* The cards behind the front one, farthest first, so a count reads without a number. */}
        {Array.from({ length: fan }, (_, index) => fan - index).map(depth => <span key={depth} aria-hidden="true" data-behind="" className={styles.behind}
          style={{ left: depth * FLOW_STACK_INSET, right: depth * FLOW_STACK_INSET, top: -depth * FLOW_STACK_RISE }} />)}
        {node(id)}
      </div>)}
      {lines.map(({ edge, said, state, current }) => said && <span key={edge.id} data-slot="flow-word" data-state={state} data-current={current || undefined} className={styles.word}
        title={edge.word?.text} style={{ left: said.x, top: said.y, width: said.w, height: said.h }}>
        <span>{said.text}</span>
      </span>)}
    </div>}
  </div>
}
