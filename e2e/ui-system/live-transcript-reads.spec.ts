import type { AgentItem, SessionKey, Turn } from '@harnessdesk/protocol'
import { expect, test } from '@playwright/test'

import type { AppStore } from '../../packages/ui/src/state/store'

type Preview = {
  store: AppStore & { patch(partial: object): void }
  sessionKey: SessionKey
}

test('Tab continues from the same link when a streamed reference resolves before it', async ({ page }) => {
  await page.goto('/preview.html')
  await page.waitForFunction(() => '__hdPreview' in window)
  const reply = (text: string) => page.evaluate(text => {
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
