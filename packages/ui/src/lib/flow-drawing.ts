import { analyseFlow, FLOW_CARD_H, FLOW_CARD_W, placedFlow, type FlowBox, type FlowEdgeKind, type FlowPoint } from './flow-layout'
import type { FlowModel } from './flow-model'

/**
 * A Flow drawn at reading size: every step a small card at 100%, the road
 * folded onto as many lines as the pane needs, and each rule one line of flat
 * and upright runs with room for its word. Pure numbers, like `flow-layout`,
 * which keeps the older single road for the canvases whose cards hold
 * controls of their own.
 *
 * Three rules make a big Flow read like a small one:
 * - a drawing never shrinks: a road that runs out of width starts a new line;
 * - a way back runs under the cards, never through or around them;
 * - a word is drawn only where a step has a choice. With one way out it would
 *   say what the line already does, and the Rules list still says it.
 */

export const FLOW_STEP_GAP = 40
/** What a working step's ring needs outside its card, so nothing cuts it. A drawing that fits its pane needs none on the right or below: nothing cuts it there. */
export const FLOW_DRAWING_EDGE = 4
/** How far a card behind the front one shows above it, and how far it is drawn in. */
export const FLOW_STACK_RISE = 6
export const FLOW_STACK_INSET = 8
export const FLOW_WORD_MAX = 184

const CARD_MIN = 164
/** Three steps fill the page's column. */
const CARD_MAX = 256
/** A Flow on several lines takes the whole pane, so each full line ends where the page does. */
const CARD_FOLDED = 288
/** One card to a line leaves the rest of the pane to the ways back. */
const CARD_ALONE = 216
const FAN_MOST = 2
/** Between a card and the first line past it, and between two such lines. */
const LANE_FIRST = 22
const LANE = 24
/** From the last line down to the next card: an arrow's length. */
const LANE_LAST = 26
const ROW_GAP_LEAST = 52
const WORD_CHAR = 6.1
const WORD_PAD = 12
const WORD_LINE = 18
/** What a loop's `×2` adds: kept clear from the start, so a Run's drawing does not move when it goes round again. */
const WORD_COUNT = 20
/** Lines keep this far off a card they are not joined to. */
const CLEAR = 10
/** Upright lines beside a card: the gap between two cards holds three, the open side of a single column more. */
const LANES_BESIDE = 3
const LANES_OPEN = 5
/** While routing, every gap offers this many lines; the unused ones are taken out after. */
const LANES = 6
const OPEN_GAP = LANE_FIRST + LANE * (LANES - 1) + LANE_LAST

type Side = 'l' | 'r' | 't' | 'b'

export interface FlowDrawnNode { readonly id: string; readonly box: FlowBox; readonly fan: number }
/** A rule's word: `x`/`y` are its centre, on its own line. */
export interface FlowDrawnWord extends FlowPoint { readonly text: string; readonly w: number; readonly h: number }
export interface FlowDrawnEdge {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly rules: readonly string[]
  readonly kind: FlowEdgeKind
  /** Card edge to card edge, every run flat or upright. */
  readonly points: readonly FlowPoint[]
  readonly word: FlowDrawnWord | null
}
export interface FlowDrawing {
  readonly width: number
  readonly height: number
  readonly nodes: readonly FlowDrawnNode[]
  readonly edges: readonly FlowDrawnEdge[]
}

/** An outcome is an id (`request-changes`); on a line it is words. */
const readable = (word: string): string => word.replace(/(?<=\w)[-_](?=\w)/g, ' ')

export const flowWordSize = (text: string): { readonly w: number; readonly h: number } => {
  const natural = Math.ceil(text.length * WORD_CHAR) + WORD_PAD
  return natural <= FLOW_WORD_MAX ? { w: natural, h: WORD_LINE } : { w: FLOW_WORD_MAX, h: WORD_LINE * 2 }
}

const rightOf = (box: FlowBox): number => box.x + box.w
const bottomOf = (box: FlowBox): number => box.y + box.h
const midX = (box: FlowBox): number => box.x + box.w / 2
const midY = (box: FlowBox): number => box.y + box.h / 2
const stacked = (node: FlowDrawnNode): FlowBox => ({ ...node.box, y: node.box.y - node.fan * FLOW_STACK_RISE, h: node.box.h + node.fan * FLOW_STACK_RISE })
const meets = (a: FlowBox, b: FlowBox, by = 0): boolean => a.x - by < rightOf(b) && b.x < rightOf(a) + by && a.y - by < bottomOf(b) && b.y < bottomOf(a) + by

interface Arranged { readonly nodes: FlowDrawnNode[]; readonly rows: readonly number[] | null }

