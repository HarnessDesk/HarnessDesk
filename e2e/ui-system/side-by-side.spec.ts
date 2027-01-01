import { expect, test, type Page } from '@playwright/test'
import { COLLECT, textReasons, USER } from '../../script/shots/audit.mjs'

for (const theme of ['light', 'dark'] as const) {
  test(`the shared dock is transparent and an empty Conversation dock takes no space in ${theme}`, async ({ page }) => {
    await page.setViewportSize({width:1440, height:900})
    await page.goto('/preview.html?comparison-verdict=combined')
    await page.getByRole('combobox', {name:'theme', exact:true}).selectOption(theme)
    const frame = page.locator('[data-frame-id="comparison-combined"]')
    await frame.scrollIntoViewIfNeeded()
    const dock = frame.locator('[data-shared-composer]')
    expect(await dock.evaluate(node => getComputedStyle(node).backgroundImage)).toBe('none')
    expect(await dock.evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
    const conversationDock = frame.locator('[data-mode="conversation"] [data-slot="conversation-dock"]')
    await expect(conversationDock).toHaveCount(1)
    await expect(conversationDock).toBeHidden()
  })

  test(`tile transcripts open at latest and follow dock resizing in ${theme}`, async ({ page }) => {
    await page.setViewportSize({width:1440, height:900})
    await page.goto('/preview.html?side-by-side&isolate')
    await page.getByRole('combobox', {name:'theme', exact:true}).selectOption(theme)
    const frame = page.locator('[data-frame-id="comparison-picked"]')
    // Leave transcript space after the shell's body controls and the enlarged dock.
    await frame.locator('[data-side-by-side-container]').evaluate(node => {node.style.height = '700px'})
    await frame.locator('[data-side-by-side-container]').scrollIntoViewIfNeeded()
    await page.evaluate(() => document.fonts.ready)
    const grid = frame.locator('[data-slot="side-by-side-grid"]')
    const scrollers = grid.locator('[data-slot="side-by-side-tile"]:not([data-hidden]) [data-live-transcript]')
    await expect(scrollers).toHaveCount(2)
    const atLatest = () => scrollers.evaluateAll(nodes => nodes.map(node => Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop) <= 1))
    await expect.poll(atLatest).toEqual([true, true])
    await expect(frame.getByRole('button', {name:'Jump to latest'})).toHaveCount(0)
    // The measured dock covers the decision, delivery row and wait hint alike.
    const dock = frame.locator('[data-shared-composer]')
    const height = () => dock.evaluate(node => (node as HTMLElement).offsetHeight)
    const initialHeight = await height()
    const dockMeasured = () => grid.evaluate(node => Math.abs(parseFloat((node as HTMLElement).style.getPropertyValue('--composer-h'))
      - node.querySelector<HTMLElement>('[data-shared-composer]')!.offsetHeight))
    await dock.evaluate(node => {node.style.paddingTop = '100px'})
    // Wait for the reserve to change before checking follow, so a stale
    // pre-resize bottom cannot satisfy the assertion.
    await expect.poll(height).toBeGreaterThan(initialHeight)
    await expect.poll(dockMeasured).toBe(0)
    await expect.poll(atLatest).toEqual([true, true])
    const dockTop = (await dock.boundingBox())!.y
    for (const scroller of await scrollers.all()) {
      const answer = (await scroller.locator('[data-part="answer"]').last().boundingBox())!
      expect(answer.y).toBeGreaterThanOrEqual((await scroller.boundingBox())!.y)
      expect(answer.y + answer.height).toBeLessThanOrEqual(dockTop)
    }
    await expect(frame.getByRole('button', {name:'Jump to latest'})).toHaveCount(0)
    await dock.evaluate(node => {node.style.paddingTop = ''})
    await expect.poll(height).toBe(initialHeight)
    await expect.poll(dockMeasured).toBe(0)
    await expect.poll(atLatest).toEqual([true, true])
  })

  test(`text stays reachable above the dock while the other tile stays at latest in ${theme}`, async ({ page }) => {
    await page.setViewportSize({width:1440, height:900})
    await page.goto('/preview.html?comparison-verdict')
    await page.getByRole('combobox', {name:'theme', exact:true}).selectOption(theme)
    const frame = page.locator('[data-frame-id="comparison-picked"]')
    const scrollers = frame.locator('[data-live-transcript]')
    await expect(scrollers.nth(0).locator('[data-part="answer"]')).toHaveCount(5)
    await expect.poll(() => scrollers.evaluateAll(nodes => nodes.every(node => Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop) <= 1))).toBe(true)
    await frame.locator('[data-side-by-side-container]').scrollIntoViewIfNeeded()
    const dock = frame.locator('[data-shared-composer]')
    const left = scrollers.nth(0)
    const line = left.locator('[data-part="answer"] p').nth(2)
    const tileDock = frame.locator('[data-slot="side-by-side-tile"]').first().locator('[data-slot="conversation-dock"]')
    // A reader scrolls with the wheel; follow releases only on that gesture.
    // Wheel deltas need not land exactly, so measure and correct until within a pixel.
    // Read just above the transcript's lower edge, where the dock used to overlap it.
    const leftBox = (await left.boundingBox())!
    const textBottom = async () => {
      const box = (await line.boundingBox())!
      return box.y + box.height
    }
    const transcriptBottom = async () => {
      const box = (await left.boundingBox())!
      return box.y + box.height
    }
    await page.mouse.move(leftBox.x + 24, leftBox.y + 24)
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const delta = await textBottom() - await transcriptBottom() + 12
      if (Math.abs(delta) <= 1) break
      await page.mouse.wheel(0, delta)
      await page.waitForTimeout(200)
    }
    await expect(frame.getByRole('button', {name:'Jump to latest'})).toHaveCount(1)
    await expect(tileDock).toBeVisible()
    const bottom = await transcriptBottom()
    expect((await tileDock.boundingBox())!.y).toBeCloseTo(bottom, 0)
    expect(await tileDock.evaluate(node => getComputedStyle(node).backgroundImage)).toBe('none')
    const lineBox = (await line.boundingBox())!
    const dockBox = (await dock.boundingBox())!
    expect(Math.abs(lineBox.y + lineBox.height - bottom + 12)).toBeLessThanOrEqual(1)
    expect(lineBox.y + lineBox.height).toBeLessThan(dockBox.y)
    expect(await page.evaluate(({x,y}) => Boolean(document.elementFromPoint(x,y)?.closest('[data-live-transcript]')), {
      x:lineBox.x + 20, y:lineBox.y + lineBox.height / 2,
    })).toBe(true)
    const last = (await scrollers.nth(1).locator('[data-part="answer"]').last().boundingBox())!
    expect(last.y + last.height).toBeLessThan(dockBox.y)
    const position = await left.evaluate(node => node.scrollTop)
    await dock.evaluate(node => {node.style.paddingTop = '100px'})
    await expect.poll(() => scrollers.nth(1).evaluate(node => Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop))).toBeLessThanOrEqual(1)
    expect(await left.evaluate(node => node.scrollTop)).toBe(position)
    await expect(frame.getByRole('button', {name:'Jump to latest'})).toHaveCount(1)
  })
}

