import { expect, test, type Page } from '@playwright/test'

/**
 * The two shapes the transcript's message parts draw: a sent message is a
 * plate capped at two thirds of the reading column (`Bubble`'s own
 * `max-w-[66.6667%]`) and pinned to the right edge; an answer is unframed
 * prose that takes the whole row. Measured in the real engine, through the
 * real transcript row (`ItemView` → `UserMessage`/`AssistantMessage`) rather
 * than a hand-built fixture — a loose bound (anything under 80%, say) would
 * pass even if the cap moved or vanished, so the assertion is the cap
 * itself, tight enough that only that cap can satisfy it.
 */

const LONG_SENTENCE =
  'One long run of words with no line break the sender typed, long enough that wrapping is forced only by the bubble’s own maximum width rather than by anything in the text, so the measured width is genuinely the cap and not merely whatever the sentence happened to need.'

const mount = async (page: Page) => {
  await page.route('**/src/preview/main.tsx*', async route => {
    const response = await route.fetch()
    const source = await response.text()
    const reactUrl = /from "([^"\n]*\/react\.js[^"\n]*)"/.exec(source)?.[1]
    if (!reactUrl) throw new Error('preview React module import was not found')
    await route.fulfill({
      response,
      body: `${source}
        import factsReact from ${JSON.stringify(reactUrl)};
        import { ItemView } from '/src/components/Items.tsx';
        // StoreProvider and emptySnapshot are already imported by the preview
        // harness above, sharing this module scope — importing either again
        // under the same name is a duplicate-declaration error.
        (() => {
          // The harness's own default scene is already mounted onto #root by
          // the code above (this script is appended after it) — hidden so it
          // does not paint under the fixture this rig mounts of its own.
          const defaultRoot = document.getElementById('root');
          if (defaultRoot) defaultRoot.style.display = 'none';
          const host = document.createElement('div');
          host.setAttribute('data-testid', 'message-fixture');
          host.style.width = '736px';
          document.body.append(host);
          const snapshot = { ...emptySnapshot(), status: 'open' };
          const fixtureStore = {
            subscribe: () => () => {},
            getSnapshot: () => snapshot,
            notice: () => {},
          };
          const h = factsReact.createElement;
          createRoot(host).render(
            h(StoreProvider, { store: fixtureStore },
              h(ItemView, {
                item: { id: 'w-long', type: 'userMessage', content: [{ type: 'text', text: ${JSON.stringify(LONG_SENTENCE)} }] },
                root: '/workspace',
              }),
              h(ItemView, {
                item: { id: 'w-answer', type: 'assistantMessage', phase: 'final', text: 'Ready to look at the change.' },
                root: '/workspace',
              }),
            ),
          );
        })();
      `,
    })
  })
  await page.goto('/preview.html')
  await page.evaluate(async () => { await document.fonts.ready })
}

test('a sent message’s bubble caps at two thirds of the column, not eighty percent', async ({ page }) => {
  await mount(page)
  const host = page.getByTestId('message-fixture')
  const laid = await host.evaluate((node) => {
    const box = node.getBoundingClientRect()
    const bubble = node.querySelector('[data-slot="bubble"][data-variant="secondary"]') as HTMLElement
    const rect = bubble.getBoundingClientRect()
    return { hostWidth: box.width, hostRight: box.right, bubbleWidth: rect.width, bubbleRight: rect.right }
  })
  // The real cap, read from the source: two thirds of the row, not "under 80%"
  // — a bound loose enough to pass at any cap, or none, proves nothing.
  const cap = laid.hostWidth * (2 / 3)
  expect(Math.abs(laid.bubbleWidth - cap)).toBeLessThanOrEqual(2)
  // Right-aligned: its own right edge meets the row's, not floating short of it.
  expect(Math.abs(laid.bubbleRight - laid.hostRight)).toBeLessThanOrEqual(1)
})