/**
 * The steps no rule leads to from the road, each with what follows it. They
 * are still in the Flow, so they carry on where the road ends: with room on
 * its last line they stand there, with no line drawn to them. What else hangs
 * off one of them is left out, and goes under it as it does on the road.
 */
const unreached = (shape: ReturnType<typeof analyseFlow>, road: readonly string[]): readonly string[] => {
  const known = new Set<string>()
  const reach = (id: string): void => {
    if (known.has(id)) return
    known.add(id)
    for (const link of shape.out.get(id)!) if (!link.back) reach(link.to)
  }
  road.forEach(reach)
  const starts = shape.order.filter(id => shape.into.get(id)!.every(link => link.back))
  return [...starts, ...shape.order].flatMap(first => {
    const chain: string[] = []
    for (let id: string | undefined = first; id !== undefined && !known.has(id);) {
      known.add(id)
      chain.push(id)
      id = shape.out.get(id)!.find(link => !link.back && !known.has(link.to))?.to
    }
    for (const id of chain) for (const link of shape.out.get(id)!) if (!link.back) reach(link.to)
    return chain
  })
}

/** The road along lines as wide as the pane, and what hangs off it on the row under its own line. */
const arrange = (model: FlowModel, shape: ReturnType<typeof analyseFlow>, words: ReadonlyMap<string, string>, room: number, caps?: readonly number[]): Arranged => {
  const fanOf = (id: string): number => Math.min(Math.max(0, (model.steps.find(step => step.id === id)?.count ?? 1) - 1), FAN_MOST)
  const gapAfter = (from: string, to: string | undefined): number => {
    const link = shape.out.get(from)!.find(one => one.to === to && one.kind === 'forward')
    const text = link && words.get(`${link.from}>${link.to}`)
    if (!text) return FLOW_STEP_GAP
    // What else arrives at the next card comes up through this gap, beside the word and not under it.
    const joining = Math.min(LANES_BESIDE - 1, shape.into.get(to!)!.filter(one => !one.back && one.from !== from).length)
    return Math.max(FLOW_STEP_GAP, flowWordSize(text).w + 2 * CLEAR + joining * LANE)
  }
  const fits = (road: readonly string[], from: number, most = Infinity): number => {
    let used = CARD_MIN, count = 1
    while (from + count < road.length) {
      used += gapAfter(road[from + count - 1]!, road[from + count]) + CARD_MIN
      if (used > room || count >= most) break
      count += 1
    }
    return count
  }
  // A closing person stays at the end of the road while the line has room, and waits under the last step when it has not.
  const whole = shape.closing === null ? shape.main : [...shape.main, shape.closing]
  const reached = shape.closing !== null && fits(whole, 0) < whole.length && fits(shape.main, 0) >= shape.main.length ? shape.main : whole
  const road = [...reached, ...unreached(shape, whole)]
  const lines: string[][] = []
  for (let at = 0; at < road.length;) {
    const count = fits(road, at, caps?.[lines.length])
    lines.push(road.slice(at, at + count))
    at += count
  }
  const gapsOf = (line: readonly string[]): number => line.slice(0, -1).reduce((sum, id, index) => sum + gapAfter(id, line[index + 1]), 0)
  // Every card is as wide as the fullest line lets it be, so that line ends where the page does.
  const widest = lines.every(line => line.length === 1) && road.length > 1 ? CARD_ALONE : lines.length > 1 ? CARD_FOLDED : CARD_MAX
  const width = !Number.isFinite(room) ? FLOW_CARD_W
    : Math.floor(Math.max(CARD_MIN, Math.min(widest, ...lines.map(line => (room - gapsOf(line)) / line.length))))
  // Cards are whole pixels wide, so the fullest line can end a pixel or three short. Its gaps take those up, and every
  // line opens them at the same places, so what stands in one column stays in one column.
  const [short, most] = lines.map(line => [Math.floor(room - gapsOf(line)) - width * line.length, line.length] as const)
    .reduce((a, b) => (b[0] < a[0] ? b : a), [Infinity, 0] as const)
  const opened = (index: number): number => (short < most ? Math.min(index, Math.max(0, short)) : 0)

  const place = new Map<string, { x: number; row: number }>()
  const taken = (x: number, row: number): boolean => [...place.values()].some(one => one.row === row && Math.abs(one.x - x) < width + FLOW_STEP_GAP / 2)
  const pending = new Set(model.steps.map(step => step.id).filter(id => !road.includes(id)))
  let row = 0
  for (const line of lines) {
    const xs: number[] = []
    line.forEach((id, index) => { xs.push(index === 0 ? 0 : xs[index - 1]! + width + gapAfter(line[index - 1]!, id) + opened(index) - opened(index - 1)) })
    // A line shorter than the last one may share the row of what hangs at the far end of it.
    while (row > 0 && ![...place.values()].some(one => one.row === row - 1 && one.x < xs.at(-1)! + width + FLOW_STEP_GAP)) row -= 1
    line.forEach((id, index) => { place.set(id, { x: xs[index]!, row }) })
    // Whatever hangs off a step of this line goes under it, and what hangs off that goes under that.
    for (let moved = true; moved;) {
      moved = false
      for (const id of shape.order) {
        if (!pending.has(id)) continue
        const from = shape.into.get(id)!.find(link => !link.back && place.has(link.from))?.from
        if (from === undefined) continue
        const source = place.get(from)!
        const back = shape.out.get(id)!.find(link => link.to !== from && link.to !== id && place.get(link.to)?.row === source.row)?.to
        const wanted = back === undefined ? source.x : (source.x + place.get(back)!.x) / 2
        let put: { x: number; row: number } | undefined
        for (let under = source.row + 1; !put; under += 1) {
          for (const shift of [0, 1, -1, 2, -2, 3, 4]) {
            const at = wanted + shift * (width + FLOW_STEP_GAP)
            if (at < 0 || (Number.isFinite(room) && at + width > Math.max(room, width)) || taken(at, under)) continue
            put = { x: at, row: under }
            break
          }
        }
        place.set(id, put)
        pending.delete(id)
        moved = true
      }
    }
    row = Math.max(...[...place.values()].map(one => one.row)) + 1
  }
  // One step fewer on a line sometimes lets it share a row with what hangs beside it.
  const least = Math.max(...[...place.values()].map(one => one.row)) + 1
  if (!caps && least > 2) for (const [index, line] of lines.entries()) {
    if (line.length < 3) continue
    const other = arrange(model, shape, words, room, lines.map((one, at) => (at === index ? one.length - 1 : Infinity)))
    if (other.rows!.length < least) return other
  }
  const rows: number[] = []
  for (const one of place.values()) rows[one.row] = one.row * (FLOW_CARD_H + OPEN_GAP) + OPEN_GAP
  return {
    rows,
    nodes: model.steps.map(step => {
      const at = place.get(step.id)!
      return { id: step.id, box: { x: Math.round(at.x), y: rows[at.row]!, w: width, h: FLOW_CARD_H }, fan: fanOf(step.id) }
    }),
  }
}