const dial = (page: Page, label: string) =>
  page.locator('label').filter({ hasText: new RegExp(`^${label}`) }).locator('select').first()

const setPreviewDials = async (page: Page, theme: 'light' | 'dark', look: 'desk' | 'studio') => {
  await dial(page, 'theme').selectOption(theme)
  await expect(dial(page, 'theme')).toHaveValue(theme, { timeout: 10_000 })
  await dial(page, 'interface').selectOption(look)
  await expect(dial(page, 'interface')).toHaveValue(look, { timeout: 10_000 })
  await expect.poll(() => page.evaluate(() => document.body.getAttribute('data-hd-interface') ?? 'desk'), { timeout: 10_000 }).toBe(look)
}

const gotoPreview = async (page: Page) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  // The keyboard journey also focuses the separate Browser pane in the catalogue.
  await page.goto('/preview.html?side-by-side')
  await page.waitForSelector('[data-frame-id="side-by-side-four"] [data-slot="side-by-side-grid"]')
  await page.evaluate(async () => { await document.fonts.ready })
}

const frame = (page: Page, id: string) => page.locator(`[data-frame-id="${id}"]`)
const grid = (page: Page, id: string) => frame(page, id).locator('[data-slot="side-by-side-grid"]')

const measure = async (target: ReturnType<typeof grid>) => target.evaluate((node) => {
  const rect = (element: Element) => {
    const box = element.getBoundingClientRect()
    return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom }
  }
  const all = [...node.querySelectorAll<HTMLElement>('[data-slot="side-by-side-tile"]')]
  const shown = all.filter((tile) => !tile.hasAttribute('data-hidden'))
  const xs = [...new Set(shown.map((tile) => Math.round(tile.getBoundingClientRect().x)))]
  const ys = [...new Set(shown.map((tile) => Math.round(tile.getBoundingClientRect().y)))]
  return {
    all: all.length,
    shown: shown.length,
    columns: xs.length,
    rows: ys.length,
    widths: shown.map((tile) => tile.getBoundingClientRect().width),
    grid: rect(node),
    shownRects: shown.map(rect),
  }
})

const setWidth = async (page: Page, id: string, width: number) => {
  await frame(page, id).locator('[data-side-by-side-container]').evaluate((node, px) => {
    const element = node as HTMLElement
    const grid = element.querySelector<HTMLElement>('[data-slot="side-by-side-grid"]')
    if (!grid) throw new Error('room frame has no Side by side grid')
    const delta = px - grid.getBoundingClientRect().width
    element.style.width = `${element.getBoundingClientRect().width + delta}px`
    element.style.maxWidth = 'none'
  }, width)
  await expect.poll(async () => (await grid(page, id).boundingBox())?.width, { timeout: 10_000 }).toBe(width)
  await expectGridLayout(grid(page, id))
}

const expectedLayout = (width: number, count: number) => {
  // Keep this in step with columnsThatFit: floor((width + seam) / (tile + seam)).
  const fittingColumns = Math.max(0, Math.floor((width + 1) / (420 + 1)))
  const shown = count <= 1 || fittingColumns < 2 ? Math.min(count, 1) : count
  const columns = count <= 1 || fittingColumns < 2 ? 1 : count === 3 && fittingColumns >= 3 ? 3 : 2
  return { all: count, shown, columns, rows: Math.max(1, Math.ceil(shown / columns)) }
}

const expectGridLayout = async (target: ReturnType<typeof grid>) => {
  await expect.poll(async () => {
    const current = await measure(target)
    const expected = expectedLayout(current.grid.width, current.all)
    return current.all === expected.all && current.shown === expected.shown && current.columns === expected.columns && current.rows === expected.rows
  }, { timeout: 10_000 }).toBe(true)
}

const removeDelta = async (page: Page) => {
  await grid(page, 'side-by-side-four').locator('[data-slot="side-by-side-tile"]')
    .getByRole('button', { name: 'Delta actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Take off the grid' })).toBeVisible({ timeout: 10_000 })
  await page.getByRole('menuitem', { name: 'Take off the grid' }).click()
  await expect(grid(page, 'side-by-side-four').locator('[data-slot="side-by-side-tile"]')).toHaveCount(3, { timeout: 10_000 })
}

const expandedGeometry = (target: ReturnType<typeof grid>) => target.evaluate((node) => {
  const box = node.getBoundingClientRect()
  const tiles = [...node.querySelectorAll<HTMLElement>('[data-slot="side-by-side-tile"]')]
  const shown = tiles.filter((tile) => !tile.hasAttribute('data-hidden'))
  const hidden = tiles.filter((tile) => tile.hasAttribute('data-hidden'))
  const expanded = shown[0]?.getBoundingClientRect()
  const outside = (tile: HTMLElement) => {
    const rect = tile.getBoundingClientRect()
    return rect.right <= box.left || rect.left >= box.right || rect.bottom <= box.top || rect.top >= box.bottom
  }
  return {
    all: tiles.length,
    shown: shown.length,
    hidden: hidden.length,
    fills: Boolean(expanded && Math.abs(expanded.left - box.left) < 1 && Math.abs(expanded.top - box.top) < 1 && Math.abs(expanded.width - box.width) < 1 && Math.abs(expanded.height - box.height) < 1),
    hiddenStates: hidden.map((tile) => ({
      visibility: getComputedStyle(tile).visibility,
      transform: getComputedStyle(tile).transform,
      outside: outside(tile),
    })),
  }
})

const focusedIndex = (target: ReturnType<typeof grid>) => target.evaluate((node) => {
  const tiles = [...node.querySelectorAll<HTMLElement>('[data-slot="side-by-side-tile"]')]
  return tiles.findIndex((tile) => tile.querySelector('header[data-active]') !== null)
})

/** Keys reach a room only when focus is in it — a terminal elsewhere on the page eats them, as a terminal should. */
const focusRoom = (page: Page, id: string) =>
  page.evaluate((frameId) => {
    // A tile on the grid has no composer of its own (one composer speaks for
    // the grid), so the keys rest on the first tile itself.
    const tile = document.querySelector<HTMLElement>(`[data-frame-id="${frameId}"] [data-slot="side-by-side-tile"]`)
    if (!tile) throw new Error(`no tile in ${frameId} to focus`)
    tile.focus()
  }, id)

