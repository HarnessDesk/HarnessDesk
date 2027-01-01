import { expect, test, type Locator, type Page } from '@playwright/test'
import { FRAME } from '../../packages/ui/src/design/frame'

const card = '[data-slot="conversation-dock"] [data-chat-request]'
const evidence = '[data-part="decision-evidence"]'

async function open(page: Page, kind: string, width: number, height: number, bars = false) {
  await page.setViewportSize({ width, height: height + FRAME.bar.height })
  await page.goto(`/preview.html?frame-wall=conversation&frame-sidebar-hidden=1&frame-approval-dock=${kind}${bars ? '&frame-approval-bars' : '&frame-no-queue'}`)
  await page.evaluate(() => document.fonts.ready)
}

test('a short request is shown whole when room is available', async ({ page }) => {
  await open(page, 'command', 480, 480)
  const body = page.locator(card).locator(evidence)
  await expect(body.getByText('Check the checkout', { exact: false })).toBeVisible()
  expect(await body.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1)
})

test('the first two command lines and the folder come before the reason', async ({ page }) => {
  await open(page, 'command-long', 480, 360)
  const body = page.locator(card).locator(evidence)
  const code = body.locator('pre').first()
  const folder = body.locator('[data-kind="folder"]').first()
  await expect(code).toBeInViewport()
  expect(await code.evaluate(node => {
    const bounds = node.closest('[data-part="decision-evidence"]')!.getBoundingClientRect()
    const style = getComputedStyle(node)
    return (bounds.bottom - node.getBoundingClientRect().top - parseFloat(style.paddingTop)) / parseFloat(style.lineHeight)
  })).toBeGreaterThanOrEqual(2)
  await expect(folder).toBeInViewport({ ratio: 1 })
  const order = await body.evaluate(node => {
    const command = node.querySelector('pre')!
    const reason = node.querySelector('[data-slot="approval-reason"]')!
    return Boolean(command.compareDocumentPosition(reason) & Node.DOCUMENT_POSITION_FOLLOWING)
  })
  expect(order).toBe(true)
})

test('a short pane requires Review before the approval can be answered', async ({ page }) => {
  await open(page, 'command-long', 360, 200)
  const review = page.locator('[data-slot="approval-review"]')
  const allow = page.getByRole('button', { name: 'Allow once', exact: true })
  await expect(review).toBeInViewport({ ratio: 1, timeout: 2000 })
  await expect(allow).toBeHidden()
  await page.keyboard.press('2')
  await expect(review).toBeVisible()
  await review.click()
  const code = page.locator(card).locator('pre').first()
  await expect(code).toBeInViewport()
  expect(await code.evaluate(node => {
    const bounds = node.closest('[data-part="decision-evidence"]')!.getBoundingClientRect()
    const style = getComputedStyle(node)
    return (bounds.bottom - node.getBoundingClientRect().top - parseFloat(style.paddingTop)) / parseFloat(style.lineHeight)
  })).toBeGreaterThanOrEqual(2)
  await expect(allow).toBeInViewport({ ratio: 1 })
  for (const button of [allow, page.locator(card).getByRole('button', { name: 'Decline', exact: true })]) {
    const lines = await button.evaluate(node => {
      const words = Array.from(node.childNodes).find(text => text.nodeType === Node.TEXT_NODE && text.textContent?.trim())!
      const selection = document.createRange()
      selection.selectNodeContents(words)
      return selection.getClientRects().length
    })
    expect(lines).toBe(1)
  }
  await page.keyboard.press('Escape')
  await expect(review).toBeFocused()
})

const cases = ['command', 'command-long', 'edit-short', 'edit', 'edit-many', 'question', 'question-long', 'access'] as const
const widths = [360, 480, 760]
const heights = [200, 280, 360, 480, 600, 900]