/** Where the file put them, drawn closer together when the pane is narrower than its author's was and the cards still stand apart. */
const authoredNodes = (model: FlowModel, room: number): Arranged => {
  const boxes = placedFlow(model)
  const farthest = Math.max(...[...boxes.values()].map(box => box.x))
  const nearest = Math.min(...[...boxes.values()].map(box => box.x))
  const share = farthest > nearest && Number.isFinite(room) ? Math.min(1, Math.max(0, room - FLOW_CARD_W) / (farthest - nearest)) : 1
  const drawn = (by: number): FlowDrawnNode[] => model.steps.map(step => {
    const box = boxes.get(step.id)!
    return { id: step.id, box: { ...box, x: Math.round((box.x - nearest) * by) }, fan: Math.min(Math.max(0, step.count - 1), FAN_MOST) }
  })
  const close = drawn(share)
  const apart = close.every((one, index) => close.slice(index + 1).every(other => !meets(one.box, other.box, FLOW_STEP_GAP / 2)))
  return { rows: null, nodes: apart ? close : drawn(1) }
}

// ── lines ───────────────────────────────────────────────────────────────────

interface Port { readonly side: Side; readonly at: FlowPoint; readonly cost: number }
const OUT: Readonly<Record<FlowEdgeKind, Readonly<Record<Side, number>>>> = { forward: { r: 0, t: 40, b: 40, l: 260 }, loop: { b: 0, t: 40, l: 160, r: 60 } }
const IN: Readonly<Record<FlowEdgeKind, Readonly<Record<Side, number>>>> = { forward: { l: 0, t: 30, b: 90, r: 260 }, loop: { b: 0, t: 40, r: 160, l: 60 } }
const BEND = 60
const CROSS = 70
const SHARE = 900
const OFF_CENTRE = 0.15
const PORT_USED = 260
/** Two lines on one side of a card stand at least this far apart. */
const PORT_APART = 18
/** How much of a card's top and bottom, from either corner, no line touches. */
const PORT_INSET = 0.15

const reachOf = (box: FlowBox): readonly [number, number] => [box.x + box.w * PORT_INSET, rightOf(box) - box.w * PORT_INSET]