let keyReceiptId = 0
const pressAndObserveKeydown = async (page: Page, chord: string, code: string) => {
  const marker = `__hdSideBySideKeyReceipt${++keyReceiptId}`
  await page.evaluate(({ marker, code }) => {
    const listener = (event: KeyboardEvent) => {
      if (event.code !== code) return
      const registry = window as unknown as Record<string, { code: string; defaultPrevented: boolean }>
      setTimeout(() => { registry[marker] = { code: event.code, defaultPrevented: event.defaultPrevented } }, 0)
      window.removeEventListener('keydown', listener, true)
    }
    // Browser tab shortcuts stop propagation at document; capture proves
    // delivery; defer the receipt until dispatch has set defaultPrevented.
    window.addEventListener('keydown', listener, true)
  }, { marker, code })
  await page.keyboard.press(chord)
  await expect.poll(() => page.evaluate((key) => {
    const registry = window as unknown as Record<string, { code: string; defaultPrevented: boolean } | undefined>
    return registry[key]?.code
  }, marker), { timeout: 10_000 }).toBe(code)
  const receipt = await page.evaluate((key) => {
    const registry = window as unknown as Record<string, { code: string; defaultPrevented: boolean } | undefined>
    const value = registry[key]
    delete registry[key]
    return value
  }, marker)
  if (!receipt) throw new Error(`No ${code} keydown receipt`)
  return receipt
}

const returnedToGrid = (target: ReturnType<typeof grid>) => target.evaluate((node) =>
  [...node.querySelectorAll('[data-slot="side-by-side-tile"]')].every((tile) => !tile.hasAttribute('data-hidden')),
)

const expectExpansion = async (target: ReturnType<typeof grid>, shown: number) => {
  await expect.poll(async () => {
    const geometry = await expandedGeometry(target)
    return geometry.shown === shown && geometry.hidden === geometry.all - shown && (shown !== 1 || geometry.fills)
  }, { timeout: 10_000 }).toBe(true)
}

test('room tiles choose columns by count and width, keep 420px, and show the narrow strip', async ({ page }) => {
  await gotoPreview(page)
  await setPreviewDials(page, 'light', 'desk')
  await setWidth(page, 'side-by-side-two', 1200)
  const two = await measure(grid(page, 'side-by-side-two'))
  expect(two).toMatchObject(expectedLayout(two.grid.width, 2))

  // A 1-column mutation must make the same geometry contract fail.
  const twoLayoutMutation = await page.addStyleTag({ content: '[data-frame-id="side-by-side-two"] [data-slot="side-by-side-tile"] { grid-column: 1 !important; }' })
  const mutatedTwo = await measure(grid(page, 'side-by-side-two'))
  expect(mutatedTwo).not.toMatchObject(expectedLayout(mutatedTwo.grid.width, 2))
  await twoLayoutMutation.evaluate((style) => style.remove())

  // Three 420px tiles and two one-pixel seams: 1262px, the narrowest that holds three.
  await setWidth(page, 'side-by-side-four', 1262)
  const fourWide = await measure(grid(page, 'side-by-side-four'))
  expect(fourWide).toMatchObject(expectedLayout(fourWide.grid.width, 4))
  expect(fourWide.widths.every((width) => width >= 420)).toBe(true)
  const fourLayoutMutation = await page.addStyleTag({ content: '[data-frame-id="side-by-side-four"] [data-slot="side-by-side-tile"] { grid-column: 1 !important; }' })
  const brokenFour = await measure(grid(page, 'side-by-side-four'))
  expect(brokenFour).not.toMatchObject(expectedLayout(brokenFour.grid.width, 4))
  await fourLayoutMutation.evaluate((style) => style.remove())
  await removeDelta(page)
  await expectGridLayout(grid(page, 'side-by-side-four'))
  const threeWide = await measure(grid(page, 'side-by-side-four'))
  expect(threeWide).toMatchObject(expectedLayout(threeWide.grid.width, 3))
  const threeWideMutation = await page.addStyleTag({ content: '[data-frame-id="side-by-side-four"] [data-slot="side-by-side-tile"] { grid-column: 1 !important; }' })
  const brokenThreeWide = await measure(grid(page, 'side-by-side-four'))
  expect(brokenThreeWide).not.toMatchObject(expectedLayout(brokenThreeWide.grid.width, 3))
  await threeWideMutation.evaluate((style) => style.remove())

  await setWidth(page, 'side-by-side-four', 1000)
  const threeNarrow = await measure(grid(page, 'side-by-side-four'))
  expect(threeNarrow).toMatchObject(expectedLayout(threeNarrow.grid.width, 3))
  const threeNarrowMutation = await page.addStyleTag({ content: '[data-frame-id="side-by-side-four"] [data-slot="side-by-side-tile"] { grid-column: 1 !important; }' })
  const brokenThreeNarrow = await measure(grid(page, 'side-by-side-four'))
  expect(brokenThreeNarrow).not.toMatchObject(expectedLayout(brokenThreeNarrow.grid.width, 3))
  await threeNarrowMutation.evaluate((style) => style.remove())

  // At 1262px the two one-pixel seams leave three tracks of at least 420px.
  await setWidth(page, 'side-by-side-four', 1262)
  const widths = await measure(grid(page, 'side-by-side-four'))
  expect(widths.widths.length).toBeGreaterThan(0)
  expect(widths.widths.every((width) => width >= 420)).toBe(true)

  await setWidth(page, 'side-by-side-four', 1261)
  await expectGridLayout(grid(page, 'side-by-side-four'))
  // Two tiles and a seam: 841px holds two, 840px holds one.
  await setWidth(page, 'side-by-side-four', 841)
  const fourGrid = await measure(grid(page, 'side-by-side-four'))
  expect(fourGrid).toMatchObject(expectedLayout(fourGrid.grid.width, 3))
  expect(fourGrid.widths.every((width) => width >= 420)).toBe(true)
  await setWidth(page, 'side-by-side-four', 840)
  const oneWide = await measure(grid(page, 'side-by-side-four'))
  expect(oneWide).toMatchObject(expectedLayout(oneWide.grid.width, 3))
  await setWidth(page, 'side-by-side-four', 800)
  const narrow = await measure(grid(page, 'side-by-side-four'))
  const strip = frame(page, 'side-by-side-four').getByRole('tablist', { name: 'Side by side tiles' })
  expect(narrow).toMatchObject(expectedLayout(narrow.grid.width, 3))
  await expect(strip).toBeVisible()
  await expect(strip.getByRole('tab')).toHaveCount(3)
  // Where one chat fits, the names are its head: no tile says its name a second time.
  await expect(grid(page, 'side-by-side-four').locator('[data-slot="side-by-side-tile"] > header')).toHaveCount(0)

  const hiddenStripMutation = await page.addStyleTag({ content: '[data-frame-id="side-by-side-four"] [role="tablist"][aria-label="Side by side tiles"] { display: none !important; }' })
  // By CSS, not by role: a role lookup cannot see an element under display: none.
  const stripVisible = await frame(page, 'side-by-side-four').locator('[role="tablist"][aria-label="Side by side tiles"]').evaluate((node) => getComputedStyle(node).display !== 'none')
  expect(stripVisible).toBe(false)
  await hiddenStripMutation.evaluate((style) => style.remove())

  // Force four equal tracks: the shown tile widths must fall below the floor.
  await setWidth(page, 'side-by-side-four', 1262)
  const shortTileMutation = await page.addStyleTag({ content: '[data-frame-id="side-by-side-four"] [data-slot="side-by-side-tile"]:not([data-hidden]) { width: 300px !important; }' })
  const thin = await measure(grid(page, 'side-by-side-four'))
  expect(thin.widths.every((width) => width >= 420)).toBe(false)
  await shortTileMutation.evaluate((style) => style.remove())
})