for (const kind of cases) for (const bars of [false, true]) {
  test(`${kind} fits across pane sizes ${bars ? 'with bars' : 'without bars'}`, async ({ page }) => {
    test.setTimeout(120_000)
    await open(page, kind, widths[0]!, heights[0]!, bars)
    const request = page.locator(card)
    const review = page.locator('[data-slot="approval-review"]')
    const stop = page.locator('[data-slot="conversation-dock"]').getByRole('button', { name: /^Stop/ }).last()
    const rows: string[] = []
    for (const width of widths) for (const height of heights) {
      await test.step(`${width} × ${height}`, async () => {
        await page.setViewportSize({ width, height: height + FRAME.bar.height })
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        await expect(request).toBeAttached()
        const pane = page.locator('[data-frame-region="main"]')
        await expect(pane).toHaveJSProperty('clientWidth', width)
        await expect(pane).toHaveJSProperty('clientHeight', height)
        await expect(page.locator('[data-slot="composer-text"]')).toBeInViewport({ ratio: 1 })
        await expect(stop).toBeInViewport({ ratio: 1 })
        const compact = await review.isVisible()
        if (compact) {
          await expect(review).toBeInViewport({ ratio: 1 })
          await expect(request).toBeHidden()
          await review.click()
        }
        await expect(request.getByRole('heading').first()).toBeInViewport({ ratio: 1 })
        const controls = await request.locator('[data-part="decision-actions"] button').all()
        expect(controls.length).toBeGreaterThan(0)
        for (const button of controls) {
          await expect(button).toBeInViewport({ ratio: 1 })
          if (await button.isDisabled()) continue
          expect(await button.evaluate(node => {
            const box = node.getBoundingClientRect()
            return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
          })).toBe(true)
        }
        const body = request.locator(evidence)
        if (kind.startsWith('command')) {
          const code = body.locator('pre').first()
          const visibleLines = await code.evaluate(node => {
            const evidence = node.closest('[data-part="decision-evidence"]')!.getBoundingClientRect()
            const style = getComputedStyle(node)
            const padding = parseFloat(style.paddingTop)
            const height = Math.min(evidence.bottom, node.getBoundingClientRect().bottom - padding) - node.getBoundingClientRect().top - padding
            return Math.floor((height + 0.5) / parseFloat(style.lineHeight))
          })
          expect(visibleLines).toBeGreaterThanOrEqual(kind === 'command-long' ? 2 : 1)
          await expect(body.locator('[data-kind="folder"]').first()).toBeInViewport({ ratio: 1 })
        } else if (kind.startsWith('edit')) {
          const last = body.getByRole('row').filter({ hasText: kind === 'edit' ? /return 4$/ : /return 3$/ }).first()
          if (compact) await last.evaluate(node => node.scrollIntoView({ block: 'center' }))
          await expect(last).toBeInViewport({ ratio: 1 })
        } else if (kind.startsWith('question')) {
          await expect(body.locator('[data-slot="approval-question"]').first()).toBeInViewport({ ratio: 1 })
          const choices = await body.getByRole('button', { name: /Keep [1-6]/ }).all()
          expect(choices).toHaveLength(kind === 'question-long' ? 6 : 2)
          for (const choice of choices) {
            if (compact) await choice.evaluate(node => node.scrollIntoView({ block: 'center' }))
            await expect(choice).toBeInViewport({ ratio: 1 })
          }
          if (kind === 'question-long') {
            const own = body.locator('[data-slot="approval-typed-answer"]')
            if (compact) await own.evaluate(node => node.scrollIntoView({ block: 'center' }))
            await expect(own).toBeInViewport({ ratio: 1 })
          }
        } else {
          await expect(request.getByRole('heading')).toContainText('status.example.com')
        }
        if (compact) await request.getByRole('button', { name: 'Back', exact: true }).click()
        rows.push(`${width}×${height}=${compact ? 'Review' : 'Inline'}`)
      })
    }
    console.log(`${kind} ${bars ? 'with bars' : 'without bars'} | ${rows.join(' | ')}`)
  })
}

/**
 * Every kind of request the protocol has (`preview/approval-cases.ts`): where the
 * card stands open, what must be seen is in view, and where it has no room it is
 * the one line. In Review no yes is filled or has a key before all of it was.
 */
const kinds = ['command', 'command-extra', 'stdin', 'fileChange', 'edit-folder', 'edit-spaces', 'userInput', 'questions', 'elicitation', 'form-address', 'access', 'network',
  'site-input', 'push', 'computer', 'asks-command', 'asks-plan', 'asks-tool', 'asks-action', 'browser-site', 'browser-browser', 'browser-signIn'] as const

/** The parts that must be seen, and are cut or out of view. */
const outOfView = (request: Locator) => request.evaluate(node => {
  const evidence = node.querySelector('[data-part="decision-evidence"]')!
  const view = evidence.getBoundingClientRect()
  const first = new Set<string>()
  return [...evidence.querySelectorAll<HTMLElement>('[data-approval-essential]')].flatMap(part => {
    const kind = part.dataset.approvalEssential!
    if (kind === 'title' || (kind === 'diff' || kind === 'question') && first.has(kind)) return []
    first.add(kind)
    const box = part.getBoundingClientRect()
    const style = getComputedStyle(part)
    const lines = kind === 'command' ? 2 : kind === 'lines' ? 4 : 0
    const end = kind === 'diff' ? [...part.querySelectorAll('tr')].slice(0, 4).at(-1)!.getBoundingClientRect().bottom
      : lines ? Math.min(box.bottom - parseFloat(style.paddingBottom), box.top + parseFloat(style.paddingTop) + lines * parseFloat(style.lineHeight)) : box.bottom
    return box.top >= view.top - 1 && end <= view.bottom + 1 ? [] : [`${part.textContent!.slice(0, 40)}: ${Math.round(end - view.bottom)}px below`]
  })
})

