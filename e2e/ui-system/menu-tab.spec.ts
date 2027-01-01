import { expect, test, type Locator, type Page } from '@playwright/test'

import { level, modelControl, openModelBox, reasoningRow } from './reasoning-menu'
import { revealPreviewConversation } from './sidebar-preview-actions'

/*
  Tab and Shift+Tab leave a menu and close every level of it (WAI-ARIA APG,
  menu pattern). A Popover's menu stands in the tab order where Base UI puts
  the Popover — just after its trigger — so Tab moves on to whatever follows
  the trigger, and Shift+Tab comes back to the trigger itself.

  Every menu level here is a Base UI Menu.Root with no Menu.Trigger: its
  Popover opens it. Base UI's way out of a menu on Tab is the focus guard
  after it, which sends the focus on to the menu's trigger — and with none to
  send it to, the focus stayed on the guard, an invisible span, with the menu
  still open. Shift+Tab, which Base UI answers by closing the menu for its
  trigger, did nothing at all.
*/

const onFocusGuard = (page: Page) =>
  page.evaluate(() => document.activeElement?.hasAttribute('data-base-ui-focus-guard') ?? false)

/** The element Tab reaches from `from` while nothing is open — marked, so it can be found again. */
async function stopAfter(page: Page, from: Locator): Promise<Locator> {
  await from.focus()
  await page.keyboard.press('Tab')
  const found = await page.evaluate(() => {
    const next = document.activeElement
    if (!(next instanceof HTMLElement) || next === document.body) return false
    next.dataset.nextStop = ''
    return true
  })
  expect(found).toBe(true)
  return page.locator('[data-next-stop]')
}

async function openModelMenu(page: Page) {
  const trigger = modelControl(page)
  // Tab past the picker is out of the box, which rests then.
  await openModelBox(page)
  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(reasoningRow(page)).toBeVisible()
  await expect(page.getByRole('menu').getByRole('menuitemradio', { checked: true })).toBeFocused()
}

async function stepToReasoning(page: Page) {
  for (let step = 0; step < 12; step += 1) {
    if (await reasoningRow(page).evaluate((node) => node === document.activeElement)) return
    await page.keyboard.press('ArrowDown')
  }
  await expect(reasoningRow(page)).toBeFocused()
}

test.describe('a Popover’s menu', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await page.goto('/preview.html')
    const trigger = modelControl(page)
    await openModelBox(page)
    await trigger.scrollIntoViewIfNeeded()
    await trigger.evaluate((node) => window.scrollBy(0, node.getBoundingClientRect().bottom - (window.innerHeight - 24)))
  })

  test('Tab from a row closes it and moves on to what follows its trigger', async ({ page }) => {
    const next = await stopAfter(page, modelControl(page))
    await openModelMenu(page)

    await page.keyboard.press('Tab')
    expect(await onFocusGuard(page)).toBe(false)
    await expect(next).toBeFocused()
    await expect(modelControl(page)).not.toHaveAttribute('data-open', '')
    await expect(page.getByRole('menu')).toHaveCount(0)
  })

  test('Tab from inside a flyout closes both levels and moves on the same way', async ({ page }) => {
    const next = await stopAfter(page, modelControl(page))
    await openModelMenu(page)
    await stepToReasoning(page)
    await page.keyboard.press('ArrowRight')
    await expect(level(page, /^Low/)).toBeFocused()

    await page.keyboard.press('Tab')
    expect(await onFocusGuard(page)).toBe(false)
    await expect(next).toBeFocused()
    await expect(modelControl(page)).not.toHaveAttribute('data-open', '')
    await expect(page.getByRole('menu')).toHaveCount(0)
  })

  test('Shift+Tab from a row closes it and gives its trigger the focus', async ({ page }) => {
    await openModelMenu(page)

    await page.keyboard.press('Shift+Tab')
    expect(await onFocusGuard(page)).toBe(false)
    await expect(modelControl(page)).toBeFocused()
    await expect(modelControl(page)).not.toHaveAttribute('data-open', '')
    await expect(page.getByRole('menu')).toHaveCount(0)
  })

  test('Tab walks a panel’s own buttons first, and past the last one leaves the same way', async ({ page }) => {
    // Canonical plan menus now contain menu rows. Supply a real Menu with
    // plain action buttons to retain the separate Tab-through-panel contract.
    await page.route('**/src/preview/main.tsx*', async route => {
      const response = await route.fetch(), source = await response.text()
      const reactUrl = /from "([^"\n]*\/react\.js[^"\n]*)"/.exec(source)?.[1]
      if (!reactUrl) throw new Error('preview React import missing')
      await route.fulfill({ response, body: `${source}
        import meterReact from ${JSON.stringify(reactUrl)};
        import { PlanMeters as MenuMeters } from '/src/components/PlanMeters.tsx';
        import { StoreProvider as MeterStoreProvider } from '/src/state/context.tsx';
        import { store as meterStore } from '/src/preview/harness.tsx';
        import { Button as MeterButton, Menu as PanelMenu, Popover as PanelPopover } from '/src/design/index.ts';
        const meterHost = document.createElement('section'); meterHost.dataset.frameId = 'menu-plan-meters'; document.body.append(meterHost);
        createRoot(meterHost).render(meterReact.createElement(MeterStoreProvider, { store: meterStore },
          meterReact.createElement(meterReact.Fragment, null,
            meterReact.createElement(PanelPopover, { title: 'Panel actions', label: 'Panel actions' }, close =>
              meterReact.createElement(PanelMenu, { close },
                meterReact.createElement(MeterButton, null, 'First action'),
                meterReact.createElement(MeterButton, null, 'Second action'))),
            meterReact.createElement(MeterButton, null, 'Following control'))));
      ` })
    })
    await page.reload()
    const trigger = page.locator('[data-frame-id="menu-plan-meters"]').getByRole('button', { name: 'Panel actions', exact: true })
    await trigger.scrollIntoViewIfNeeded()
    const next = await stopAfter(page, trigger)
    await trigger.focus()
    await page.keyboard.press('Enter')
    const buttons = page.getByRole('menu').getByRole('button')
    const count = await buttons.count()
    expect(count).toBeGreaterThan(1)
    for (let index = 0; index < count; index += 1) {
      await expect(buttons.nth(index)).toBeFocused()
      await page.keyboard.press('Tab')
    }
    expect(await onFocusGuard(page)).toBe(false)
    await expect(next).toBeFocused()
    await expect(trigger).not.toHaveAttribute('data-open', '')
    await expect(page.getByRole('menu')).toHaveCount(0)
  })

  test('with nothing after its trigger, Tab still closes it and leaves the focus on the page', async ({ page }) => {
    // Nothing tabbable follows the model control. Base UI leaves a Popover by
    // wrapping round in that case, and that is its rule; what this holds is
    // that the focus is not left on a guard, nor in the menu that is going.
    await modelControl(page).evaluate((trigger) => {
      for (const stop of document.querySelectorAll<HTMLElement>('a[href],button,input,select,textarea,[tabindex]')) {
        if (trigger.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING) stop.tabIndex = -1
      }
    })
    await openModelMenu(page)

    await page.keyboard.press('Tab')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(modelControl(page)).not.toHaveAttribute('data-open', '')
    expect(await onFocusGuard(page)).toBe(false)
    expect(
      await page.evaluate(() => {
        const held = document.activeElement
        return (
          held === document.body ||
          (held instanceof Element && held.isConnected && !held.closest('[data-base-ui-portal],[role="menu"]'))
        )
      }),
    ).toBe(true)
  })
})

