import type { AgentItem, SessionKey, Turn } from '@harnessdesk/protocol'
import { expect, test, type Page } from '@playwright/test'

import type { AppStore } from '../../packages/ui/src/state/store'

type Preview = {
  store: AppStore & { patch(partial: object): void }
  sessionKey: SessionKey
}

const streamingReply = async (page: Page) => {
  await page.goto('/preview.html')
  await page.waitForFunction(() => '__hdPreview' in window)
  return (text: string) => page.evaluate(text => {
    const { store, sessionKey } = (window as unknown as { __hdPreview: Preview }).__hdPreview
    const snapshot = store.getSnapshot()
    const turn: Turn = {
      id: 'links' as Turn['id'], status: 'inProgress',
      items: [{ id: 'answer' as AgentItem['id'], type: 'assistantMessage', phase: 'final', text }],
    }
    store.patch({ sessions: new Map(snapshot.sessions).set(sessionKey, {
      ...snapshot.sessions.get(sessionKey)!, status: { type: 'active' }, turns: [turn],
    }) })
  }, text)
}

test('Tab continues from the same link when a streamed reference resolves before it', async ({ page }) => {
  const reply = await streamingReply(page)
  const start = '- See [Guide][ref], then [Guide](https://example.com/guide).'
  await reply(start)
  const transcript = page.locator('[data-live-transcript]')
  const guides = transcript.getByRole('link', { name: 'Guide', exact: true })
  await expect(guides).toHaveCount(1)
  await page.keyboard.press('Tab')
  await guides.first().focus()
  await reply([
    start, '- More details', '[ref]: https://example.com/guide',
    '<!-- <a href="/example">Example</a> -->', '<a href="https://example.com/next">Next</a>',
  ].join('\n\n'))
  await expect(guides).toHaveCount(2)
  await expect(guides.nth(1)).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(transcript.getByRole('link', { name: 'Next', exact: true })).toBeFocused()
})

test('Jump to latest leaves the first lines in view as a focused snippet grows', async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 720 })
  const reply = await streamingReply(page)
  const start = '```sh\necho ' + 'sample '.repeat(90)
  await reply(start)
  const transcript = page.locator('[data-live-transcript]')
  const snippet = transcript.locator('pre')
  await expect(snippet).toBeVisible()
  await page.keyboard.press('Tab')
  await transcript.getByRole('button', { name: 'Copy this code' }).focus()
  await page.keyboard.press('Tab')
  await expect(snippet).toBeFocused()
  await expect(transcript).toHaveAttribute('data-following-end', '')
  const position = () => snippet.evaluate(el => {
    const view = el.closest('[data-live-transcript]')!
    const bounds = view.getBoundingClientRect()
    const top = el.getBoundingClientRect().top - bounds.top
    // Thinking can appear during a pause and disappear when the reply resumes.
    const workHeight = view.querySelector('[data-testid="turn-work"]')?.getBoundingClientRect().height ?? 0
    return { top, offset: top - workHeight, height: bounds.height }
  })
  const before = await position()
  await reply(start + '\necho next'.repeat(70))
  await expect(page.getByRole('button', { name: 'Jump to latest' })).toBeVisible()
  await expect(snippet).toBeFocused()
  const after = await position()
  expect(before.offset - after.offset).toBeLessThanOrEqual(before.height - after.height + 1)
  expect(after.top).toBeGreaterThanOrEqual(0)
})