const portsOf = (node: FlowDrawnNode, costs: Readonly<Record<Side, number>>, xs: readonly number[]): Port[] => {
  const { box } = node, [near, far] = reachOf(box)
  const flat = xs.filter(x => x >= near && x <= far).map(x => ({ x, cost: Math.abs(x - midX(box)) * OFF_CENTRE }))
  const upright = [0, -18, 18].map(shift => ({ y: midY(box) + shift, cost: Math.abs(shift) * OFF_CENTRE * 5 }))
  return [
    ...flat.map(one => ({ side: 'b' as const, at: { x: one.x, y: bottomOf(box) }, cost: costs.b + one.cost })),
    ...flat.map(one => ({ side: 't' as const, at: { x: one.x, y: stacked(node).y }, cost: costs.t + one.cost })),
    ...upright.map(one => ({ side: 'r' as const, at: { x: rightOf(box), y: one.y }, cost: costs.r + one.cost })),
    ...upright.map(one => ({ side: 'l' as const, at: { x: box.x, y: one.y }, cost: costs.l + one.cost })),
  ]
}

/** Directions as the search counts them: right, down, left, up. */
const HEADING: Readonly<Record<Side, number>> = { r: 0, b: 1, l: 2, t: 3 }
const STEP = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const

/** The last of a sorted list that is not past `most`, or -1. */
const lastAt = (values: readonly number[], most: number): number => values.filter(value => value <= most).length - 1

const sorted = (values: Iterable<number>): number[] => [...new Set(values)].sort((a, b) => a - b)

type WordSize = { readonly w: number; readonly h: number }

/** Where a word on an upright line stands: centred on it, or pushed in from the pane's edge while the line still runs behind it. */
const wordInside = (x: number, w: number, room: number): number => {
  const inside = Math.max(w / 2, Math.min(room - w / 2, x))
  return Math.abs(inside - x) <= w / 2 - CLEAR ? inside : x
}

/** Whether some run of a line has room for its word, clear of the cards and of the line's own corners. */
const hasRoom = (points: readonly FlowPoint[], size: WordSize, cards: readonly FlowBox[], room: number): boolean => points.slice(1).some((b, index) => {
  const a = points[index]!, flat = a.y === b.y
  // On a line with corners a word belongs on the flat run; beside an upright one it hides what passes there.
  if (!flat && points.length > 2) return false
  if (Math.abs(flat ? b.x - a.x : b.y - a.y) < (flat ? size.w : size.h) + CLEAR) return false
  return [0.5, 0.3, 0.7].some(share => {
    const x = flat ? a.x + (b.x - a.x) * share : wordInside(a.x, size.w, room), y = a.y + (b.y - a.y) * share
    return x - size.w / 2 >= 0 && x + size.w / 2 <= room && !cards.some(card => meets(card, { x: x - size.w / 2, y: y - size.h / 2, w: size.w, h: size.h }, 2))
  })
})

