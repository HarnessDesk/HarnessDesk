import { expect, test } from '@playwright/test'

const toolWall = process.env.FRAME_TOOL_WALL_DIR ?? 'output/frame-wall/tool-bodies'

/** The driving fact is the activity card's, said once, and the footer is
 * omitted while it has nothing else to say, at each supported panel width.
 * Drive state comes from a real host-shaped in-flight tool item in the
 * isolated frame fixture. */
for (const theme of ['light', 'dark'] as const) for (const state of ['idle', 'driven'] as const) {
  test(`the Browser facts stay whole in ${state} ${theme} at supported panel widths`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/preview.html?frame-wall=conversation${state === 'driven' ? '&frame-browser-driving=1' : ''}&theme=${theme}`)
    await page.locator('[data-work-tool="browser"]').click()
    const panel = page.locator('[data-frame-region="right"]')
    const footer = page.locator('[data-slot="tool-footer"]')
    const activity = page.locator('[data-slot="tool-pane-activity"]')
    if (state === 'driven') await expect(activity).toBeVisible()
    else await expect(activity).toHaveCount(0)
    // A "Being driven" line under the card said it twice (K12).
    await expect(footer).toHaveCount(0)
    for (const width of [320, 400, 640]) {
      const seam = page.getByRole('separator', { name: 'Resize the right panel' })
      const current = (await panel.boundingBox())!.width
      const handle = (await seam.boundingBox())!
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
      await page.mouse.down()
      await page.mouse.move(handle.x + handle.width / 2 + current - width, handle.y + handle.height / 2, { steps: 6 })
      await page.mouse.up()
      await expect.poll(async () => (await panel.boundingBox())!.width).toBe(width)
      if (state === 'driven') {
      await expect(activity).toBeVisible()
      const held = await activity.evaluate(element => {
        const box = element.getBoundingClientRect()
        return { height: box.height, sideways: element.scrollWidth > element.clientWidth + 0.5 }
      })
      expect(held.height).toBeGreaterThan(0)
      expect(held.sideways, `${state}: the activity card fits at ${width}`).toBe(false)
      }
      await expect(footer).toHaveCount(0)
      // The composer measures its compact controls after a live seam resize.
      // Wait for the real controls, not merely the panel's synchronous box.
      await expect.poll(async () => page.locator('[data-slot="workbench-main"]').evaluate(main => {
        const edge = main.getBoundingClientRect()
        return [...main.querySelectorAll('[data-slot="composer-tools"] button')].every(button => {
          const box = button.getBoundingClientRect()
          return box.width === 0 || box.left >= edge.left - 0.5 && box.right <= edge.right + 0.5
        })
      }), `${state}: composer controls stay inside main at ${width}`).toBe(true)
      await page.screenshot({ path: `${toolWall}/browser-${state}-${width}-${theme}.png` })
    }
  })
}

/** The seam's grab is a step either side of its rule. Clipped by the pane, its
 * outer half was gone: a press just left of the line, where the cursor still
 * said "resize", landed on the chat and selected its text (K12). */
test('a press just outside the right seam\'s rule still resizes the pane', async ({ page }) => {
  // Wide enough that the pane has room to grow: at 1024 beside a full sidebar it is held at its minimum.
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/preview.html?frame-wall=conversation&frame-browser-driving=1&theme=light')
  await page.locator('[data-work-tool="browser"]').click()
  const panel = page.locator('[data-frame-region="right"]')
  const seam = page.getByRole('separator', { name: 'Resize the right panel' })
  const line = (await seam.boundingBox())!
  const y = line.y + line.height / 2
  const hits = await page.evaluate(({ x, y }) => [-3, -2, -1, 0, 1, 2, 3].map(step =>
    document.elementFromPoint(x + step, y)?.closest('[data-slot="panel-seam"]') !== null), { x: line.x + line.width / 2, y })
  expect(hits).toEqual([true, true, true, true, true, true, true])
  const before = (await panel.boundingBox())!.width
  const from = line.x + line.width / 2 - 3
  await page.mouse.move(from, y)
  await page.mouse.down()
  await page.mouse.move(from - 40, y, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await panel.boundingBox())!.width).toBe(before + 40)
  expect(await page.evaluate(() => getSelection()?.toString() ?? '')).toBe('')
})

/** The tab row wraps its controls, and a strip wider than the pane used to
 * drop the settings button alone onto a second line. */
test('the browser settings button stays on the tabs\' own row however many tabs are open', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/preview.html?frame-wall=conversation&frame-browser-driving=1&theme=light')
  await page.locator('[data-work-tool="browser"]').click()
  const panel = page.locator('[data-frame-region="right"]')
  const settings = panel.getByRole('button', { name: 'Browser settings' })
  const add = panel.getByRole('button', { name: 'New tab', exact: true })
  for (let count = 0; count < 4; count += 1) {
    const [more, plus, pane] = [(await settings.boundingBox())!, (await add.boundingBox())!, (await panel.boundingBox())!]
    expect(Math.abs(more.y + more.height / 2 - plus.y - plus.height / 2), `${count} tabs added: one row`).toBeLessThanOrEqual(1)
    expect(more.x + more.width, `${count} tabs added: inside the pane`).toBeLessThanOrEqual(pane.x + pane.width)
    await add.click()
  }
})

test('overflowing browser tabs stay readable and the new tab target stays put', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/preview.html?frame-wall=conversation&frame-browser-driving=1&theme=light')
  await page.locator('[data-work-tool="browser"]').click()
  const panel = page.locator('[data-frame-region="right"]')
  const strip = panel.getByRole('tablist', { name: 'Browser tabs' })
  const add = panel.getByRole('button', { name: 'New tab', exact: true })
  const selected = strip.getByRole('tab', { selected: true })
  const expectSelectedFits = async () => {
    await expect.poll(() => selected.evaluate(tab => {
      const box = tab.getBoundingClientRect()
      const viewport = tab.parentElement!.getBoundingClientRect()
      return box.left >= viewport.left - 1 && box.right <= viewport.right + 1
    })).toBe(true)
  }
  const anchor = (await add.boundingBox())!
  for (let count = 2; count <= 7; count += 1) {
    await page.mouse.click(anchor.x + anchor.width / 2, anchor.y + anchor.height / 2)
    await expect(strip.getByRole('tab', { includeHidden: true })).toHaveCount(count)
    await expectSelectedFits()
    expect((await add.boundingBox())!.x).toBeCloseTo(anchor.x, 0)
    await expect.poll(() => strip.evaluate(viewport => {
      const { left, right } = viewport.getBoundingClientRect()
      const visible = [...viewport.querySelectorAll<HTMLElement>('[role="tab"]')]
        .filter(tab => getComputedStyle(tab).visibility === 'visible')
        .map(tab => tab.getBoundingClientRect())
      return visible.length > 0 && visible.every(tab => tab.left >= left - 1 && tab.right <= right + 1 && tab.width >= 72)
    })).toBe(true)
  }
  const first = strip.getByRole('tab', { includeHidden: true }).first()
  const firstName = (await first.getAttribute('aria-label'))!
  const more = panel.getByTitle(/^More tabs \(\d+\)$/)
  await more.click()
  const hidden = await strip.locator('[role="tab"][data-clipped]').evaluateAll(tabs => tabs.map(tab => tab.getAttribute('aria-label')))
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem')).toHaveCount(hidden.length)
  for (const name of hidden) await expect(menu.getByRole('menuitem', { name: name!, exact: true })).toBeVisible()
  await menu.getByRole('menuitem', { name: firstName, exact: true }).click()
  await expect(first).toHaveAttribute('aria-selected', 'true')
  await expectSelectedFits()
  await first.focus()
  await page.keyboard.press('End')
  await expect(selected).toBeFocused()
  await expectSelectedFits()
})

test('browser settings names device fit independently of page zoom', async ({ page }) => {
  await page.addInitScript(() => {
    window.harnessdesk = {
      platform: 'fixture', openExternal: () => {}, setTitle: () => {}, onShortcut: () => () => {},
      browserReady: () => {},
    }
  })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/preview.html?frame-wall=conversation&theme=light')
  await page.locator('[data-work-tool="browser"]').click()
  const panel = page.locator('[data-frame-region="right"]')
  const address = panel.getByRole('textbox', { name: 'Address', exact: true })
  await address.fill(new URL('/design.html', page.url()).href)
  await address.press('Enter')
  await panel.getByRole('button', { name: 'Size: Responsive', exact: true }).click()
  await page.getByRole('menuitemradio', { name: /^Desktop\b/ }).click()
  const guest = panel.locator('webview:visible')
  await expect.poll(() => guest.evaluate(node => Math.round(node.getBoundingClientRect().width / (node as HTMLElement).offsetWidth * 100))).toBeLessThan(100)
  const fit = await guest.evaluate(node => Math.round(node.getBoundingClientRect().width / (node as HTMLElement).offsetWidth * 100))
  await panel.getByRole('button', { name: 'Browser settings' }).click()
  await expect(page.getByRole('menuitem', { name: /Actual size/ })).toContainText('100%')
  await expect(page.getByText(`Device preview fits at ${fit}%.`, { exact: true })).toBeVisible()
})

test('changing a device keeps the guest, its scroll position and its open content', async ({ page }) => {
  await page.addInitScript(() => {
    window.harnessdesk = {
      platform: 'fixture', openExternal: () => {}, setTitle: () => {}, onShortcut: () => () => {},
      browserReady: () => {},
    }
  })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/preview.html?frame-wall=conversation&theme=light')
  await page.locator('[data-work-tool="browser"]').click()
  const panel = page.locator('[data-frame-region="right"]')
  const address = panel.getByRole('textbox', { name: 'Address', exact: true })
  await address.fill(new URL('/preview.html', page.url()).href)
  await address.press('Enter')
  const preview = panel.locator('webview:visible')
  // Chromium renders the app chrome here. Attach a same-origin document to the
  // guest fixture so the witness includes real scroll and disclosure state.
  await preview.evaluate(async node => {
    const frame = document.createElement('iframe')
    frame.style.cssText = 'position:fixed;width:300px;height:200px;left:-400px'
    frame.srcdoc = '<div style="height:390px"></div><details><summary>FAQ</summary>Answer</details><div style="height:800px"></div>'
    const loaded = new Promise<void>(done => frame.addEventListener('load', () => done(), { once: true }))
    document.body.append(frame)
    await loaded
    const guest = frame.contentWindow!
    guest.document.querySelector('summary')!.click()
    guest.scrollTo(0, 400)
    const navigation: string[] = []
    Object.assign(node, {
      fixtureGuest: guest,
      navigation,
      getURL: () => node.getAttribute('src'),
      loadURL: async () => { navigation.push('loadURL') },
      reload: () => { navigation.push('reload') },
      setUserAgent: (userAgent: string) => { node.setAttribute('data-fixture-user-agent', userAgent) },
    })
    node.dispatchEvent(new Event('dom-ready'))
  })
  const state = () => preview.evaluate(node => {
    const { fixtureGuest, navigation } = node as HTMLElement & { fixtureGuest?: Window; navigation?: string[] }
    return fixtureGuest && {
      scroll: fixtureGuest.scrollY,
      open: fixtureGuest.document.querySelector('details')?.open,
      navigation,
    }
  })
  expect(await state()).toEqual({ scroll: 400, open: true, navigation: [] })
  await panel.getByRole('button', { name: 'Size: Responsive' }).click()
  await page.getByRole('menuitemradio', { name: /^Mobile\b/ }).click()
  await expect(preview).toHaveAttribute('data-fixture-user-agent', /Mobile/)
  await expect(preview).toHaveCSS('width', '375px')
  expect(await state()).toEqual({ scroll: 400, open: true, navigation: [] })
})

test('the driven tab keeps a compact marker and a distinct page name alongside another tab', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/preview.html?frame-wall=conversation&frame-browser-driving=1&theme=light')
  await page.locator('[data-work-tool="browser"]').click()
  const panel = page.locator('[data-frame-region="right"]')
  const address = panel.getByRole('textbox', { name: 'Address', exact: true })
  await page.route('https://example.com/**', route => route.fulfill({ body: 'Preview' }))
  await address.fill('https://example.com/preview')
  await address.press('Enter')
  await panel.getByRole('button', { name: 'New tab', exact: true }).click()
  await address.fill('https://example.com/second')
  await address.press('Enter')
  const strip = panel.getByRole('tablist', { name: 'Browser tabs' })
  const driven = strip.getByRole('tab', { includeHidden: true }).filter({ has: page.locator('[data-browser-driven-tab]') })
  await expect(driven).toHaveCount(1)
  await expect(strip.getByRole('tab', { selected: true })).toHaveAccessibleName('2 · example.com')
  const more = panel.getByTitle(/^More tabs \(\d+\)$/)
  await more.click()
  await page.getByRole('menuitem', { name: '1 · example.com', exact: true }).click()
  await expect(driven).toHaveAttribute('aria-selected', 'true')
  await expect(strip.getByRole('tab', { selected: true })).toBeInViewport()
  const title = driven.getByText('1 · example.com', { exact: true })
  const badge = driven.locator('[data-browser-driven-tab]')
  for (const element of [title, badge]) {
    await expect(element).toBeInViewport({ ratio: 1 })
    const box = await element.evaluate(node => {
      const { left, right, width } = node.getBoundingClientRect()
      const tab = node.closest('[role="tab"]')!.getBoundingClientRect()
      return { width, insideTab: left >= tab.left && right <= tab.right }
    })
    expect(box.width).toBeGreaterThan(0)
    expect(box.insideTab).toBe(true)
  }
  await expect(badge).toHaveAttribute('title', /drives this tab/)
})