test('a wide code block keeps keyboard scrolling when a list rewraps', async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 720 })
  const reply = await streamingReply(page)
  const commands = Array.from({ length: 70 }, (_, i) => '  echo ' + i)
  const start = [
    '- Open the folder', '- Check the branch', '- Run these commands',
    '  ```sh', '  echo ' + 'sample '.repeat(90), ...commands, '  ```',
  ].join('\n')
  await reply(start)
  const transcript = page.locator('[data-live-transcript]')
  const snippet = transcript.locator('li pre')
  await expect(snippet).toBeVisible()
  // On a slow run Thinking arrives above the reply after a wheel, and the view
  // keeps its place one row down: wheel again until it rests at the top.
  const wheelToTop = () => expect.poll(async () => {
    await page.mouse.wheel(0, -4000)
    return transcript.evaluate(el => el.scrollTop)
  }).toBe(0)
  await expect.poll(() => transcript.evaluate(el => el.scrollTop)).toBeGreaterThan(400)
  await transcript.hover()
  await wheelToTop()
  await expect(transcript).not.toHaveAttribute('data-following-end', '')
  await page.evaluate(async () => { await document.fonts.ready })
  await page.keyboard.press('Tab')
  await transcript.getByRole('button', { name: 'Copy this code' }).focus()
  await page.keyboard.press('Tab')
  await expect(snippet).toBeFocused()
  await wheelToTop()
  await snippet.evaluate(el => { el.scrollLeft = 170 })
  const position = () => snippet.evaluate(el => {
    // A slow run can show Thinking above the reply until more text arrives.
    // Exclude that row's height when measuring movement from list reflow.
    const view = el.closest('[data-live-transcript]')!
    const work = view.querySelector('[data-testid="turn-work"]')!
    const top = el.getBoundingClientRect().top - view.getBoundingClientRect().top
    return { top, offset: top - work.getBoundingClientRect().height }
  })
  const before = await position()
  expect(before.top).toBeGreaterThan(0)
  await reply(start + '\n\n- Continue')
  await expect(transcript.locator('li > p').first()).toBeVisible()
  await expect(snippet).toBeFocused()
  expect(await snippet.evaluate(el => el.scrollLeft)).toBe(170)
  const after = await position()
  expect(after.top).toBeGreaterThan(0)
  expect(Math.abs(after.offset - before.offset)).toBeLessThanOrEqual(1)
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => snippet.evaluate(el => el.scrollLeft)).toBeGreaterThan(170)
})

test('rewrapping a list keeps the current column of a wide table in view', async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 720 })
  const reply = await streamingReply(page)
  const columns = Array.from({ length: 12 }, (_, i) => `Workspace${i + 1}`)
  const start = [
    '- Check **the totals** for `today`.',
    '  | ' + columns.join(' | ') + ' | Details |',
    '  | ' + columns.map(() => '---').join(' | ') + ' | --- |',
    '  | ' + columns.map(() => '42').join(' | ') + ' | [Report](/report) |',
  ].join('\n')
  await reply(start)
  const transcript = page.locator('[data-live-transcript]')
  const table = transcript.locator('[data-table-scroll]')
  const report = table.getByRole('link', { name: 'Report' })
  await expect(report).toBeVisible()
  await page.evaluate(async () => { await document.fonts.ready })
  await page.keyboard.press('Tab')
  await report.focus()
  await expect(report).toBeInViewport({ ratio: 1 })
  const left = await table.evaluate(el => el.scrollLeft)
  expect(left).toBeGreaterThan(0)
  await reply(start + '\n\n- [Next](/next)')
  const next = transcript.getByRole('link', { name: 'Next', exact: true })
  await expect(next).toBeVisible()
  await expect(report).toBeFocused()
  await expect(report).toBeInViewport({ ratio: 1 })
  expect(await table.evaluate(el => el.scrollLeft)).toBe(left)
  await page.keyboard.press('Tab')
  await expect(next).toBeFocused()
})

test('a table link scrolled sideways out of sight no longer holds up new replies', async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 1000 })
  const reply = await streamingReply(page)
  const start = [
    '| Details | Reference |', '| --- | --- |',
    '| [Report](/report) | ' + 'identifier'.repeat(32) + ' |',
  ].join('\n')
  await reply(start)
  const transcript = page.locator('[data-live-transcript]')
  const table = transcript.locator('[data-table-scroll]')
  const report = table.getByRole('link', { name: 'Report' })
  await expect(report).toBeVisible()
  await page.keyboard.press('Tab')
  await report.focus()
  await expect(report).toBeInViewport()
  await table.hover()
  await page.mouse.wheel(500, 0)
  await expect(report).not.toBeInViewport()
  await expect(report).toBeFocused()
  await expect(transcript).toHaveAttribute('data-following-end', '')
  await reply(start + '\n\n' + 'A new line of output.\n'.repeat(60) + '\nDone.')
  await expect(transcript.getByText('Done.', { exact: true })).toBeInViewport()
  await expect.poll(() => transcript.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1)
  await expect(transcript).toHaveAttribute('data-following-end', '')
})

