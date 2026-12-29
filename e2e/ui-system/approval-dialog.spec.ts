import { expect, test, type Locator, type Page } from '@playwright/test'

/**
 * An approval's answers take a click.
 *
 * The approval dialog draws its scrim and its surface side by side inside one
 * scope. The scrim wears `DialogOverlay`'s `z-index: 100`; the surface's
 * viewport was `position: absolute` with no z-index, which is `auto`. A
 * positioned box at 100 paints over a positioned sibling at `auto` whatever
 * their order in the tree, so the scrim covered the viewport and every button
 * in it. In the app a pointer at Allow, Allow for this session or Deny landed
 * on `[data-slot="dialog-overlay"]`, and the only way to answer was a digit.
 *
 * Nothing saw it for the two days it shipped: `ApprovalDialog.test.tsx` runs in
 * jsdom, which does no hit-testing, and the screenshot rig answers approvals
 * through the store. This asks a browser what is under the pointer, which is
 * the only thing that can say.
 *
 * The check is every answer rather than one, and it is read from the dialog
 * rather than listed here, so an answer added tomorrow is measured by the same
 * rule on the day it is written.
 */

/** Opens the catalog's approval dialog, the same component the app mounts over a conversation. */
async function openApproval(page: Page): Promise<Locator> {
  await page.goto('/design.html?view=dialog')
  await page.getByRole('button', { name: 'Approval', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Run a command?' })
  await expect(dialog).toBeVisible()
  return dialog
}

/**
 * The element a pointer at the middle of `target` would land on, named the way
 * a failure should read: the slot it carries, else its tag.
 */
async function struckAtCentre(target: Locator) {
  await target.scrollIntoViewIfNeeded()
  return target.evaluate((node) => {
    const box = node.getBoundingClientRect()
    const x = box.left + box.width / 2
    const y = box.top + box.height / 2
    const hit = document.elementFromPoint(x, y)
    const name = hit ? (hit.getAttribute('data-slot') ?? hit.tagName.toLowerCase()) : 'nothing'
    // A button holds a glyph, a label and a shortcut: the innermost of them is
    // what a pointer lands on, and all of them are the button.
    return { x, y, name, isTarget: hit !== null && node.contains(hit) }
  })
}

test.describe('the approval dialog', () => {
  test('keeps a raised decision reachable with Details open at 760px', async ({ page }) => {
    await page.setViewportSize({ width: 760, height: 650 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto('/preview.html?frame-wall=conversation&frame-fix9-command-waiting=1&theme=dark')
    const shell = page.locator('[data-slot="fixed-shell"]')
    const rail = shell.getByRole('complementary', { name: 'Details', exact: true })
    if (!await rail.isVisible()) {
      const toggle = shell.getByRole('button', { name: 'Toggle rail', exact: true })
      if (await toggle.isVisible()) await toggle.click()
      else {
        await shell.locator('[data-topbar="more"]').getByRole('button', { name: 'More', exact: true }).click()
        await page.getByRole('menuitemradio', { name: 'Toggle rail', exact: true }).click()
      }
    }
    await expect(shell).toHaveAttribute('data-rail-stacked', 'true')
    const scope = shell.locator('[data-slot="approval-dialog-scope"]')
    const card = scope.getByRole('dialog')
    await expect(card).toBeVisible()
    expect(await card.evaluate(node => getComputedStyle(node).borderTopWidth)).not.toBe('0px')
    for (const answer of await card.getByRole('button').all()) expect((await struckAtCentre(answer)).isTarget).toBe(true)
    const waiting = shell.locator('[data-slot="turn-work-live-words"]').getByText('Waiting for approval', { exact: true })
    await expect(waiting).toBeVisible()
    expect(await waiting.evaluate(node => {
      const reference = document.createElement('span')
      reference.style.color = 'var(--hd-secondary-foreground)'
      node.append(reference)
      const matches = getComputedStyle(node).color === getComputedStyle(reference).color
      reference.remove()
      return matches
    })).toBe(true)
  })

  test('wraps every command choice without breaking words in a narrow pane', async ({ page }) => {
    await page.goto('/preview.html?frame-wall=conversation&frame-narrow-approval=1&theme=light')
    const scope = page.locator('[data-slot="approval-dialog-scope"]')
    await expect(scope).toBeVisible()
    await scope.evaluate(node => { node.style.width = '340px' })
    await page.evaluate(async () => { await document.fonts.ready })
    const actions = scope.locator('[data-part="decision-actions"]')
    const buttons = actions.getByRole('button')
    // Four choices, and Deny with a reason.
    await expect(buttons).toHaveCount(5)
    const layout = await buttons.evaluateAll(nodes => nodes.map(button => {
      const row = button.parentElement!.getBoundingClientRect()
      const box = button.getBoundingClientRect()
      const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
      const words: boolean[] = []
      while (walker.nextNode()) {
        const text = walker.currentNode
        if (text.parentElement?.closest('[aria-hidden="true"]')) continue
        for (const match of (text.textContent ?? '').matchAll(/\S+/g)) {
          const range = document.createRange()
          const start = match.index ?? 0
          range.setStart(text, start)
          range.setEnd(text, start + match[0].length)
          const word = range.getBoundingClientRect()
          words.push(range.getClientRects().length === 1 && word.left >= box.left - 1 && word.right <= box.right + 1)
        }
      }
      return { top: box.top, bottom: box.bottom, inside: box.left >= row.left - 1 && box.right <= row.right + 1, words }
    }))
    for (const button of layout) {
      expect(button.inside).toBe(true)
      expect(button.words.length).toBeGreaterThan(0)
      expect(button.words).not.toContain(false)
    }
    expect(Math.max(...layout.map(button => button.top))).toBeGreaterThanOrEqual(Math.min(...layout.map(button => button.bottom)))
  })

  test('holds its answers, and leaves the pane behind them readable and scrollable', async ({ page }) => {
    // The control. It passes with the layering fix and without it, so a red
    // run of the test below cannot be a dialog that never opened.
    const dialog = await openApproval(page)
    await expect(dialog.getByRole('button')).toHaveText([/Keep waiting/, /Run once/])

    // The request covers only its own surface: a point of the scope away from
    // the dialog is not struck by the scope, so a wheel or a click there
    // reaches the conversation behind it (#2358), and nothing blurs it.
    const behind = await page.locator('[data-slot="approval-dialog-scope"]').evaluate((scope) => {
      const box = scope.getBoundingClientRect()
      const hit = document.elementFromPoint(box.left + 4, Math.max(box.top, 0) + 4)
      const overlay = scope.querySelector('[data-slot="dialog-overlay"]')
      return { reachesBehind: hit !== null && !scope.contains(hit), blur: overlay ? getComputedStyle(overlay).backdropFilter : 'none' }
    })
    expect(behind.reachesBehind).toBe(true)
    expect(behind.blur).toBe('none')

    // A menu opened meanwhile (the Inbox is one) sits above the request.
    const layers = await page.locator('[data-slot="approval-dialog-scope"]').evaluate((scope) => {
      const popover = parseInt(getComputedStyle(scope).getPropertyValue('--hd-z-popover'), 10)
      return { scope: parseInt(getComputedStyle(scope).zIndex, 10), popover }
    })
    expect(layers.scope).toBeLessThan(layers.popover)
  })

  test('takes a pointer on each of its answers', async ({ page }) => {
    const answers = (await openApproval(page)).getByRole('button')
    const count = await answers.count()
    // A dialog with nothing to answer with would pass a loop of none.
    expect(count).toBeGreaterThanOrEqual(2)

    for (let index = 0; index < count; index += 1) {
      // Each in a dialog of its own: the catalog closes it on any answer.
      const dialog = await openApproval(page)
      const answer = dialog.getByRole('button').nth(index)
      const label = (await answer.innerText()).replace(/\s+/g, ' ').trim()

      const struck = await struckAtCentre(answer)
      expect(struck.isTarget, `a pointer at the middle of "${label}" lands on ${struck.name}`).toBe(true)

      // Then trusted input at that point, which is what a person's hand is.
      // Both answers close the catalog's dialog, so a click that reached the
      // scrim instead leaves it open.
      // An answer takes no press until it has stood where it is (`useAnswerPress`).
      await page.waitForTimeout(900)
      await page.mouse.click(struck.x, struck.y)
      await expect(dialog, `a click on "${label}" left the dialog open`).toHaveCount(0)
    }
  })

  test('exposes the full answer buttons when only a short tile remains above the shared composer', async ({ page }) => {
    const dialog = await openApproval(page)
    const scope = page.locator('[data-slot="approval-dialog-scope"]')
    // Bottom tile and dock measured in a four-seat Team at the minimum desktop height.
    await scope.evaluate(node => {
      node.style.height = '252px'
      node.style.setProperty('--shared-composer-h', '195px')
    })
    const answers = dialog.getByRole('button')
    expect(await answers.count()).toBeGreaterThanOrEqual(2)
    for (const answer of await answers.all()) {
      await answer.scrollIntoViewIfNeeded()
      await expect.poll(() => answer.evaluate(node => {
        const rect = node.getBoundingClientRect()
        const x = rect.left + rect.width / 2
        return [rect.top + 1, rect.top + rect.height / 2, rect.bottom - 1].every(y => node.contains(document.elementFromPoint(x, y)))
      })).toBe(true)
    }
  })
})

/**
 * A docked card shows its number keys once it holds the focus, and a press is
 * what gives it the focus. The keys used to take their room at that moment, so
 * the answers moved between the press and the release and the click landed on
 * another one, or on none. Their room is kept from the start.
 */
test.describe('a docked approval keeps its answers still', () => {
  /* The layout box, so the one pixel a pressed button sinks by is not a move. */
  const boxesOf = (answers: Locator) => answers.evaluateAll(nodes => nodes.map(node => {
    const { offsetLeft: x, offsetTop: y, offsetWidth: width, offsetHeight: height } = node as HTMLElement
    return { label: node.getAttribute('aria-label'), x, y, width, height }
  }))

  async function pressLeavesAnswersInPlace(page: Page, card: Locator) {
    const answers = card.locator('[data-slot="approval-choices"] button')
    const keys = card.locator('[data-slot="approval-choices"] kbd')
    await card.scrollIntoViewIfNeeded()
    await page.evaluate(() => document.fonts.ready)
    // An answer takes no press, and no focus from one, that can have been meant for what stood there (`useAnswerPress`).
    await page.waitForTimeout(900)
    await expect(keys.first()).toBeHidden()
    const before = await boxesOf(answers)
    expect(before.length).toBeGreaterThan(1)
    for (let at = 0; at < before.length; at += 1) {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await expect(keys.first()).toBeHidden()
      const { x, y } = await struckAtCentre(answers.nth(at))
      // Bringing it into view can slide the card in a narrow frame: another answer stood here until now.
      await page.waitForTimeout(900)
      const resting = await boxesOf(answers)
      await page.mouse.move(x, y)
      await page.mouse.down()
      await expect(keys.first()).toBeVisible()
      expect(await boxesOf(answers)).toEqual(resting)
      const stillUnder = await answers.nth(at).evaluate((node, point) => node.contains(document.elementFromPoint(point.x, point.y)), { x, y })
      expect(stillUnder, `the pointer is still on "${before[at]!.label}"`).toBe(true)
      // Released away from every answer, so none of them is given.
      await page.mouse.move(1, 1)
      await page.mouse.up()
    }
  }

  test('in a conversation', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/preview.html?board-tool-approvals')
    const card = page.locator('[data-frame-id="board-tool-approval-always"] [data-slot="approval-card"]')
    // As wide as a conversation: a card under 560px never shows the keys.
    await card.evaluate(node => { (node as HTMLElement).style.width = '720px' })
    await pressLeavesAnswersInPlace(page, card)
  })

  test('in a Team’s Chat', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/preview.html?team-frame=needs-you&theme=light')
    const team = page.locator('[data-frame-id="team-frame"]')
    await team.locator('[data-slot="team-overview"]').getByRole('button', { name: 'Open Chat', exact: true }).click()
    await pressLeavesAnswersInPlace(page, team.locator('[data-slot="approval-card"]'))
  })

  /* The number has a place of its own at the button's end, so the words stand in the middle whether it shows or not. */
  test('and their words stay in the middle of them', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/preview.html?board-tool-approvals')
    const card = page.locator('[data-frame-id="board-tool-approval-always"] [data-slot="approval-card"]')
    await card.evaluate(node => { (node as HTMLElement).style.width = '720px' })
    const read = () => card.locator('[data-slot="approval-choices"] button').evaluateAll(buttons => buttons.map(button => {
      const words = document.createRange()
      const key = button.querySelector('kbd')
      const text = [...button.childNodes].filter(node => node !== key && node.textContent?.trim())
      words.setStartBefore(text[0]!); words.setEndAfter(text.at(-1)!)
      const w = words.getBoundingClientRect(), b = button.getBoundingClientRect(), k = key?.getBoundingClientRect()
      return { name: text.map(node => node.textContent).join(''), off: Math.abs((w.left + w.right) / 2 - (b.left + b.right) / 2),
        left: b.left, width: b.width, clear: k ? k.left >= w.right && k.right <= b.right : true, shown: key ? getComputedStyle(key).visibility === 'visible' : null }
    }))
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    const rest = await read()
    expect(rest.filter(one => one.shown === false).length).toBeGreaterThan(1)
    await card.evaluate(node => (node as HTMLElement).focus())
    await expect(card.locator('[data-slot="approval-choices"] kbd').first()).toBeVisible()
    const focused = await read()
    expect(focused.filter(one => one.shown === true)).toHaveLength(rest.filter(one => one.shown === false).length)
    for (const [index, one] of focused.entries()) {
      expect(one.off, `${one.name}: off the middle with its number`).toBeLessThan(1)
      expect(rest[index]!.off, `${one.name}: off the middle at rest`).toBeLessThan(1)
      expect(one.clear, `${one.name}: the number stands clear of the words`).toBe(true)
      expect([one.left, one.width]).toEqual([rest[index]!.left, rest[index]!.width])
    }
  })
})