const tileAction = async (target: ReturnType<Page['locator']>, label: string) => {
  await target.getByRole('button', {name:`${label.split(' ').slice(1).join(' ')} actions`, exact:true}).click()
  await target.page().getByRole('menuitem', {name:label, exact:true}).click()
}

test('expansion fills the grid, keeps hidden tiles mounted and offscreen, and Escape returns', async ({ page }) => {
  await gotoPreview(page)
  await setPreviewDials(page, 'dark', 'desk')
  const target = grid(page, 'side-by-side-four')
  await tileAction(frame(page, 'side-by-side-four'), 'Expand Alpha')
  await expectExpansion(target, 1)
  const expanded = await expandedGeometry(target)
  expect(expanded).toMatchObject({ all: 4, shown: 1, hidden: 3, fills: true })
  expect(expanded.hiddenStates.every((tile) => tile.visibility === 'hidden' && tile.transform !== 'none' && tile.outside)).toBe(true)

  const movedMutation = await page.addStyleTag({ content: '[data-frame-id="side-by-side-four"] [data-slot="side-by-side-tile"][data-hidden] { transform: none !important; }' })
  const moved = await expandedGeometry(target)
  expect(moved.hiddenStates.every((tile) => tile.outside)).toBe(false)
  await movedMutation.evaluate((style) => style.remove())

  const visibleMutation = await page.addStyleTag({ content: '[data-frame-id="side-by-side-four"] [data-slot="side-by-side-tile"][data-hidden] { visibility: visible !important; }' })
  const visibleHidden = await expandedGeometry(target)
  expect(visibleHidden.hiddenStates.every((tile) => tile.visibility === 'hidden')).toBe(false)
  await visibleMutation.evaluate((style) => style.remove())

  const narrowed = await page.addStyleTag({ content: '[data-frame-id="side-by-side-four"] [data-slot="side-by-side-tile"]:not([data-hidden]) { width: 120px !important; }' })
  const notFilling = await expandedGeometry(target)
  expect(notFilling.fills).toBe(false)
  // Spent: the expansions below must fill again.
  await narrowed.evaluate((style) => style.remove())

  await page.keyboard.press('Escape')
  await expect.poll(() => returnedToGrid(target), { timeout: 10_000 }).toBe(true)
  await tileAction(frame(page, 'side-by-side-four'), 'Expand Alpha')
  await expectExpansion(target, 1)
  // Expansion moves the member's hover target under the pointer. A card that
  // opens while the next assertions run consumes Escape before the receipt's
  // window listener (seen in CI). Leave it and wait for its dismissal so this
  // press tests the grid's defaultPrevented contract.
  await page.mouse.move(0, 0)
  await expect(page.locator('[data-slot="hover-card-content"]:visible')).toHaveCount(0)
  await page.evaluate(() => {
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') event.preventDefault()
    }, { capture: true, once: true })
  })
  const blockedEscape = await pressAndObserveKeydown(page, 'Escape', 'Escape')
  expect(blockedEscape.defaultPrevented).toBe(true)
  expect(await returnedToGrid(target)).toBe(false)

  // Still expanded (the Escape above was taken first): take a hidden tile away.
  await target.locator('[data-slot="side-by-side-tile"][data-hidden]').first().evaluate((tile) => tile.remove())
  const missingTile = await expandedGeometry(target)
  expect(missingTile.all === 4 && missingTile.hidden === 3).toBe(false)
})

test('⌥⌘1–⌥⌘4 focus each tile by header; ⌥⌘↵ expands and returns', async ({ page }) => {
  await gotoPreview(page)
  await setPreviewDials(page, 'light', 'studio')
  const target = grid(page, 'side-by-side-four')
  await focusRoom(page, 'side-by-side-four')
  for (const index of [1, 2, 3, 0]) {
    await page.keyboard.press(`Alt+Meta+Digit${index + 1}`)
    await expect.poll(() => focusedIndex(target), { timeout: 10_000 }).toBe(index)
    await expect.poll(() => target.evaluate((node, at) => {
      const tiles = [...node.querySelectorAll<HTMLElement>('[data-slot="side-by-side-tile"]')]
      return tiles[at]?.contains(document.activeElement) ?? false
    }, index), { timeout: 10_000 }).toBe(true)
  }

  await page.evaluate(() => document.querySelector('[data-frame-id="side-by-side-four"] header[data-active]')?.removeAttribute('data-active'))
  await expect.poll(() => focusedIndex(target), { timeout: 10_000 }).toBe(-1)

  await page.keyboard.press('Alt+Meta+Digit2')
  await expect.poll(() => focusedIndex(target), { timeout: 10_000 }).toBe(1)
  await page.keyboard.press('Alt+Meta+Enter')
  await expectExpansion(target, 1)
  const expanded = await expandedGeometry(target)
  expect(expanded).toMatchObject({ shown: 1, hidden: 3, fills: true })
  await page.keyboard.press('Alt+Meta+Enter')
  await expect.poll(() => returnedToGrid(target), { timeout: 10_000 }).toBe(true)

  await page.evaluate(() => {
    // Not `once`: the chord's own modifier keydowns arrive first and would spend it.
    const block = (event: KeyboardEvent) => {
      if (!(event.altKey && event.metaKey && event.code === 'Enter')) return
      event.preventDefault()
      document.removeEventListener('keydown', block, true)
    }
    document.addEventListener('keydown', block, true)
  })
  const blockedExpand = await pressAndObserveKeydown(page, 'Alt+Meta+Enter', 'Enter')
  expect(blockedExpand.defaultPrevented).toBe(true)
  await expectExpansion(target, 4)
})

test('a tile chord immediately after focus survives CPU throttling', async ({ page }) => {
  // Throttled only for the race itself — focus, then a chord at once. Loading
  // the whole preview page at 6× ran a CI runner out of the test's budget.
  test.setTimeout(180_000)
  await gotoPreview(page)
  await setPreviewDials(page, 'light', 'studio')
  const target = grid(page, 'side-by-side-four')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
  try {
    await focusRoom(page, 'side-by-side-four')
    // Deliberately send the chord without waiting for the frame's focus
    // context to render. SideBySide must consult live DOM focus at receipt.
    await page.keyboard.press('Alt+Meta+Enter')
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    await cdp.detach()
  }
  await expectExpansion(target, 1)
})

