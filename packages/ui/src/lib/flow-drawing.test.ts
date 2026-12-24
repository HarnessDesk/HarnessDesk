import { describe, expect, it } from 'vitest'

import { COMPLEX_FLOWS, complexFlow } from '../preview/flow-complex-fixture'
import { FLOW_DRAWING_EDGE, FLOW_STACK_RISE, flowDrawing, type FlowDrawing } from './flow-drawing'
import { FLOW_CARD_H, type FlowBox, type FlowPoint } from './flow-layout'
import { flowModel, type FlowModel } from './flow-model'

/**
 * The drawing's own promises, read off its numbers for Flows with more in them
 * than the shipped ones, at the widths a pane has. A drawing that puts a word
 * on a card fails here and not in front of a person.
 */
const models = new Map(COMPLEX_FLOWS.map(scene => [scene, flowModel(complexFlow(scene))]))
const WIDTHS = [360, 620, 900, 1160]
const cases = COMPLEX_FLOWS.flatMap(scene => WIDTHS.map(width => [scene, width] as const))

const right = (box: FlowBox): number => box.x + box.w
const bottom = (box: FlowBox): number => box.y + box.h
const touch = (a: FlowBox, b: FlowBox): boolean => a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a)
/** A card and the cards a count stacks behind it. */
const whole = ({ box, fan }: FlowDrawing['nodes'][number]): FlowBox => ({ ...box, y: box.y - fan * FLOW_STACK_RISE, h: box.h + fan * FLOW_STACK_RISE })
const wordBox = (word: { x: number; y: number; w: number; h: number }): FlowBox => ({ x: word.x - word.w / 2, y: word.y - word.h / 2, w: word.w, h: word.h })
const runs = (points: readonly FlowPoint[]): FlowBox[] => points.slice(1).map((to, index) => {
  const from = points[index]!
  return { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), w: Math.abs(from.x - to.x), h: Math.abs(from.y - to.y) }
})
const onEdge = (box: FlowBox, point: FlowPoint): boolean =>
  ((point.x === box.x || point.x === right(box)) && point.y >= box.y && point.y <= bottom(box))
  || ((point.y === box.y || point.y === bottom(box)) && point.x >= box.x && point.x <= right(box))
const wordsOf = (drawing: FlowDrawing): FlowBox[] => drawing.edges.flatMap(edge => (edge.word ? [wordBox(edge.word)] : []))

describe.each(cases)('%s in a pane %ipx wide', (scene, width) => {
  const model = models.get(scene)!
  const drawing = flowDrawing(model, width)

  it('places every step and every rule once', () => {
    expect(drawing.nodes.map(node => node.id).sort()).toEqual(model.steps.map(step => step.id).sort())
    expect(drawing.edges.flatMap(edge => edge.rules).sort()).toEqual(model.rules.map(rule => rule.id).sort())
  })

  it('keeps every card and word inside the pane, at one height', () => {
    expect(drawing.width).toBeLessThanOrEqual(width)
    for (const box of [...drawing.nodes.map(whole), ...wordsOf(drawing)]) {
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(right(box)).toBeLessThanOrEqual(drawing.width)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(bottom(box)).toBeLessThanOrEqual(drawing.height)
    }
    expect(new Set(drawing.nodes.map(node => node.box.h))).toEqual(new Set([FLOW_CARD_H]))
  })

  it('lets no two cards touch', () => {
    const cards = drawing.nodes.map(whole)
    cards.forEach((card, index) => { for (const other of cards.slice(index + 1)) expect(touch(card, other)).toBe(false) })
  })

  it('stands every word clear of the cards and of every other word', () => {
    const words = wordsOf(drawing)
    words.forEach((word, index) => {
      for (const node of drawing.nodes) expect(touch(word, whole(node))).toBe(false)
      for (const other of words.slice(index + 1)) expect(touch(word, other)).toBe(false)
    })
  })

  it('draws every line flat and upright, from card edge to card edge, through no card', () => {
    for (const edge of drawing.edges) {
      const [from, to] = [edge.from, edge.to].map(id => whole(drawing.nodes.find(node => node.id === id)!))
      expect(onEdge(from!, edge.points[0]!)).toBe(true)
      expect(onEdge(to!, edge.points.at(-1)!)).toBe(true)
      for (const run of runs(edge.points)) {
        expect(Math.min(run.w, run.h)).toBe(0)
        for (const node of drawing.nodes) expect(touch(run, node.box)).toBe(false)
      }
    }
  })
})

