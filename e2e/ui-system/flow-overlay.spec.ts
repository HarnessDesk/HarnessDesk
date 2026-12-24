import { selectTeamPage } from './team-frame-actions'
import { closeRunInspector, selectRunView } from './run-frame-actions'
import { expect, test, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { COLLECT, textReasons } from '../../script/shots/audit.mjs'

const advance = (page: Page, scene: string) => page.evaluate(scene => window.dispatchEvent(new CustomEvent('flow-overlay-scene', { detail: scene })), scene)
const graph = (page: Page) => page.locator('#flow-overlay-live [data-slot="flow-graph"]')
const state = (page: Page, step: string) => graph(page).locator(`[data-slot="flow-step"][data-step="${step}"]`)
/** The card's one line: its state, then how far along it is or how long it took. */
const standing = (page: Page, step: string) => state(page, step).locator('[data-slot="state-mark"]')
const choose = (page: Page, name: 'Timeline' | 'Flow') => selectRunView(page.locator('#flow-overlay-live'), name)
const frame = async (page: Page, name: string, selector = '#flow-overlay-live [data-slot="flow-drawing"]') => {
  const folder = process.env.RUN_FLOW_OVERLAY_FRAMES_DIR
  if (!folder) return
  expect(textReasons(await page.evaluate(COLLECT))).toEqual([])
  await mkdir(folder, { recursive: true })
  await page.locator(selector).screenshot({ path: `${folder}/${name}.png` })
}

for (const theme of ['light', 'dark']) {
  test.describe(`Run overlay in ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
      await page.goto(`/preview.html?flow-overlay&theme=${theme}`)
      const live = page.locator('#flow-overlay-live')
      await selectTeamPage(live, 'run')
      await choose(page, 'Flow')
    })
    test('live rounds and person answers redraw the open Flow without a reload or a tab switch', async ({ page }) => {
      await expect(state(page, 'fix')).toHaveAttribute('data-state', 'working', { timeout: 5000 })
      // The step at work is the one with a strong frame. Both parts of it are
      // drawn on the card, so starting work moves nothing round it.
      const framed = await state(page, 'fix').locator('[data-slot="flow-step-surface"]').evaluate(node => {
        const ink = (color: string) => { const probe = document.createElement('i'); probe.style.color = color; node.append(probe); const read = getComputedStyle(probe).color; probe.remove(); return read }
        const style = getComputedStyle(node), card = node.getBoundingClientRect(), place = node.closest('[data-flow-node]')!.getBoundingClientRect()
        return { edge: style.borderTopColor === ink('var(--hd-accent-hover)'), band: /inset/.test(style.boxShadow) && /0px 0px 0px 3px/.test(style.boxShadow),
          moved: [card.left - place.left, card.top - place.top, card.right - place.right, card.bottom - place.bottom] }
      })
      expect(framed).toEqual({ edge: true, band: true, moved: [0, 0, 0, 0] })
      for (const id of ['write', 'check', 'review', 'land', 'you'])
        expect(await state(page, id).locator('[data-slot="flow-step-surface"]').evaluate(el => getComputedStyle(el).boxShadow), id).toBe('none')
      // Two seats are two marks on the card, and one card behind it.
      await expect(state(page, 'review').locator('[data-slot="flow-node-mark"] > [aria-hidden="true"]')).toHaveCount(2)
      await expect(graph(page).locator('[data-flow-node="review"] [data-behind]')).toHaveCount(1)
      // The way back says why it was taken; a count joins it from the second time on.
      await expect(graph(page).locator('[data-slot="flow-word"][data-state="travelled"]')).toHaveText('request changes')
      await expect(standing(page, 'fix')).toHaveText('Working · 2m')
      await expect(standing(page, 'fix')).toHaveAttribute('title', /Edited src\/checkout\/retry\.ts/)
      for (const id of ['land', 'you']) {
        const future = state(page, id)
        await expect(future).toHaveAttribute('data-state', 'future')
        await expect(future.locator('[data-slot="text"][data-role="navigation"]')).toHaveAttribute('data-ink', 'muted')
        await expect(standing(page, id)).toHaveText('Not started')
        await expect(standing(page, id)).toHaveAttribute('data-state', 'quiet')
        // Nobody holds it yet, so it carries no mark; it is quiet, not faded or dashed.
        await expect(future.locator('[data-slot="flow-node-mark"]')).toHaveCount(0)
        expect(await future.locator('[data-slot="flow-step-surface"]').evaluate(el => { const style = getComputedStyle(el); return [style.opacity, style.borderTopStyle] })).toEqual(['1', 'solid'])
      }
      await frame(page, `before-${theme}`, '#flow-overlay-blueprint [data-slot="flow-drawing"]')
      await frame(page, `fix-${theme}`)
      await frame(page, `pane-${theme}`, '#flow-overlay-live')
      for (const [scene, step, expected] of [['check-again', 'check', 'working'], ['review', 'review', 'working'], ['you', 'you', 'waiting'], ['answered', 'you', 'done'], ['evidence-wait', 'you', 'blocked'], ['settled', 'you', 'done'], ['stopped', 'fix', 'stopped']]) {
        await advance(page, scene!)
        await expect(state(page, step!)).toHaveAttribute('data-state', expected!)
        await expect(page.locator('#flow-overlay-live [data-slot="run-workspace"]')).toHaveAttribute('data-view', 'work')
        await expect(graph(page)).toBeVisible()
        if (scene === 'you') await expect(standing(page, 'you')).toHaveText('Needs you')
        if (scene === 'answered' || scene === 'evidence-wait') await expect(state(page, 'you')).not.toContainText('Needs you')
        if (scene === 'evidence-wait') {
          await expect(standing(page, 'you')).toHaveText(/^Waiting(?: · |$)/)
          await expect(standing(page, 'you')).toHaveAttribute('title', /Waiting for evidence/)
        }
        if (scene === 'check-again') await expect(state(page, 'check')).toContainText('×2')
        if (scene === 'review') {
          await expect(standing(page, 'review')).toHaveAttribute('title', /Read src\/checkout\/retry\.ts/)
          await expect(state(page, 'check')).toContainText('×3')
        }
        await frame(page, `${scene}-${theme}`)
      }
      await expect(graph(page).locator('[data-slot="flow-baton"]')).toHaveCount(0)
      await expect(graph(page).locator('[data-slot="state-mark"][data-state="working"]')).toHaveCount(0)
      await expect(standing(page, 'fix')).toHaveText('Stopped · 2m')
    })

    test('the marks of a step with several seats stand bare on one line in both palettes', async ({page}) => {
      await page.evaluate(theme => (window as unknown as {__hdPreview:{store:{setTheme:(theme:string)=>void}}}).__hdPreview.store.setTheme(theme),theme)
      await expect.poll(()=>page.evaluate(()=>getComputedStyle(document.documentElement).colorScheme)).toBe(theme)
      for(const palette of ['harnessdesk','editorial']) {
        await page.evaluate(palette => (window as unknown as {__hdPreview:{store:{setPalette:(palette:string)=>void}}}).__hdPreview.store.setPalette(palette),palette)
        await expect.poll(()=>page.evaluate(()=>document.body.getAttribute('data-hd-palette') ?? 'harnessdesk')).toBe(palette)
        const marks=state(page,'review').locator('[data-slot="flow-node-mark"] > span')
        await expect(marks).toHaveCount(2)
        await expect(state(page,'review').locator('[data-slot="avatar-stack"], [data-slot="icon-tile"]')).toHaveCount(0)
        const drawn=await marks.evaluateAll(nodes=>nodes.map(el=>{const box=el.getBoundingClientRect(),style=getComputedStyle(el);return {size:[box.width,box.height],top:box.top,background:style.backgroundColor,shadow:style.boxShadow}}))
        expect(new Set(drawn.map(one=>one.top)).size).toBe(1)
        for(const one of drawn) expect(one).toMatchObject({size:[16,16],background:'rgba(0, 0, 0, 0)',shadow:'none'})
      }
    })

    test('a stopped claim shares Stopping and its frozen time with the Timeline, then becomes Stopped', async ({ page }) => {
      await advance(page, 'stopping')
      await expect(state(page, 'fix')).toHaveAttribute('data-state', 'stopping')
      await expect(standing(page, 'fix')).toHaveText('Stopping')
      await expect(graph(page).locator('[data-slot="flow-baton"]')).toHaveCount(0)
      expect(await state(page, 'fix').locator('[data-slot="flow-step-surface"]').evaluate(el => getComputedStyle(el).boxShadow)).toBe('none')
      await frame(page, `stopping-${theme}`)
      await choose(page, 'Timeline')
      await expect(page.locator('#flow-overlay-live [data-row="card-4-40"]')).toContainText('Stopping')
      await advance(page, 'stopped')
      await expect(page.locator('#flow-overlay-live [data-row="card-4-40"]')).toContainText('Stopped')
      await choose(page, 'Flow')
      await expect(state(page, 'fix')).toHaveAttribute('data-state', 'stopped')
      await expect(standing(page, 'fix')).toHaveText('Stopped · 2m')
      await page.setViewportSize({ width: 390, height: 900 })
      await advance(page, 'stopping')
      await expect(graph(page).locator('[data-step-row="fix"]')).toContainText('Stopping')
    })

    test('every word stays on the drawing, clear of the cards and of each other, and a card keeps its state under its name', async ({ page }) => {
      const read = async () => graph(page).evaluate(root => {
        const stage = root.querySelector('[data-slot="flow-drawing"]')!.getBoundingClientRect()
        const boxes = [...root.querySelectorAll('[data-slot="flow-step-surface"], [data-slot="flow-word"]')].map(el => ({ name: el.textContent, box: el.getBoundingClientRect() }))
        return {
          outside: boxes.filter(({ box }) => box.left < stage.left || box.right > stage.right || box.top < stage.top || box.bottom > stage.bottom).map(({ name }) => name),
          collisions: boxes.flatMap(({ name, box: a }, i) => boxes.slice(i + 1).flatMap(({ name: other, box: b }) =>
            a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom ? [`${name} / ${other}`] : [])),
          covered: [...root.querySelectorAll('[data-slot="flow-step"]')].flatMap(step => {
            const name = step.querySelector('[data-slot="text"]')!.getBoundingClientRect(), line = step.querySelector('[data-slot="flow-step-line"]')!.getBoundingClientRect()
            return name.bottom <= line.top ? [] : [step.getAttribute('data-step')]
          }),
        }
      })
      expect(await read()).toEqual({ outside: [], collisions: [], covered: [] })
      await advance(page, 'review')
      await expect(state(page, 'review')).toHaveAttribute('data-state', 'working')
      await expect(standing(page, 'review')).toHaveText('Working · 0 of 2 · ×2')
      expect(await read()).toEqual({ outside: [], collisions: [], covered: [] })
    })

    test('steps and all their timeline rows share selection, including repeated rounds', async ({ page }) => {
      await advance(page, 'review')
      await expect(state(page, 'check')).toHaveAttribute('data-state', 'done')
      await state(page, 'check').click()
      await expect(state(page, 'check')).toHaveAttribute('data-selected', 'true')
      await choose(page, 'Timeline')
      const timeline = page.locator('#flow-overlay-live [aria-label="Run timeline"]')
      const visits = timeline.locator('[data-step-row="check"]')
      for (const visit of await visits.all()) await expect(visit).toHaveAttribute('data-selected', 'true')
      // The redesign shows one row per visit instead of separate round,
      // card and attempt rows. Keep the same six recorded selections: each
      // visit represents its round and card, and a repeated check retains
      // all of its attempts in the displayed run count.
      const records = await visits.evaluateAll(rows => rows.reduce((total, row) => {
        const runs = Number(/(\d+) runs?/.exec(row.textContent ?? '')?.[1])
        return total + 2 + (runs > 1 ? runs : 0)
      }, 0))
      expect(records).toBe(6)
      expect(await timeline.locator('[data-step-row][data-selected="true"]').evaluateAll(rows => rows.every(row => row.getAttribute('data-step-row') === 'check'))).toBe(true)
      await timeline.locator('[data-row="card-3-31"]').click()
      await choose(page, 'Flow')
      await expect(state(page, 'review')).toHaveAttribute('data-selected', 'true')
    })

    test('reduced motion stops the baton and the spinner; the blueprint has no animation', async ({ page }) => {
      await expect(graph(page).locator('[data-slot="flow-baton"]')).toBeVisible()
      const reduced = await graph(page).evaluate(root => root.getAnimations({ subtree: true }).filter(one => one.playState === 'running').length)
      expect(reduced).toBe(0)
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await expect.poll(() => graph(page).evaluate(root => root.getAnimations({ subtree: true }).filter(one => one.playState === 'running').length)).toBe(2)
      await page.goto(`/preview.html?flow-graph&theme=${theme}`)
      expect(await page.locator('#flow-graph-blueprint').evaluate(root => root.getAnimations({ subtree: true }).length)).toBe(0)
    })

    test('keeps the baton and its phase on unrelated snapshots, and finishes its curve before the next', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await expect(graph(page).locator('[data-slot="flow-baton"]')).toBeVisible()
      const glide = await graph(page).locator('[data-slot="flow-baton"]').evaluate(async el => {
        const animation = el.getAnimations()[0]!
        const duration = Number(animation.effect!.getComputedTiming().duration)
        const at = async (fraction: number) => {
          animation.currentTime = duration * fraction
          await new Promise(requestAnimationFrame)
          const box = el.getBoundingClientRect()
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        }
        animation.pause()
        const from = await at(0.2)
        const to = await at(0.7)
        await at(0.2)
        // Hold this phase until both snapshot-retention checks finish.
        return Math.hypot(to.x - from.x, to.y - from.y)
      })
      expect(glide).toBeGreaterThan(20)
      await graph(page).locator('[data-slot="flow-baton"]').evaluate(el => { (window as any).__baton = el; (window as any).__batonAnimation = el.getAnimations()[0] })
      await advance(page, 'refresh')
      expect(await graph(page).locator('[data-slot="flow-baton"]').evaluate(el => el === (window as any).__baton && el.getAnimations()[0] === (window as any).__batonAnimation)).toBe(true)
      const old = await graph(page).locator('[data-slot="flow-baton"]').getAttribute('data-path')
      await advance(page, 'check-again')
      await expect(graph(page).locator('[data-slot="flow-baton"]')).toHaveAttribute('data-path', old!)
      expect(await graph(page).locator('[data-slot="flow-baton"]').evaluate(el => el === (window as any).__baton && el.getAnimations()[0] === (window as any).__batonAnimation)).toBe(true)
      // Finishing the current curve avoids a visible teleport on a host push.
      await graph(page).locator('[data-slot="flow-baton"]').evaluate(el => el.getAnimations()[0]!.play())
      await expect(graph(page).locator('[data-slot="flow-baton"]')).not.toHaveAttribute('data-path', old!, { timeout: 7000 })
      expect(await graph(page).locator('[data-slot="flow-baton"]').evaluate(el => el === (window as any).__baton)).toBe(true)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      expect(await graph(page).evaluate(root => root.getAnimations({ subtree: true }).filter(one => one.playState === 'running').length)).toBe(0)
    })

    test('the accessible step list retains the live state and fits in a narrow pane', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 900 })
      await expect(graph(page).locator('[data-slot="flow-drawing"]')).toBeVisible()
      const fix = graph(page).locator('[data-step-row="fix"]')
      await expect(fix).toContainText('Working')
      await expect(fix).toContainText('Edited src/checkout/retry.ts')
      await advance(page, 'fix-reading')
      await expect(fix).toContainText('Read src/checkout/cart.ts')
      await expect(fix).not.toContainText('retry.ts')
      await advance(page, 'fix-idle')
      await expect(fix).not.toContainText('Read src/checkout/cart.ts')
      await expect(fix).not.toContainText('Edit')
      expect(await graph(page).evaluate(root => root.scrollWidth <= root.clientWidth + 1)).toBe(true)
      await advance(page, 'you')
      await expect(graph(page).locator('[data-step-row="you"]')).toContainText('Waiting for you')
      await graph(page).locator('[data-step-row="you"]').focus()
      await page.keyboard.press('Enter')
      const live = page.locator('#flow-overlay-live')
      const inspector = live.locator('[data-slot="run-inspector"]')
      await expect(inspector.getByRole('region', { name: 'Round 8', exact: true })).toContainText('0 of 1 answered')
      await closeRunInspector(live)
      await choose(page, 'Timeline')
      await expect(page.locator('#flow-overlay-live [data-step-row="you"][data-row]')).toHaveAttribute('aria-current', 'true')
    })
  })
}