/** The cheapest road of flat and upright runs between two cards: short, few corners, clear of every card and of the lines already drawn. */
const router = (nodes: readonly FlowDrawnNode[], links: readonly { readonly from: string; readonly to: string }[], rows: readonly number[] | null, room: number) => {
  const widest = Number.isFinite(room) ? room : Math.max(...nodes.map(node => rightOf(node.box))) + FLOW_STEP_GAP
  // Two joined cards that overlap get a place both can be reached at, so the line between them is straight.
  const shared = links.flatMap(({ from, to }) => {
    const [a, b] = [from, to].map(id => reachOf(nodes.find(node => node.id === id)!.box)) as [readonly [number, number], readonly [number, number]]
    const near = Math.max(a[0], b[0]), far = Math.min(a[1], b[1])
    return near <= far && from !== to ? [Math.round((near + far) / 2)] : []
  })
  const alone = rows !== null && rows.length === nodes.length
  const beside = Array.from({ length: alone ? LANES_OPEN : LANES_BESIDE }, (_, lane) => FLOW_STEP_GAP / 2 + lane * LANE)
  const xs = sorted([...shared, ...nodes.flatMap(({ box }) => [0.3, 0.5, 0.7].map(share => Math.round(box.x + box.w * share))
    .concat(box.x - FLOW_STEP_GAP / 2, beside.map(lane => rightOf(box) + lane)))]
    .filter(x => rows === null || (x >= 0 && x <= widest)))
  const lanesUnder = (from: number): number[] => Array.from({ length: LANES }, (_, lane) => from + LANE_FIRST + lane * LANE)
  const lanes = rows ? [...lanesUnder(rows[0]! - OPEN_GAP), ...rows.flatMap(top => lanesUnder(top + FLOW_CARD_H))]
    : nodes.flatMap(node => [...lanesUnder(bottomOf(node.box)).slice(0, 3), ...[0, 1, 2].map(lane => stacked(node).y - LANE_FIRST - lane * LANE)])
  const ys = sorted([...lanes, ...nodes.flatMap(({ box }) => [midY(box), midY(box) - 18, midY(box) + 18])])
  const w = xs.length, h = ys.length
  const cards = nodes.map(node => ({ id: node.id, box: stacked(node) }))
  const hits = (ax: number, ay: number, bx: number, by: number, except?: string): boolean => cards.some(card => card.id !== except
    && Math.max(ax, bx) > card.box.x - CLEAR && Math.min(ax, bx) < rightOf(card.box) + CLEAR
    && Math.max(ay, by) > card.box.y - CLEAR && Math.min(ay, by) < bottomOf(card.box) + CLEAR)
  /** What each run of the grid costs beyond its length: never through a card, dearly along another line, a little across one. */
  const flat = new Float64Array(w * h), upright = new Float64Array(w * h)
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    if (x + 1 < w) flat[y * w + x] = hits(xs[x]!, ys[y]!, xs[x + 1]!, ys[y]!) ? Infinity : 0
    if (y + 1 < h) upright[y * w + x] = hits(xs[x]!, ys[y]!, xs[x]!, ys[y + 1]!) ? Infinity : 0
  }
  const usedPorts: { readonly id: string; readonly port: Port }[] = []
  const crowded = (id: string, port: Port): number => (usedPorts.some(used => used.id === id && used.port.side === port.side
    && Math.abs(used.port.at.x - port.at.x) + Math.abs(used.port.at.y - port.at.y) < PORT_APART) ? PORT_USED : 0)
  const occupy = (points: readonly FlowPoint[]): void => {
    for (let index = 1; index < points.length; index += 1) {
      const a = points[index - 1]!, b = points[index]!
      const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x), top = Math.min(a.y, b.y), low = Math.max(a.y, b.y)
      for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
        const px = xs[x]!, py = ys[y]!
        if (x + 1 < w) {
          if (a.y === b.y) { if (Math.abs(py - a.y) < CLEAR && px < right && xs[x + 1]! > left) flat[y * w + x]! += SHARE }
          else if (px < a.x && xs[x + 1]! >= a.x && py > top && py < low) flat[y * w + x]! += CROSS
        }
        if (y + 1 < h) {
          if (a.x === b.x) { if (Math.abs(px - a.x) < CLEAR && py < low && ys[y + 1]! > top) upright[y * w + x]! += SHARE }
          else if (py < a.y && ys[y + 1]! >= a.y && px > left && px < right) upright[y * w + x]! += CROSS
        }
      }
    }
  }
  /** The first point of the grid straight out of a port, or null when a card stands in the way. */
  const landing = (id: string, port: Port): number | null => {
    const heading = HEADING[port.side], [dx, dy] = STEP[heading]!
    if (dx === 0) {
      const x = xs.indexOf(port.at.x)
      const y = dy > 0 ? ys.findIndex(value => value >= port.at.y + CLEAR) : lastAt(ys, port.at.y - CLEAR)
      return x < 0 || y < 0 || hits(port.at.x, port.at.y, port.at.x, ys[y]!, id) ? null : y * w + x
    }
    const y = ys.indexOf(port.at.y)
    const x = dx > 0 ? xs.findIndex(value => value >= port.at.x + CLEAR) : lastAt(xs, port.at.x - CLEAR)
    return x < 0 || y < 0 || hits(port.at.x, port.at.y, xs[x]!, port.at.y, id) ? null : y * w + x
  }
  /** `flanks` false: only by the top or the bottom of both cards, where the gap beside them is too narrow for a word. */
  const search = (from: FlowDrawnNode, to: FlowDrawnNode, kind: FlowEdgeKind, flanks: boolean): { readonly points: FlowPoint[]; readonly take: () => void } => {
    const best = new Float64Array(w * h * 4).fill(Infinity)
    const came = new Int32Array(w * h * 4).fill(-1)
    const starts = new Map<number, Port>(), ends = new Map<number, { port: Port; cost: number }>()
    // A small binary heap: the grid of a big Flow is a few thousand points.
    const heap: Array<readonly [number, number]> = []
    const push = (cost: number, state: number): void => {
      let at = heap.push([cost, state]) - 1
      while (at > 0) {
        const parent = (at - 1) >> 1
        if (heap[parent]![0] <= cost) break
        heap[at] = heap[parent]!
        at = parent
      }
      heap[at] = [cost, state]
    }
    const pop = (): readonly [number, number] => {
      const top = heap[0]!, last = heap.pop()!
      if (heap.length > 0) {
        let at = 0
        for (;;) {
          let child = at * 2 + 1
          if (child >= heap.length) break
          if (child + 1 < heap.length && heap[child + 1]![0] < heap[child]![0]) child += 1
          if (heap[child]![0] >= last[0]) break
          heap[at] = heap[child]!
          at = child
        }
        heap[at] = last
      }
      return top
    }
    const distance = (point: number, port: Port): number => Math.abs(xs[point % w]! - port.at.x) + Math.abs(ys[Math.floor(point / w)]! - port.at.y)
    const self = from.id === to.id
    const open = (port: Port): boolean => flanks || port.side === 't' || port.side === 'b'
    // A line back along its own row runs under the cards, whatever the rule behind it is called.
    const way: FlowEdgeKind = kind === 'forward' && from.box.y === to.box.y && to.box.x < from.box.x ? 'loop' : kind
    for (const port of portsOf(from, OUT[way], xs).filter(open)) {
      if (self && (port.side !== 'b' || port.at.x < midX(from.box) + 1)) continue
      const point = landing(from.id, port)
      if (point === null) continue
      const cost = port.cost + distance(point, port) + crowded(from.id, port)
      const state = point * 4 + HEADING[port.side]
      if (cost < best[state]!) { best[state] = cost; starts.set(state, port); push(cost, state) }
    }
    for (const port of portsOf(to, IN[way], xs).filter(open)) {
      if (self && (port.side !== 'b' || port.at.x > midX(to.box) - 1)) continue
      const point = landing(to.id, port)
      if (point === null) continue
      const cost = port.cost + distance(point, port) + crowded(to.id, port)
      const state = point * 4 + (HEADING[port.side] + 2) % 4
      if (cost < (ends.get(state)?.cost ?? Infinity)) ends.set(state, { port, cost })
    }
    let final = -1, finalCost = Infinity
    while (heap.length > 0) {
      const [cost, state] = pop()
      if (cost >= finalCost) break
      if (cost > best[state]!) continue
      const point = state >> 2, heading = state & 3
      for (let turn = 0; turn < 4; turn += 1) {
        const end = ends.get(point * 4 + turn)
        if (!end || (turn + 2) % 4 === heading) continue
        const whole = cost + end.cost + (turn === heading ? 0 : BEND)
        if (whole < finalCost) { finalCost = whole; final = state; came[state] = came[state]!; ends.set(-1, end) }
      }
      const x = point % w, y = Math.floor(point / w)
      for (let turn = 0; turn < 4; turn += 1) {
        if ((turn + 2) % 4 === heading) continue
        const [dx, dy] = STEP[turn]!
        const nx = x + dx, ny = y + dy
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
        const extra = dx !== 0 ? flat[y * w + Math.min(x, nx)]! : upright[Math.min(y, ny) * w + x]!
        if (extra === Infinity) continue
        const next = (ny * w + nx) * 4 + turn
        const reached = cost + Math.abs(xs[nx]! - xs[x]!) + Math.abs(ys[ny]! - ys[y]!) + extra + (turn === heading ? 0 : BEND)
        if (reached < best[next]!) { best[next] = reached; came[next] = state; starts.delete(next); push(reached, next) }
      }
    }
    const goal = ends.get(-1)?.port
    if (final < 0 || !goal) {
      // Cards an author stacked on one another can leave no road; a plain line still says the two are joined.
      return { points: [{ x: midX(from.box), y: midY(from.box) }, { x: midX(from.box), y: midY(to.box) }, { x: midX(to.box), y: midY(to.box) }], take: () => {} }
    }
    const trail: FlowPoint[] = [goal.at]
    let at = final
    for (; at >= 0; at = came[at]!) {
      const point = at >> 2
      trail.push({ x: xs[point % w]!, y: ys[Math.floor(point / w)]! })
      if (starts.has(at) && came[at]! < 0) break
    }
    const start = starts.get(at)!
    trail.push(start.at)
    const points = trail.reverse().filter((point, index, all) => {
      const before = all[index - 1], after = all[index + 1]
      return !before || !after || !((before.x === point.x && point.x === after.x) || (before.y === point.y && point.y === after.y))
    })
    return { points, take: () => {
      usedPorts.push({ id: from.id, port: start }, { id: to.id, port: goal })
      occupy(points)
    } }
  }
  return (from: FlowDrawnNode, to: FlowDrawnNode, kind: FlowEdgeKind, word: WordSize | null): FlowPoint[] => {
    let found = search(from, to, kind, true)
    const boxes = cards.map(card => card.box)
    if (word && !hasRoom(found.points, word, boxes, widest)) {
      const around = search(from, to, kind, false)
      if (hasRoom(around.points, word, boxes, widest)) found = around
    }
    found.take()
    return found.points
  }
}