test('a narrow tile fits its identity, and bare ⌘1 is not a grid chord', async ({ page }) => {
  await gotoPreview(page)
  await setPreviewDials(page, 'dark', 'studio')
  await setWidth(page, 'side-by-side-two', 420)
  const target = grid(page, 'side-by-side-two')
  // One chat fits, so the names over it are its head; the shown one is read whole.
  const alphaName = frame(page, 'side-by-side-two').locator('[data-slot="side-by-side-names"]').getByRole('tab', { name: 'Alpha' })
  const nameFits = () => alphaName.evaluate((node) => {
    const own = node.getBoundingClientRect(), strip = node.closest('[role="tablist"]')!.parentElement!.parentElement!.getBoundingClientRect()
    return node.scrollWidth <= node.clientWidth && own.left >= strip.left - 0.5 && own.right <= strip.right + 0.5
  })
  expect(await nameFits()).toBe(true)
  const narrowNameMutation = await page.addStyleTag({ content: '[data-frame-id="side-by-side-two"] [data-slot="side-by-side-names"] [role="tab"] { width: 2px !important; min-width: 0 !important; max-width: 2px !important; overflow: hidden !important; white-space: nowrap !important; }' })
  expect(await nameFits()).toBe(false)
  await narrowNameMutation.evaluate((style) => style.remove())

  await setWidth(page, 'side-by-side-two', 1200)
  await focusRoom(page, 'side-by-side-two')
  await page.keyboard.press('Alt+Meta+Digit2')
  await expect.poll(() => focusedIndex(target), { timeout: 10_000 }).toBe(1)
  const before = await focusedIndex(target)
  await frame(page, 'tools-browser').getByRole('textbox').first().focus()
  // No grid control changes for bare Cmd+1 here, so confirm its keydown
  // reached the window after the browser pane's handlers before checking.
  await pressAndObserveKeydown(page, 'Meta+Digit1', 'Digit1')
  await expect.poll(() => focusedIndex(target), { timeout: 10_000 }).toBe(before)
  // And with the room focused: bare ⌘1 is the browser's tab key, never a tile key.
  // Entering a tile's composer gives that tile the keys, so the baseline is read after.
  await focusRoom(page, 'side-by-side-two')
  await expect.poll(() => focusedIndex(target), { timeout: 10_000 }).toBe(0)
  const entered = await focusedIndex(target)
  // The room receives the bare chord, but it has no grid action for it.
  await pressAndObserveKeydown(page, 'Meta+Digit1', 'Digit1')
  await expect.poll(() => focusedIndex(target), { timeout: 10_000 }).toBe(entered)
  await page.keyboard.press('Alt+Meta+Digit2')
  await expect.poll(() => focusedIndex(target), { timeout: 10_000 }).toBe(1)
  // The chord moved the keys, not only the highlight: typing goes to tile 2.
  // Polled: focus moves in an effect, after the header has already changed.
  await expect.poll(() => target.evaluate((node) => {
    const tiles = [...node.querySelectorAll('[data-slot="side-by-side-tile"]')]
    return tiles.findIndex((tile) => tile.contains(document.activeElement))
  }), { timeout: 10_000 }).toBe(1)
  // The mutation routes bare ⌘1 to the grid while the room is focused, and the check bites.
  await page.evaluate(() => {
    // On window's capture phase: the browser pane takes bare ⌘1 on document's.
    const route = (event: KeyboardEvent) => {
      if (!(event.metaKey && !event.altKey && event.code === 'Digit1')) return
      window.removeEventListener('keydown', route, true)
      window.dispatchEvent(new CustomEvent('hd-side-by-side', { detail: 'tile-1' }))
    }
    window.addEventListener('keydown', route, true)
  })
  await page.keyboard.press('Meta+Digit1')
  await expect.poll(() => focusedIndex(target), { timeout: 10_000 }).toBe(0)
})

test('a long name truncates in one line, clear of the state and actions', async ({ page }) => {
  await gotoPreview(page)
  // The narrowest two chats stand beside each other at: 420px each and the seam.
  await setWidth(page, 'side-by-side-two', 841)
  const header = frame(page, 'side-by-side-two').locator('[data-slot="side-by-side-tile"] > header').first()
  const long = 'Alpha the long-running reviewer of everything in the checkout'
  await header.locator('[data-role="row"]').evaluate((node, text) => { node.textContent = text }, long)
  const measured = await header.evaluate((bar) => {
    const name = bar.querySelector<HTMLElement>('[data-role="row"]')!
    const box = (node: Element) => node.getBoundingClientRect()
    const others = [...bar.querySelectorAll('[data-slot="chip"], button')].map(box)
    const named = box(name)
    return {
      whole: name.scrollWidth <= name.clientWidth,
      overlaps: others.filter((other) => named.right > other.left + 0.5 && named.left < other.right - 0.5 && named.bottom > other.top && named.top < other.bottom).length,
      inside: named.right <= box(bar).right + 0.5 && named.bottom <= box(bar).bottom + 0.5 && named.top >= box(bar).top - 0.5,
    }
  })
  expect(measured).toEqual({ whole: false, overlaps: 0, inside: true })
  // Longer text stays inside the same one-line bar.
  await header.locator('[data-role="row"]').evaluate((node, text) => { node.textContent = text }, `${long} ${long} ${long}`)
  expect(await header.evaluate((bar) => {
    const name = bar.querySelector<HTMLElement>('[data-role="row"]')!.getBoundingClientRect()
    const own = bar.getBoundingClientRect()
    return name.bottom <= own.bottom + 0.5 && name.top >= own.top - 0.5
  })).toBe(true)
})

