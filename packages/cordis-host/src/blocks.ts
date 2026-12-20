/**
 * `ctx.ui.blocks`: one call for each block a panel is made of.
 *
 * A panel's `data.blocks` is plain JSON, and a plugin may write it by hand.
 * These calls write the same JSON with less to remember — a row of facts from
 * an object, a table from a list of columns and rows, a chart from a list of
 * numbers — and they are the spelling `docs/extending.md` uses. Each returns
 * a block as data; nothing here draws, and nothing is checked until the panel
 * is registered, where a panel marked for the phone is held to the phone's
 * rules (`phone-cards.ts` in the protocol).
 */

/** A block, as a panel's `data.blocks` holds it. JSON, drawn by the desk and, on a phone card, by the phone. */
export interface PanelBlock {
  readonly type: string
  readonly [field: string]: unknown
}

/** A button: one of this plugin's commands, by name and without the slash. */
export interface PanelButton {
  readonly label: string
  readonly command: string
  readonly argument?: string
}

export interface PanelListItem {
  readonly label: string
  readonly hint?: string
  /** Draws a tick, for a list of things to do. */
  readonly done?: boolean
}

export interface PanelTableColumn {
  readonly key: string
  readonly label: string
  /** `end` for numbers, so they line up. */
  readonly align?: 'start' | 'end'
}

export interface PanelTable {
  /** A column's label, used as its key too, or the column in full. */
  readonly columns: readonly (string | PanelTableColumn)[]
  /** A row as cells in column order, or keyed by column. */
  readonly rows: readonly (readonly (string | number)[] | Readonly<Record<string, string | number>>)[]
  readonly caption?: string
}

export interface PanelProgress {
  readonly label: string
  /** 0 to 1, or null while there is no telling. */
  readonly fraction: number | null
  /** The figure beside the label, as the plugin words it ("42%", "3 of 5"). */
  readonly value?: string
}

export interface PanelChart {
  readonly kind: 'line' | 'bar'
  readonly label: string
  /** The series in order: values, or values with a label for their place on the axis. */
  readonly points: readonly (number | { readonly value: number; readonly label?: string })[]
  /** The series said in words ("+4.2%"), beside the label. */
  readonly value?: string
}

export interface PanelMedia {
  /** `artifact:<id>`, one of this plugin's artifacts (`ctx.artifacts`). */
  readonly artifact: string
  /** `image` when absent. */
  readonly kind?: 'image' | 'video'
  /** What an image shows, for a person who cannot see it. */
  readonly alt?: string
  readonly caption?: string
}

export interface PanelBlocks {
  /** A paragraph of Markdown. */
  markdown(text: string): PanelBlock
  /** Facts in two columns: an object's keys and values, in its order, or the entries in full. */
  keyValue(entries: Readonly<Record<string, string | number>> | readonly { readonly label: string; readonly value: string | number }[]): PanelBlock
  /** Rows, each with an optional hint and tick. */
  list(items: readonly (string | PanelListItem)[]): PanelBlock
  /** Columns that line up. A phone shows the first three. */
  table(table: PanelTable): PanelBlock
  /** Buttons, each running one of this plugin's commands. */
  actions(buttons: readonly PanelButton[]): PanelBlock
  /** A bar with its label and a figure. */
  progress(progress: PanelProgress): PanelBlock
  /** One series as a line or as bars. */
  chart(chart: PanelChart): PanelBlock
  /** An image or a video this plugin keeps as an artifact. */
  media(media: PanelMedia): PanelBlock
}

const cell = (value: unknown): string => (typeof value === 'number' ? String(value) : (value as string))

/** Only the fields that are there, so an absent option stays absent in the JSON. */
const present = <T extends Record<string, unknown>>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, one]) => one !== undefined)) as T

const table = ({ columns, rows, caption }: PanelTable): PanelBlock => {
  const full = columns.map((column) => (typeof column === 'string' ? { key: column, label: column } : present({ ...column })))
  return present({
    type: 'table',
    columns: full,
    rows: rows.map((row) => Array.isArray(row)
      ? Object.fromEntries(full.flatMap((column, index) => (index < row.length ? [[column.key, cell(row[index])]] : [])))
      : Object.fromEntries(Object.entries(row).map(([key, value]) => [key, cell(value)]))),
    caption,
  })
}

/** The calls, the same object for every plugin. */
export const PANEL_BLOCKS: PanelBlocks = Object.freeze({
  markdown: (text: string): PanelBlock => ({ type: 'markdown', text }),
  keyValue: (entries: Readonly<Record<string, string | number>> | readonly { readonly label: string; readonly value: string | number }[]): PanelBlock => ({
    type: 'keyValue',
    entries: Array.isArray(entries)
      ? entries.map((entry) => ({ label: entry.label, value: cell(entry.value) }))
      : Object.entries(entries).map(([label, value]) => ({ label, value: cell(value) })),
  }),
  list: (items: readonly (string | PanelListItem)[]): PanelBlock => ({
    type: 'list',
    items: items.map((item) => (typeof item === 'string' ? { label: item } : present({ label: item.label, hint: item.hint, done: typeof item.done === 'boolean' ? item.done : undefined }))),
  }),
  table,
  actions: (buttons: readonly PanelButton[]): PanelBlock => ({
    type: 'actions',
    actions: buttons.map((button) => present({ label: button.label, command: button.command, argument: button.argument })),
  }),
  progress: ({ label, fraction, value }: PanelProgress): PanelBlock => present({ type: 'progress', label, fraction, value }),
  chart: ({ kind, label, points, value }: PanelChart): PanelBlock => present({
    type: 'chart',
    kind,
    label,
    points: points.map((point) => (typeof point === 'number' ? { value: point } : present({ value: point.value, label: point.label }))),
    value,
  }),
  media: ({ artifact, kind, alt, caption }: PanelMedia): PanelBlock =>
    kind === 'video' ? present({ type: 'video', artifact, caption }) : present({ type: 'image', artifact, alt, caption }),
})