/** Close every gap to the lines it really holds, keeping their order: nothing crosses that did not before. */
const settle = (nodes: readonly FlowDrawnNode[], routes: readonly FlowPoint[][], rows: readonly number[], tall: ReadonlySet<number>, roomy: ReadonlySet<number>): ((y: number) => number) => {
  const flats = sorted(routes.flatMap(points => points.slice(1).flatMap((point, index) => (point.y === points[index]!.y ? [point.y] : []))))
  const knots: Array<readonly [number, number]> = []
  let y = 0
  for (let gap = 0; gap <= rows.length; gap += 1) {
    const top = gap === 0 ? -Infinity : rows[gap - 1]! + FLOW_CARD_H
    const next = gap === rows.length ? Infinity : rows[gap]!
    const used = flats.filter(value => value > top && value < next)
    const stack = gap === rows.length ? 0 : FLOW_STACK_RISE * Math.max(0, ...nodes.filter(node => node.box.y === next).map(node => node.fan))
    if (gap > 0) knots.push([top, y])
    let at = y
    used.forEach((value, index) => {
      at += index === 0 ? gap === 0 ? 0 : LANE_FIRST : tall.has(value) || tall.has(used[index - 1]!) ? LANE + WORD_LINE / 2 : LANE
      knots.push([value, at])
    })
    if (gap === rows.length) break
    const height = (used.length > 0 ? at - y + LANE_LAST : gap === 0 ? 0 : ROW_GAP_LEAST) + (roomy.has(gap) ? WORD_LINE : 0)
    y += height + stack
    knots.push([next, y])
    y += FLOW_CARD_H
  }
  return (value: number): number => {
    const after = knots.findIndex(([from]) => from >= value)
    if (after < 0) return knots.at(-1)![1] + value - knots.at(-1)![0]
    const [to, toY] = knots[after]!
    if (to === value || after === 0) return toY + value - to
    const [from, fromY] = knots[after - 1]!
    return fromY + (value - from) * (toY - fromY) / (to - from)
  }
}