for (const theme of ['light', 'dark'] as const) {
  test(`each chat of a split has one low head and its words start under it in ${theme}`, async ({ page }) => {
    await gotoPreview(page)
    await setPreviewDials(page, theme, 'desk')
    await setWidth(page, 'side-by-side-two', 1200)
    const tiles = frame(page, 'side-by-side-two').locator('[data-slot="side-by-side-tile"]')
    await expect(tiles).toHaveCount(2)
    const inks: string[] = []
    for (const tile of await tiles.all()) {
      const read = await tile.evaluate(node => {
        const own = node.getBoundingClientRect(), header = node.querySelector(':scope > header')!, bar = header.getBoundingClientRect()
        const letter = header.querySelector('[data-slot="chip"]')!, said = node.querySelector('[data-live-transcript] [data-part="answer"]')!.getBoundingClientRect()
        const doors = [...header.querySelectorAll('button')].at(-1)!.getBoundingClientRect()
        return { heads: node.querySelectorAll(':scope > header').length, height: bar.height, top: bar.top - own.top, letter: letter.getBoundingClientRect().left - own.left,
          words: said.left - own.left, doorsInside: doors.right <= own.right, ink: getComputedStyle(letter.querySelector('[data-slot="text"]') ?? letter).color, wraps: header.scrollWidth > header.clientWidth }
      })
      expect(read).toMatchObject({ heads: 1, height: 36, top: 0, doorsInside: true, wraps: false })
      expect(read.letter, 'the head starts on the page gutter').toBeCloseTo(24, 0)
      expect(read.words, 'what was said starts under the head').toBeCloseTo(read.letter, 0)
      inks.push(read.ink)
    }
    expect(new Set(inks).size, 'a letter names a chat, its colour judges none').toBe(1)

    // One chat fits: the names are the head, as low, with that chat's facts and controls.
    await setWidth(page, 'side-by-side-two', 800)
    const names = frame(page, 'side-by-side-two').locator('[data-slot="side-by-side-names"]')
    await expect(names).toBeVisible()
    expect((await names.boundingBox())!.height).toBe(36)
    await expect(tiles.locator(':scope > header')).toHaveCount(0)
    await expect(names.getByRole('tab')).toHaveCount(2)
    await expect(names.getByText('Working', { exact: true })).toBeVisible()
    await expect(names.getByRole('button', { name: 'Alpha actions', exact: true })).toBeVisible()
    await names.getByRole('tab', { name: 'Beta' }).click()
    await expect(names.getByText('Done', { exact: true })).toBeVisible()
    await expect(names.getByRole('button', { name: 'Beta actions', exact: true })).toBeVisible()
    expect(await names.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`four names in a phone's width stay one line and the one on show stays in sight in ${theme}`, async ({ page }) => {
    await gotoPreview(page)
    await setPreviewDials(page, theme, 'desk')
    await setWidth(page, 'side-by-side-four', 360)
    const row = frame(page, 'side-by-side-four').locator('[data-slot="side-by-side-names"]')
    const tabs = row.getByRole('tab')
    await expect(tabs).toHaveCount(4)
    const read = () => row.evaluate(node => {
      const own = node.getBoundingClientRect(), names = [...node.querySelectorAll('[role="tab"]')].map(tab => tab.getBoundingClientRect())
      // The names scroll in what the facts and the controls leave of the row.
      let room = node.querySelector('[role="tablist"]')!.parentElement
      while (room && !/auto|scroll/.test(getComputedStyle(room).overflowX)) room = room.parentElement
      const box = room!.getBoundingClientRect(), on = node.querySelector('[role="tab"][aria-selected="true"]')!.getBoundingClientRect()
      return { row: own.height, heights: names.map(name => name.height), lines: new Set(names.map(name => Math.round(name.top))).size,
        inRow: names.every(name => name.top >= own.top && name.bottom <= own.bottom), insideRow: box.left >= own.left && box.right <= own.right,
        inSight: on.left >= box.left - 0.5 && on.right <= box.right + 0.5, spills: node.scrollWidth > node.clientWidth }
    })
    for (const name of ['Delta', 'Alpha', 'Gamma', 'Beta']) {
      await tabs.filter({ hasText: name }).click()
      await expect(tabs.filter({ hasText: name })).toHaveAttribute('aria-selected', 'true')
      await expect.poll(read, { message: `${name} is on show` }).toEqual({ row: 36, heights: [28, 28, 28, 28], lines: 1, inRow: true, insideRow: true, inSight: true, spills: false })
      await expect(row.getByRole('button', { name: `${name} actions`, exact: true })).toBeVisible()
    }
  })
}

test('a grid of tiles draws no composer in any tile, and an expanded tile draws its own', async ({ page }) => {
  await gotoPreview(page)
  await setWidth(page, 'side-by-side-two', 1200)
  const target = grid(page, 'side-by-side-two')
  await expect(target.locator('[data-slot="side-by-side-tile"] textarea')).toHaveCount(0, { timeout: 10_000 })
  await tileAction(target, 'Expand Alpha')
  await expectExpansion(target, 1)
  await expect(target.locator('[data-slot="side-by-side-tile"]:not([data-hidden]) textarea')).toHaveCount(1, { timeout: 10_000 })
})

test('a draft typed in an expanded tile is waiting when the tile is expanded again', async ({ page }) => {
  await gotoPreview(page)
  await setWidth(page, 'side-by-side-two', 1200)
  const target = grid(page, 'side-by-side-two')
  await tileAction(target, 'Expand Alpha')
  await expectExpansion(target, 1)
  const box = target.locator('[data-slot="side-by-side-tile"]:not([data-hidden]) textarea')
  await box.fill('half a thought, kept')
  await expect(box).toHaveValue('half a thought, kept', { timeout: 10_000 })
  await tileAction(target, 'Collapse Alpha')
  await expect.poll(() => returnedToGrid(target), { timeout: 10_000 }).toBe(true)
  await expect(target.locator('[data-slot="side-by-side-tile"] textarea')).toHaveCount(0, { timeout: 10_000 })
  await tileAction(target, 'Expand Alpha')
  await expectExpansion(target, 1)
  await expect(box).toHaveValue('half a thought, kept')
})

test('two Seat browsers stay live through expansion and narrow member tabs', async ({ page }) => {
  await gotoPreview(page)
  const target = frame(page, 'side-by-side-browsers')
  const tiles = target.locator('[data-slot="side-by-side-tile"]')
  const alpha = tiles.nth(0).frameLocator('iframe')
  const beta = tiles.nth(1).frameLocator('iframe')
  await expect(alpha.getByRole('heading', { name: 'The daily planner' })).toBeVisible()
  await expect(beta.getByRole('heading', { name: 'The reading shelf' })).toBeVisible()
  await alpha.getByRole('button', { name: 'Add a note' }).click()
  await beta.getByRole('button', { name: 'Add a note' }).click()
  await beta.getByRole('button', { name: 'Add a note' }).click()
  await expect(alpha.getByText('1 note saved')).toBeVisible()
  await expect(beta.getByText('2 notes saved')).toBeVisible()
  await tileAction(target, 'Expand Alpha')
  await expect(tiles.nth(1)).toHaveAttribute('data-hidden', '')
  await tileAction(target, 'Collapse Alpha')
  await expect(beta.getByText('2 notes saved')).toBeVisible()
  await setWidth(page, 'side-by-side-browsers', 420)
  const strip = target.getByRole('tablist', { name: 'Side by side tiles' })
  await strip.getByRole('tab', { name: 'Beta' }).click()
  await expect(beta.getByText('2 notes saved')).toBeVisible()
  // The names' row carries the controls of the chat that is on show.
  const back = target.locator('[data-slot="side-by-side-names"]').getByRole('button', { name: 'Back to the conversation', exact: true })
  await expect(back).toBeVisible()
  await strip.getByRole('tab', { name: 'Alpha' }).click()
  await expect(alpha.getByText('1 note saved')).toBeVisible()
  await back.click()
  await expect(tiles.nth(0).locator('iframe')).toHaveCount(0)
  await expect(back).toHaveCount(0)
  await strip.getByRole('tab', { name: 'Beta' }).click()
  await expect(back).toBeVisible()
})

for (const theme of ['light', 'dark'] as const) {
  test(`Browser Find rechecks the four-tile height boundary in ${theme}`, async ({ page }, testInfo) => {
    await gotoPreview(page)
    await setPreviewDials(page, theme, 'desk')
    const target = frame(page, 'side-by-side-four-browsers')
    const room = target.locator('[data-side-by-side-container]')
    await room.evaluate(node => { node.style.height = '1000px' })
    const tiles = target.locator('[data-slot="side-by-side-tile"]')
    await expect(tiles.locator('iframe')).toHaveCount(2)
    await expect(target.locator('[data-slot="side-by-side-tile"]:not([data-hidden])')).toHaveCount(4)
    await expectGridLayout(grid(page, 'side-by-side-four-browsers'))
    const draft = target.locator('[data-shared-composer] textarea')
    await draft.fill('Keep the retry small.')
    // Leave 90px for the page: enough without Find, too little with it.
    const height = await target.evaluate(node => {
      const tile = node.querySelector('[data-slot="side-by-side-tile"]')!
      const pane = tile.querySelector('[data-slot="tool-pane"]')!
      const chrome = tile.querySelector('header')!.getBoundingClientRect().height
        + [...pane.children].filter(child => child.getAttribute('data-slot') !== 'tool-pane-body')
          .reduce((total, child) => total + child.getBoundingClientRect().height, 0)
      const room = node.querySelector('[data-side-by-side-container]')!.getBoundingClientRect()
      const grid = node.querySelector('[data-slot="side-by-side-grid"]')!.getBoundingClientRect()
      return room.height - grid.height + node.querySelector<HTMLElement>('[data-shared-composer]')!.offsetHeight + 1 + 2 * (chrome + 90)
    })
    await room.evaluate((node, height) => { node.style.height = `${height}px` }, height)
    await expect(tiles.locator('iframe').first()).toHaveJSProperty('clientHeight', 90)
    await expect(target.locator('[data-slot="side-by-side-tile"][data-hidden]')).toHaveCount(0)
    await room.scrollIntoViewIfNeeded()
    await tiles.nth(0).getByRole('textbox', { name: 'Address', exact: true }).focus()
    await page.keyboard.press('Meta+f')
    const find = tiles.nth(0).getByRole('textbox', { name: 'Find in page', exact: true })
    await expect(find).toBeVisible()
    const seen = await target.evaluate((root, collect) => {
      const read = new Function('document', `return ${collect}`)
      return read({ body: root, title: document.title, querySelectorAll: root.querySelectorAll.bind(root) })
    }, COLLECT)
    expect(textReasons(seen, { user: USER })).toEqual([])
    for (const guest of await target.locator('iframe').elementHandles()) {
      const document = await guest.contentFrame()
      expect(textReasons(await document!.evaluate(COLLECT), { user: USER })).toEqual([])
    }
    await testInfo.attach('find-boundary', { body: JSON.stringify({ roomHeight: height }), contentType: 'application/json' })
    await room.screenshot({ path: testInfo.outputPath(`find-boundary-${theme}.png`) })
    await expect(target.locator('[data-slot="side-by-side-tile"]:not([data-hidden])')).toHaveCount(1)
    const geometry = await tiles.nth(0).evaluate(tile => {
      const page = tile.querySelector('iframe')!
      const hit = (element: Element) => {
        const box = element.getBoundingClientRect()
        return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
      }
      return {
        pageHeight: page.getBoundingClientRect().height,
        reloadHit: hit(tile.querySelector('[aria-label="Reload"]')!),
        footerHit: hit(page.closest('[data-slot="tool-pane"]')!.lastElementChild!),
      }
    })
    await testInfo.attach('find-page', { body: JSON.stringify(geometry), contentType: 'application/json' })
    expect(geometry.pageHeight).toBeGreaterThanOrEqual(80)
    expect(geometry).toMatchObject({ reloadHit: true, footerHit: true })
    await tiles.nth(0).frameLocator('iframe').getByRole('button', { name: 'Add a note' }).click()
    await tiles.nth(0).getByRole('button', { name: 'Close find', exact: true }).click()
    await expect(target.locator('[data-slot="side-by-side-tile"][data-hidden]')).toHaveCount(0)
    await expect(draft).toHaveValue('Keep the retry small.')
    await expect(tiles.nth(0).frameLocator('iframe').getByText('1 note saved')).toBeVisible()
  })

  test(`four tiles keep Browser pages and controls usable in a short room in ${theme}`, async ({ page }, testInfo) => {
    await gotoPreview(page)
    await setPreviewDials(page, theme, 'desk')
    const id = 'side-by-side-four-browsers'
    const target = frame(page, id)
    await setWidth(page, id, 1200)
    const resize = (height: number) => target.locator('[data-side-by-side-container]').evaluate((node, px) => { node.style.height = `${px}px` }, height)
    await resize(1000)
    const tiles = target.locator('[data-slot="side-by-side-tile"]')
    const dock = target.locator('[data-shared-composer]')
    const draft = dock.locator('textarea')
    // All have the last handout, and its receipt has gone by itself: it takes no room from the pages.
    await expect(dock.locator('[data-slot="room-composer-outcomes"]')).toHaveCount(0)
    await draft.fill('Keep the retry small.')
    // Too short for two rows of pages with the open box under them, whatever stood over the box a moment ago.
    await resize(430)
    await target.locator('[data-side-by-side-container]').scrollIntoViewIfNeeded()
    const browserGeometry = async (at: number) => tiles.nth(at).evaluate(tile => {
      const page = tile.querySelector('iframe')!
      const reload = tile.querySelector<HTMLElement>('button[aria-label="Reload"]')!
      const footer = page.closest('[data-slot="tool-pane"]')!.lastElementChild!
      const hit = (element: Element) => {
        const box = element.getBoundingClientRect()
        return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
      }
      return { pageHeight: page.getBoundingClientRect().height, reloadHit: hit(reload), footerHit: hit(footer) }
    })
    const seen = await target.evaluate((root, collect) => {
      const read = new Function('document', `return ${collect}`)
      return read({ body: root, title: document.title, querySelectorAll: root.querySelectorAll.bind(root) })
    }, COLLECT)
    expect(textReasons(seen, { user: USER })).toEqual([])
    for (const guest of await target.locator('iframe').elementHandles()) {
      const document = await guest.contentFrame()
      expect(document).not.toBeNull()
      expect(textReasons(await document!.evaluate(COLLECT), { user: USER })).toEqual([])
    }
    await target.locator('[data-side-by-side-container]').screenshot({ path: testInfo.outputPath(`short-room-${theme}.png`) })
    const assertBrowser = async (at: number) => {
      const browser = await browserGeometry(at)
      await testInfo.attach(`browser-${at}-geometry`, { body: JSON.stringify(browser), contentType: 'application/json' })
      expect(browser.pageHeight).toBeGreaterThanOrEqual(80)
      expect(browser.reloadHit).toBe(true)
      expect(browser.footerHit).toBe(true)
    }
    await assertBrowser(0)
    const strip = target.getByRole('tablist', { name: 'Side by side tiles' })
    await expect(strip.getByRole('tab')).toHaveCount(4)
    await tiles.nth(0).frameLocator('iframe').getByRole('button', { name: 'Add a note' }).click()
    await strip.getByRole('tab', { name: 'Beta', exact: true }).click()
    await assertBrowser(1)
    await strip.getByRole('tab', { name: 'Alpha', exact: true }).click()
    await expect(tiles.nth(0).frameLocator('iframe').getByText('1 note saved')).toBeVisible()
    await resize(1000)
    await expect(target.locator('[data-slot="side-by-side-tile"][data-hidden]')).toHaveCount(0)
    await expect(draft).toHaveValue('Keep the retry small.')
    await target.locator('[data-side-by-side-container]').scrollIntoViewIfNeeded()
    await assertBrowser(0)
    await assertBrowser(1)
  })
}

test('a long model name in the shared composer shortens before Send leaves the box', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/preview.html?side-by-side&isolate')
  const frame = page.locator('[data-frame-id="side-by-side-two"]')
  const box = frame.locator('[data-shared-composer] [data-slot="composer"]')
  await box.scrollIntoViewIfNeeded()
  const name = box.locator('[data-composer-track="model"] [data-composer-yields]')
  await name.evaluate(node => { node.textContent = 'A model whose display name is much longer than the usual ones, with its effort' })
  for (const width of [736, 480]) {
    await box.evaluate((node, px) => { (node as HTMLElement).style.width = `${px}px` }, width)
    const edges = await box.evaluate(node => {
      const right = (one: Element) => one.getBoundingClientRect().right
      const label = node.querySelector<HTMLElement>('[data-composer-track="model"] [data-composer-yields]')!
      return {
        box: right(node), send: right(node.querySelector('[data-slot="composer-send"]')!),
        model: right(node.querySelector('[data-composer-track="model"]')!), sendLeft: node.querySelector('[data-slot="composer-send"]')!.getBoundingClientRect().left,
        shortened: label.scrollWidth > label.clientWidth, shown: label.clientWidth,
      }
    })
    expect(edges.send, `Send stays in a ${width}px box`).toBeLessThanOrEqual(edges.box)
    expect(edges.model).toBeLessThanOrEqual(edges.sendLeft)
    expect(edges.shortened).toBe(true)
    expect(edges.shown).toBeGreaterThan(0)
  }
})

// The shared composer floats over the pages: they reach the bottom of their
// tiles, are pressed beside and under its cards' edges, and are whole again,
// both bottom corners included, once a tile is expanded.
for (const theme of ['light', 'dark'] as const) {
  for (const [scene, count] of [['side-by-side-browsers', 2], ['side-by-side-browsers-empty', 4]] as const) {
    test(`pages run to the bottom behind the floating composer, ${count} tiles, ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 })
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/preview.html?tile-browsers')
      const target = page.locator(`[data-frame-id="${scene}"]`)
      await target.scrollIntoViewIfNeeded()
      const shown = target.locator('[data-slot="side-by-side-tile"]:not([data-hidden])')
      await expect(shown).toHaveCount(count)
      const dock = target.locator('[data-shared-composer]')
      await expect(dock).toBeVisible()
      await expect(target.locator('iframe')).toHaveCount(2)
      const reach = () => target.locator('[data-slot="side-by-side-grid"]').evaluate(grid => {
        const box = grid.querySelector('[data-shared-composer] [data-slot="composer"]')!.getBoundingClientRect()
        const tiles = [...grid.querySelectorAll('[data-slot="side-by-side-tile"]:not([data-hidden])')]
        const bottom = Math.max(...tiles.map(tile => tile.getBoundingClientRect().bottom))
        const last = tiles.filter(tile => tile.getBoundingClientRect().bottom > bottom - 1)
        const outer = [last[0]!, last[last.length - 1]!].map(tile => (tile.querySelector('iframe') ?? tile.querySelector('[data-mode="browser"]')!))
        const left = outer[0]!.getBoundingClientRect().left + 2
        const right = outer[1]!.getBoundingClientRect().right - 2
        const beside = box.top + box.height / 2
        return {
          toTheBottom: tiles.every(tile => Math.abs(tile.querySelector('[data-mode="browser"]')!.getBoundingClientRect().bottom - tile.getBoundingClientRect().bottom) <= 1),
          left: outer[0]!.contains(document.elementFromPoint(left, beside)),
          right: outer[1]!.contains(document.elementFromPoint(right, beside)),
          box: grid.querySelector('[data-shared-composer]')!.contains(document.elementFromPoint(box.left + box.width / 2, beside)),
        }
      })
      await expect.poll(reach).toEqual({ toTheBottom: true, left: true, right: true, box: true })
      // Two rows share what the dock leaves uncovered: what is seen of their browsers comes out alike.
      if (count === 4) {
        await expect.poll(() => target.locator('[data-slot="side-by-side-grid"]').evaluate(grid => {
          const dockTop = grid.querySelector('[data-shared-composer]')!.getBoundingClientRect().top
          const heights = [...grid.querySelectorAll('[data-mode="browser"]')].map(body => {
            const box = body.getBoundingClientRect()
            return Math.min(box.bottom, dockTop) - box.top
          })
          return Math.max(...heights) - Math.min(...heights)
        })).toBeLessThanOrEqual(2)
      }
      // #2806: what a page fixes to its bottom corners is a press away.
      const first = shown.filter({ has: page.locator('iframe') }).first()
      const name = await first.getAttribute('aria-label')
      await first.getByRole('button', { name: `${name} actions`, exact: true }).click()
      await page.getByRole('menuitem', { name: `Expand ${name}`, exact: true }).click()
      await expect(dock).toBeHidden()
      await expect(shown).toHaveCount(1)
      await expect.poll(() => shown.locator('iframe').evaluate(surface => {
        const box = surface.getBoundingClientRect()
        const curve = 24 // Clear of the window's own rounded corners.
        return [box.left + curve, (box.left + box.right) / 2, box.right - curve].map(x => surface.contains(document.elementFromPoint(x, box.bottom - 2)))
      })).toEqual([true, true, true])
    })
  }
}