for (const kind of kinds) test(`a ${kind} request shows what it asks for before a yes`, async ({ page }) => {
  test.setTimeout(60_000)
  const rows: string[] = []
  await open(page, `kind-${kind}`, 360, 200, true)
  const request = page.locator(card)
  const review = page.locator('[data-slot="approval-review"]')
  await expect(request).toBeAttached()
  for (const width of [360, 480, 760]) for (const height of [200, 280, 360, 420, 480, 600, 900]) await test.step(`${width} × ${height}`, async () => {
    await page.setViewportSize({ width, height: height + FRAME.bar.height })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    if (!await review.isVisible()) {
      expect(await outOfView(request)).toEqual([])
      rows.push(`${width}×${height} open`)
      return
    }
    await review.click()
    await expect(request).toBeVisible()
    const steps: string[] = []
    // Read on as a person does, a view at a time, until all of it was seen.
    for (let at = 0; at < 30 && await request.getAttribute('data-unseen') !== null; at += 1) {
      await expect(request.locator('[data-part="decision-actions"] [data-variant="default"]')).toHaveCount(0)
      await expect(request.locator('[data-slot="keycap"]').filter({ hasText: '2' })).toHaveCount(0)
      steps.push('read')
      await request.locator(evidence).evaluate(node => { node.scrollTop += node.clientHeight * 0.8 })
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    }
    await expect(request).not.toHaveAttribute('data-unseen')
    // Not the first lines alone: Review has shown all there is.
    expect(await request.locator(evidence).evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1)
    rows.push(`${width}×${height} Review${steps.length ? ` +${steps.length}` : ''}`)
    await request.getByRole('button', { name: 'Back', exact: true }).click()
  })
  console.log(`${kind} | ${rows.join(' | ')}`)
})

test('a card somebody works in does not fold under their hand', async ({ page }) => {
  test.setTimeout(180_000)
  const request = page.locator(card)
  const review = page.locator('[data-slot="approval-review"]')
  let grew = 0
  // The reason's field takes its height from the evidence, so just above the height where the card folds it would.
  for (let height = 330; height <= 480; height += 15) {
    await open(page, 'kind-command', 480, height)
    await page.waitForTimeout(750)
    if (await review.isVisible()) continue
    await request.getByRole('button', { name: 'Decline with a reason…' }).click()
    const reason = request.locator('[data-slot="approval-deny-reason"]')
    await expect(reason).toBeFocused()
    await expect(reason).toBeInViewport({ ratio: 1 })
    await expect(review).toBeHidden()
    await page.keyboard.type('run only the cart tests')
    await expect(reason).toHaveValue('run only the cart tests')
    // The command and its folder are still whole beside the words, by the rule the card folds by.
    expect(await outOfView(request)).toEqual([])
    if (await request.getByRole('button', { name: 'Back', exact: true }).isVisible()) {
      grew += 1
      // Back is the person's own way to fold it, and the words wait there.
      await request.getByRole('button', { name: 'Back', exact: true }).click()
      if (await review.isVisible()) await review.click()
      await expect(reason).toHaveValue('run only the cart tests')
    }
  }
  expect(grew).toBeGreaterThan(0)
})

test('a card somebody pressed stays open as its pane gets shorter, until it is answered', async ({ page }) => {
  await open(page, 'question-long', 480, 900)
  const request = page.locator(card)
  const own = request.locator('[data-slot="approval-typed-answer"]')
  await page.waitForTimeout(750)
  await own.fill('Keep seven')
  await page.setViewportSize({ width: 480, height: 400 })
  await expect(request).toBeVisible()
  await expect(own).toBeFocused()
  await expect(own).toBeInViewport({ ratio: 1 })
  await page.keyboard.type(' items')
  await expect(own).toHaveValue('Keep seven items')
})

