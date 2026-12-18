import { mkdirSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { applyEditorModeFrameActions } from './editor-mode-frame-actions'
import { applyPageFrameActions } from './frame-page-actions'
import { installFramePreviewFixture } from './frame-preview-fixture'
import { openWallDestination } from './frame-wall-actions'
import { WALL_DESTINATIONS, WALL_THEMES, WALL_TIME, type WallDestination } from './frame-wall-destinations'
import { applyLeftColumnActions, applySettingsNavigationActions } from './left-column-actions'

test.use({ viewport: { width: 1280, height: 840 }, actionTimeout: 6_000, trace: 'off' })

const projectDisclosure = '[data-dashboard-table="projects"] td:first-child button[aria-expanded]'
const dashboardHoverControl = `${projectDisclosure}, [aria-label="Filter accounts by shape"] [data-slot="toggle-group-item"]`
const dashboardHoverFrames = ['dashboard-plans', 'dashboard-scoped-plans', 'dashboard-borrowed-plans', 'dashboard-projects']

const armedDraft = 'frame-wall=draft&frame-details-case=armed'

async function openFrame(page: Page, destination: WallDestination, theme: 'light' | 'dark') {
  await page.goto(`/preview.html?${destination.query}&theme=${theme}`)
  await expect(page.locator('[data-frame-id="frame-wall"]')).toBeVisible()
  if (destination.surface !== 'pattern') {
    await page.waitForFunction(() => Boolean((window as Window & { __hdFrameWall?: unknown }).__hdFrameWall))
    await page.evaluate(async () => {
      await (window as Window & { __hdFrameWall: { ready: Promise<void> } }).__hdFrameWall.ready
    })
  }
  await applyPageFrameActions(page, destination)
  await applyLeftColumnActions(page, destination)
  await applySettingsNavigationActions(page, destination)
  await openWallDestination(page, destination)
  await applyEditorModeFrameActions(page, destination.id)
  if (destination.id === 'settings-appearance') {
    await expect(page.getByLabel('Code editor preview').locator('.cm-content')).toContainText('export const plan')
  }
  if (dashboardHoverFrames.includes(destination.id)) {
    // The page transition can still cover the table after the wall is ready.
    // Wait until its real controls can receive the pointer before sampling.
    await page.locator(dashboardHoverControl).last().hover()
  }
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}

async function auditHover(page: Page) {
  // Read the resting and hovered fills at their endpoints. Sampling a color
  // transition immediately after a pointer move can see the resting value
  // on one browser and a partially painted fill on another.
  await page.addStyleTag({ content: '* { transition: none !important }' })
  await page.mouse.move(0, 0)
  const candidates = await page.evaluate(() => {
    const selector = 'button, a[href], summary, input, select, [role="button"], [role="link"], [role="tab"], [role="radio"], [role="switch"], [role="checkbox"], [role^="menuitem"], [role="option"], [role="treeitem"], [role="row"][tabindex], [data-interactive]'
    const radiusRules: { selector: string; token: string; corner?: number }[] = []
    const cornerProperties = [
      ['border-top-left-radius', 'border-start-start-radius'],
      ['border-top-right-radius', 'border-start-end-radius'],
      ['border-bottom-right-radius', 'border-end-end-radius'],
      ['border-bottom-left-radius', 'border-end-start-radius'],
    ]
    const tokenOf = (value: string) => value.match(/^var\(\s*(--[\w-]+)[),]/)?.[1]
    const readRules = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) continue
        if (rule instanceof CSSStyleRule) {
          const token = tokenOf(rule.style.borderRadius)
          if (token) radiusRules.push({ selector: rule.selectorText, token })
          for (const [corner, properties] of cornerProperties.entries()) {
            for (const property of properties) {
              const token = tokenOf(rule.style.getPropertyValue(property))
              if (token) radiusRules.push({ selector: rule.selectorText, token, corner })
            }
          }
        }
        if (rule instanceof CSSGroupingRule) readRules(rule.cssRules)
      }
    }
    for (const sheet of document.styleSheets) readRules(sheet.cssRules)
    return [...document.querySelectorAll<HTMLElement>(selector)].flatMap((node, index) => {
      if (node.matches(':disabled, [aria-disabled="true"]') || !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return []
      const box = node.getBoundingClientRect()
      const l = Math.max(box.left, 0), r = Math.min(box.right, innerWidth)
      const t = Math.max(box.top, 0), b = Math.min(box.bottom, innerHeight)
      if (r <= l || b <= t) return []
      for (const fy of [0.5, 0.2, 0.8]) for (const fx of [0.5, 0.2, 0.8]) {
        const x = l + (r - l) * fx, y = t + (b - t) * fy
        const hit = document.elementFromPoint(x, y)
        if (hit?.closest(selector) !== node) continue
        node.dataset.hoverAudit = String(index)
        let cutByScroll = false
        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
          if (parent.scrollHeight <= parent.clientHeight || !/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) continue
          const port = parent.getBoundingClientRect()
          cutByScroll ||= box.top < port.top - 0.5 || box.bottom > port.bottom + 0.5
        }
        const radiusTokens = radiusRules.filter(rule => node.matches(rule.selector))
        return [{ index, x, y, rest: getComputedStyle(node).backgroundColor, cutByScroll, radiusTokens }]
      }
      return []
    })
  })
  const offenders = []
  let fills = 0
  let dashboardFills = 0
  for (const { index, x, y, rest, cutByScroll, radiusTokens } of candidates) {
    // A list row partway into its scrollport is in transit. Scroll the list
    // to audit its whole plate, then return to the original frame position.
    const scrolled = cutByScroll ? await page.evaluate(index => {
      const node = document.querySelector<HTMLElement>(`[data-hover-audit="${index}"]`)
      if (!node) return []
      const offsets = []
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (parent.scrollHeight <= parent.clientHeight || !/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) continue
        const port = parent.getBoundingClientRect()
        const box = node.getBoundingClientRect()
        if (box.top >= port.top - 0.5 && box.bottom <= port.bottom + 0.5) continue
        const delta = (box.top + box.bottom - port.top - port.bottom) / 2
        parent.dataset.hoverAuditScroll = String(offsets.length)
        offsets.push(parent.scrollTop)
        parent.scrollTop += delta / parent.currentCSSZoom
      }
      return offsets
    }, index) : []
    if (scrolled.length) {
      const plate = await page.locator(`[data-hover-audit="${index}"]`).boundingBox()
      if (plate) await page.mouse.move(plate.x + plate.width / 2, plate.y + plate.height / 2)
    } else await page.mouse.move(x, y)
    const result = await page.evaluate(({ index, rest, radiusTokens, cutByScroll, dashboardHoverControl }) => {
      const node = document.querySelector<HTMLElement>(`[data-hover-audit="${index}"]`)
      if (!node?.matches(':hover')) return null
      const style = getComputedStyle(node)
      if (style.backgroundColor === rest || style.backgroundColor === 'rgba(0, 0, 0, 0)') return null
      const box = node.getBoundingClientRect()
      // A transcript following its end can keep its scroll offset while a
      // popup is open. A partly visible row there has no whole plate to audit
      // until it scrolls into view, even if a sliver can receive the pointer.
      if (cutByScroll) for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (parent.scrollHeight <= parent.clientHeight || !/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) continue
        const port = parent.getBoundingClientRect()
        if (box.top < port.top - 0.5 || box.bottom > port.bottom + 0.5) return null
      }
      const px = (value: string) => parseFloat(value) || 0
      const zoom = node.currentCSSZoom
      const slot = (element: Element) => element.getAttribute('data-slot') ?? element.getAttribute('role') ?? element.tagName.toLowerCase()
      const failures: string[] = []
      const clip = (element: HTMLElement) => {
        const rect = element.getBoundingClientRect()
        const css = getComputedStyle(element)
        const scale = element.currentCSSZoom
        const margin = px(css.overflowClipMargin.split(' ').at(-1) ?? '') * scale
        return {
          x: /^(hidden|clip)$/.test(css.overflowX), y: /^(hidden|clip)$/.test(css.overflowY),
          left: rect.left + px(css.borderLeftWidth) * scale - (css.overflowX === 'clip' ? margin : 0),
          right: rect.right - px(css.borderRightWidth) * scale + (css.overflowX === 'clip' ? margin : 0),
          top: rect.top + px(css.borderTopWidth) * scale - (css.overflowY === 'clip' ? margin : 0),
          bottom: rect.bottom - px(css.borderBottomWidth) * scale + (css.overflowY === 'clip' ? margin : 0),
        }
      }
      const border = { left: px(style.borderLeftWidth), right: px(style.borderRightWidth) }
      const painted = style.backgroundClip === 'padding-box'
        ? { left: box.left + border.left * zoom, right: box.right - border.right * zoom }
        : box
      // Positioned flyouts can escape a DOM ancestor's clip. Start checking
      // again at their containing block, where normal clipping resumes.
      const clipping = { left: -Infinity, right: Infinity, top: -Infinity, bottom: Infinity }
      const clippers = new Set<string>()
      for (let element: HTMLElement | null = node; element;) {
        const position = getComputedStyle(element).position
        element = (position === 'absolute' || position === 'fixed')
          ? element.offsetParent as HTMLElement | null
          : element.parentElement
        if (!element) continue
        const c = clip(element)
        if (c.x) {
          clipping.left = Math.max(clipping.left, c.left)
          clipping.right = Math.min(clipping.right, c.right)
          if (painted.left < c.left - 0.5 || painted.right > c.right + 0.5) clippers.add(slot(element))
        }
        if (c.y) {
          clipping.top = Math.max(clipping.top, c.top)
          clipping.bottom = Math.min(clipping.bottom, c.bottom)
          if (box.top < c.top - 0.5 || box.bottom > c.bottom + 0.5) clippers.add(slot(element))
        }
      }
      if (painted.left < clipping.left - 0.5 || painted.right > clipping.right + 0.5
        || box.top < clipping.top - 0.5 || box.bottom > clipping.bottom + 0.5) {
        failures.push(`clipped by ${[...clippers].join(', ')}`)
      }
      let left = Infinity, right = -Infinity
      const addInk = (rect: DOMRect, element: HTMLElement) => {
        let l = rect.left, r = rect.right
        for (let parent: HTMLElement | null = element; parent && parent !== node; parent = parent.parentElement) {
          const c = clip(parent)
          if (c.x) { l = Math.max(l, c.left); r = Math.min(r, c.right) }
        }
        if (r - l > 1 && rect.height > 1) { left = Math.min(left, l); right = Math.max(right, r) }
      }
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
      let words = false
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const parent = text.parentElement!
        if (!text.textContent?.trim() || parent.closest('svg, .sr-only') || !parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
        const range = document.createRange()
        range.selectNodeContents(text)
        for (const rect of range.getClientRects()) addInk(rect, parent)
        words = true
      }
      for (const icon of node.querySelectorAll('svg, img')) {
        if (!icon.parentElement || !icon.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
        addInk(icon.getBoundingClientRect(), icon.parentElement)
      }
      if (Number.isFinite(left)) {
        const start = (left - painted.left) / zoom, end = (painted.right - right) / zoom
        // The left-column grid reserves its first and last tracks as padding.
        const tracks = node.matches('[data-left-disclosable] > [data-slot="sidebar-menu-button"]')
          ? style.gridTemplateColumns.split(' ')
          : []
        const padStart = px(style.paddingLeft) + px(tracks[0] ?? '')
        const padEnd = px(style.paddingRight) + px(tracks.at(-1) ?? '')
        const centredIcon = !words && Math.abs(box.width - box.height) <= 1 && Math.abs(start - end) <= 2
        // A full-width row can leave unused room after its label. Its insets
        // are its two CSS paddings; the ink must still stay within the plate.
        const distributed = /start|left|between|normal/.test(style.justifyContent)
          || [...node.children].some(child => px(getComputedStyle(child).flexGrow) > 0)
        // Blink stores each edge on a 1/64px layout grid. A Range and the
        // plate edge can round independently, especially at fractional zoom.
        const rounding = 2 / (64 * Math.min(zoom, 1))
        if (!centredIcon && (Math.min(start, end) < 4 - rounding
          || (distributed ? Math.abs(padStart - padEnd) : Math.abs(start - end)) > 2 + rounding)) {
          failures.push(`insets ${start.toFixed(3)}/${end.toFixed(3)} (padding ${padStart}/${padEnd}, font ${style.fontFamily.split(',')[0]} ${style.fontSize}, zoom ${zoom})`)
        }
      }
      const corners = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius]
      // Prefer the specific size's radius utility when it owns the shape.
      // Stylesheet-backed primitives name their token here.
      const utility = [...node.classList].findLast(name => /^rounded-(?:\(--hd-[\w-]+\)|sm|md|lg|full)$/.test(name))
      const namedRadius = utility?.startsWith('rounded-(')
        ? utility.slice('rounded-('.length, -1)
        : utility && `--hd-radius-${utility.slice('rounded-'.length)}`
      const primitiveRadius = node.matches('[data-menu-row]') ? '--hd-menu-row-radius'
        : node.matches('[data-slot="sidebar-menu-button"]') ? '--hd-nav-radius'
          : node.matches('[data-slot="tabs-trigger"]') ? '--hd-radius-sm'
            : node.matches('[data-slot="popover-trigger"]') ? '--hd-radius-sm'
              : undefined
      const lightRow = node.classList.contains('in-data-[register=light]:rounded-(--hd-radius-sm)') && node.closest('[data-register="light"]')
      const radius = lightRow ? '--hd-radius-sm' : namedRadius ?? primitiveRadius
      const tokens = radius ? [{ token: radius, corner: undefined }] : radiusTokens
      // Chromium clamps large radii to half the box when it paints a pill.
      const cap = Math.min(box.width, box.height) / (2 * zoom)
      const resolved = new Map<string, number>()
      for (const { token } of tokens) {
        if (resolved.has(token)) continue
        const probe = document.createElement('span')
        probe.hidden = true
        probe.style.borderRadius = style.getPropertyValue(token)
        document.body.append(probe)
        resolved.set(token, px(getComputedStyle(probe).borderTopLeftRadius))
        probe.remove()
      }
      const matchesRadius = corners.every((actual, index) => tokens.some(({ token, corner }) => {
        const expected = resolved.get(token) ?? 0
        return (corner === undefined || corner === index) && expected > 0
          && Math.abs(Math.min(px(actual), cap) - Math.min(expected, cap)) <= 0.5
      }))
      // These square bands maintain continuity across table columns and
      // the lanes of the virtualized commit graph. Other checks still apply.
      const squareDataBand = corners.every(corner => px(corner) === 0) && (
        node.matches('[role="row"][id^="git-commit-"]') && node.closest('[role="grid"][aria-label="Commits"]')
        || node.matches('tr[data-interactive]') && node.closest('table[data-slot="table"]')
      )
      if (!matchesRadius && !squareDataBand) {
        failures.push(`radius ${corners.join('/')} does not match ${[...resolved.keys()].join(' or ') || 'a primitive token'}`)
      }
      return {
        name: (node.getAttribute('aria-label') ?? node.getAttribute('title') ?? node.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 65),
        slot: slot(node), variant: node.getAttribute('data-variant'), radius: style.borderTopLeftRadius,
        dashboard: node.matches(dashboardHoverControl),
        failures, classes: failures.length ? [...node.classList].filter(name => name.startsWith('_')) : undefined,
      }
    }, { index, rest, radiusTokens, cutByScroll, dashboardHoverControl })
    if (scrolled.length) await page.evaluate(offsets => {
      for (const [index, offset] of offsets.entries()) {
        const parent = document.querySelector<HTMLElement>(`[data-hover-audit-scroll="${index}"]`)
        if (parent) {
          parent.scrollTop = offset
          delete parent.dataset.hoverAuditScroll
        }
      }
    }, scrolled)
    if (!result) continue
    fills++
    if (result.dashboard) dashboardFills++
    if (result.failures.length) offenders.push(result)
  }
  return { candidates: candidates.length, fills, dashboardFills, offenders }
}

