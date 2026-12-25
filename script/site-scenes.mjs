/** Focused headless interaction proof and publishable frames of the real preview. */
import assert from 'node:assert/strict'
import { createServer as httpServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { SCENES, isDashboardScene } from '../packages/ui/site-demo/scenes.ts'
import { COLLECT, textReasons } from './shots/audit.mjs'
import { assertSiteIdentities } from './site-scenes-identities.mjs'

const app = resolve(import.meta.dirname, '..')
const out = join(app, '.lead-out/site-scenes')
mkdirSync(out, { recursive: true })
const require = createRequire(join(app, 'packages/ui/package.json'))
const { createServer } = await import(pathToFileURL(require.resolve('vite')))
const preview = await createServer({ root: join(app, 'packages/ui'), server: { host: '127.0.0.1', port: 0, strictPort: true }, logLevel: 'error' })
const dist = join(app, 'packages/ui/dist-site-demo')
const files = directory => readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(directory, entry.name)) : [join(directory, entry.name)])
const bundle = files(dist).filter(file => extname(file) === '.js').map(file => readFileSync(file, 'utf8')).join('\n')
const addresses = assertSiteIdentities(bundle)
// `--tour-only` checks the tour's App pages alone, without the Dashboard's interaction proof.
const tourOnly = process.argv.includes('--tour-only')
console.log(`PASS built-bundle identity scan: ${addresses.join(', ')}`)
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
const built = httpServer((request, response) => {
  const file = resolve(dist, `.${new URL(request.url, 'http://localhost').pathname}`)
  try {
    if (file !== dist && !file.startsWith(`${dist}/`)) throw new Error('Outside the build')
    const target = file === dist ? join(dist, 'index.html') : file
    response.writeHead(200, { 'Content-Type': types[extname(target)] ?? 'application/octet-stream' })
    response.end(readFileSync(target))
  } catch { response.writeHead(404); response.end() }
})
let browser
const frames = []
const polishFailures = []
try {
  await preview.listen()
  await new Promise(done => built.listen(0, '127.0.0.1', done))
  const previewOrigin = preview.resolvedUrls.local[0]
  const buildOrigin = `http://127.0.0.1:${built.address().port}/`
  browser = await chromium.launch({ headless: true })
  const stamp = new Date('2026-10-08T13:30:00-07:00')
  const dashboards = tourOnly ? [] : Object.entries(SCENES).filter(([name]) => isDashboardScene(name))
  for (const [name, scene] of dashboards) for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: scene.width, height: scene.height }, timezoneId: 'America/Los_Angeles', colorScheme: theme })
    const errors = [], external = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('request', request => { if (![buildOrigin, previewOrigin].some(origin => request.url().startsWith(origin)) && !request.url().startsWith('data:')) external.push(request.url()) })
    await page.clock.install({ time: stamp })
    await page.clock.pauseAt(stamp)
    await page.clock.setFixedTime(stamp)
    const sceneBox = page.locator('[data-site-scene]')
    const cost = page.getByRole('region', { name: 'What it cost', exact: true })
    const breakdown = page.getByRole('region', { name: 'Where it went', exact: true })
    const accounts = page.getByRole('region', { name: 'What is left', exact: true })
    const year = page.getByRole('region', { name: 'When it ran', exact: true })
    const settle = async () => { await page.clock.runFor(64); await page.evaluate(() => new Promise(done => queueMicrotask(done))) }
    const geometry = async (scrollingHeat = null) => {
      await expect(sceneBox).toHaveAttribute('data-site-scene', name)
      const exception = scrollingHeat ? await scrollingHeat.elementHandle() : null
      const measured = await sceneBox.evaluate((box, exception) => {
        const rect = box.getBoundingClientRect()
        const bad = [...box.querySelectorAll('table, [data-slot="section-head"], [data-slot="chart-frame"], [role="group"]')].filter(node => {
          const one = node.getBoundingClientRect()
          return node !== exception && one.width && (one.x < rect.x || one.right > rect.right + 1)
        }).map(node => node.getBoundingClientRect().toJSON())
        return { width: rect.width, height: rect.height, scrollWidth: box.scrollWidth, pageWidth: document.documentElement.scrollWidth, pageHeight: document.documentElement.scrollHeight, bad }
      }, exception)
      assert.deepEqual(measured, { width: scene.width, height: scene.height, scrollWidth: scene.width, pageWidth: scene.width, pageHeight: scene.height, bad: [] })
    }
    const scrollTo = async section => {
      await section.evaluate(node => {
        const box = node.closest('[data-site-scene]')
        box.scrollTop += node.getBoundingClientRect().top - box.getBoundingClientRect().top - 24
      })
      await settle()
    }
    const shot = async label => {
      await geometry()
      assert.deepEqual(textReasons(await page.evaluate(COLLECT)), [], `Unpublishable ${name}/${theme}/${label}`)
      await page.mouse.move(2, 2)
      await settle()
      const file = `${name}-${theme}-${label}.png`
      const buffer = await sceneBox.screenshot({ path: join(out, file), animations: 'disabled' })
      frames.push({ file, label: `${name} · ${theme} · ${label}`, width: scene.width, height: scene.height, buffer })
    }
    const exerciseDashboard = async capture => {
      await expect(cost).toBeVisible()
      assert.equal(await sceneBox.evaluate(box => box.scrollTop), 0, 'Must open at the top')
      await expect(sceneBox.locator('[data-scene-pointer]')).toHaveCount(0)
      await expect(cost.getByText('Rescan', { exact: true })).toHaveCount(0)
      await expect(cost).not.toContainText('days scanned')
      await expect(year.locator('[data-state="not-scanned"]')).toHaveCount(0)
      await expect(accounts).toContainText('dev@example.com')
      await expect(accounts.locator('tbody > tr')).toHaveCount(6)
      assert.ok(await breakdown.locator('[data-section-name]').evaluate(node => {
        const range = document.createRange()
        range.selectNodeContents(node)
        const title = range.getBoundingClientRect()
        const controls = node.closest('[data-slot="section-head"]').querySelector('[role="radiogroup"]').getBoundingClientRect()
        return title.bottom <= controls.top + 1 || title.right <= controls.left + 1
      }), 'Breakdown title must fit without clipping')
      const before = await cost.innerHTML()
      await cost.getByRole('combobox', { name: 'Bars or line' }).selectOption('line')
      await expect(cost.getByRole('combobox', { name: 'Bars or line' })).toHaveValue('line')
      assert.notEqual(await cost.innerHTML(), before)
      await breakdown.getByRole('radio', { name: 'By model', exact: true }).click()
      await expect(breakdown).toContainText('claude-opus-5-5')
      await expect(breakdown).toContainText('Other · 34')
      await cost.getByRole('combobox', { name: 'Bars or line' }).selectOption('bars')
      await settle()
      if (capture) await shot('top')
      // Hovering the actual plot shows its local day tooltip.
      const plot = cost.locator('[role="group"]').first()
      await plot.hover({ position: { x: 160, y: 70 } })
      await expect(cost.locator('[data-slot="chart-tip"]')).toBeVisible()
      await page.mouse.move(2, 2)
      await breakdown.getByRole('radio', { name: 'By project', exact: true }).click()
      await expect(breakdown).toContainText('storefront')
      await breakdown.getByRole('radio', { name: 'By runtime', exact: true }).click()
      await expect(breakdown).toContainText('Claude Code')
      await cost.getByRole('radio', { name: '7d', exact: true }).click()
      await expect(cost).toContainText('Last 7 days')
      await cost.getByRole('radio', { name: '30d', exact: true }).click()
      const firstAccount = accounts.getByRole('button', { name: 'Details for dev@example.com', exact: true })
      await firstAccount.click()
      await expect(firstAccount).toHaveAttribute('aria-expanded', 'true')
      await expect(accounts).toContainText('Value')
      await expect(accounts).toContainText('$3,148')
      await expect(accounts).toContainText('runs out')
      await scrollTo(accounts)
      if (capture) await shot('accounts')
      const scrolled = await sceneBox.evaluate(box => box.scrollTop)
      assert.ok(scrolled > 0, 'Account controls must scroll the internal window')
      await firstAccount.click()
      await page.mouse.move(450, 480)
      const beforeWheel = await sceneBox.evaluate(box => box.scrollTop)
      await page.mouse.wheel(0, 700)
      await settle()
      await expect.poll(() => sceneBox.evaluate(box => box.scrollTop)).toBeGreaterThan(beforeWheel)
      assert.equal(await page.evaluate(() => scrollY), 0, 'Wheel must not scroll the parent page')
      await scrollTo(year)
      await expect(year.getByRole('combobox', { name: 'Show by' })).toHaveValue('year')
      await expect(year).toContainText('141.6B')
      await expect(year).toContainText('365 days scanned')
      await expect(year).toContainText('Streak · best 61')
      const heat = year.getByRole('group', { name: 'Tokens or cost per day, last 12 months', exact: true })
      const cell = await heat.locator('[data-level]').first().boundingBox()
      assert.ok(Math.abs(cell.width - cell.height) <= 1, 'Calendar cells must stay square')
      const lastLabel = heat.locator(':scope > span[aria-hidden="true"]').last()
      const labelBounds = await lastLabel.boundingBox(), heatBounds = await heat.boundingBox()
      assert.ok(labelBounds.x + labelBounds.width <= heatBounds.x + heatBounds.width + 1, 'Final month label must fit')
      if (capture) await shot('year')
      await year.getByRole('combobox', { name: 'Show by' }).selectOption('agent')
      await expect(year.getByRole('group', { name: 'Tokens or cost per day, per runtime, last 13 weeks', exact: true })).toBeVisible()
      await year.getByRole('combobox', { name: 'Show by' }).selectOption('hour')
      await expect(year).toContainText('141.6B')
      await year.getByRole('combobox', { name: 'Measure' }).selectOption('calls')
      await expect(year).toContainText('Calls, last 12 months')
      await page.evaluate(() => postMessage({ type: 'visible', value: true }, '*'))
      await page.clock.fastForward(20_000)
      await expect(year.getByRole('combobox', { name: 'Show by' })).toHaveValue('hour')
      await page.evaluate(() => postMessage({ type: 'visible', value: false }, '*'))
      await year.getByRole('combobox', { name: 'Show by' }).selectOption('year')
      await expect(year.getByRole('combobox', { name: 'Show by' })).toHaveValue('year')
    }
    const fit = async (scrollingHeat = null) => {
      await geometry()
      const height = await sceneBox.evaluate(box => ({ content: box.scrollHeight, panel: box.clientHeight }))
      assert.ok(height.content <= height.panel, `${name} must fit without vertical scrolling: ${height.content} > ${height.panel}`)
      const allowed = scrollingHeat ? await scrollingHeat.elementHandle() : null
      assert.deepEqual(await sceneBox.locator('[role="group"]').evaluateAll((groups, exception) => groups.filter(group => group !== exception && group.scrollWidth > group.clientWidth + 1).map(group => group.getAttribute('aria-label')), allowed), [], 'Other plots must fit without horizontal scrolling')
    }
    const focusedPolish = async () => {
      const failures = await sceneBox.evaluate((box, name) => {
        const failures = []
        const head = box.querySelector('[data-slot="section-head"]')
        const background = getComputedStyle(head).backgroundColor
        if (background !== 'rgba(0, 0, 0, 0)' && background !== getComputedStyle(box).backgroundColor) failures.push('heading surface differs from view')
        if (name !== 'dashboard-limits') {
          const cards = box.querySelectorAll('[data-slot="chart-card"]')
          const top = getComputedStyle(cards[0]), plot = getComputedStyle(cards[1])
          if ([top.borderBottomLeftRadius, top.borderBottomRightRadius, plot.borderTopLeftRadius, plot.borderTopRightRadius].some(radius => radius !== '0px')) failures.push('rounded panel join makes a notch')
        }
        if (name === 'dashboard-activity') {
          const card = box.querySelector('[data-slot="chart-frame"]').getBoundingClientRect()
          if (Math.abs(card.bottom - (box.getBoundingClientRect().bottom - 20)) > 1) failures.push(`Activity card bottom ${card.bottom} must keep a 20px inset`)
          const heat = box.querySelector('[aria-label="Tokens or cost per day, last 12 months"]')
          const cell = heat.querySelector('[data-level]').getBoundingClientRect()
          if (cell.width < 10) failures.push(`year cells should grow to at least 10px, got ${cell.width}`)
          if (getComputedStyle(heat).gridTemplateColumns.split(' ').length !== 54) failures.push('year must keep all 53 weeks')
        }
        if (name === 'dashboard-spend') {
          const hint = box.querySelector('[data-slot="chart-hint"]'), text = hint.firstChild
          const lines = new Map()
          for (const match of hint.textContent.matchAll(/\S+/g)) {
            const range = document.createRange()
            range.setStart(text, match.index); range.setEnd(text, match.index + match[0].length)
            const y = range.getBoundingClientRect().top
            lines.set(y, (lines.get(y) ?? 0) + 1)
          }
          if (lines.size > 1 && [...lines.values()].at(-1) <= 2) failures.push('Spend hint leaves orphan words')
        }
        return failures
      }, name)
      polishFailures.push(...failures.map(failure => `${name}/${theme}: ${failure}`))
    }
    const heatGeometry = async label => {
      const runtimeHeat = label === 'Tokens or cost per day, per runtime, last 13 weeks'
      const heat = year.getByRole('group', { name: label, exact: true })
      await fit(runtimeHeat ? heat : null)
      const frame = await year.locator('[data-slot="chart-frame"]').boundingBox()
      assert.ok(Math.abs(frame.y + frame.height - (scene.height - 20)) <= 1, 'Every Activity mode must keep the bottom inset')
      const facts = await year.locator('[data-slot="chart-card"]').first().evaluate(card => [...card.children].map(node => node.getBoundingClientRect().top))
      assert.ok(facts.every(top => Math.abs(top - facts[0]) <= 1), 'Activity stats must fit on one row')
      const bounds = await heat.boundingBox()
      assert.ok(bounds.x >= 20 && bounds.x + bounds.width <= scene.width - 20, 'Heatmap must keep the panel gutter')
      assert.ok(await heat.locator('[data-level]').evaluateAll(cells => cells.every(cell => {
        const rect = cell.getBoundingClientRect()
        return rect.width > 0 && Math.abs(rect.width - rect.height) <= 0.1
      })), 'Every heatmap cell must stay square')
      if (runtimeHeat) {
        const scroller = heat.locator('..')
        const inspect = () => heat.evaluate(group => {
          const scroller = group.parentElement, panel = group.closest('[data-site-scene]')
          const style = getComputedStyle(scroller), view = scroller.getBoundingClientRect(), box = panel.getBoundingClientRect()
          let untrapped = true
          for (let node = scroller; node; node = node.parentElement) {
            if (['contain', 'none'].includes(getComputedStyle(node).overscrollBehaviorX)) untrapped = false
            if (node === panel) break
          }
          return { owned: ['auto', 'scroll'].includes(style.overflowX) && scroller.scrollWidth > scroller.clientWidth && untrapped, left: view.left, right: view.right, panelLeft: box.left, panelRight: box.right, columns: getComputedStyle(group).gridTemplateColumns.split(' ').length }
        })
        const state = await inspect()
        assert.ok(state.owned, 'Runtime heatmap must have an owned, scrollable clip without an overscroll trap')
        assert.ok(state.left >= state.panelLeft + 20 && state.right <= state.panelRight - 20, 'Runtime heatmap viewport must keep the panel gutter')
        assert.equal(state.columns, 92, 'Runtime heatmap must retain its header and all 91 day columns')
        // A disabled clip must fail the same ownership check, rather than silently exempt overflow.
        await scroller.evaluate(node => { node.style.overflowX = 'hidden' })
        assert.equal((await inspect()).owned, false, 'A disabled scroller must fail the ownership check')
        await scroller.evaluate(node => { node.style.removeProperty('overflow-x') })
        const viewport = await scroller.boundingBox()
        await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2)
        await page.mouse.wheel(2000, 0)
        await settle()
        await expect.poll(() => scroller.evaluate(node => node.scrollLeft)).toBeGreaterThan(0)
        assert.ok(await heat.evaluate(group => {
          const scroller = group.parentElement, last = [...group.querySelectorAll('[data-level]')].at(-1)
          const view = scroller.getBoundingClientRect(), cell = last.getBoundingClientRect()
          return cell.right <= view.right + 1 && cell.left >= view.left - 1
        }), 'Horizontal scrolling must reach the last day')
        await geometry(heat)
      }
      const labels = await heat.locator(':scope > span[aria-hidden="true"]').all()
      for (const label of labels) {
        const rect = await label.boundingBox()
        assert.ok(rect.x >= bounds.x && rect.x + rect.width <= bounds.x + bounds.width + 1, 'Heatmap labels must fit')
      }
    }
    const exerciseFocused = async capture => {
      assert.equal(await sceneBox.evaluate(box => box.scrollTop), 0, 'Must open at the top')
      await expect(sceneBox.locator('[data-scene-pointer]')).toHaveCount(0)
      assert.ok(await sceneBox.evaluate(box => {
        const style = getComputedStyle(box)
        return style.borderWidth === '0px' && style.borderRadius === '0px'
      }), 'The website owns the panel frame')
      const sections = await sceneBox.locator('section[aria-label]').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))
      assert.deepEqual(sections, [name === 'dashboard-spend' ? 'What it cost' : name === 'dashboard-limits' ? 'What is left' : 'When it ran'])
      if (name === 'dashboard-spend') {
        await expect(cost.getByText('Rescan', { exact: true })).toHaveCount(0)
        await expect(cost).not.toContainText('days scanned')
        const before = await cost.innerHTML()
        await cost.getByRole('combobox', { name: 'Bars or line' }).selectOption('line')
        await expect(cost.getByRole('combobox', { name: 'Bars or line' })).toHaveValue('line')
        assert.notEqual(await cost.innerHTML(), before)
        await fit()
        await cost.getByRole('combobox', { name: 'Bars or line' }).selectOption('bars')
        for (const range of [7, 90, 30]) {
          await cost.getByRole('radio', { name: `${range}d`, exact: true }).click()
          await expect(cost).toContainText(`Last ${range} days`)
          await fit()
          await focusedPolish()
        }
        const plot = cost.locator('[role="group"]').first()
        await plot.hover({ position: { x: 160, y: 70 } })
        await expect(cost.locator('[data-slot="chart-tip"]')).toBeVisible()
      } else if (name === 'dashboard-limits') {
        await fit()
        await expect(accounts).toContainText('dev@example.com')
        await expect(accounts).toContainText('assistant@example.com')
        await expect(accounts.locator('tbody > tr')).toHaveCount(6)
        const firstAccount = accounts.getByRole('button', { name: 'Details for dev@example.com', exact: true })
        const before = await accounts.innerHTML()
        await firstAccount.click()
        await expect(firstAccount).toHaveAttribute('aria-expanded', 'true')
        assert.notEqual(await accounts.innerHTML(), before)
        await expect(accounts).toContainText('Value')
        await expect(accounts).toContainText('$3,148')
        await geometry()
        assert.ok(await sceneBox.evaluate(box => box.scrollHeight > box.clientHeight), 'Expanded account must scroll inside the panel')
        await page.mouse.move(scene.width / 2, scene.height - 40)
        await page.mouse.wheel(0, 300)
        await settle()
        await expect.poll(() => sceneBox.evaluate(box => box.scrollTop)).toBeGreaterThan(0)
        assert.equal(await page.evaluate(() => scrollY), 0, 'Wheel must not scroll the parent page')
        await sceneBox.evaluate(box => { box.scrollTop = 0 })
        await firstAccount.click()
        await expect(firstAccount).toHaveAttribute('aria-expanded', 'false')
        for (const filter of ['Windows', 'Allowances', 'Balances', 'All']) {
          await page.getByRole('radio', { name: new RegExp(`^${filter}\\b`) }).click()
        }
        await expect(accounts.locator('tbody > tr')).toHaveCount(6)
        await firstAccount.click()
      } else {
        await expect(year).toContainText('141.6B')
        await expect(year.locator('[data-state="not-scanned"]')).toHaveCount(0)
        await heatGeometry('Tokens or cost per day, last 12 months')
        await year.getByRole('combobox', { name: 'Measure' }).selectOption('cost')
        await heatGeometry('Tokens or cost per day, last 12 months')
        const before = await year.innerHTML()
        await year.getByRole('combobox', { name: 'Show by' }).selectOption('agent')
        assert.notEqual(await year.innerHTML(), before)
        await heatGeometry('Tokens or cost per day, per runtime, last 13 weeks')
        await year.getByRole('combobox', { name: 'Show by' }).selectOption('hour')
        await heatGeometry('Tokens or calls by local weekday and hour, last 12 months')
        await year.getByRole('combobox', { name: 'Measure' }).selectOption('calls')
        await expect(year).toContainText('Calls, last 12 months')
        await heatGeometry('Tokens or calls by local weekday and hour, last 12 months')
        await year.getByRole('combobox', { name: 'Show by' }).selectOption('year')
        await year.getByRole('combobox', { name: 'Measure' }).selectOption('tokens')
        const heat = year.getByRole('group', { name: 'Tokens or cost per day, last 12 months', exact: true })
        await heat.locator('[data-level]').last().hover()
        await expect(year.locator('[data-slot="chart-tip"]')).toBeVisible()
      }
      if (capture) await shot('view')
    }
    for (const [origin, capture] of [[buildOrigin, false], [previewOrigin, true]]) {
      await page.goto(capture ? `${origin}preview.html?site-scene=${name}&theme=${theme}` : `${origin}?view=${name}&theme=${theme}`)
      await page.clock.runFor(600)
      await page.evaluate(() => document.fonts.ready)
      if (name !== 'dashboard') await focusedPolish()
      await (name === 'dashboard' ? exerciseDashboard : exerciseFocused)(capture)
      await page.evaluate(value => postMessage({ type: 'theme', value }, '*'), theme === 'light' ? 'dark' : 'light')
      await expect(page.locator('body[data-hd-dark-theme]')).toHaveCount(theme === 'light' ? 1 : 0)
    }
    for (const explicit of [true, false]) {
      await page.emulateMedia({ reducedMotion: explicit ? 'no-preference' : 'reduce' })
      await page.goto(`${buildOrigin}?view=${name}&theme=${theme}${explicit ? '&motion=reduce' : ''}`)
      await page.clock.runFor(600)
      await expect(sceneBox).toHaveAttribute('data-scene-motion', 'reduce')
      const control = name === 'dashboard-limits'
        ? accounts.getByRole('button', { name: 'Details for dev@example.com', exact: true })
        : name === 'dashboard-activity'
          ? year.getByRole('combobox', { name: 'Show by' })
          : cost.getByRole('combobox', { name: 'Bars or line' })
      if (name === 'dashboard' || name === 'dashboard-spend') await control.selectOption('line')
      else if (name === 'dashboard-activity') await control.selectOption('agent')
      else await control.click()
      await page.evaluate(() => postMessage({ type: 'visible', value: false }, '*'))
      await page.clock.fastForward(60_000)
      if (name === 'dashboard' || name === 'dashboard-spend') await expect(control).toHaveValue('line')
      else if (name === 'dashboard-activity') await expect(control).toHaveValue('agent')
      else await expect(control).toHaveAttribute('aria-expanded', 'true')
      if (name === 'dashboard') {
        await breakdown.getByRole('radio', { name: 'By model', exact: true }).click()
        await expect(breakdown).toContainText('claude-opus-5-5')
      } else if (name === 'dashboard-activity') await heatGeometry('Tokens or cost per day, per runtime, last 13 weeks')
      else if (name !== 'dashboard-limits') await fit()
    }
    assert.deepEqual(external, [], 'The embed made an external request')
    assert.deepEqual(errors, [], 'Scene errors')
    await page.close()
    console.log(`PASS ${name}/${theme}: build and preview controls, theme, reduced motion, geometry, local requests`)
  }
  assert.deepEqual(polishFailures, [], 'Focused Dashboard polish regressions')
  // The tour's pages: the whole App window on one destination, at 1:1.
  const TOUR_TEXT = { 'tour-teams': 'Needs you', 'tour-run': 'Writer', 'tour-flows': 'matching Runs', 'tour-library': 'code-review', 'tour-runtimes': 'Ready', 'tour-chats': 'Chats', 'hero-race': 'To: Both',
    'showcase-run': 'Write → Check', 'showcase-board': 'Add jitter to the backoff',
    // The home page's story, each scene and its phone-wide twin by something only it draws.
    'home-team': 'A decision is waiting', 'home-team-narrow': 'A decision is waiting', 'home-pick': 'The judge picked B', 'home-pick-narrow': 'The judge picked B',
    'home-limits': 'What is left', 'home-limits-narrow': 'What is left', 'home-switch': 'Switched from Codex to Claude Code', 'home-switch-narrow': 'Switched from Codex to Claude Code',
    'home-point': 'The class page', 'home-point-narrow': 'The class page', 'home-walkthrough': 'Take the seat in one step', 'home-walkthrough-narrow': 'Take the seat in one step',
    'home-assistant': 'Allow this assistant?', 'home-assistant-narrow': 'Allow this assistant?' }
  for (const [name, scene] of Object.entries(SCENES).filter(([name]) => !isDashboardScene(name))) for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: scene.width, height: scene.height }, colorScheme: theme })
    const errors = [], external = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('request', request => { if (!request.url().startsWith(buildOrigin) && !request.url().startsWith('data:')) external.push(request.url()) })
    await page.goto(`${buildOrigin}?view=${name}&theme=${theme}`)
    const box = page.locator('[data-site-scene]')
    await expect(box).toHaveAttribute('data-site-scene', name)
    assert.ok(TOUR_TEXT[name], `${name} needs a line of text only it renders`)
    // The annotation scene's words are inside the page it annotates: its frame is named for it.
    if (name.startsWith('home-point')) await expect(box.locator('iframe')).toHaveAttribute('title', /The class page/)
    else await expect(box).toContainText(TOUR_TEXT[name], { timeout: 15_000 })
    // The chat's composer offers a model list under the placeholder account.
    if (name === 'tour-chats') await expect(box).toContainText('GPT-6.2-Sol')
    // The Flows diagrams build themselves: some step or rule is not drawn yet while it plays.
    if (name === 'tour-flows') {
      await expect(page.locator('[data-flow-pending]').first()).toBeAttached()
      const widths = await page.locator('[data-slot="flow-mini-graph"]').evaluateAll(graphs => graphs.map(graph => [...new Set([...graph.querySelectorAll('[data-step] > rect')].map(rect => rect.getAttribute('width')))].length).filter(count => count > 0))
      assert.ok(widths.length > 0 && widths.every(count => count === 1), 'Every Flow card draws equal-width steps')
    }
    assert.deepEqual(await box.evaluate(node => ({ width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height, pageWidth: document.documentElement.scrollWidth })),
      { width: scene.width, height: scene.height, pageWidth: scene.width })
    await expect(page.locator('body[data-hd-dark-theme]')).toHaveCount(theme === 'dark' ? 1 : 0)
    await page.evaluate(value => postMessage({ type: 'theme', value }, '*'), theme === 'light' ? 'dark' : 'light')
    await expect(page.locator('body[data-hd-dark-theme]')).toHaveCount(theme === 'light' ? 1 : 0)
    await page.evaluate(value => postMessage({ type: 'theme', value }, '*'), theme)
    await page.waitForTimeout(600)
    // The race's left column is the real sidebar: its project lists the Team the race is running.
    if (name === 'hero-race') {
      await page.getByRole('button', { name: 'Show sidebar' }).click()
      await expect(page.getByRole('button', { name: /Runner game comparison/ }).first()).toBeVisible()
      const column = box.locator('[data-left-column]')
      const hide = column.locator('button[aria-label="Hide sidebar"]')
      await expect(column).toHaveAttribute('inert', '')
      await expect(hide).toHaveCount(1)
      await expect(column.locator('button').filter({ hasText: 'Runner game comparison' }).first()).toBeVisible()
      const target = await hide.boundingBox()
      assert.ok(target && target.width > 0 && target.height > 0, 'The inert control must be laid out')
      await hide.evaluate(node => node.focus())
      assert.equal(await hide.evaluate(node => document.activeElement === node), false, 'Inert controls must refuse keyboard focus')
      await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2)
      await expect(column).toHaveAttribute('inert', '')
      await expect(hide).toHaveCount(1)
      // Restage the initial scene for the frame; this is not a user close interaction.
      await page.goto(`${buildOrigin}?view=${name}&theme=${theme}`)
      await expect(box).toHaveAttribute('data-site-scene', name)
      await expect(box).toContainText(TOUR_TEXT[name])
      await expect(page.locator('body[data-hd-dark-theme]')).toHaveCount(theme === 'dark' ? 1 : 0)
      await expect(page.getByRole('button', { name: 'Show sidebar' })).toBeVisible()
      assert.deepEqual(await box.evaluate(node => ({ width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height, pageWidth: document.documentElement.scrollWidth })),
        { width: scene.width, height: scene.height, pageWidth: scene.width })
    }
    const buffer = await page.screenshot()
    const file = join(out, `${name}-${theme}.png`)
    writeFileSync(file, buffer)
    frames.push({ label: `${name} · ${theme}`, file, buffer, width: scene.width, height: scene.height })
    assert.deepEqual(external, [], 'The embed made an external request')
    assert.deepEqual(errors, [], 'Scene errors')
    await page.close()
    console.log(`PASS ${name}/${theme}: page, geometry, theme, local requests`)
  }
  for (const [name, scene] of Object.entries(SCENES)) {
    const scale = name === 'dashboard' ? .5 : 1
    const width = scene.width * scale, height = scene.height * scale
    const embed = await browser.newPage({ viewport: { width, height } })
    await embed.setContent(`<style>html,body{margin:0;overflow:hidden}iframe{width:${scene.width}px;height:${scene.height}px;border:0;transform:scale(${scale});transform-origin:0 0}</style><script>window.ready=false;addEventListener('message',event=>{if(event.data?.type==='hdDemoReady')window.ready=true})</script><iframe src="${buildOrigin}?view=${name}&motion=reduce"></iframe>`)
    await expect(embed.frameLocator('iframe').locator('[data-site-scene]')).toHaveCSS('width', `${scene.width}px`)
    await expect.poll(() => embed.evaluate(() => window.ready)).toBe(true)
    assert.deepEqual(await embed.locator('iframe').boundingBox(), { x: 0, y: 0, width, height })
    // Reduced motion shows the finished Flows page: nothing is held back.
    if (name === 'tour-flows') {
      const inner = embed.frameLocator('iframe')
      await expect(inner.locator('[data-slot="flow-mini-graph"] [data-step]').first()).toBeVisible()
      await embed.waitForTimeout(1200)
      assert.equal(await inner.locator('[data-flow-pending]').count(), 0, 'Reduced motion leaves the Flow diagrams whole')
    }
    await embed.close()
  }
  const sheet = await browser.newPage({ viewport: { width: 1440, height: 672 } })
  await sheet.setContent(`<style>body{margin:0;background:#eee;font:14px sans-serif}main{display:grid;grid-template-columns:repeat(3,480px)}figure{margin:0}figcaption{padding:8px;height:20px}img{width:480px;height:auto;display:block}</style><main>${frames.map(frame => `<figure><figcaption>${frame.label}</figcaption><img width="${frame.width}" height="${frame.height}" src="data:image/png;base64,${frame.buffer.toString('base64')}"></figure>`).join('')}</main>`)
  await sheet.screenshot({ path: join(out, 'sheet.png'), fullPage: true })
  writeFileSync(join(out, 'report.json'), JSON.stringify({ views: Object.keys(SCENES), themes: ['light', 'dark'], frames: frames.map(frame => frame.file), passed: true }, null, 2))
  console.log(`PASS iframe scaling; ${frames.length} frames and contact sheet written to .lead-out/site-scenes`)
} finally {
  await browser?.close()
  await preview.close()
  await new Promise(done => built.close(done))
}
