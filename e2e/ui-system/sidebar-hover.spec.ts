import { expect, test, type Locator, type Page } from '@playwright/test'
import { FRAME } from '../../packages/ui/src/design/frame'

const sidebar = (page: Page) => page.locator('[data-frame-id="sidebar-column"] [data-left-column]')
const workspace = (page: Page) => sidebar(page).locator('[data-project-root] [data-left-row]').filter({
  has: page.locator('button[data-draggable][aria-label="HarnessDesk"]'),
})

test('conversation labels reach the row rail without changing box width on hover', async ({ page }) => {
  await page.goto('/design.html?view=sidebar')
  const example = page.locator('[data-catalog-example="sidebar"]')
  const panel = example.locator(':scope > div').first()
  for (const width of [FRAME.sidebar.width, FRAME.sidebar.min]) {
    await panel.evaluate((node, width) => {
      ;(node as HTMLElement).style.width = `${width}px`
      ;(node as HTMLElement).style.maxWidth = 'none'
    }, width)
    for (const kind of ['empty', 'badge'] as const) {
      const row = example.locator(`[data-catalog-label-case="${kind}"]`)
      const button = row.locator('[data-slot="sidebar-menu-button"]')
      const label = row.locator('[data-slot="sidebar-menu-label"]')
      const action = row.locator('[data-slot="sidebar-menu-action"]')
      const rest = await label.boundingBox()
      const buttonBox = await button.boundingBox()
      expect(rest).not.toBeNull()
      expect(buttonBox).not.toBeNull()
      expect(Math.abs(rest!.x + rest!.width - buttonBox!.x - buttonBox!.width)).toBeLessThanOrEqual(1)
      if (kind === 'badge') {
        const marks = row.locator('[data-slot="sidebar-menu-badge"]')
        await expect(marks).toHaveCount(3)
        for (let index = 0; index < await marks.count(); index += 1) await expect(marks.nth(index)).toBeVisible()
      }
      await row.hover()
      await expect(action).toBeVisible()
      const hover = await label.boundingBox()
      expect(hover).toEqual(rest)
    }
  }
})

async function setWidth(page: Page, width: number) {
  await sidebar(page).evaluate((node, width) => {
    node.parentElement!.style.width = `${width}px`
    // The preview's neighboring frame must yield to the wider sidebar too.
    const frame = node.parentElement!.parentElement!.parentElement!
    frame.parentElement!.style.gridTemplateColumns = `${Math.max(380, width + 2)}px minmax(0, 1fr)`
  }, width)
}

/**
 * Read a box once nothing on the page is moving it.
 *
 * Any transition holds its property at the old value until the next animation
 * frame starts it, and a runner that goes a while without a frame holds it
 * there, so reads that agree prove nothing. The suite runs with motion
 * reduced, and app.css used to answer that with a 0.01ms `transition-duration`
 * on every element, which made every property of every element a transition —
 * the padding a hovered row takes to make room for its ⋯, and the width
 * `setWidth` hands the column. In CI run 35328916230 every read of the mark
 * for 165ms after the hover agreed on where it stood before the hover, 2px
 * under the ⋯ — 459 against 457, the resting row's geometry at 480px to the
 * pixel. The rule is zero now (#785) and starts no transition, but a declared
 * delay still starts one, and so does any motion a test turns back on.
 *
 * So wait for the transitions themselves. `getAnimations()` flushes style
 * before it answers, which lists the one the last change has only just made;
 * ask again after each batch finishes, since one can hand over to the next.
 * The wait is bounded, and the bound can wake it: an animation that outlasts
 * `within`, or whose timeline never advances, fails the read by name rather
 * than holding it until the test's own timeout.
 */