const line = (steps: readonly string[], rules: readonly (readonly [string, string, string?])[]): FlowModel => flowModel({
  version: 2, name: 'Flow', inputs: [], messaging: 'board-only', wait: 240, seed: { role: steps[0]!, title: 'Go' },
  roles: steps.map(id => ({ id, kind: 'agent', uses: [`${id}-agent`], seats: [], isolate: false, grant: 'read', independentOf: [] })),
  rules: rules.map(([on, to, word], index) => ({ id: `r${index}`, on, ...(word ? { when: { every: [word] } } : {}), then: { role: to, title: `Open ${to}` } })),
})
const boxOf = (drawing: FlowDrawing, id: string): FlowBox => drawing.nodes.find(node => node.id === id)!.box

describe('how a Flow takes the width it has', () => {
  const road = line(['one', 'two', 'three', 'four'], [['one', 'two'], ['two', 'three'], ['three', 'four']])

  it('runs on in one line where there is room, and starts another where there is none', () => {
    expect(new Set(flowDrawing(road, 1160).nodes.map(node => node.box.y)).size).toBe(1)
    expect(new Set(flowDrawing(road, 620).nodes.map(node => node.box.y)).size).toBe(2)
    expect(new Set(flowDrawing(road).nodes.map(node => node.box.y)).size).toBe(1)
  })

  it('ends a full line where the pane does once the road is folded', () => {
    const drawing = flowDrawing(road, 620)
    expect(right(boxOf(drawing, 'three'))).toBe(620)
    expect(boxOf(drawing, 'one').x).toBe(FLOW_DRAWING_EDGE)
    expect(boxOf(drawing, 'three').w).toBe(boxOf(drawing, 'four').w)
  })

  it('ends its fullest line on the edge at every width, and keeps a column in line', () => {
    for (let pane = 560; pane < 1140; pane += 1) {
      const drawing = flowDrawing(road, pane)
      if (new Set(drawing.nodes.map(node => node.box.w)).values().next().value! < 256) expect(Math.max(...drawing.nodes.map(node => right(node.box))), `at ${pane}`).toBe(pane)
      expect(boxOf(drawing, 'one').x).toBe(FLOW_DRAWING_EDGE)
      const second = boxOf(drawing, 'three')
      if (second.y > boxOf(drawing, 'one').y) expect(second.x, `at ${pane}`).toBe(boxOf(drawing, 'one').x)
    }
  })

  it('takes no height beyond its cards and lines, so it never spills past its place', () => {
    const drawing = flowDrawing(road, 1160)
    expect(drawing.height).toBe(Math.max(...drawing.nodes.map(node => bottom(node.box))))
  })

  it('runs a way back under the cards, below every step on its line', () => {
    const drawing = flowDrawing(line(['write', 'review', 'land'], [['write', 'review'], ['review', 'write', 'request-changes'], ['review', 'land', 'approve']]), 1160)
    const back = drawing.edges.find(edge => edge.kind === 'loop')!
    expect(Math.max(...back.points.map(point => point.y))).toBeGreaterThan(Math.max(...drawing.nodes.map(node => bottom(node.box))))
    expect(back.word!.y).toBeGreaterThan(Math.max(...drawing.nodes.map(node => bottom(node.box))))
  })

  it('says a word only where a step has a choice or goes back', () => {
    const drawing = flowDrawing(line(['write', 'review', 'land'], [['write', 'review', 'published'], ['review', 'write', 'request-changes'], ['review', 'land', 'approve']]), 1160)
    expect(drawing.edges.map(edge => edge.word?.text ?? null).sort()).toEqual(['approve', null, 'request changes'])
  })

  it('keeps a long word on an upright line inside the pane, so the drawing starts where the page does', () => {
    const drawing = flowDrawing(line(['plan', 'fix', 'test', 'ship'], [['plan', 'fix', 'the-check-says-something-long-enough-to-wrap'], ['plan', 'test', 'fails'], ['test', 'ship']]), 600)
    const word = drawing.edges.find(edge => edge.to === 'fix')!, box = wordBox(word.word!)
    expect(boxOf(drawing, 'plan').x).toBe(FLOW_DRAWING_EDGE)
    expect(drawing.width).toBeLessThanOrEqual(600)
    expect(box.w).toBeGreaterThan(boxOf(drawing, 'plan').w)
    // Pushed in from the edge, and the line still runs behind it.
    expect(word.points.some(point => point.x > box.x && point.x < right(box))).toBe(true)
  })

  it('keeps steps no rule joins on the same line while there is room', () => {
    const drawing = flowDrawing(line(['one', 'two', 'three'], []), 1160)
    expect(new Set(drawing.nodes.map(node => node.box.y)).size).toBe(1)
  })

  it('is empty for a Flow without steps', () => {
    expect(flowDrawing({ ...road, steps: [], rules: [] }, 900)).toEqual({ width: 0, height: 0, nodes: [], edges: [] })
  })
})
