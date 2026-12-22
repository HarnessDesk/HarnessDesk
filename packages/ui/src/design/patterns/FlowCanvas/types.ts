import type { ComponentType, ReactNode } from 'react'
import type { FlowStepState } from '../../../lib/flow-overlay'

/** Presentation only. The caller owns the document, layout and persistence. */
export interface FlowCanvasStep {
  readonly name: string
  readonly kind: 'start' | 'agent' | 'check' | 'person' | 'job' | 'consent' | 'note'
  readonly roleLine?: string
  readonly seatLine?: string
}
export interface FlowCanvasNode<Data extends FlowCanvasStep = FlowCanvasStep> {
  readonly id: string
  /** Accepts { x: box.x, y: box.y } from flow-layout without a second layout. */
  readonly position: { readonly x: number; readonly y: number }
  readonly data: Data
  readonly selected?: boolean
  readonly size?: { readonly width: number; readonly height?: number }
  readonly state?: FlowStepState | 'failed' | 'skipped'
  /** A Run can supply its own state, duration, faces or doing line here. */
  readonly stateSlot?: ReactNode
  /** The step keeps a line of its own under its card; route words stay clear of it. */
  readonly lineBelow?: boolean
}
export interface FlowCanvasEdge {
  readonly id: string
  readonly source: string
  readonly target: string
  readonly label?: string
  readonly kind?: 'rule' | 'attachment'
  readonly selected?: boolean
  readonly state?: 'travelled' | 'future'
  readonly current?: boolean
  readonly loop?: boolean
}
export type FlowCanvasNodeChange =
  | { readonly type: 'select'; readonly id: string; readonly selected: boolean }
  | { readonly type: 'position'; readonly id: string; readonly position: { readonly x: number; readonly y: number }; readonly dragging: boolean }
  | { readonly type: 'remove'; readonly id: string }
export type FlowCanvasEdgeChange =
  | { readonly type: 'select'; readonly id: string; readonly selected: boolean }
  | { readonly type: 'remove'; readonly id: string }
export interface FlowCanvasNodeProps<Data extends FlowCanvasStep = FlowCanvasStep> {
  readonly node: FlowCanvasNode<Data>
  readonly selected: boolean
  readonly readOnly: boolean
}
export interface FlowCanvasProps<Data extends FlowCanvasStep = FlowCanvasStep> {
  readonly nodes: readonly FlowCanvasNode<Data>[]
  readonly edges: readonly FlowCanvasEdge[]
  /** Keep dense configuration controls readable; bounded to 0.05–1. Defaults to 0.05. */
  readonly minZoom?: number
  readonly readOnly?: boolean
  /** A still poster: no selection, panning or zooming; page gestures pass through. */
  readonly inert?: boolean
  /**
   * False keeps a drawing that only illustrates what a form beside it sets out of the Tab order: its steps, links,
   * tools and attribution answer the pointer, and the keyboard goes from the form's last setting to its next one.
   */
  readonly tabStops?: boolean
  /** The ordered shape editor can arrange existing steps, but cannot change the graph. */
  readonly positionOnly?: boolean
  /** Keep the attribution below the diagram in a dedicated strip. */
  readonly attributionBelow?: boolean
  /** Posters keep the plan and attribution, without navigation tools or a minimap. */
  readonly showControls?: boolean
  readonly title?: ReactNode
  readonly actions?: ReactNode
  readonly label?: string
  readonly className?: string
  readonly NodeComponent?: ComponentType<FlowCanvasNodeProps<Data>>
  readonly onNodesChange?: (changes: readonly FlowCanvasNodeChange[]) => void
  readonly onEdgesChange?: (changes: readonly FlowCanvasEdgeChange[]) => void
  readonly onConnect?: (connection: { readonly source: string; readonly target: string }) => void
  readonly onSelectionChange?: (selection: { readonly nodes: readonly string[]; readonly edges: readonly string[] }) => void
}
