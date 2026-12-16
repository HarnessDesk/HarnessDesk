import { selectRunView, runBar } from './run-frame-actions'
import { expect, test, type Page } from '@playwright/test'

const SCENES = ['blueprint', 'straight', 'loop', 'fan-out', 'person', 'positions', 'long', 'legacy'] as const

interface Rect { readonly id: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number }

/** Every step, outcome word and arrowhead tip of one drawing, in the stage's own coordinates. */
const measure = (page: Page, scene: string) => page.evaluate((scene) => {
  const root = document.querySelector(`#flow-graph-${scene}`)!
  const stage = root.querySelector('[data-slot="flow-canvas"]')!
  const origin = stage.getBoundingClientRect()
  const rect = (id: string, el: Element): Rect => {
    const box = el.getBoundingClientRect()
    return { id, x: box.left - origin.left, y: box.top - origin.top, w: box.width, h: box.height }
  }
  return {
    stage: { w: origin.width, h: origin.height },
    steps: [...root.querySelectorAll('[data-slot="flow-step"]')].map((el) => rect(el.getAttribute('data-step')!, el)),
    words: [...root.querySelectorAll('[data-slot="flow-word"]')].map((el) => rect(el.textContent ?? '', el)),
    tips: [...root.querySelectorAll('[data-slot="flow-edge"]')].map((edge) => {
      const path = edge.querySelector('path')! as SVGPathElement
      const tip = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM()!)
      const [from, to] = (edge.getAttribute('data-edge') ?? '').split('>')
      return { edge: edge.getAttribute('data-edge')!, from: from!, to: to!, x: tip.x - origin.left, y: tip.y - origin.top }
    }),
  }
}, scene)

const hit = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