for (const theme of WALL_THEMES) for (const scale of [1, 1.5]) test.describe(`${theme} · ${scale * 100}%`, () => {
  // Desktop text size is Chromium page zoom. Match its smaller CSS viewport
  // at the same 1280 × 840 output size, without changing the CSS pixel grid.
  test.use({ viewport: { width: Math.round(1280 / scale), height: 840 / scale }, deviceScaleFactor: scale })
  for (const destination of [...WALL_DESTINATIONS, { id: 'armed-draft', query: armedDraft }]) {
    test(`${destination.id} hover bounds`, async ({ page }, info) => {
      await installFramePreviewFixture(page)
      await page.clock.setFixedTime(WALL_TIME)
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
      await openFrame(page, destination, theme)
      const result = await auditHover(page)

      await info.attach('hover audit', { contentType: 'application/json', body: JSON.stringify(result) })
      if (['armed-draft', 'conversation-browser', 'conversation-git', 'left-work', 'settings-appearance', 'team-run-details'].includes(destination.id)) {
        expect(result.fills, 'the frame must expose hoverable controls').toBeGreaterThan(0)
      }
      if (dashboardHoverFrames.includes(destination.id)) {
        expect(result.dashboardFills, 'the Dashboard table controls must be audited').toBeGreaterThan(0)
      }
      expect(result.offenders).toEqual([])
      if (destination.id === 'dashboard-projects') {
        const edges = await page.locator(projectDisclosure).evaluateAll(buttons => buttons.map(button => {
          const cell = button.closest('td')!
          const cellStyle = getComputedStyle(cell)
          const box = cell.getBoundingClientRect()
          const plate = button.getBoundingClientRect()
          const glyph = button.querySelector('svg')!.getBoundingClientRect()
          const style = getComputedStyle(button)
          return [
            glyph.left - (box.left + parseFloat(cellStyle.paddingLeft)),
            plate.right - parseFloat(style.paddingRight) - (box.right - parseFloat(cellStyle.paddingRight)),
          ]
        }))
        for (const [start, end] of edges) {
          expect(Math.abs(start!), 'the disclosure glyph stays on its cell inset').toBeLessThanOrEqual(0.5)
          expect(Math.abs(end!), 'hover padding preserves the cell content width').toBeLessThanOrEqual(0.5)
        }
      }
    })
  }
})