/** A word sits on its own line, at the middle of the run with the most room; `score` counts what it would cover. */
const wordSpot = (points: readonly FlowPoint[], size: WordSize, room: number, score: (box: FlowBox) => number): FlowPoint => {
  const places: { at: FlowPoint; cost: number }[] = []
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]!, b = points[index]!
    const flat = a.y === b.y, length = Math.abs(flat ? b.x - a.x : b.y - a.y)
    const short = length < (flat ? size.w : size.h) + CLEAR
    const stops = Math.max(2, Math.floor(length / 8))
    for (let stop = 1; stop < stops; stop += 1) {
      const share = stop / stops
      places.push({ at: { x: flat ? a.x + (b.x - a.x) * share : wordInside(a.x, size.w, room), y: a.y + (b.y - a.y) * share }, cost: (flat ? 0 : 8) + Math.abs(share - 0.5) * 20 + (short ? 400 : 0) - Math.min(length, 400) / 100 })
    }
  }
  let best = places[0]!.at, least = Infinity
  for (const { at, cost } of places) {
    const whole = cost + score({ x: at.x - size.w / 2, y: at.y - size.h / 2, w: size.w, h: size.h })
    if (whole < least) { least = whole; best = at }
  }
  return best
}

/**
 * The drawing for a pane `room` wide. Without a width (a poster, a test) the
 * road runs on in one line. A Flow whose file places its own steps is drawn
 * where its author put them, whatever the pane; only its lines are ours.
 */