for (const theme of ['light', 'dark'] as const) {
  test.describe(`FlowGraph in ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme })
      await page.goto(`/preview.html?flow-graph&isolate&theme=${theme}`)
      for (const scene of SCENES) await expect(page.locator(`#flow-graph-${scene} .react-flow__node`).first()).toBeVisible({ timeout: 30_000 })
      if (theme === 'dark') await expect(page.locator('body')).toHaveAttribute('data-hd-dark-theme', '')
      else await expect(page.locator('body')).not.toHaveAttribute('data-hd-dark-theme', '')
    })

    // These checks only read disjoint drawings already mounted by beforeEach.
    // One navigation covers all eight; each scene retains its own diagnostic step.
    test('no label sits on a card or on another label, and no card on another, in any Flow', async ({ page }) => {
      for (const scene of SCENES) await test.step(scene, async () => {

        await expect(page.locator(`#flow-graph-${scene} .react-flow__edge`)).not.toHaveCount(0)
        const drawn = await measure(page, scene)
        expect(drawn.steps.length, scene).toBeGreaterThan(1)
        const clashes: string[] = []
        for (const word of drawn.words) for (const step of drawn.steps) if (hit(word, step)) clashes.push(`${word.id} on ${step.id}`)
        drawn.words.forEach((word, index) => drawn.words.slice(index + 1).forEach((other) => { if (hit(word, other)) clashes.push(`${word.id} on ${other.id}`) }))
        drawn.steps.forEach((step, index) => drawn.steps.slice(index + 1).forEach((other) => { if (hit(step, other)) clashes.push(`${step.id} on ${other.id}`) }))
        expect(clashes, scene).toEqual([])
        const outside = [...drawn.steps, ...drawn.words].filter((one) => one.x < 0 || one.y < 0 || one.x + one.w > drawn.stage.w + 0.5 || one.y + one.h > drawn.stage.h + 0.5)
        expect(outside.map((one) => one.id), `${scene} stays on its canvas`).toEqual([])


      })
    })

    // These checks only read disjoint drawings already mounted by beforeEach.
    // One navigation covers all eight; each scene retains its own diagnostic step.
    test('every arrowhead lands on the card its rule goes to', async ({ page }) => {
      for (const scene of SCENES) await test.step(scene, async () => {

        await expect(page.locator(`#flow-graph-${scene} .react-flow__edge`)).not.toHaveCount(0)
        const drawn = await measure(page, scene)
        const card = new Map(drawn.steps.map((step) => [step.id, step]))
        for (const tip of drawn.tips) {
          const to = card.get(tip.to)!
          const outsideX = Math.max(to.x - tip.x, 0, tip.x - (to.x + to.w))
          const outsideY = Math.max(to.y - tip.y, 0, tip.y - (to.y + to.h))
          const inside = Math.min(tip.x - to.x, to.x + to.w - tip.x, tip.y - to.y, to.y + to.h - tip.y)
          // On the border, to a pixel and a half: neither floating clear of it nor buried in the card.
          expect(Math.hypot(outsideX, outsideY), `${scene} ${tip.edge} stops short`).toBeLessThanOrEqual(1.5)
          expect(Math.max(inside, 0), `${scene} ${tip.edge} runs into the card`).toBeLessThanOrEqual(1.5)
        }


      })
    })

    test('reads left to right, with a loop under the line, and a person closing the line under what handed it over', async ({ page }) => {
      const { steps } = await measure(page, 'blueprint')
      const at = new Map(steps.map((step) => [step.id, step]))
      const x = (id: string) => at.get(id)!.x
      const y = (id: string) => at.get(id)!.y
      expect([x('write'), x('check'), x('review'), x('land')]).toEqual([...[x('write'), x('check'), x('review'), x('land')]].sort((a, b) => a - b))
      expect(new Set([y('write'), y('check'), y('review'), y('land')]).size, 'the main line is one row').toBe(1)
      expect(y('fix'), 'the fix loop falls below the line').toBeGreaterThan(y('review'))
      expect(y('you')).toBeGreaterThan(y('land'))
    })

    test('a Flow’s own positions win over the drawing’s', async ({ page }) => {
      const { steps } = await measure(page, 'positions')
      const at = new Map(steps.map((step) => [step.id, step]))
      const from = at.get('write')!
      const offset = (id: string) => [at.get(id)!.x - from.x, at.get(id)!.y - from.y]
      expect(offset('check')[0]).toBeCloseTo(260 * 296 / 240)
      expect(offset('check')[1]).toBeCloseTo(90 * 218 / 156)
      expect(offset('review')[0]).toBeCloseTo(520 * 296 / 240)
      expect(offset('review')[1]).toBeCloseTo(0)
      expect(offset('you')[0]).toBeCloseTo(780 * 296 / 240)
      expect(offset('you')[1]).toBeCloseTo(90 * 218 / 156)
    })

    test('a step that opens several seats is a fanned stack, and one seat is a single card', async ({ page }) => {
      expect(await page.locator('#flow-graph-blueprint [data-step="review"] [data-behind]').count()).toBe(1)
      expect(await page.locator('#flow-graph-fan-out [data-step="review"] [data-behind]').count()).toBe(2)
      expect(await page.locator('#flow-graph-blueprint [data-step="write"] [data-behind]').count()).toBe(0)
    })

    test('each kind keeps its canonical glyph in an unframed neutral mark', async ({ page }) => {
      const marks = await page.locator('#flow-graph-blueprint [data-slot="flow-step"]').evaluateAll(steps => steps.map(step => {
        const mark = step.querySelector('[data-slot="flow-node-mark"]')!
        const kind = step.getAttribute('data-kind')!
        const glyphs: Record<string, string> = { agent: 'bot', check: 'square-terminal', person: 'user' }
        const glyph = glyphs[kind]
        const box = mark.getBoundingClientRect(), style = getComputedStyle(mark)
        const matrix = new DOMMatrixReadOnly(getComputedStyle(step.closest('.react-flow__viewport')!).transform)
        return { kind, glyph: Boolean(mark.querySelector(`.lucide-${glyph}`)), framed: Boolean(mark.closest('[data-slot="icon-tile"]') || mark.querySelector('[data-slot="icon-tile"]')),
          width: box.width / matrix.a, height: box.height / matrix.a, ink: style.color, ground: style.backgroundColor }
      }))
      expect(marks).toHaveLength(6)
      expect(new Set(marks.map(mark => mark.kind))).toEqual(new Set(['agent', 'check', 'person']))
      for (const mark of marks) {
        expect(mark.glyph, mark.kind).toBe(true)
        expect(mark.framed, mark.kind).toBe(false)
        expect(mark.width, mark.kind).toBeCloseTo(32, 5)
        expect(mark.height, mark.kind).toBeCloseTo(32, 5)
        expect(mark.ground, mark.kind).toBe('rgba(0, 0, 0, 0)')
      }
      expect(new Set(marks.map(mark => mark.ink)).size).toBe(1)
    })

    test('cards stand off the canvas, and the blueprint’s lines are not lost on it', async ({ page }) => {
      const read = await page.locator('#flow-graph-blueprint').evaluate((root) => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 1
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!
        const rgba = (color: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); return Array.from(ctx.getImageData(0, 0, 1, 1).data) }
        const over = (front: number[], back: number[]) => front.slice(0, 3).map((v, i) => v * front[3]! / 255 + back[i]! * (1 - front[3]! / 255))
        const ground = (el: Element) => {
          const chain: Element[] = []
          for (let parent: Element | null = el; parent; parent = parent.parentElement) chain.unshift(parent)
          return chain.reduce((bg, one) => over(rgba(getComputedStyle(one).backgroundColor), bg), [255, 255, 255])
        }
        const luminance = (rgb: number[]) => rgb.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0)
        const contrast = (a: number[], b: number[]) => { const hi = Math.max(luminance(a), luminance(b)); const lo = Math.min(luminance(a), luminance(b)); return (hi + 0.05) / (lo + 0.05) }
        const stage = root.querySelector('[data-slot="flow-canvas"]')!
        const base = ground(stage)
        const line = getComputedStyle(stage.querySelector('[data-slot="flow-edge"] path')!)
        const stroke = rgba(line.stroke)
        const inked = over([stroke[0]!, stroke[1]!, stroke[2]!, 255 * Number(line.strokeOpacity)], base)
        const card = getComputedStyle(root.querySelector('[data-step="write"] [data-slot="card"]')!)
        // The computed shadow always lists Tailwind's empty ring layers; a card is lifted only if one layer is drawn.
        const layers = card.boxShadow.match(/rgba?\([^)]*\)\s+-?[\d.]+px\s+-?[\d.]+px\s+[\d.]+px/g) ?? []
        const lifted = layers.some((layer) => Number(/rgba\(\d+, \d+, \d+, ([\d.]+)\)/.exec(layer)?.[1] ?? 1) > 0 && Number(layer.split(/\s+/).at(-1)!.replace('px', '')) > 0)
        return { line: contrast(inked, base), lifted, edge: card.borderTopWidth }
      })
      // The lines are graphics a person has to follow: the 3:1 WCAG asks of them.
      expect(read.line).toBeGreaterThanOrEqual(3)
      expect(read.lifted, 'the raised card casts a shadow').toBe(true)
      expect(read.edge).toBe('1px')
    })

    test('an earned line arrives whole on the blueprint, and a long one gives way to an ellipsis', async ({ page }) => {
      const clipped = await page.locator('#flow-graph-blueprint [data-slot="flow-step"] [data-slot="text"]')
        .evaluateAll((texts) => texts.filter((text) => text.scrollWidth > text.clientWidth + 1).map((text) => text.textContent))
      expect(clipped).toEqual([])
      const names = await page.locator('#flow-graph-blueprint [data-slot="flow-step"]').evaluateAll((steps) => steps.map((step) => step.textContent))
      expect(names.join('|')).toContain('Edit · asked, not enforced')
      expect(names.join('|')).toContain('Read only · asked, not enforced')
      expect(names.join('|')).toContain('pnpm verify')
      // A Run whose seats were held to their ceiling says so, in the same line.
      const held = await page.locator('#flow-graph-loop [data-slot="flow-step"]').evaluateAll((steps) => steps.map((step) => step.textContent))
      expect(held.join('|')).toContain('Edit')
      expect(held.join('|')).toContain('Read only')
    })

    test('the canvas and accessible lists remain available at wide and narrow widths', async ({ page }) => {
      const wide = page.locator('#flow-graph-blueprint')
      await expect(wide.locator('[data-slot="flow-drawing"]')).toBeVisible()
      await expect(wide.locator('section[aria-label="Steps"] [data-slot="list-row"]')).toHaveCount(6)
      await expect(wide.locator('section[aria-label="Rules"] [data-slot="row"]')).toHaveCount(6)

      // The container decides, not the window: a narrow column in a wide window.
      const narrow = page.locator('#flow-graph-narrow')
      await expect(narrow.locator('[data-slot="flow-drawing"]')).toBeVisible()
      await expect(narrow.locator('section[aria-label="Steps"] [data-slot="list-row"]')).toHaveCount(6)
      await expect(narrow.locator('section[aria-label="Rules"] [data-slot="row"]')).toHaveCount(6)
      const fits = await narrow.locator('[data-slot="flow-graph"]').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      expect(fits).toBe(true)
    })

    test('a window as narrow as a phone keeps the canvas navigable without page overflow', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 900 })
      for (const scene of SCENES) {
        const graph = page.locator(`#flow-graph-${scene} [data-slot="flow-graph"]`)
        await expect(graph.locator('[data-slot="flow-drawing"]'), scene).toBeVisible()
        await expect(graph.locator('section[aria-label="Steps"]'), scene).toBeVisible()
        expect(await graph.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${scene} fits`).toBe(true)
      }
      const run = page.locator('#flow-graph-run-narrow [data-slot="run-view"]')
      await expect(run.locator('[data-slot="run-flow"]')).toBeVisible()
      expect(await run.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    })

    test('opens centred at 100%, Fit restores readable scale up to 100%, and the Run refuses node edits', async ({ page }) => {
      const canvas = page.locator('#flow-graph-straight [data-slot="flow-canvas"]')
      const viewport = () => canvas.locator('.react-flow__viewport').evaluate(el => {
        const matrix = new DOMMatrix(getComputedStyle(el).transform)
        return { x: matrix.m41, y: matrix.m42, zoom: matrix.a }
      })
      await expect.poll(async () => (await viewport()).zoom).toBe(1)
      const centre = await canvas.evaluate(root => {
        const surface = root.getBoundingClientRect()
        const boxes = [...root.querySelectorAll('.react-flow__node')].map(el => el.getBoundingClientRect())
        return {
          x: (Math.min(...boxes.map(box => box.left)) + Math.max(...boxes.map(box => box.right))) / 2 - (surface.left + surface.width / 2),
          y: (Math.min(...boxes.map(box => box.top)) + Math.max(...boxes.map(box => box.bottom))) / 2 - (surface.top + surface.height / 2)
        }
      })
      expect(Math.abs(centre.x)).toBeLessThan(1)
      expect(Math.abs(centre.y)).toBeLessThan(1)
      await canvas.getByRole('button', { name: 'Zoom out' }).click()
      await expect.poll(async () => (await viewport()).zoom).toBeLessThan(1)
      const smaller = (await viewport()).zoom
      await canvas.getByRole('button', { name: 'Fit plan' }).click()
      await expect.poll(async () => (await viewport()).zoom).toBeGreaterThan(smaller)
      expect((await viewport()).zoom).toBeLessThanOrEqual(1)
      const step = canvas.locator('.react-flow__node').first()
      const before = await step.getAttribute('style')
      await step.focus()
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('Delete')
      await expect(step).toHaveAttribute('style', before!)
      await expect(canvas.locator('.react-flow__node.draggable, .react-flow__handle.connectable')).toHaveCount(0)
    })

    test('Work keeps Flow and its full record together, and the rail reads the current file', async ({ page }) => {
      const frame = page.locator('#flow-graph-run')
      const run = frame.locator('[data-slot="run-view"]')
      const details = frame.locator('[data-frame-region="rail"]')
      const railToggle = runBar(frame).getByRole('button', { name: 'Toggle rail', exact: true })
      await expect(runBar(frame)).toBeVisible()
      await expect(frame.locator('[data-slot="run-workspace"]')).toHaveAttribute('data-view', 'work')
      await expect(frame.locator('[data-slot="run-flow-head"]')).toHaveClass('sr-only')
      await expect(frame.locator('[data-slot="run-flow-head"]')).toContainText('Build and review')
      await expect(run.locator('[data-slot="flow-step"]')).toHaveCount(4)

      // Closing the independent rail gives Flow the whole main region; the
      // same facts remain available beside either Run view.
      if (await railToggle.getAttribute('aria-pressed') === 'true') await railToggle.click()
      const workspace = page.locator('#flow-graph-run [data-slot="run-workspace"]')
      await expect(details).toBeHidden()
      await expect(workspace.locator('[data-slot="flow-drawing"]')).toBeVisible()
      const pane = (await workspace.boundingBox())!
      const drawing = (await workspace.locator('[data-slot="flow-drawing"]').boundingBox())!
      expect(drawing.width).toBeGreaterThan(pane.width * 0.9)

      await selectRunView(frame, 'Timeline')
      await expect(run.locator('[aria-label="Run timeline"]')).toBeVisible()
      await expect(run.locator('[data-slot="run-flow"]')).toBeVisible()
      await railToggle.click()
      await expect(details.locator('[aria-label="Team Run facts"]')).toBeVisible()
      await run.getByRole('button', { name: 'Recent activity', exact: true }).click()
      await expect(run.getByRole('list', { name: 'Run timeline', exact: true })).toHaveCount(0)
      await expect(run.locator('[data-slot="run-flow"]')).toBeVisible()
      await expect(details.locator('[aria-label="Team Run facts"]')).toBeVisible()
      await railToggle.click()
      await expect(details).toBeHidden()

      await selectRunView(frame, 'Timeline')
      await railToggle.click()
      const summary = details.locator('[aria-label="Team Run facts"]')
      await expect(summary).toContainText('Build and review')
      const runFacts = details.getByRole('region', { name: 'Run', exact: true })
      const recordDetails = runFacts.getByRole('button', { name: 'Record details', exact: true })
      await expect(recordDetails).toHaveAttribute('aria-expanded', 'false')
      await recordDetails.click()
      await expect(recordDetails).toHaveAttribute('aria-expanded', 'true')
      const record = runFacts.locator('[aria-label="Run record details"]')
      await expect(record).toContainText('3f9a1c')
      // The flow file is opened from the Flow row it belongs to, not from a row of its own in the record.
      await expect(record.getByRole('button', { name: 'Flow file', exact: true })).toHaveCount(0)
      const open = summary.locator('[data-slot="summary-item"]').filter({ has: page.locator('dt', { hasText: /^Flow$/ }) })
        .getByRole('button', { name: 'Flow file', exact: true })
      await open.click()
      const dialog = page.getByRole('dialog', { name: 'Build and review' })
      await expect(dialog).toContainText('.harnessdesk/flows/build-and-review.yml')
      await expect(dialog).toContainText('keeps the revision it started with')
      await expect(dialog).toContainText('name: "Build and review"')
      await expect(dialog.locator('textarea, input')).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(open).toBeFocused()
    })
  })
}