test('fractional hover geometry accepts even padding and rejects missing or uneven padding', async ({ page }) => {
  await page.setContent(`<!doctype html><style>
    :root { --hd-radius-sm: 6px; }
    section { display: flex; gap: 12px; margin-left: 13.3px; zoom: 1.5; }
    button { display: inline-flex; justify-content: center; padding: 0 4px;
      border: none; border-radius: var(--hd-radius-sm); background: transparent; font: 13px Arial; }
    button:hover { background: #ddd; }
    #flush { padding-right: 0; }
    #uneven { padding-right: 7px; font-family: serif; }
  </style>
  <section>
    <button>Even padding</button>
    <button id="flush">Flush label</button>
    <button id="uneven">Uneven padding</button>
  </section>`)
  await page.getByRole('button', { name: 'Uneven padding' }).hover()
  const result = await auditHover(page)
  expect(result).toMatchObject({ candidates: 3, fills: 3 })
  expect(result.offenders.map(({ name, failures }) => [name, failures.map(failure => failure.split(' ')[0])])).toEqual([
    ['Flush label', ['insets']],
    ['Uneven padding', ['insets']],
  ])
})

test('armed draft keeps even folder and Details hover bounds', async ({ page }) => {
  await openFrame(page, { id: 'owner-cases', query: armedDraft }, 'light')
  const toolbar = page.locator('[data-slot="composer-tools"]:visible').last()
  const folder = toolbar.locator('button').filter({ has: page.locator('[data-composer-folder-name]') })
  const worktree = toolbar.getByRole('button', { name: 'New worktree', exact: true })
  const rail = page.getByRole('button', { name: 'Toggle rail', exact: true })
  const evidence = process.env.HOVER_EVIDENCE
  if (evidence) mkdirSync('output/hover-evidence', { recursive: true })
  const capture = async (number: number, clip: { x: number; y: number; width: number; height: number }) => {
    if (evidence) await page.screenshot({ path: `output/hover-evidence/${evidence}-${number}.png`, clip })
  }
  if (await rail.getAttribute('aria-expanded') === 'true') await rail.click()
  await expect(folder).toBeVisible()
  await expect(worktree).toBeVisible()
  const a = (await folder.boundingBox())!, b = (await worktree.boundingBox())!
  const composerCrop = { x: a.x - 36, y: a.y - 16, width: b.x + b.width - a.x + 52, height: Math.max(a.height, b.height) + 32 }
  await folder.hover()
  await capture(3, composerCrop)
  await worktree.hover()
  await capture(4, composerCrop)
  const horizontalPadding = (button: Element) => {
    const css = getComputedStyle(button)
    return [parseFloat(css.paddingLeft), parseFloat(css.paddingRight)]
  }
  const folderPadding = await folder.evaluate(horizontalPadding)
  const worktreePadding = await worktree.evaluate(horizontalPadding)

  if (await rail.getAttribute('aria-expanded') !== 'true') await rail.click()
  const card = page.getByRole('region', { name: 'Starts in', exact: true })
  const details = card.getByRole('button', { name: 'Details', exact: true })
  await details.hover()
  const c = (await card.boundingBox())!
  const d = (await details.boundingBox())!
  await capture(2, { x: c.x - 8, y: c.y - 8, width: c.width + 16, height: c.height + 16 })
  expect.soft(folderPadding).toEqual(worktreePadding)
  expect.soft(Math.min(...folderPadding)).toBeGreaterThanOrEqual(4)
  const inset = [d.x - c.x, c.x + c.width - d.x - d.width, c.y + c.height - d.y - d.height]
  expect(Math.max(...inset) - Math.min(...inset)).toBeLessThanOrEqual(0.5)
  const rowEdge = await card.locator('[data-slot="summary-item"]').first().evaluate(row =>
    row.getBoundingClientRect().left + parseFloat(getComputedStyle(row).paddingLeft))
  const label = (await details.getByText('Details', { exact: true }).boundingBox())!
  expect(Math.abs(label.x - rowEdge)).toBeLessThanOrEqual(0.5)
  await details.click()
  await expect(card.getByText(/Source folder; the worktree is made/)).toBeVisible()
  await details.press('Space')
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  await folder.click()
  await expect(page.getByRole('menuitem', { name: 'Choose folder…' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(folder).toBeFocused()
})