test.describe('a context menu', () => {
  // A context menu opens at a point, not from a place in the tab order, so
  // leaving it goes back to where the focus was. Before, Tab stopped on the
  // guard after it; Shift+Tab and Escape dropped the focus on the page.
  const sessionRow = (page: Page) => revealPreviewConversation(
    page.locator('[data-frame-id="sidebar-column"]'),
    'Pin the flaky inventory test after reconciling every retry branch',
  )

  test('Tab, Shift+Tab and Escape each close it and give the focus back to its row', async ({ page }) => {
    await page.goto('/preview.html')
    const session = await sessionRow(page)
    await session.scrollIntoViewIfNeeded()
    for (const key of ['Tab', 'Shift+Tab', 'Escape']) {
      await session.focus()
      await page.keyboard.press('ContextMenu')
      await expect(page.getByRole('menu').getByRole('menuitem').first()).toBeFocused()

      await page.keyboard.press(key)
      expect(await onFocusGuard(page)).toBe(false)
      await expect(session).toBeFocused()
      await expect(page.getByRole('menu')).toHaveCount(0)
    }
  })

  test('opened with the pointer, it gives the focus back the same way', async ({ page }) => {
    // The press that opens it has already put the focus on the row.
    await page.goto('/preview.html')
    const session = await sessionRow(page)
    await session.scrollIntoViewIfNeeded()
    for (const key of ['Tab', 'Shift+Tab', 'Escape']) {
      await session.click({ button: 'right' })
      await expect(page.getByRole('menu').getByRole('menuitem').first()).toBeFocused()

      await page.keyboard.press(key)
      expect(await onFocusGuard(page)).toBe(false)
      await expect(session).toBeFocused()
      await expect(page.getByRole('menu')).toHaveCount(0)
    }
  })
})

test('the sidebar start menu opens where it stays', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/preview.html?frame-wall=conversation&theme=light')
  const trigger = page.getByRole('navigation', { name: 'Workspace actions' }).getByRole('button', { name: 'More ways to start', exact: true })
  await expect(trigger).toBeVisible()
  // Frame by frame: a jump lasts only the first few. The opening scale moves a row's edge a little, never across.
  const lefts = await trigger.evaluate(async button => {
    const seen: number[] = []
    ;(button as HTMLElement).click()
    for (let frame = 0; frame < 45; frame += 1) {
      await new Promise(requestAnimationFrame)
      const row = document.querySelector('[role="menu"] [role="menuitem"]')
      if (row) seen.push(row.getBoundingClientRect().left)
    }
    return seen
  })
  expect(lefts.length).toBeGreaterThan(10)
  expect(Math.max(...lefts) - Math.min(...lefts)).toBeLessThan(16)
})