test('an answer spans the full row, unframed', async ({ page }) => {
  await mount(page)
  const host = page.getByTestId('message-fixture')
  const laid = await host.evaluate((node) => {
    const box = node.getBoundingClientRect()
    const bubble = node.querySelector('[data-slot="bubble"][data-variant="ghost"]') as HTMLElement
    const rect = bubble.getBoundingClientRect()
    const style = getComputedStyle(bubble)
    return {
      hostWidth: box.width,
      bubbleWidth: rect.width,
      background: style.backgroundColor,
      radius: style.borderRadius,
    }
  })
  expect(laid.bubbleWidth).toBeGreaterThanOrEqual(laid.hostWidth - 1)
  // Unframed: no fill, no corner — the row itself, not a second box on the
  // Markdown answer's own blocks.
  expect(laid.background).toMatch(/^(rgba\(0, 0, 0, 0\)|transparent)$/)
  expect(laid.radius).toBe('0px')
})

test("a room message's Show more starts under its text and does not span the row", async ({ page }) => {
  await page.goto('/design.html?view=channel')
  const sample = page.getByTestId('channel-long-sample')
  const toggle = sample.locator('[data-slot="channel-more"]')
  await expect(toggle).toBeVisible()
  const text = sample.locator('[data-slot="bubble"]').first()
  const [toggleBox, textBox] = await Promise.all([toggle.boundingBox(), text.boundingBox()])
  if (!toggleBox || !textBox) throw new Error('expected both boxes')
  // Starts where the words start, within the button's own inset.
  expect(Math.abs(toggleBox.x - textBox.x)).toBeLessThanOrEqual(12)
  // Sized to its word, not stretched across the message.
  expect(toggleBox.width).toBeLessThan(textBox.width / 2)
})

test('the dot beside a chat event stands on the middle of its first line', async ({ page }) => {
  const offsets = () => page.locator('[data-channel="signal"]').evaluateAll(events => events.map(event => {
    const dot = event.querySelector('[aria-hidden] > *')!.getBoundingClientRect()
    const words = document.createRange()
    words.selectNodeContents(event.querySelector('[data-slot="channel-event-head"] [data-slot="text"] [data-slot="text"]')!)
    const line = words.getClientRects()[0]!
    return Math.abs(dot.top + dot.height / 2 - (line.top + line.height / 2))
  }))
  await page.goto('/design.html?view=channel')
  await expect(page.locator('[data-channel="signal"]').first()).toBeVisible()
  // Under a pixel: a dot that stands on the words' baseline is one pixel low, and one hung from the row's top is higher still.
  for (const offset of await offsets()) expect(offset).toBeLessThan(0.75)
  // A task link is read in the sentence: it takes the sentence's size, adds nothing to its line, and the dot stays on the words.
  await page.goto('/preview.html?channel-case=repeated-recipient')
  await page.getByRole('tab', { name: /^Chat/ }).first().click()
  await expect(page.locator('[data-channel="signal"] button').first()).toBeVisible()
  for (const offset of await offsets()) expect(offset).toBeLessThan(0.75)
  const links = await page.locator('[data-channel="signal"] button').evaluateAll(all => all.map(link => {
    const head = link.closest('[data-slot="channel-event-head"]')!, said = head.firstElementChild!
    return { size: getComputedStyle(link).fontSize, said: getComputedStyle(said).fontSize, line: getComputedStyle(said).lineHeight, height: head.getBoundingClientRect().height, width: link.getBoundingClientRect().width, target: link.getBoundingClientRect().height }
  }))
  for (const link of links) {
    expect(link.size).toBe(link.said)
    expect(link.height).toBeLessThanOrEqual(Number.parseFloat(link.line) + 0.5)
    expect(link.width).toBeGreaterThanOrEqual(22)
    // The smallest target and no more: events stand 18px apart, so a taller one would take the clicks of the link above it.
    expect(link.target).toBeCloseTo(24, 0)
  }
})