async function settled(locator: Locator, within = 10_000) {
  return locator.evaluate(async (node, within) => {
    const deadline = performance.now() + within
    for (;;) {
      // Paused and endless animations never finish; only the rest can settle.
      const moving = document.getAnimations().filter(animation =>
        animation.playState === 'running' && animation.effect?.getComputedTiming().endTime !== Infinity)
      if (moving.length === 0) break
      const remaining = deadline - performance.now()
      if (remaining <= 0) {
        const names = moving.map(animation =>
          (animation as CSSTransition).transitionProperty ?? (animation as CSSAnimation).animationName ?? (animation.id || 'an animation'))
        throw new Error(`still moving after ${within}ms: ${names.join(', ')}`)
      }
      // Until the batch finishes or the bound comes, whichever is first. A
      // transition the next change interrupts rejects; either way the next
      // pass asks again, so a batch that ends as the bound lands is read, and
      // only what is still running then is named.
      let timer = 0
      await Promise.race([
        Promise.all(moving.map(animation => animation.finished.catch(() => undefined))),
        new Promise(resolve => {
          timer = window.setTimeout(resolve, remaining)
        }),
      ])
      window.clearTimeout(timer)
    }
    const rect = node.getBoundingClientRect()
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
  }, within)
}

async function unobstructed(locator: Locator) {
  return locator.evaluate(node => {
    const rect = node.getBoundingClientRect()
    return node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
  })
}

test('settled waits out a transition that still holds the old box', async ({ page }) => {
  // The delay stands in for the frame a slow runner has not run yet: the
  // transition exists, and until it starts the box stands where it was. Two
  // reads 40ms apart agree on that box, which is what the old helper returned.
  await page.setContent(`
    <style>#box { transition: padding-left 1ms linear 300ms }</style>
    <div id="box"><span id="mark">mark</span></div>
  `)
  const mark = page.locator('#mark')
  const start = (await settled(mark)).left
  const held = await mark.evaluate(node => {
    node.parentElement!.style.paddingLeft = '100px'
    return node.getBoundingClientRect().left
  })
  expect(held).toBe(start)
  expect((await settled(mark)).left).toBe(start + 100)
})

test('settled gives up, by name, on an animation that outlasts its bound', async ({ page }) => {
  await page.setContent(`
    <style>
      @keyframes drift { to { translate: 10px } }
      #mark { display: inline-block; animation: drift 60s linear }
    </style>
    <span id="mark">mark</span>
  `)
  await expect(settled(page.locator('#mark'), 300)).rejects.toThrow('still moving after 300ms: drift')
})

test('settled gives up on an animation whose timeline never advances', async ({ page }) => {
  // A scroll timeline nobody scrolls is running, finite and never finished,
  // which is how every animation on the page looks while no frame runs.
  await page.setContent(`
    <style>
      @keyframes slide { to { translate: 10px } }
      #mark { display: inline-block; animation: slide 1s linear; animation-timeline: scroll(nearest) }
    </style>
    <div style="height: 100px; overflow: auto"><div style="height: 1000px"><span id="mark">mark</span></div></div>
  `)
  const mark = page.locator('#mark')
  // The control: without scroll-driven animations this would be a 1s clock,
  // and the case above over again.
  expect(await mark.evaluate(node => node.getAnimations()[0]?.timeline?.constructor.name)).toBe('ScrollTimeline')
  await expect(settled(mark, 300)).rejects.toThrow('still moving after 300ms: slide')
})