test('rewrapping a list keeps a focused link visible until the reader scrolls away', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 725 })
  const reply = await streamingReply(page)
  const list = Array.from({ length: 52 }, (_, i) => `- [Guide ${i + 1}](/guide-${i + 1})`).join('\n')
  await reply(list)
  const transcript = page.locator('[data-live-transcript]')
  const top = () => transcript.evaluate(el => el.scrollTop)
  await expect.poll(top).toBeGreaterThan(300)
  await transcript.hover()
  await page.mouse.wheel(0, -4000)
  await expect.poll(top).toBe(0)
  await expect(page.getByRole('button', { name: 'Jump to latest' })).toBeVisible()
  await page.evaluate(async () => { await document.fonts.ready })
  const guides = transcript.getByRole('link', { name: /^Guide / })
  const bottom = await transcript.evaluate(el => el.getBoundingClientRect().bottom)
  const index = await guides.evaluateAll((links, end) => links.findLastIndex(el => el.getBoundingClientRect().bottom <= end - 5), bottom)
  expect(index).toBeGreaterThan(0)
  const guide = guides.nth(index)
  await page.keyboard.press('Tab')
  await guide.focus()
  await expect(guide).toBeInViewport({ ratio: 1 })

  const updated = list + '\n\n- More details'
  await reply(updated)
  await expect(transcript.getByText('More details', { exact: true })).toBeVisible()
  await expect(guide).toBeFocused()
  await expect(guide).toBeInViewport({ ratio: 1 })
  await expect(transcript).not.toHaveAttribute('data-following-end', '')

  await page.mouse.wheel(0, 800)
  await expect(guide).not.toBeInViewport()
  const reading = await top()
  await reply(updated + '\n\n- Last entry')
  await expect(transcript.getByText('Last entry', { exact: true })).toBeVisible()
  await expect(guide).not.toBeInViewport()
  expect(await top()).toBe(reading)
})

for (const [theme, width, focusFirst] of [['light', 1024, false], ['dark', 1440, false], ['light', 1024, true]] as const) {
  test(`live file reads stay folded and their output remains reachable in ${theme}${focusFirst ? ' after clicking a keyboard-focused row' : ''}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/preview.html')
    await page.waitForFunction(() => '__hdPreview' in window)
    const stage = (count: number, status: Turn['status'] = 'inProgress') => page.evaluate(({ count, status, theme }) => {
      const { store, sessionKey } = (window as unknown as { __hdPreview: Preview }).__hdPreview
      const snapshot = store.getSnapshot()
      const session = snapshot.sessions.get(sessionKey)!
      const items = Array.from({ length: count }, (_, index): AgentItem => {
        const path = `${session.cwd}/src/page-${index + 1}.ts`
        return {
          id: `reading-${index}` as AgentItem['id'], type: 'toolCall', source: { kind: 'builtin' },
          tool: 'read', args: { filePath: path },
          status: status === 'inProgress' && index === count - 1 ? 'inProgress' : 'completed',
          result: [{ type: 'text', text: `Fixture file ${index + 1} contents\n${'first line of the fixture\n'.repeat(20)}` }, {
            type: 'json', value: { metadata: { truncated: false } },
          }],
        }
      })
      const turn: Turn = { id: 'reading-files' as Turn['id'], status, items }
      store.patch({ theme, sessions: new Map(snapshot.sessions).set(sessionKey, {
        ...session, status: { type: status === 'inProgress' ? 'active' : 'idle' }, turns: [turn],
      }) })
    }, { count, status, theme })

    const work = page.locator('[data-frame-id="conversation-composer"]').getByTestId('turn-work')
    await stage(1)
    const firstRead = work.getByRole('button', { name: /Read page-1\.ts/ })
    await expect(firstRead).toHaveAttribute('aria-expanded', 'false')
    await expect(work.getByText('Fixture file 1 contents', { exact: false })).toHaveCount(0)

    await stage(4)
    const group = work.getByRole('button', { name: /Read 4 files/ })
    await expect(group).toHaveAttribute('aria-expanded', 'false')
    await expect(firstRead).toHaveCount(0)
    const foldedHeight = await work.evaluate(node => node.getBoundingClientRect().height)

    await group.focus()
    await group.press('Enter')
    await expect(group).toHaveAttribute('aria-expanded', 'true')
    const currentRead = work.getByRole('button', { name: /Read page-4\.ts/ })
    await expect(currentRead).toHaveAttribute('aria-expanded', 'false')
    await expect(work.getByText('Fixture file 4 contents', { exact: false })).toHaveCount(0)
    if (focusFirst) {
      // Chromium can keep :focus-visible on the same button after the click.
      await currentRead.focus()
      await expect(currentRead).toBeFocused()
    }
    await currentRead.click()
    await expect(work.getByText(/Fixture file 4 contents/)).toBeVisible()
    expect(await work.evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThan(foldedHeight * 2)

    await stage(4, 'completed')
    const turn = work.getByRole('button', { name: /^Worked/ })
    await expect(turn).toHaveAttribute('aria-expanded', 'false')
    await expect(turn).toContainText('read 4 files')
  })
}