export const flowDrawing = (model: FlowModel, room = Infinity): FlowDrawing => {
  if (model.steps.length === 0) return { width: 0, height: 0, nodes: [], edges: [] }
  const shape = analyseFlow(model)
  const inside = room - FLOW_DRAWING_EDGE
  const words = new Map(shape.links.flatMap(link => (link.words.length > 0 && (link.kind === 'loop' || shape.out.get(link.from)!.length > 1)
    ? [[`${link.from}>${link.to}`, link.words.map(readable).join(' / ')] as const] : [])))
  const authored = Object.keys(model.positions).length > 0
  const arranged: Arranged = authored
    ? authoredNodes(model, inside)
    : arrange(model, shape, words, inside)
  const byId = new Map(arranged.nodes.map(node => [node.id, node]))
  const span = (link: { readonly from: string; readonly to: string }): number => {
    const a = byId.get(link.from)!.box, b = byId.get(link.to)!.box
    return Math.abs(midX(a) - midX(b)) + Math.abs(midY(a) - midY(b))
  }
  const sizeOf = (link: { readonly from: string; readonly to: string; readonly kind: FlowEdgeKind }) => {
    const text = words.get(`${link.from}>${link.to}`)
    if (!text) return null
    const { w, h } = flowWordSize(text)
    return { text, w: link.kind === 'loop' ? w + WORD_COUNT : w, h }
  }
  const route = router(arranged.nodes, shape.links, arranged.rows, inside)
  // The shortest first, so neighbours are joined straight and a longer way round goes outside a shorter one.
  const drawn = [...shape.links]
    .sort((a, b) => span(a) - span(b) || Number(a.kind === 'loop') - Number(b.kind === 'loop'))
    .map(link => ({ link, points: route(byId.get(link.from)!, byId.get(link.to)!, link.kind, sizeOf(link)) }))
  const tall = new Set(drawn.flatMap(({ link, points }) => ((sizeOf(link)?.h ?? 0) > WORD_LINE
    ? points.slice(1).flatMap((point, index) => (point.y === points[index]!.y ? [point.y] : [])) : [])))
  const settled = (roomy: ReadonlySet<number>) => {
    const settledY = arranged.rows ? settle(arranged.nodes, drawn.map(one => one.points), arranged.rows, tall, roomy) : (y: number) => y
    const nodes = arranged.nodes.map(node => ({ ...node, box: { ...node.box, y: settledY(node.box.y) } }))
    // A port keeps its place on its card; only the runs between cards move.
    const edges = drawn.map(({ link, points }) => ({ link, points: points.map(point => {
      const card = [link.from, link.to].map(id => byId.get(id)!).find(node => point.y >= stacked(node).y && point.y <= bottomOf(node.box) && point.x >= node.box.x - FLOW_STEP_GAP && point.x <= rightOf(node.box) + FLOW_STEP_GAP)
      return { x: point.x, y: card ? settledY(card.box.y) + point.y - card.box.y : settledY(point.y) }
    }) }))
    const covers = (box: FlowBox, a: FlowPoint, b: FlowPoint): boolean => meets(box, { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }, 3)
    const blocks = nodes.map(stacked)
    const crowded = new Set<number>()
    const placed = edges.map(({ link, points }) => {
      const size = sizeOf(link)
      if (!size) return { link, points, word: null }
      const lineUnder = (box: FlowBox): number => edges.filter(other => other.link !== link && other.points.slice(1).some((point, index) => covers(box, other.points[index]!, point))).length
      const at = wordSpot(points, size, inside, box => 1000 * blocks.filter(block => meets(box, block, 6)).length
        + 220 * lineUnder(box)
        + (Number.isFinite(inside) && (box.x < 0 || rightOf(box) > inside) ? 700 : 0))
      const box = { x: at.x - size.w / 2, y: at.y - size.h / 2, w: size.w, h: size.h }
      if (points.length === 2 && points[0]!.x === points[1]!.x && lineUnder(box) > 0) {
        crowded.add(arranged.rows?.indexOf(Math.max(byId.get(link.from)!.box.y, byId.get(link.to)!.box.y)) ?? -1)
      }
      blocks.push(box)
      return { link, points, word: { ...size, x: at.x, y: at.y } }
    })
    return { nodes, placed, blocks, crowded }
  }
  // An upright line's word that had to lie over a passing line gets the height to stand clear of it.
  const first = settled(new Set()), roomy = new Set([...first.crowded].filter(row => row > 0))
  const done = roomy.size > 0 ? settled(roomy) : first
  const { placed, blocks } = done
  const corners = [...blocks, ...placed.flatMap(({ points }) => points.map(point => ({ x: point.x, y: point.y, w: 0, h: 0 })))]
  const dx = FLOW_DRAWING_EDGE - Math.min(...corners.map(box => box.x))
  const dy = FLOW_DRAWING_EDGE - Math.min(...corners.map(box => box.y))
  const move = <T extends FlowPoint>(point: T): T => ({ ...point, x: point.x + dx, y: point.y + dy })
  const nodes = done.nodes.map(node => ({ ...node, box: move(node.box) }))
  const order = new Map(shape.links.map((link, index) => [link, index]))
  const far = Math.ceil(Math.max(...corners.map(rightOf)) + dx)
  return {
    width: far > room ? far + FLOW_DRAWING_EDGE : far,
    height: Math.ceil(Math.max(...corners.map(bottomOf)) + dy),
    nodes,
    edges: placed.sort((a, b) => order.get(a.link)! - order.get(b.link)!).map(({ link, points, word }) => ({
      id: `${link.from}>${link.to}`, from: link.from, to: link.to, rules: link.rules, kind: link.kind,
      points: points.map(move), word: word && move(word),
    })),
  }
}