for (const theme of ['light', 'dark'] as const) {
test(`workspace hover keeps its pin fact on hover and label width fixed (${theme})`, async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto('/preview.html')
    await page.getByRole('combobox', { name: 'theme', exact: true }).selectOption(theme)
    const group = workspace(page)
    const opener = group.locator('button[data-draggable]')
    await opener.focus()
    await page.keyboard.press('Shift+F10')
    await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
    const pin = group.locator('[data-left-mark][aria-label="Pinned"]')
    const title = group.locator('[data-slot="sidebar-menu-label"]')
    await opener.blur()
    await page.mouse.move(1400, 0)
    await expect(pin).toHaveCount(0)
    await expect(opener).toHaveAttribute('title', /Pinned/)

    for (const width of [260, 200, 480]) {
      await setWidth(page, width)
      // Neither metadata nor title should jump when hover controls appear.
      await page.mouse.move(1400, 0)
      await group.getByRole('button').first().blur()
      const before = await settled(title)
      await group.hover()
      const add = group.getByRole('button', { name: 'New session in HarnessDesk', exact: true })
      await expect(add).toBeVisible()
      const after = await settled(title)
      if (width === 260 && testInfo.project.use.screenshot !== 'off') {
        await group.screenshot({ path: testInfo.outputPath('workspace-hover.png') })
        await testInfo.attach('workspace-geometry', {
          body: JSON.stringify({ label: after, add: await settled(add) }),
          contentType: 'application/json',
        })
      }
      // The fixed trailing slot keeps the label's width while its actions appear.
      expect(after.left).toBe(before.left)
      expect(after.right).toBe(before.right)
      expect(after.top).toBe(before.top)
      // Pinning stays in the title and menu while actions use the empty rail.
      await expect(pin).toHaveCount(0)
      expect(await unobstructed(add)).toBe(true)
      await opener.blur()
      await page.mouse.move(1400, 0)
      await expect(pin).toHaveCount(0)
    await expect(opener).toHaveAttribute('title', /Pinned/)
    }
    await opener.focus()
    await page.keyboard.press('Shift+F10')
    await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click()
    await expect(pin).toHaveCount(0)
  })

  for (const density of ['Compact', 'Comfortable'] as const) {
    test(`session hover actions leave checkout marks readable (${theme}, ${density})`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: theme })
      await page.goto('/preview.html')
      await page.getByRole('combobox', { name: 'theme', exact: true }).selectOption(theme)
      await page.evaluate(value => {
        const { store } = (window as unknown as { __hdPreview: {
          store: { getSnapshot(): { listPrefs: object }; patch(value: unknown): void }
        } }).__hdPreview
        store.patch({ listPrefs: { ...store.getSnapshot().listPrefs, density: value } })
      }, density === 'Compact' ? 'compact' : 'comfortable')
      const label = 'Draft the 2.5 migration notes after reviewing the sidebar target behavior'
      const row = page.locator('[data-region="session-row"] [data-left-row]').filter({
        has: page.locator(`button[aria-label="Actions for ${label}"]`),
      })
      const open = row.locator('[data-slot="sidebar-menu-button"]')
      const action = row.getByRole('button', { name: `Actions for ${label}`, exact: true })
      for (const width of [260, 200, 480]) {
        await setWidth(page, width)
        await row.scrollIntoViewIfNeeded()
        expect((await open.boundingBox())!.height).toBe(FRAME.rail.rowHeight)
        const title = await open.getAttribute('title')
        expect(title).toContain(label)
        expect(title).toContain('Worktree')
        expect(title).toContain('The transcript can be read; nothing more can be sent.')
        await page.mouse.move(1400, 0)
        await open.blur()
        const before = await settled(open.locator('[data-slot="sidebar-menu-label-content"]'))
        const marks = row.locator('[data-left-mark]')
        await expect(marks).toHaveCount(1)
        await expect(marks).toBeVisible()
        await row.hover()
        await expect(action).toBeVisible()
        // The mark moves over for the action rather than giving way to it.
        await expect(marks).toBeVisible()
        expect((await marks.boundingBox())!.x + (await marks.boundingBox())!.width).toBeLessThanOrEqual((await action.boundingBox())!.x)
        const after = await settled(open.locator('[data-slot="sidebar-menu-label-content"]'))
        expect(after.left).toBe(before.left)
        // The title's column already leaves room for the mark and the action.
        expect(after.right).toBe(before.right)
        await expect(open.locator('[data-slot="sidebar-menu-label-content"]')).toHaveText(label)
        await expect(open.locator('bdi')).toHaveCount(0)
        expect(await open.getAttribute('title')).toBe(title)
        expect(await unobstructed(action)).toBe(true)
        if (width === 260 && testInfo.project.use.screenshot !== 'off') {
          await row.screenshot({ path: testInfo.outputPath('session-hover.png') })
          await testInfo.attach('session-geometry', {
            body: JSON.stringify({ label: after, action: await settled(action), height: (await open.boundingBox())!.height }),
            contentType: 'application/json',
          })
        }
        await action.click()
        await expect(page.getByRole('menuitem', { name: 'Archive', exact: true })).toBeVisible()
        await page.keyboard.press('Escape')
      }
      // Focusing the row must also expose its action to the keyboard.
      await page.mouse.move(1400, 0)
      await open.focus()
      await expect(action).toBeVisible()
      await action.focus()
      await page.keyboard.press('Enter')
      await expect(page.getByRole('menuitem', { name: 'Archive', exact: true })).toBeVisible()
    })
  }
}
