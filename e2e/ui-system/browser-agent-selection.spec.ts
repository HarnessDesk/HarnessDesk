import { expect, test } from '@playwright/test'

import { openFrame } from './frame-contract-helpers'

test('the agent browser opens and receives a command while Changes and History stay selected', async ({ page }) => {
  await page.addInitScript(() => {
    window.harnessdesk = {
      platform: 'fixture', openExternal: () => {}, setTitle: () => {}, onShortcut: () => () => {},
      onBrowserShow: handler => {
        const show = () => handler({ profile: null, url: new URL('/design.html', location.href).href })
        window.addEventListener('test:browser-show', show)
        return () => window.removeEventListener('test:browser-show', show)
      },
      onBrowserFocus: handler => {
        const focus = () => handler({ profile: null, request: 1 })
        window.addEventListener('test:browser-focus', focus)
        return () => window.removeEventListener('test:browser-focus', focus)
      },
      browserFocused: request => { document.body.dataset.browserCommandReady = String(request) },
    }
  })
  await openFrame(page, 'frame-wall=navigation&frame-review=1', 'light')
  await page.locator('[data-work-tool="changes"]').click()
  const pane = page.locator('[data-frame-region="right"]')
  const views = pane.getByRole('tablist', { name: 'Changes view' })
  const changes = views.getByRole('tab', { name: 'Changes', exact: true })
  await expect(changes).toHaveAttribute('aria-selected', 'true')

  await page.evaluate(() => window.dispatchEvent(new Event('test:browser-show')))
  await expect(changes).toHaveAttribute('aria-selected', 'true')

  const history = views.getByRole('tab', { name: 'History', exact: true })
  await history.click()
  await expect(history).toHaveAttribute('aria-selected', 'true')
  await page.evaluate(() => window.dispatchEvent(new Event('test:browser-focus')))
  await expect(page.locator('body')).toHaveAttribute('data-browser-command-ready', '1')
  await expect(history).toHaveAttribute('aria-selected', 'true')
})