test('words typed while Review is open are in the message box after it', async ({ page }) => {
  await open(page, 'command-long', 360, 200)
  const composer = page.locator('[data-slot="composer-text"]')
  await page.locator('[data-slot="approval-review"]').click()
  await expect(page.locator(card)).toBeFocused()
  await expect(composer).toBeHidden()
  await page.waitForTimeout(1_300)
  await page.keyboard.type('2 more cart cases', { delay: 40 })
  await page.waitForTimeout(700)
  await expect(page.locator(card)).toBeVisible()
  // A number after a pause goes on with the message that is begun.
  await page.waitForTimeout(1_500)
  await page.keyboard.press('2')
  await page.waitForTimeout(700)
  await expect(page.locator(card)).toBeVisible()
  await page.locator(card).getByRole('button', { name: 'Back', exact: true }).click()
  await expect(composer).toHaveValue('2 more cart cases2')
})

test('a long command answers 2 in Review only from its last line on', async ({ page }) => {
  await open(page, 'command-long', 360, 200)
  const request = page.locator(card)
  await page.locator('[data-slot="approval-review"]').click()
  await expect(request.locator('pre')).toContainText('cart case 1')
  await expect(request).toHaveAttribute('data-unseen', '')
  await expect(request.locator('[data-part="decision-actions"] [data-variant="default"]')).toHaveCount(0)
  await page.waitForTimeout(1_300)
  await page.keyboard.press('2')
  await page.waitForTimeout(700)
  await expect(request).toBeVisible()
  // In one jump: the end was in view.
  await request.locator(evidence).evaluate(node => { node.scrollTop = node.scrollHeight })
  await expect(request).not.toHaveAttribute('data-unseen')
  await expect(request.getByRole('button', { name: 'Allow once', exact: true })).toHaveAttribute('data-variant', 'default')
  await page.waitForTimeout(1_300)
  await page.keyboard.press('2')
  await expect(request).toHaveCount(0)
})

test('2 answers in Review only once all that is asked was in view', async ({ page }) => {
  // A push over a branch: what it rewrites is said last.
  await open(page, 'kind-push', 360, 240)
  const request = page.locator(card)
  await page.locator('[data-slot="approval-review"]').click()
  await expect(request).toHaveAttribute('data-unseen', '')
  await page.waitForTimeout(1_300)
  await page.keyboard.press('2')
  await page.waitForTimeout(700)
  await expect(request).toBeVisible()
  await request.locator(evidence).hover()
  await page.mouse.wheel(0, 2_000)
  await expect(request.getByText('This rewrites the branch.', { exact: false })).toBeInViewport()
  await expect(request).not.toHaveAttribute('data-unseen')
  await page.waitForTimeout(1_300)
  await page.keyboard.press('2')
  await expect(request).toHaveCount(0)
})

test('the next open question comes into view as one is answered', async ({ page }) => {
  await open(page, 'kind-questions', 480, 480)
  const request = page.locator(card)
  const review = page.locator('[data-slot="approval-review"]')
  if (await review.isVisible()) await review.click()
  await page.waitForTimeout(750)
  await expect(request.getByText('0 of 3 answered', { exact: true })).toBeInViewport({ ratio: 1 })
  await request.getByRole('button', { name: /On the server/ }).click()
  await expect(request.getByText('1 of 3 answered', { exact: true })).toBeInViewport({ ratio: 1 })
  const second = request.locator('[data-question="how-many"]')
  await expect(second).toBeInViewport({ ratio: 1 })
  await page.waitForTimeout(1_000)
  await second.getByRole('button', { name: /Fifty/ }).click()
  await expect(request.locator('[data-question="expiry"]')).toBeInViewport({ ratio: 1 })
  await expect(request.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
})

/* No staircase: what stands in one row has one top and one bottom, and a narrow card's rows share both side edges. */
for (const kind of ['command', 'edit-short', 'kind-computer', 'kind-asks-tool'] as const) for (const width of [360, 480, 760]) {
  test(`the answers of ${kind} stand on shared edges at ${width}`, async ({ page }) => {
    await open(page, kind, width, 700)
    const request = page.locator(card)
    await expect(request).toBeVisible()
    await request.focus()
    const { row, buttons } = await request.locator('[data-part="decision-actions"]').evaluate(node => {
      const box = node.getBoundingClientRect()
      return { row: { left: box.left, right: box.right }, buttons: [...node.querySelectorAll('button')].map(button => {
        const { left, right, top, bottom } = button.getBoundingClientRect()
        const words = document.createRange()
        const text = [...button.childNodes].find(one => one.nodeType === Node.TEXT_NODE && one.textContent?.trim())!
        words.selectNodeContents(text)
        const said = words.getBoundingClientRect(), key = button.querySelector('kbd')?.getBoundingClientRect()
        const shown = key && key.width > 0 ? key : undefined
        return { name: text.textContent!, left, right, top, bottom, lines: words.getClientRects().length,
          middle: Math.abs((said.left + said.right) / 2 - (left + right) / 2), key: shown && { gap: right - shown.right, clear: shown.left - said.right } }
      }) }
    })
    const rows: (typeof buttons)[] = []
    for (const button of [...buttons].sort((a, b) => a.top - b.top)) {
      const last = rows.at(-1)
      if (last && button.top < last[0]!.bottom - 1) last.push(button)
      else rows.push([button])
    }
    for (const line of rows) {
      for (const button of line) {
        expect(Math.abs(button.top - line[0]!.top), `${button.name}: top`).toBeLessThan(1)
        expect(Math.abs(button.bottom - line[0]!.bottom), `${button.name}: bottom`).toBeLessThan(1)
      }
      expect(Math.abs(Math.min(...line.map(one => one.left)) - row.left)).toBeLessThan(1)
      expect(Math.abs(Math.max(...line.map(one => one.right)) - row.right)).toBeLessThan(1)
    }
    // Rows of two part at one place.
    const parts = rows.filter(line => line.length === 2 && width < 760).map(line => Math.min(...line.map(one => one.right)))
    for (const part of parts) expect(Math.abs(part - parts[0]!)).toBeLessThan(1)
    for (const button of buttons) {
      if (button.key) {
        expect(button.key.gap, `${button.name}: number to the edge`).toBeGreaterThanOrEqual(7)
        expect(button.key.clear, `${button.name}: number to the words`).toBeGreaterThanOrEqual(4)
      }
      expect(button.middle, `${button.name}: words in the middle`).toBeLessThan(1)
      if (/^(?:Decline|Allow once)$/.test(button.name)) expect(button.lines).toBe(1)
    }
    // Three answers in a narrow card take one row of one line, and their numbers go before a word is wrapped.
    if (width === 480 && kind === 'command') {
      expect(rows).toHaveLength(1)
      expect(buttons.every(button => button.lines === 1)).toBe(true)
    } else if (width >= 480 && kind !== 'kind-computer') expect(buttons.filter(button => button.key).length).toBe(2)
  })
}

test('folded waiting messages open for editing and do not cover the composer', async ({ page }) => {
  await open(page, 'edit', 480, 480, true)
  const dock = page.locator('[data-slot="conversation-dock"]')
  await expect(dock.getByText('3 waiting', { exact: true })).toBeInViewport({ ratio: 1 })
  await dock.getByRole('button', { name: 'Show messages' }).click()
  const rows = dock.getByRole('list', { name: 'Waiting messages' }).getByRole('listitem')
  await expect(rows).toHaveCount(3)
  await rows.last().getByRole('button', { name: 'Edit queued message' }).click()
  const edit = dock.getByRole('textbox', { name: 'Edit queued message' })
  await edit.fill('Review the checkout tests')
  await edit.press('Enter')
  await expect(rows.last()).toContainText('Review the checkout tests')
  await expect(dock.locator('[data-slot="composer-text"]')).toBeInViewport({ ratio: 1 })
  await dock.getByRole('button', { name: 'Hide messages' }).click()
  await expect(dock.getByRole('list', { name: 'Waiting messages' })).toBeHidden()
})

test('request keyboard focus changes its own hairline and keeps button focus visible', async ({ page }) => {
  await open(page, 'command', 760, 600)
  const request = page.locator(card)
  await page.locator('[data-slot="composer-text"]').focus()
  const edge = () => request.evaluate(node => getComputedStyle(node).boxShadow)
  const idle = await edge()
  await request.focus()
  const focused = await edge()
  expect(focused).toMatch(/0px 0px 0px 1px inset/)
  expect(focused).not.toBe(idle)
  expect(await request.evaluate(node => getComputedStyle(node).outlineStyle)).toBe('none')
  await page.keyboard.press('Tab')
  const inner = await page.evaluate(() => document.activeElement && getComputedStyle(document.activeElement).outlineStyle)
  expect(inner).toBe('solid')
})


test('a 200px pane keeps the collapsed queue and Review reachable', async ({ page }) => {
  await open(page, 'command-long', 360, 200, true)
  const dock = page.locator('[data-slot="conversation-dock"]')
  const show = dock.getByRole('button', { name: 'Show messages' })
  await expect(dock.getByText('3 waiting', { exact: true })).toBeInViewport({ ratio: 1 })
  await expect(show).toBeInViewport({ ratio: 1 })
  await expect(dock.locator('[data-slot="approval-review"]')).toBeInViewport({ ratio: 1 })
  await show.click()
  await expect(dock.getByRole('list', { name: 'Waiting messages' }).getByRole('listitem')).toHaveCount(3)
  await expect(dock.locator('[data-slot="composer-text"]')).toBeInViewport({ ratio: 1 })
})
